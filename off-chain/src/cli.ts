import { writeFileSync } from "node:fs";

import { MeshWallet, output } from "@meshsdk/core";

import { ADA as ADA_ASSET, hasBundledBlueprint, HerdBreaker, findSettingsUtxo } from "./herd.js";
import { compare, DEFAULT_PARAMS, type OrderLike, PRICE_DEN } from "./math.js";
import {
  createHerdFromEnv,
  createWalletFromEnv,
  DEPLOYMENT_FILE,
  type HerdEnv,
  loadDeployment,
  loadEnv,
  loadPool,
  POOL_FILE,
  resolveNetwork,
  saveDeployment,
  savePool,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import { chainTime, launchSettings } from "./settings.js";

// Herd Breaker CLI (`npx tsx src/cli.ts <command>`, or the off-chain Justfile).
//
//   status                               blueprint, env, settings, pool
//   compare [n] [adaEach] [halfLifeS]    offline: sequential vs Herd Breaker → compare.json
//   settings-init [delayMs]              launch Settings with the default HerdParams
//   pool-create <adaReserve> <usdmReserve>   mints test USDM, creates the pool
//   order sell|buy <amount> [minOut] [deadlineMin]   (amount in ADA or USDM units)
//   orders                               list waiting orders
//   cancel <txHash#ix> | expire <txHash#ix>
//   clear                                clear one batch now (waits for the window)
//   clearer [rounds]                     keep clearing until no orders are left
//   herd <n> <adaEach>                   n agent wallets each sell adaEach ADA at once
//   deposit <ada> | withdraw <lp>

const UNIT = 1_000_000n; // ADA and test-USDM both have 6 decimals
const fmt = (x: bigint) => (Number(x) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 6 });

function requireEnv(): HerdEnv {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build");
  }
  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing configuration: ${env.missing.join(", ")} (see .env.example)`);
  return env.env;
}

async function connect() {
  const env = requireEnv();
  const deployment = loadDeployment();
  if (!deployment) throw new Error(`No ${DEPLOYMENT_FILE}: run settings-init first.`);
  const ctx = await createHerdFromEnv({ env, deployment });
  return { ...ctx, env };
}

async function connectPool() {
  const ctx = await connect();
  const pool = loadPool();
  if (!pool) throw new Error(`No ${POOL_FILE}: run pool-create first.`);
  return { ...ctx, pool };
}

async function submit(built: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string }, provider: Parameters<typeof waitForTx>[0], address?: string) {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

function parseRef(ref: string) {
  const [txHash, ix] = ref.split("#");
  if (!txHash || ix === undefined) throw new Error("expected <txHash#index>");
  return { txHash, outputIndex: Number(ix) };
}

// ------------------------------------------------------------------ commands

async function status() {
  console.log(hasBundledBlueprint() ? "Blueprint: bundled" : "Blueprint: missing (build on-chain)");
  const env = loadEnv();
  if (!env.ok) {
    console.log(`To submit transactions set: ${env.missing.join(", ")}`);
    return;
  }
  if (!loadDeployment()) return console.log("No Settings yet: settings-init");
  const { settings, herd, provider } = await connect();
  const st = await settings.read();
  console.log("Settings:", JSON.stringify(st.params, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  const pool = loadPool();
  if (!pool) return console.log("No pool yet: pool-create <ada> <usdm>");
  const p = await herd.readPool(pool);
  const now = await chainTime(provider);
  const next = herd.nextClearAt(p.state, st.params);
  console.log(`Pool: ${fmt(p.ra)} ADA / ${fmt(p.rb)} USDM  spot ${(Number(p.rb) / Number(p.ra)).toFixed(6)} USDM/ADA`);
  console.log(`  next batch ${next <= now ? "now" : `in ${Math.ceil((next - now) / 1000)} s`}${p.state.cooldownUntil > now ? " (cooling down)" : ""}`);
  console.log(`  orders waiting: ${(await herd.listOrders(pool)).length}`);
}

function cmdCompare(n = 10, adaEach = 5_000, halfLifeS = 30) {
  const pool = { ra: 1_000_000n * UNIT, rb: 400_000n * UNIT };
  const orders: OrderLike[] = Array.from({ length: n }, (_, i) => ({
    side: "SellA", amountIn: BigInt(adaEach) * UNIT, minOut: 1n, submittedAt: i, deadline: 1e15,
  }));
  const r = compare(pool, orders, DEFAULT_PARAMS, halfLifeS * 1000);
  console.log(`Pool 1,000,000 ADA / 400,000 USDM (spot ${r.startPrice}). ${n} agents each sell ${adaEach} ADA.`);
  console.log(`Model: arbitrage closes half the gap to 0.40 every ${halfLifeS} s (0 = no arbitrage).\n`);
  console.log("                  worst fill   avg fill   deepest pool drop");
  console.log(`  sequential AMM   ${r.sequential.worst.toFixed(4)}      ${r.sequential.avg.toFixed(4)}     ${r.sequential.maxDropPct.toFixed(2)}%`);
  console.log(`  Herd Breaker     ${r.herd.worst.toFixed(4)}      ${r.herd.avg.toFixed(4)}     ${r.herd.maxDropPct.toFixed(2)}%  (over ${r.herd.totalMs / 1000} s)\n`);
  for (const w of r.herd.windows) {
    console.log(`  t=${String(w.t / 1000).padStart(4)}s  ${String(w.orders).padStart(2)} orders @ ${w.price.toFixed(4)}  move ${w.moveBps.toFixed(0)} bps${w.capped ? "  → cooldown" : ""}`);
  }
  writeFileSync("compare.json", JSON.stringify(r, null, 2));
  console.log("\nWrote compare.json");
}

async function settingsInit(applyDelay: number) {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "100000")) console.log("Funded wallet from the devnet faucet.");
  const network = await resolveNetwork(env, provider);
  const { built, deployment } = await launchSettings({ provider, wallet, network, applyDelay, params: DEFAULT_PARAMS });
  const tx = await submit(built, provider, address);
  saveDeployment(deployment);
  console.log(`Settings launched (default HerdParams). tx ${tx}`);
}

async function poolCreate(ada: string, usdm: string) {
  const { herd, settings, provider, wallet, env } = await connect();
  const address = await wallet.getChangeAddress();
  await topupOnDevnet(provider, address, "100000");
  const ra = BigInt(ada) * UNIT;
  const rb = BigInt(usdm) * UNIT;
  const minted = await herd.mintTestToken("USDM", rb * 10n);
  console.log(`Minted test USDM: tx ${await submit(minted.built, provider, address)}`);
  const { built, deployment } = await herd.createPool(settings.ref, ADA_ASSET, minted.asset, ra, rb);
  const tx = await submit(built, provider, address);
  savePool(deployment);
  // One file for the frontend: copy it to frontend/public/.
  const settingsDep = loadDeployment()!;
  const depFile = `deployment.${env.network}.json`;
  writeFileSync(depFile, JSON.stringify({ settings: settingsDep, pool: deployment }, null, 2));
  const s = herd.scripts(deployment);
  console.log(`Pool created: ${ada} ADA / ${usdm} USDM. tx ${tx}`);
  console.log(`  pool ${s.poolAddress}\n  orders ${s.orderAddress}`);
  console.log(`  pool hash / NFT + LP policy ${s.poolHash}\n  order script ${s.orderHash}`);
  console.log(`  saved to ${POOL_FILE} and ${depFile} (copy the latter to frontend/public/)`);
}

async function placeOrder(side: string, amount: string, minOut = "0", deadlineMin = "60") {
  const { herd, pool, provider, wallet } = await connectPool();
  const now = await chainTime(provider);
  const built = await herd.placeOrder(pool, {
    side: side === "sell" ? "SellA" : "BuyA",
    amountIn: BigInt(Math.round(Number(amount) * 1e6)),
    minOut: BigInt(Math.round(Number(minOut) * 1e6)),
    deadline: now + Number(deadlineMin) * 60_000,
    submittedAt: now,
  });
  console.log(`Order placed: tx ${await submit(built, provider, await wallet.getChangeAddress())}`);
}

async function listOrders() {
  const { herd, pool } = await connectPool();
  const orders = await herd.listOrders(pool);
  if (orders.length === 0) return console.log("No orders waiting.");
  for (const o of orders.sort((a, b) => a.submittedAt - b.submittedAt)) {
    console.log(`${o.utxo.input.txHash}#${o.utxo.input.outputIndex}  ${o.side === "SellA" ? "sell" : "buy "} ${fmt(o.amountIn)}  min ${fmt(o.minOut)}  deadline ${new Date(o.deadline).toISOString()}`);
  }
}

async function findOrder(ref: string) {
  const ctx = await connectPool();
  const { txHash, outputIndex } = parseRef(ref);
  const o = (await ctx.herd.listOrders(ctx.pool)).find(
    (x) => x.utxo.input.txHash === txHash && x.utxo.input.outputIndex === outputIndex,
  );
  if (!o) throw new Error(`No order ${ref}`);
  return { ...ctx, o };
}

async function cancel(ref: string) {
  const { herd, pool, provider, o, wallet } = await findOrder(ref);
  console.log(`Cancelled: tx ${await submit(await herd.cancelOrder(pool, o), provider, await wallet.getChangeAddress())}`);
}

async function expire(ref: string) {
  const { herd, pool, provider, o } = await findOrder(ref);
  await waitUntil(provider, o.deadline + 2000);
  console.log(`Expired (refunded to owner): tx ${await submit(await herd.expireOrder(pool, o, await chainTime(provider)), provider)}`);
}

async function clearOnce(ctx?: Awaited<ReturnType<typeof connectPool>>): Promise<boolean> {
  const { herd, pool, settings, provider, wallet } = ctx ?? (await connectPool());
  const params = (await settings.read()).params;
  const settingsUtxo = await findSettingsUtxo(provider, settings.ref);
  if (!settingsUtxo) throw new Error("Settings UTxO not found");
  const p = await herd.readPool(pool);
  const at = herd.nextClearAt(p.state, params);
  if (at > (await chainTime(provider))) {
    console.log(`Waiting ${Math.ceil((at - Date.now()) / 1000)} s for the ${p.state.cooldownUntil >= at ? "cooldown" : "window"}…`);
    await waitUntil(provider, at);
  }
  const res = await herd.buildClear(pool, settingsUtxo, params, await chainTime(provider));
  if (!res) {
    console.log("Nothing to clear.");
    return false;
  }
  const tx = await submit(res.built, provider, await wallet.getChangeAddress());
  const price = Number(res.batch.num) / Number(PRICE_DEN);
  console.log(`Cleared ${res.batch.included.length} orders at ${price.toFixed(6)} USDM/ADA, pool moved ${res.batch.moveBps.toFixed(0)} bps${res.batch.capped ? " → cooldown" : ""}. tx ${tx}`);
  return true;
}

async function clearer(rounds = 50) {
  const ctx = await connectPool();
  for (let i = 0; i < rounds; i++) {
    try {
      if (!(await clearOnce(ctx))) break;
    } catch (e) {
      // Not delivered, or expired before a block took it. Building a new batch
      // is safe: both would spend the same pool UTxO, so only one can land.
      console.log(`Batch not confirmed, trying again: ${(e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 120)}`);
      if (i === rounds - 1) throw e;
      await new Promise((r) => setTimeout(r, 20_000));
    }
  }
}

/** n agent wallets (accounts 1..n of the same mnemonic) each sell `adaEach` at once. */
async function herdRun(n: number, adaEach: number) {
  const { herd, pool, provider, wallet, env } = await connectPool();
  const network = await resolveNetwork(env, provider);
  const agents = await Promise.all(
    Array.from({ length: n }, async (_, i) => {
      const w = new MeshWallet({
        networkId: env.networkId, fetcher: provider, submitter: provider,
        key: { type: "mnemonic", words: env.mnemonic }, accountIndex: i + 1,
      });
      await w.init();
      return w;
    }),
  );
  const addrs = await Promise.all(agents.map((a) => a.getChangeAddress()));
  // Fund every agent in one multi-output tx from the main wallet.
  const fund = BigInt(adaEach + 20) * UNIT;
  const builder = new HerdBreaker({ provider, network, wallet, networkId: env.networkId }).builder;
  const funding = await builder.build(addrs.map((a) => output({ address: a, value: { lovelace: fund } })), { payer: wallet });
  console.log(`Funded ${n} agents: tx ${await submit(funding, provider)}`);
  await waitForTx(provider, funding.txHash, addrs[n - 1]);
  const now = await chainTime(provider);
  const hashes = await Promise.all(
    agents.map(async (a, i) => {
      const h = new HerdBreaker({ provider, network, wallet: a, networkId: env.networkId });
      const amt = BigInt(Math.round(adaEach * (0.8 + 0.4 * ((i * 7919) % 100) / 100))) * UNIT; // ±20%
      const built = await h.placeOrder(pool, {
        side: "SellA", amountIn: amt, minOut: 1n, deadline: now + 3_600_000, submittedAt: now + i,
      });
      await built.sign();
      await built.submit();
      return built.txHash;
    }),
  );
  for (const h of hashes) await waitForTx(provider, h);
  console.log(`${n} agents placed sell orders in the same window. Run: clearer`);
  void herd;
}

async function deposit(ada: string) {
  const { herd, pool, provider, wallet } = await connectPool();
  console.log(`Deposited: tx ${await submit(await herd.deposit(pool, BigInt(ada) * UNIT), provider, await wallet.getChangeAddress())}`);
}

async function withdraw(lp: string) {
  const { herd, pool, provider, wallet } = await connectPool();
  console.log(`Withdrew: tx ${await submit(await herd.withdraw(pool, BigInt(lp) * UNIT), provider, await wallet.getChangeAddress())}`);
}

async function main() {
  const [cmd, ...a] = process.argv.slice(2);
  switch (cmd) {
    case undefined: case "status": return status();
    case "compare": return cmdCompare(Number(a[0] ?? 10), Number(a[1] ?? 5000), Number(a[2] ?? 30));
    case "settings-init": return settingsInit(Number(a[0] ?? 0));
    case "pool-create": return poolCreate(a[0] ?? "1000000", a[1] ?? "400000");
    case "order": return placeOrder(a[0]!, a[1]!, a[2], a[3]);
    case "orders": return listOrders();
    case "cancel": return cancel(a[0]!);
    case "expire": return expire(a[0]!);
    case "clear": return void (await clearOnce());
    case "clearer": return clearer(Number(a[0] ?? 50));
    case "herd": return herdRun(Number(a[0] ?? 10), Number(a[1] ?? 5000));
    case "deposit": return deposit(a[0]!);
    case "withdraw": return withdraw(a[0]!);
    default:
      throw new Error(`Unknown command ${cmd}. See the header of src/cli.ts.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
