import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, MeshWallet, TxBuildError, YaciProvider } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { ADA, findSettingsUtxo, hasBundledBlueprint, HerdBreaker, type PoolDeployment } from "./herd.js";
import { DEFAULT_PARAMS, type Params, payout } from "./math.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { chainTime, HerdSettingsInstance, launchSettings } from "./settings.js";

// End-to-end on a real Yaci devnet (PRD §10):
//   1. 10 sellers in one window → one Clear → everyone gets the same price
//   2. a herd past the cap → capped batch, cooldown recorded, a Clear during
//      the cooldown is rejected by the validator, the next batch clears after
//   3. cancel by owner; expire after deadline (refund to owner)
//   4. LP deposit / withdraw
// Runs only when a devnet is up (INDEXER_URL, set by the devnet component's
// `just test` / `just dev`) and the blueprint is bundled; otherwise skips.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const UNIT = 1_000_000n;
// Short window and cooldown so the suite finishes in a few minutes.
const PARAMS: Params = { ...DEFAULT_PARAMS, windowMs: 5_000, cooldownMs: 30_000 };

async function send(built: BuiltTx, provider: YaciProvider, address?: string) {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

describe.skipIf(!canRun)("Herd Breaker on a Yaci devnet", () => {
  let provider: YaciProvider;
  let wallet: MeshWallet;
  let address: string;
  let herd: HerdBreaker;
  let settings: HerdSettingsInstance;
  let pool: PoolDeployment;

  const settingsUtxo = async () => (await findSettingsUtxo(provider, settings.ref))!;

  async function clearNow(ignoreSchedule = false) {
    const now = await chainTime(provider);
    const p = await herd.readPool(pool);
    if (!ignoreSchedule) await waitUntil(provider, herd.nextClearAt(p.state, PARAMS));
    const res = await herd.buildClear(pool, await settingsUtxo(), PARAMS, ignoreSchedule ? now : await chainTime(provider), undefined, ignoreSchedule);
    expect(res).not.toBeNull();
    const size = res!.built.tx.length / 2;
    console.log(`  clear: ${res!.batch.included.length} orders, ${size} bytes, exUnits ${JSON.stringify(res!.built.exUnits, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`);
    await send(res!.built, provider, address);
    return res!;
  }

  beforeAll(async () => {
    provider = new YaciProvider(indexerUrl, adminUrl);
    wallet = new MeshWallet({
      networkId: 0, fetcher: provider, submitter: provider,
      key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
    });
    await wallet.init();
    address = await wallet.getChangeAddress();
    await provider.addressTopup(address, "200000");
    await waitUntil(provider, Date.now());
    for (let i = 0; i < 60 && (await provider.fetchAddressUTxOs(address)).length === 0; i++) {
      await new Promise((r) => setTimeout(r, 2000));
    }
    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    const launched = await launchSettings({ provider, wallet, network, params: PARAMS });
    await send(launched.built, provider, address);
    settings = new HerdSettingsInstance({ provider, wallet, network, deployment: launched.deployment });
    herd = new HerdBreaker({ provider, network, wallet, networkId: 0, clearTtlMs: 20_000 });

    const usdm = await herd.mintTestToken("USDM", 1_000_000n * UNIT);
    await send(usdm.built, provider, address);
    const created = await herd.createPool(settings.ref, ADA, usdm.asset, 10_000n * UNIT, 4_000n * UNIT);
    await send(created.built, provider, address);
    pool = created.deployment;
  }, 600_000);

  it("clears 10 sellers in one batch at one price", async () => {
    const now = await chainTime(provider);
    await send(
      await herd.placeOrders(pool, Array.from({ length: 10 }, (_, i) => ({
        // 10 × 10 ADA into 10,000 ADA moves the price ~2%: under the 3% cap
        side: "SellA" as const, amountIn: 10n * UNIT, minOut: 1n, deadline: now + 3_600_000, submittedAt: now + i,
      })), PARAMS.clearerFeeLovelace),
      provider, address,
    );
    const res = await clearNow();
    expect(res.batch.included.length).toBe(10);
    const outs = new Set(res.batch.included.map((o) => payout(o, res.batch.num).toString()));
    expect(outs.size).toBe(1); // I1: same price for all
    expect(await herd.listOrders(pool)).toHaveLength(0);
  }, 600_000);

  it("caps a big herd, enforces the cooldown on-chain, then clears the rest", async () => {
    while ((await herd.listOrders(pool)).length > 0) await clearNow();
    const now = await chainTime(provider);
    // 20 × 10 ADA (~0.2% each, ~4% total): the batch stops just under the 3%
    // cap, which is above the 2.4% cooldown trigger.
    await send(
      await herd.placeOrders(pool, Array.from({ length: 20 }, (_, i) => ({
        side: "SellA" as const, amountIn: 10n * UNIT, minOut: 1n, deadline: now + 3_600_000, submittedAt: now + i,
      })), PARAMS.clearerFeeLovelace),
      provider, address,
    );
    const first = await clearNow();
    expect(first.batch.included.length).toBeLessThan(20);
    expect(first.batch.capped).toBe(true);
    const p = await herd.readPool(pool);
    expect(p.state.cooldownUntil).toBe(first.hi + PARAMS.cooldownMs);

    // A clear during the cooldown: past the window but before cooldown_until.
    // The batch is selectable off-chain, but the validator rejects it when the
    // builder evaluates the scripts.
    await waitUntil(provider, first.hi + PARAMS.windowMs + 1000);
    const at = await chainTime(provider);
    expect(at).toBeLessThan(first.hi + PARAMS.cooldownMs);
    let error: unknown = null;
    try {
      await herd.buildClear(pool, await settingsUtxo(), PARAMS, at, undefined, true);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(TxBuildError);
    expect((error as TxBuildError).code).toBe("EVALUATION_FAILED");

    const second = await clearNow(); // waits out the cooldown
    expect(second.lo).toBeGreaterThanOrEqual(first.hi + PARAMS.cooldownMs);
    expect(second.batch.included.length).toBeGreaterThan(0);
  }, 900_000);

  it("cancel by owner, expire after deadline", async () => {
    // drain anything left from the previous test
    while ((await herd.listOrders(pool)).length > 0) await clearNow();
    const now = await chainTime(provider);
    await send(await herd.placeOrders(pool, [
      { side: "SellA", amountIn: 5n * UNIT, minOut: 1n, deadline: now + 3_600_000 },
      { side: "SellA", amountIn: 5n * UNIT, minOut: 1n, deadline: now + 20_000 },
    ], PARAMS.clearerFeeLovelace), provider, address);
    const [later, soon] = (await herd.listOrders(pool)).sort((a, b) => b.deadline - a.deadline);
    await send(await herd.cancelOrder(pool, later!), provider, address);
    await waitUntil(provider, soon!.deadline + 2000);
    await send(await herd.expireOrder(pool, soon!, await chainTime(provider)), provider, address);
    expect(await herd.listOrders(pool)).toHaveLength(0);
  }, 600_000);

  it("LP deposit and withdraw keep the price", async () => {
    const before = await herd.readPool(pool);
    await send(await herd.deposit(pool, 1_000n * UNIT), provider, address);
    const mid = await herd.readPool(pool);
    expect(mid.state.lpSupply).toBeGreaterThan(before.state.lpSupply);
    await send(await herd.withdraw(pool, 500n * UNIT), provider, address);
    const after = await herd.readPool(pool);
    const spot = (x: typeof before) => Number(x.rb) / Number(x.ra);
    expect(Math.abs(spot(after) - spot(before)) / spot(before)).toBeLessThan(0.001);
  }, 600_000);
});
