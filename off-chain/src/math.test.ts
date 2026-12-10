import { describe, expect, it } from "vitest";

import {
  applyBatch, compare, cpmmOk, DEFAULT_PARAMS, isOptimal, moveWithin, type OrderLike,
  payout, PRICE_DEN, selectBatch, simulateSequential, solveClearingPrice, totals,
} from "./math.js";

const ADA = 1_000_000n;
const pool = { ra: 1_000_000n * ADA, rb: 400_000n * ADA };
const sell = (ada: number, at = 0): OrderLike => ({
  side: "SellA", amountIn: BigInt(ada) * ADA, minOut: 1n, submittedAt: at, deadline: 1e15,
});
const buy = (usd: number, at = 0): OrderLike => ({
  side: "BuyA", amountIn: BigInt(usd) * ADA, minOut: 1n, submittedAt: at, deadline: 1e15,
});

// Deterministic PRNG for property tests
function rng(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

function verifies(p: typeof pool, orders: OrderLike[], num: bigint) {
  const t = totals(orders, num);
  const after = applyBatch(p, t);
  return cpmmOk(p.ra, p.rb, after.ra, after.rb, 30n)
    && isOptimal(p.ra, p.rb, 30n, t.x, t.y, num, PRICE_DEN, 1n);
}

describe("solver ↔ verifier parity", () => {
  it("herd of sellers clears at one verified price", () => {
    const orders = Array.from({ length: 3 }, () => sell(5_000));
    const num = solveClearingPrice(pool, orders, 30n);
    expect(verifies(pool, orders, num)).toBe(true);
    // everyone gets the same price
    const outs = orders.map((o) => payout(o, num));
    expect(new Set(outs.map(String)).size).toBe(1);
  });

  it("skimmed price fails the optimality check", () => {
    const orders = [sell(5_000), sell(5_000)];
    const num = solveClearingPrice(pool, orders, 30n);
    const t = totals(orders, (num * 9_950n) / 10_000n);
    expect(isOptimal(pool.ra, pool.rb, 30n, t.x, t.y, (num * 9_950n) / 10_000n, PRICE_DEN, 1n)).toBe(false);
  });

  it("property: random batches always verify (I1, I2, I3, I6)", () => {
    const r = rng(42);
    for (let i = 0; i < 200; i++) {
      const p = { ra: BigInt(Math.floor(1e11 + r() * 1e13)), rb: BigInt(Math.floor(1e11 + r() * 1e13)) };
      const n = 1 + Math.floor(r() * 12);
      const orders: OrderLike[] = Array.from({ length: n }, () => {
        const amt = BigInt(Math.floor(1e6 + r() * Number(p.ra) * 0.01));
        return r() < 0.6
          ? { side: "SellA", amountIn: amt, minOut: 1n, submittedAt: 0, deadline: 1e15 }
          : { side: "BuyA", amountIn: amt, minOut: 1n, submittedAt: 0, deadline: 1e15 };
      });
      const num = solveClearingPrice(p, orders, 30n);
      expect(verifies(p, orders, num), `case ${i}`).toBe(true);
      const after = applyBatch(p, totals(orders, num));
      expect(after.ra * after.rb >= p.ra * p.rb).toBe(true); // I2
    }
  });
});

describe("batch selection", () => {
  it("caps a big herd at the breaker and fills oldest first (I4)", () => {
    const orders = Array.from({ length: 10 }, (_, i) => sell(5_000, i));
    const b = selectBatch(pool, { num: pool.rb, den: pool.ra }, orders, DEFAULT_PARAMS, 0)!;
    expect(b.included.length).toBe(3);
    expect(b.included.map((o) => o.submittedAt)).toEqual([0, 1, 2]);
    expect(moveWithin(pool.rb, pool.ra, b.pool.ra, b.pool.rb, 300n)).toBe(true);
    expect(b.capped).toBe(true); // ≥ 2.4% → cooldown
  });

  it("respects max orders per batch", () => {
    const orders = Array.from({ length: 30 }, (_, i) => sell(10, i));
    const b = selectBatch(pool, { num: pool.rb, den: pool.ra }, orders, DEFAULT_PARAMS, 0)!;
    expect(b.included.length).toBe(20);
  });

  it("leaves an order whose min_out can't be met", () => {
    const greedy = { ...sell(1_000, 0), minOut: 1_000n * ADA };
    const b = selectBatch(pool, { num: pool.rb, den: pool.ra }, [greedy, sell(1_000, 1)], DEFAULT_PARAMS, 0)!;
    expect(b.included.length).toBe(1);
    expect(b.included[0].submittedAt).toBe(1);
  });
});

describe("sequential vs Herd Breaker", () => {
  it("sequential: the last seller gets the worst price", () => {
    const { fills } = simulateSequential(pool, Array.from({ length: 10 }, () => sell(5_000)), 30n);
    expect(fills[9].price).toBeLessThan(fills[0].price);
  });

  it("with arbitrage, Herd Breaker's worst fill beats sequential's and the drop is capped", () => {
    const orders = Array.from({ length: 10 }, (_, i) => sell(5_000, i));
    const r = compare(pool, orders, DEFAULT_PARAMS, 30_000);
    expect(r.herd.worst).toBeGreaterThan(r.sequential.worst);
    // the cap is per window, measured from that window's reference price
    for (const w of r.herd.windows) expect(Math.abs(w.moveBps)).toBeLessThanOrEqual(300.01);
    // the total drop can exceed 3% when arbitrage hasn't fully closed the gap,
    // but stays far below the sequential crash
    expect(r.herd.maxDropPct).toBeLessThan(r.sequential.maxDropPct / 2);
    expect(r.sequential.maxDropPct).toBeGreaterThan(8);
  });

  it("without arbitrage, batching only redistributes (honest limit)", () => {
    const orders = Array.from({ length: 10 }, (_, i) => sell(5_000, i));
    const r = compare(pool, orders, DEFAULT_PARAMS, 0);
    // average fill is about the same as sequential (within 1%)
    expect(Math.abs(r.herd.avg - r.sequential.avg) / r.sequential.avg).toBeLessThan(0.01);
  });
});
