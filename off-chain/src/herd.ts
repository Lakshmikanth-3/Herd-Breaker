import {
  applyParamsToScript,
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  ForgeScript,
  guard,
  type IFetcher,
  type ISubmitter,
  mConStr0,
  mConStr1,
  mConStr2,
  mint,
  type NetworkInput,
  output,
  referenceInput,
  resolveScriptHash,
  spend,
  stringToHex,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";
import {
  type Batch,
  DEFAULT_PARAMS,
  type OrderLike,
  type Params,
  payout,
  PRICE_DEN,
  selectBatch,
  type Side,
} from "./math.js";

// Herd Breaker transactions: create a pool, place / cancel / expire orders,
// clear a batch, deposit / withdraw liquidity. Framework-agnostic (no `fs`), so
// a browser frontend can import it. The validators come from the blueprint
// bundled at build time from ../blueprint/plutus.json.

export const LANGUAGE_VERSION = "V3" as const;

export const POOL_NFT_NAME = stringToHex("HB_POOL");
export const LP_TOKEN_NAME = stringToHex("HB_LP");
/**
 * Validity range of a Clear: the on-chain maximum. The next window counts from
 * its end, so a shorter one lets the next batch start sooner, but clears take
 * 35-55 s to land on preprod and 90 s lost some of them.
 */
export const CLEAR_TTL_MS = 120_000;
/** Min-ADA every order output carries (returned to the owner with the payout). */
export const ORDER_MIN_ADA = 2_000_000n;

export type HerdProvider = IFetcher & ISubmitter;

export type SettingsRef = { policyId: string; tokenName: string; address: string };

type Blueprint = { validators: { title: string; compiledCode: string }[] };

function findValidator(bp: Blueprint, suffix: string): string {
  const v = bp.validators.find((x) => x.title.endsWith(`.${suffix}`));
  if (!v) throw new Error(`Validator ${suffix} not in blueprint`);
  return v.compiledCode;
}

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

export function getValidators() {
  if (bundledBlueprint === null) {
    throw new Error("No blueprint bundled: run the on-chain `just build`, then the off-chain build.");
  }
  const bp = bundledBlueprint as unknown as Blueprint;
  return {
    pool: findValidator(bp, "herd_pool.spend"),
    order: findValidator(bp, "herd_order.spend"),
  };
}

/** The settings UTxO (holds the settings NFT and an inline datum). */
export async function findSettingsUtxo(fetcher: IFetcher, s: SettingsRef): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(s.address, s.policyId + s.tokenName);
  return utxos.find((u) => u.output.plutusData !== undefined);
}

// ------------------------------------------------------------------ data

/** A token. ADA is `{ policy: "", name: "" }`; `name` is hex. */
export type Asset = { policy: string; name: string };
export const ADA: Asset = { policy: "", name: "" };
export const unitOf = (a: Asset) => (a.policy === "" ? "lovelace" : a.policy + a.name);

export type PoolState = {
  assetA: Asset;
  assetB: Asset;
  orderHash: string;
  pRefNum: bigint;
  pRefDen: bigint;
  lastClear: number;
  cooldownUntil: number;
  lpSupply: bigint;
};

export type OrderState = OrderLike & {
  owner: string;
  ownerAddr: string;
};

const assetData = (a: Asset) => mConStr0([a.policy, a.name]);
const sideData = (s: Side) => (s === "SellA" ? mConStr0([]) : mConStr1([]));
const outRefData = (txHash: string, index: number) => mConStr0([txHash, BigInt(index)]);

export function poolDatumData(p: PoolState): Data {
  return mConStr0([
    assetData(p.assetA),
    assetData(p.assetB),
    p.orderHash,
    p.pRefNum,
    p.pRefDen,
    BigInt(p.lastClear),
    BigInt(p.cooldownUntil),
    p.lpSupply,
  ]);
}

export function orderDatumData(o: OrderState): Data {
  return mConStr0([
    o.owner,
    addressToData(o.ownerAddr),
    sideData(o.side),
    o.amountIn,
    o.minOut,
    BigInt(o.submittedAt),
    BigInt(o.deadline),
  ]);
}

type J = { constructor?: number | bigint; fields?: J[]; int?: number | bigint; bytes?: string };
const int = (j: J | undefined) => BigInt(j!.int!);
const bytes = (j: J | undefined) => j!.bytes!;
const asset = (j: J | undefined): Asset => ({ policy: bytes(j!.fields![0]), name: bytes(j!.fields![1]) });

export function decodePoolDatum(cbor: string): PoolState {
  const f = deserializeDatum<J>(cbor).fields!;
  return {
    assetA: asset(f[0]),
    assetB: asset(f[1]),
    orderHash: bytes(f[2]),
    pRefNum: int(f[3]),
    pRefDen: int(f[4]),
    lastClear: Number(int(f[5])),
    cooldownUntil: Number(int(f[6])),
    lpSupply: int(f[7]),
  };
}

/** Rebuild a bech32 address from its Plutus data (payment + optional stake). */
function addressFromData(j: J, networkId: number, toBech32: (pkh: string, stake?: string, script?: boolean) => string): string {
  const pay = j.fields![0]!;
  const stakeOpt = j.fields![1]!;
  const payHash = bytes(pay.fields![0]);
  const stake =
    Number(stakeOpt.constructor) === 0 ? bytes(stakeOpt.fields![0]!.fields![0]!.fields![0]) : undefined;
  void networkId;
  return toBech32(payHash, stake, Number(pay.constructor) === 1);
}

export function decodeOrderDatum(
  cbor: string,
  toBech32: (pkh: string, stake?: string, script?: boolean) => string,
): OrderState {
  const f = deserializeDatum<J>(cbor).fields!;
  return {
    owner: bytes(f[0]),
    ownerAddr: addressFromData(f[1]!, 0, toBech32),
    side: Number(f[2]!.constructor) === 0 ? "SellA" : "BuyA",
    amountIn: int(f[3]),
    minOut: int(f[4]),
    submittedAt: Number(int(f[5])),
    deadline: Number(int(f[6])),
  };
}

const qty = (u: UTxO, unit: string) =>
  BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");

/** UTxO value as Mesh `{ unit: amount }`, with `delta` applied. */
function valueWith(u: UTxO, delta: Record<string, bigint>): Record<string, bigint> {
  const v: Record<string, bigint> = {};
  for (const a of u.output.amount) v[a.unit] = (v[a.unit] ?? 0n) + BigInt(a.quantity);
  for (const [k, d] of Object.entries(delta)) v[k] = (v[k] ?? 0n) + d;
  for (const k of Object.keys(v)) if (v[k] === 0n) delete v[k];
  return v;
}

/** See `listOrders`. Exported for tests. */
export function isSafeOrder(u: UTxO, o: OrderState, dep: Pick<PoolDeployment, "assetA" | "assetB">, clearerFee: bigint): boolean {
  if (u.output.scriptRef) return false;
  if (o.amountIn <= 0n) return false;
  if (deserializeAddress(o.ownerAddr).scriptHash) return false;
  const inUnit = unitOf(o.side === "SellA" ? dep.assetA : dep.assetB);
  const allowed = new Set(["lovelace", unitOf(dep.assetA), unitOf(dep.assetB)]);
  if (u.output.amount.some((a) => !allowed.has(a.unit))) return false;
  const need: Record<string, bigint> = { lovelace: ORDER_MIN_ADA + clearerFee };
  need[inUnit] = (need[inUnit] ?? 0n) + o.amountIn;
  return Object.entries(need).every(([unit, n]) => qty(u, unit) >= n);
}

// ------------------------------------------------------------------ deployment

/** What identifies a pool: its seed UTxO (one-shot) and the Settings it reads. */
export type PoolDeployment = {
  seed: { txHash: string; outputIndex: number };
  settings: SettingsRef;
  assetA: Asset;
  assetB: Asset;
};

export type PoolScripts = {
  poolScript: string;
  poolHash: string;
  poolAddress: string;
  orderScript: string;
  orderHash: string;
  orderAddress: string;
  nftUnit: string;
  lpUnit: string;
};

export type HerdInput = {
  provider: HerdProvider;
  network: NetworkInput;
  wallet: TxWallet;
  /** network id 0 (testnets) or 1 (mainnet), for addresses */
  networkId: 0 | 1;
  /** Validity range of a Clear; default `CLEAR_TTL_MS`. Tests on a fast devnet shorten it. */
  clearTtlMs?: number;
};

export class HerdBreaker {
  readonly provider: HerdProvider;
  readonly wallet: TxWallet;
  readonly builder: TxBuilder;
  readonly networkId: 0 | 1;
  readonly clearTtlMs: number;
  private readonly code = getValidators();

  constructor(input: HerdInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.networkId = input.networkId;
    this.clearTtlMs = input.clearTtlMs ?? CLEAR_TTL_MS;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  /** Derive every script and address of a pool. Pure. */
  scripts(dep: Pick<PoolDeployment, "seed" | "settings">): PoolScripts {
    const poolScript = applyParamsToScript(this.code.pool, [
      dep.settings.policyId,
      dep.settings.tokenName,
      outRefData(dep.seed.txHash, dep.seed.outputIndex),
    ]);
    const poolHash = resolveScriptHash(poolScript, LANGUAGE_VERSION);
    const orderScript = applyParamsToScript(this.code.order, [poolHash]);
    const orderHash = resolveScriptHash(orderScript, LANGUAGE_VERSION);
    return {
      poolScript,
      poolHash,
      poolAddress: this.builder.scriptAddress({ code: poolScript, version: LANGUAGE_VERSION }),
      orderScript,
      orderHash,
      orderAddress: this.builder.scriptAddress({ code: orderScript, version: LANGUAGE_VERSION }),
      nftUnit: poolHash + POOL_NFT_NAME,
      lpUnit: poolHash + LP_TOKEN_NAME,
    };
  }

  /** Slot-aligned time at or after `t` (a validity bound the validator sees exactly). */
  alignUp(t: number): number {
    return this.builder.timeAt(this.builder.slotAt(t, "up"));
  }

  /** Rebuild an owner's bech32 address from the credentials in a datum. */
  private toBech32 = (hash: string, stake?: string, script?: boolean): string =>
    addressFromCreds(hash, stake, !!script, this.networkId);

  // ---------------------------------------------------------------- reads

  async readPool(dep: PoolDeployment): Promise<{ utxo: UTxO; state: PoolState; ra: bigint; rb: bigint }> {
    const s = this.scripts(dep);
    const utxos = await this.provider.fetchAddressUTxOs(s.poolAddress, s.nftUnit);
    const utxo = utxos.find((u) => qty(u, s.nftUnit) === 1n);
    if (!utxo) throw new Error(`Pool UTxO not found at ${s.poolAddress}`);
    const state = decodePoolDatum(utxo.output.plutusData!);
    return { utxo, state, ra: qty(utxo, unitOf(state.assetA)), rb: qty(utxo, unitOf(state.assetB)) };
  }

  /**
   * Orders at the pool's order address that a clearer can safely include.
   * Anyone can send anything to that address, so skip UTxOs that would break
   * a batch: a datum claiming more than the UTxO holds, extra tokens (bloat),
   * a reference script, or a script owner address.
   */
  async listOrders(
    dep: PoolDeployment,
    clearerFee = DEFAULT_PARAMS.clearerFeeLovelace,
  ): Promise<(OrderState & { utxo: UTxO })[]> {
    const s = this.scripts(dep);
    const utxos = await this.provider.fetchAddressUTxOs(s.orderAddress);
    const out: (OrderState & { utxo: UTxO })[] = [];
    for (const u of utxos) {
      if (!u.output.plutusData) continue;
      let o: OrderState;
      try {
        o = decodeOrderDatum(u.output.plutusData, this.toBech32);
      } catch {
        continue; // not an order
      }
      if (isSafeOrder(u, o, dep, clearerFee)) out.push({ ...o, utxo: u });
    }
    return out;
  }

  // ---------------------------------------------------------------- create

  /** Mint a test stablecoin under a one-signature native policy owned by the wallet. */
  async mintTestToken(name: string, amount: bigint): Promise<{ built: BuiltTx; asset: Asset }> {
    const { changeAddress } = await this.builder.readPayer(this.wallet);
    const script = ForgeScript.withOneSignature(changeAddress);
    const policy = resolveNativeScriptHash({
      type: "sig",
      keyHash: deserializeAddress(changeAddress).pubKeyHash,
    });
    const nameHex = stringToHex(name);
    const built = await this.builder.build(
      [mint.native({ script, assets: { [nameHex]: amount } })],
      { payer: this.wallet },
    );
    return { built, asset: { policy, name: nameHex } };
  }

  /**
   * Create the pool: one-shot NFT + first LP tokens (= reserve A) to the
   * creator; `p_ref` = the opening spot price.
   */
  async createPool(
    settings: SettingsRef,
    assetA: Asset,
    assetB: Asset,
    ra: bigint,
    rb: bigint,
  ): Promise<{ built: BuiltTx; deployment: PoolDeployment }> {
    const { utxos } = await this.builder.readPayer(this.wallet);
    const seed = utxos.find((u) => u.value.lovelace >= 5_000_000n) ?? utxos[0];
    if (!seed) throw new Error("No UTxOs in wallet");
    const deployment: PoolDeployment = {
      seed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
      settings,
      assetA,
      assetB,
    };
    const s = this.scripts(deployment);
    const state: PoolState = {
      assetA, assetB, orderHash: s.orderHash,
      pRefNum: rb, pRefDen: ra, lastClear: 0, cooldownUntil: 0, lpSupply: ra,
    };
    const value: Record<string, bigint> = { [unitOf(assetA)]: ra, [unitOf(assetB)]: rb, [s.nftUnit]: 1n };
    if (!("lovelace" in value)) value.lovelace = 3_000_000n;
    const built = await this.builder.build(
      [
        spend.pubKey({ utxo: seed }),
        mint.plutus({
          script: { code: s.poolScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([]) },
          assets: { [POOL_NFT_NAME]: 1n, [LP_TOKEN_NAME]: ra },
        }),
        output({ address: s.poolAddress, value, datum: { type: "inline", data: poolDatumData(state) } }),
      ],
      { payer: this.wallet },
    );
    return { built, deployment };
  }

  // ---------------------------------------------------------------- orders

  async placeOrder(
    dep: PoolDeployment,
    o: { side: Side; amountIn: bigint; minOut: bigint; deadline: number; submittedAt?: number },
    clearerFee = DEFAULT_PARAMS.clearerFeeLovelace,
  ): Promise<BuiltTx> {
    return this.placeOrders(dep, [o], clearerFee);
  }

  /** Several orders from this wallet in one transaction (one output each). */
  async placeOrders(
    dep: PoolDeployment,
    list: { side: Side; amountIn: bigint; minOut: bigint; deadline: number; submittedAt?: number }[],
    clearerFee = DEFAULT_PARAMS.clearerFeeLovelace,
  ): Promise<BuiltTx> {
    const s = this.scripts(dep);
    const { changeAddress } = await this.builder.readPayer(this.wallet);
    const owner = deserializeAddress(changeAddress).pubKeyHash;
    const parts = list.map((o, i) => {
      const order: OrderState = {
        ...o,
        submittedAt: o.submittedAt ?? Date.now() + i,
        owner,
        ownerAddr: changeAddress,
      };
      const inAsset = o.side === "SellA" ? dep.assetA : dep.assetB;
      const value: Record<string, bigint> = { lovelace: ORDER_MIN_ADA + clearerFee };
      value[unitOf(inAsset)] = (value[unitOf(inAsset)] ?? 0n) + o.amountIn;
      return output({ address: s.orderAddress, value, datum: { type: "inline", data: orderDatumData(order) } });
    });
    return this.builder.build(parts, { payer: this.wallet });
  }

  async cancelOrder(dep: PoolDeployment, order: OrderState & { utxo: UTxO }): Promise<BuiltTx> {
    const s = this.scripts(dep);
    return this.builder.build(
      [
        spend.plutus({
          utxo: order.utxo,
          script: { code: s.orderScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
        }),
        guard.pubKey({ keyHash: order.owner }),
      ],
      { payer: this.wallet },
    );
  }

  /** Anyone may refund an order after its deadline; the owner gets it all. */
  async expireOrder(dep: PoolDeployment, order: OrderState & { utxo: UTxO }, now: number): Promise<BuiltTx> {
    const s = this.scripts(dep);
    const from = this.alignUp(Math.max(now, order.deadline + 1000));
    return this.builder.build(
      [
        spend.plutus({
          utxo: order.utxo,
          script: { code: s.orderScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr2([]) },
        }),
        output({
          address: order.ownerAddr,
          value: valueWith(order.utxo, {}),
          datum: { type: "inline", data: outRefData(order.utxo.input.txHash, order.utxo.input.outputIndex) },
        }),
        validity({ from, until: from + CLEAR_TTL_MS }),
      ],
      { payer: this.wallet },
    );
  }

  // ---------------------------------------------------------------- clear

  /** Earliest time the next batch may clear. */
  nextClearAt(state: PoolState, params: Params): number {
    return Math.max(state.lastClear + params.windowMs, state.cooldownUntil);
  }

  /**
   * Build a Clear: pick the batch (oldest first, under the breaker), solve the
   * uniform price, pay every order (tagged with its out ref), update the pool.
   * The clearer keeps the per-order fees. Returns null when nothing can clear.
   */
  async buildClear(
    dep: PoolDeployment,
    settingsUtxo: UTxO,
    params: Params,
    now: number,
    orders?: (OrderState & { utxo: UTxO })[],
    /** Testing: clear at exactly `now`, ignoring the window and cooldown. */
    ignoreSchedule = false,
  ): Promise<{ built: BuiltTx; batch: Batch; lo: number; hi: number } | null> {
    const s = this.scripts(dep);
    const pool = await this.readPool(dep);
    const all = orders ?? (await this.listOrders(dep, params.clearerFeeLovelace));
    const lo = this.alignUp(ignoreSchedule ? now : Math.max(now, this.nextClearAt(pool.state, params)));
    const hi = this.alignUp(lo + this.clearTtlMs);
    const live = all.filter((o) => o.deadline >= hi + 1000);
    const batch = selectBatch(
      { ra: pool.ra, rb: pool.rb },
      { num: pool.state.pRefNum, den: pool.state.pRefDen },
      live,
      params,
      hi - 130_000, // selectBatch keeps deadline > now + 130 s
    );
    if (!batch) return null;

    const newState: PoolState = {
      ...pool.state,
      pRefNum: batch.pool.rb,
      pRefDen: batch.pool.ra,
      lastClear: hi,
      cooldownUntil: batch.capped ? hi + params.cooldownMs : 0,
    };
    const unitA = unitOf(dep.assetA);
    const unitB = unitOf(dep.assetB);
    const poolValue = valueWith(pool.utxo, {
      [unitA]: batch.pool.ra - pool.ra,
      [unitB]: batch.pool.rb - pool.rb,
    });

    const parts = [
      spend.plutus({
        utxo: pool.utxo,
        script: { code: s.poolScript, version: LANGUAGE_VERSION },
        redeemer: { data: mConStr0([batch.num, PRICE_DEN]) },
        label: "pool",
      }),
      referenceInput({ utxo: settingsUtxo }),
      output({
        address: s.poolAddress,
        value: poolValue,
        datum: { type: "inline", data: poolDatumData(newState) },
        label: "pool",
      }),
      validity({ from: lo, until: hi }),
    ];
    for (const o of batch.included) {
      const full = o as OrderState & { utxo: UTxO };
      const paid = payout(o, batch.num);
      const [inUnit, outUnit] = o.side === "SellA" ? [unitA, unitB] : [unitB, unitA];
      const delta: Record<string, bigint> = { [inUnit]: -o.amountIn };
      delta.lovelace = (delta.lovelace ?? 0n) - params.clearerFeeLovelace;
      delta[outUnit] = (delta[outUnit] ?? 0n) + paid;
      parts.push(
        spend.plutus({
          utxo: full.utxo,
          script: { code: s.orderScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([]) },
        }),
        output({
          address: full.ownerAddr,
          value: valueWith(full.utxo, delta),
          datum: { type: "inline", data: outRefData(full.utxo.input.txHash, full.utxo.input.outputIndex) },
        }),
      );
    }
    const built = await this.builder.build(parts, { payer: this.wallet });
    return { built, batch, lo, hi };
  }

  // ---------------------------------------------------------------- liquidity

  /** Add `da` of A and the matching B; mints LP pro rata. */
  async deposit(dep: PoolDeployment, da: bigint): Promise<BuiltTx> {
    const s = this.scripts(dep);
    const pool = await this.readPool(dep);
    const db = (da * pool.rb + pool.ra - 1n) / pool.ra; // ceil
    const lp = (da * pool.state.lpSupply) / pool.ra;
    const newState = { ...pool.state, lpSupply: pool.state.lpSupply + lp };
    return this.builder.build(
      [
        spend.plutus({
          utxo: pool.utxo,
          script: { code: s.poolScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
        }),
        mint.plutus({
          script: { code: s.poolScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
          assets: { [LP_TOKEN_NAME]: lp },
        }),
        output({
          address: s.poolAddress,
          value: valueWith(pool.utxo, { [unitOf(dep.assetA)]: da, [unitOf(dep.assetB)]: db }),
          datum: { type: "inline", data: poolDatumData(newState) },
        }),
      ],
      { payer: this.wallet },
    );
  }

  /** Burn `lp` LP tokens for the pro-rata share of both reserves. */
  async withdraw(dep: PoolDeployment, lp: bigint): Promise<BuiltTx> {
    const s = this.scripts(dep);
    const pool = await this.readPool(dep);
    const supply = pool.state.lpSupply;
    const da = (pool.ra * lp) / supply;
    const db = (pool.rb * lp) / supply;
    const newState = { ...pool.state, lpSupply: supply - lp };
    return this.builder.build(
      [
        spend.plutus({
          utxo: pool.utxo,
          script: { code: s.poolScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr2([]) },
        }),
        mint.plutus({
          script: { code: s.poolScript, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
          assets: { [LP_TOKEN_NAME]: -lp },
        }),
        output({
          address: s.poolAddress,
          value: valueWith(pool.utxo, { [unitOf(dep.assetA)]: -da, [unitOf(dep.assetB)]: -db }),
          datum: { type: "inline", data: poolDatumData(newState) },
        }),
      ],
      { payer: this.wallet },
    );
  }
}

// ------------------------------------------------------------------ address helpers

import { resolveNativeScriptHash, serializeAddressObj, pubKeyAddress, scriptAddress } from "@meshsdk/core";

export function addressFromCreds(hash: string, stake: string | undefined, isScript: boolean, networkId: number): string {
  const obj = isScript ? scriptAddress(hash, stake ?? "") : pubKeyAddress(hash, stake ?? "");
  return serializeAddressObj(obj, networkId);
}
