import { serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  ADA, decodeOrderDatum, decodePoolDatum, hasBundledBlueprint, HerdBreaker,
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
