import { serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  ADA, addressFromCreds, decodeOrderDatum, isSafeOrder, decodePoolDatum, hasBundledBlueprint, HerdBreaker,
  orderDatumData, poolDatumData, type PoolState,
} from "./herd.js";

// Offline: script derivation and datum encoding are pure (no provider calls).
const ZERO = "00".repeat(28);
const dep = {
  seed: { txHash: "00".repeat(32), outputIndex: 0 },
  settings: { policyId: "11".repeat(28), tokenName: "73657474696e6773", address: "" },
};

describe.skipIf(!hasBundledBlueprint())("Herd Breaker off-chain", () => {
  const hb = new HerdBreaker({
    provider: {} as never, network: "preprod", wallet: {} as never, networkId: 0,
  });

  it("derives pool and order scripts; the order script is bound to the pool", () => {
    const s = hb.scripts(dep);
    expect(s.poolHash).toMatch(/^[0-9a-f]{56}$/);
    expect(s.orderHash).not.toBe(s.poolHash);
    expect(s.poolAddress.startsWith("addr_test")).toBe(true);
    const other = hb.scripts({ ...dep, seed: { ...dep.seed, outputIndex: 1 } });
    expect(other.poolHash).not.toBe(s.poolHash);
    expect(other.orderHash).not.toBe(s.orderHash);
  });

  it("round-trips the pool datum", () => {
    const st: PoolState = {
      assetA: ADA, assetB: { policy: ZERO, name: "5553444d" }, orderHash: ZERO,
      pRefNum: 400n, pRefDen: 1000n, lastClear: 5, cooldownUntil: 7, lpSupply: 1000n,
    };
    expect(decodePoolDatum(serializeData(poolDatumData(st), "Mesh"))).toEqual(st);
  });

  it("round-trips the order datum, owner address included", () => {
    const addr = hb.scripts(dep).poolAddress; // any valid testnet address
    const o = {
      owner: ZERO, ownerAddr: addr, side: "BuyA" as const, amountIn: 5n, minOut: 1n,
      submittedAt: 3, deadline: 9,
    };
    const back = decodeOrderDatum(serializeData(orderDatumData(o), "Mesh"), (h, st, script) =>
      `${script ? "script" : "key"}:${h}:${st ?? ""}`);
    expect(back.side).toBe("BuyA");
    expect(back.amountIn).toBe(5n);
    expect(back.ownerAddr).toBe(`script:${hb.scripts(dep).poolHash}:`);
  });
});

// Real address round trip: payouts are checked on-chain with
// `o.address == od.owner_addr`, so decoding must give back the same address.
describe("owner address round trip", () => {
  const toBech32 = (h: string, st?: string, script?: boolean) => addressFromCreds(h, st, !!script, 0);
  const key = "ab".repeat(28);
  const stake = "cd".repeat(28);
  const cases = {
    base: addressFromCreds(key, stake, false, 0),
    enterprise: addressFromCreds(key, undefined, false, 0),
  };
  for (const [kind, addr] of Object.entries(cases)) {
    it(`${kind} address survives encode → decode`, () => {
      expect(addr.startsWith("addr_test1")).toBe(true);
      const o = { owner: key, ownerAddr: addr, side: "SellA" as const, amountIn: 1n, minOut: 1n, submittedAt: 0, deadline: 1 };
      const back = decodeOrderDatum(serializeData(orderDatumData(o), "Mesh"), toBech32);
      expect(back.ownerAddr).toBe(addr);
    });
  }
  it("base and enterprise addresses differ (stake part kept)", () => {
    expect(cases.base).not.toBe(cases.enterprise);
  });
});

describe("clearer skips orders that would break a batch", () => {
  const dep = { assetA: ADA, assetB: { policy: "44".repeat(28), name: "5553444d" } };
  const owner = addressFromCreds("ab".repeat(28), undefined, false, 0);
  const o = { owner: "ab".repeat(28), ownerAddr: owner, side: "SellA" as const, amountIn: 5_000_000n, minOut: 1n, submittedAt: 0, deadline: 1 };
  const utxo = (amount: { unit: string; quantity: string }[]) =>
    ({ input: { txHash: "00".repeat(32), outputIndex: 0 }, output: { address: "", amount } }) as never;
  it("accepts a well-funded order", () => {
    expect(isSafeOrder(utxo([{ unit: "lovelace", quantity: "7300000" }]), o, dep, 300_000n)).toBe(true);
  });
  it("rejects a datum claiming more than the UTxO holds", () => {
    expect(isSafeOrder(utxo([{ unit: "lovelace", quantity: "7299999" }]), o, dep, 300_000n)).toBe(false);
  });
  it("rejects extra tokens", () => {
    expect(isSafeOrder(utxo([{ unit: "lovelace", quantity: "9000000" }, { unit: "ee".repeat(28) + "00", quantity: "1" }]), o, dep, 300_000n)).toBe(false);
  });
  it("rejects a script owner", () => {
    const so = { ...o, ownerAddr: addressFromCreds("ab".repeat(28), undefined, true, 0) };
    expect(isSafeOrder(utxo([{ unit: "lovelace", quantity: "9000000" }]), so, dep, 300_000n)).toBe(false);
  });
});
