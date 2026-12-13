// What an order would get, worked out the way a clearer would: with the orders
// already waiting, at one uniform price, under the breaker. Pure: no I/O.

import { type OrderLike, type Params, type Pool, payout, PRICE_DEN, selectBatch, type Side } from "./math.js";

export type Quote = {
  /** Pool price now, B per A. */
  spot: number;
  /** Would the next batch include this order, given the orders ahead of it? */
  fitsNextBatch: boolean;
  /** Uniform price and payout if the next batch holds the same orders; null when it would wait. */
  expectedPrice: number | null;
  expectedOut: bigint | null;
  /** Lowest payout one window can give while the breaker holds: a safe `minOut`. */
  worstCaseOut: bigint;
};

/**
 * Lowest payout if the pool moves by the whole breaker limit in one window.
 * Floats are fine here: it only picks a `minOut`, which the validator enforces.
 */
export function worstCaseOut(pool: Pool, side: Side, amountIn: bigint, params: Params): bigint {
  const spot = Number(pool.rb) / Number(pool.ra);
  const move = Number(params.maxBatchMoveBps) / 10_000;
  const keep = 1 - Number(params.feeBps) / 10_000;
  const perUnit = side === "SellA" ? spot * (1 - move) * keep : keep / (spot * (1 + move));
  return (amountIn * BigInt(Math.floor(perUnit * Number(PRICE_DEN)))) / PRICE_DEN;
}

export function quoteOrder(
  pool: Pool,
  ref: { num: bigint; den: bigint },
  waiting: readonly OrderLike[],
  order: { side: Side; amountIn: bigint },
  params: Params,
  now: number,
): Quote {
  // The newest order: everyone already waiting is ahead of it.
  const mine: OrderLike = { ...order, minOut: 1n, submittedAt: Number.MAX_SAFE_INTEGER, deadline: now + 3_600_000 };
  const batch = selectBatch(pool, ref, [...waiting, mine], params, now);
  const fits = batch !== null && batch.included.includes(mine);
  return {
    spot: Number(pool.rb) / Number(pool.ra),
    fitsNextBatch: fits,
    expectedPrice: fits ? Number(batch.num) / Number(PRICE_DEN) : null,
    expectedOut: fits ? payout(mine, batch.num) : null,
    worstCaseOut: worstCaseOut(pool, order.side, order.amountIn, params),
  };
}
