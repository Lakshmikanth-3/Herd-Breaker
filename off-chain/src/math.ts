// Herd Breaker clearing math, mirroring on-chain/lib/hb/clearing.ak exactly
// (bigint, floor division, same inequalities), plus the off-chain solver,
// batch selection, and the "sequential AMM vs Herd Breaker" simulator.
// Pure: no I/O, safe in a browser.

export const BPS = 10_000n;
/** Fixed price denominator: prices are num / 1e12 (B per A). */
export const PRICE_DEN = 1_000_000_000_000n;

export type Side = "SellA" | "BuyA";

export type Pool = { ra: bigint; rb: bigint };

export type Params = {
  pauseOrders: boolean;
  feeBps: bigint;
  windowMs: number;
  maxBatchMoveBps: bigint;
  capTriggerBps: bigint;
  cooldownMs: number;
  priceTickBps: bigint;
  clearerFeeLovelace: bigint;
  maxOrdersPerBatch: number;
};

export const DEFAULT_PARAMS: Params = {
  pauseOrders: false,
  feeBps: 30n,
  windowMs: 20_000,
  maxBatchMoveBps: 300n,
  capTriggerBps: 240n,
  cooldownMs: 120_000,
  priceTickBps: 1n,
  clearerFeeLovelace: 300_000n,
  maxOrdersPerBatch: 20,
};

export type OrderLike = {
  side: Side;
  amountIn: bigint;
  minOut: bigint;
  submittedAt: number;
  deadline: number;
};

// ------------------------------------------------------------ on-chain mirror

export const paySell = (a: bigint, num: bigint, den: bigint) => (a * num) / den;
export const payBuy = (b: bigint, num: bigint, den: bigint) => (b * den) / num;

export function payout(o: Pick<OrderLike, "side" | "amountIn">, num: bigint, den = PRICE_DEN) {
  return o.side === "SellA" ? paySell(o.amountIn, num, den) : payBuy(o.amountIn, num, den);
}

export function cpmmOk(ra: bigint, rb: bigint, ra2: bigint, rb2: bigint, feeBps: bigint): boolean {
  const da = ra2 - ra;
  const db = rb2 - rb;
  if (ra2 <= 0n || rb2 <= 0n) return false;
  if (da >= 0n && db >= 0n) return true;
  if (da > 0n) return (ra * BPS + da * (BPS - feeBps)) * rb2 >= ra * rb * BPS;
  if (db > 0n) return ra2 * (rb * BPS + db * (BPS - feeBps)) >= ra * rb * BPS;
  return false;
}

export function isOptimal(
  ra: bigint, rb: bigint, feeBps: bigint, x: bigint, y: bigint,
  num: bigint, den: bigint, tickBps: bigint,
): boolean {
  const k = ra * rb;
  let n = num * (BPS + tickBps);
  let d = den * BPS;
  let s = x * n - y * d;
  const upOk = s > 0n
    ? (ra * n * BPS + s * (BPS - feeBps)) * (rb * d - s) < k * n * d * BPS
    : true;
  n = num * (BPS - tickBps);
  s = y * d - x * n;
  const downOk = s > 0n
    ? (ra * n - s) * (rb * d * BPS + s * (BPS - feeBps)) < k * n * d * BPS
    : true;
  return upOk && downOk;
}

export function moveWithin(refNum: bigint, refDen: bigint, ra2: bigint, rb2: bigint, limitBps: bigint): boolean {
  const diff = rb2 * refDen - refNum * ra2;
  const abs = diff < 0n ? -diff : diff;
  return abs * BPS <= limitBps * refNum * ra2;
}

export function moveBps(refNum: bigint, refDen: bigint, ra2: bigint, rb2: bigint): number {
  // signed, for display: (spot2 - ref) / ref
  const spot2 = Number(rb2) / Number(ra2);
  const ref = Number(refNum) / Number(refDen);
  return ((spot2 - ref) / ref) * 10_000;
}

export type Totals = { x: bigint; y: bigint; pa: bigint; pb: bigint };

export function totals(orders: readonly OrderLike[], num: bigint, den = PRICE_DEN): Totals {
  const t = { x: 0n, y: 0n, pa: 0n, pb: 0n };
  for (const o of orders) {
    const p = payout(o, num, den);
    if (o.side === "SellA") { t.x += o.amountIn; t.pb += p; }
    else { t.y += o.amountIn; t.pa += p; }
  }
  return t;
}

export function applyBatch(pool: Pool, t: Totals): Pool {
  return { ra: pool.ra + t.x - t.pa, rb: pool.rb + t.y - t.pb };
}

// ------------------------------------------------------------ solver

/**
 * The uniform clearing price (num over PRICE_DEN) for a batch: the best price
 * for the net side that the pool can still pay. Binary search on num.
 * Net sellers want p high; net buyers want p low.
 */
export function solveClearingPrice(pool: Pool, orders: readonly OrderLike[], feeBps: bigint): bigint {
  const feasible = (num: bigint) => {
    const t = totals(orders, num);
    return cpmmOk(pool.ra, pool.rb, pool.ra + t.x - t.pa, pool.rb + t.y - t.pb, feeBps);
  };
  const netSell = (num: bigint) => {
    const t = totals(orders, num);
    return t.x * num >= t.y * PRICE_DEN;
  };
  let lo = 1n;
  let hi = (pool.rb * PRICE_DEN * 4n) / pool.ra + 1n;
  for (let i = 0; i < 128 && hi - lo > 1n; i++) {
    const mid = (lo + hi) / 2n;
    const ok = feasible(mid);
    const up = netSell(mid) ? ok : !ok;
    if (up) lo = mid; else hi = mid;
  }
  if (netSell(lo) && feasible(lo)) return lo;
  if (feasible(hi)) return hi;
  return lo;
}

export type Batch = {
  included: OrderLike[];
  num: bigint;
  pool: Pool;
  moveBps: number;
  capped: boolean;
};

/**
 * Pick the batch a clearer submits: oldest first, live orders only, up to
 * `maxOrdersPerBatch`, stopping before an order that would push the pool
 * price past the cap (an order too large to ever fit alone is skipped).
 * Orders whose `minOut` the uniform price can't meet are left for later.
 */
export function selectBatch<T extends OrderLike>(
  pool: Pool,
  ref: { num: bigint; den: bigint },
  orders: readonly T[],
  params: Params,
  now: number,
): (Omit<Batch, "included"> & { included: T[] }) | null {
  const live = [...orders]
    .filter((o) => o.deadline > now + 130_000)
    .sort((a, b) => a.submittedAt - b.submittedAt);
  let chosen: T[] = [];
  for (const o of live) {
    if (chosen.length >= params.maxOrdersPerBatch) break;
    const trial = [...chosen, o];
    const num = solveClearingPrice(pool, trial, params.feeBps);
    const after = applyBatch(pool, totals(trial, num));
    const fits = moveWithin(ref.num, ref.den, after.ra, after.rb, params.maxBatchMoveBps);
    const minOk = trial.every((t) => payout(t, num) >= t.minOut && payout(t, num) > 0n);
    if (fits && minOk) { chosen = trial; continue; }
    if (chosen.length === 0) continue; // can't fit even alone / min_out unmet now
    if (!fits) break; // oldest-first: newer orders wait for the next window
  }
  if (chosen.length === 0) return null;
  const num = solveClearingPrice(pool, chosen, params.feeBps);
  const after = applyBatch(pool, totals(chosen, num));
  return {
    included: chosen,
    num,
    pool: after,
    moveBps: moveBps(ref.num, ref.den, after.ra, after.rb),
    capped: !moveWithin(ref.num, ref.den, after.ra, after.rb, params.capTriggerBps),
  };
}

// ------------------------------------------------------------ simulators

/** Classic AMM: each order fills alone against the price the last one left. */
export function simulateSequential(pool: Pool, orders: readonly OrderLike[], feeBps: bigint) {
  let p = { ...pool };
  const fills = orders.map((o) => {
    let out: bigint;
    if (o.side === "SellA") {
      const inNet = o.amountIn * (BPS - feeBps);
      out = (p.rb * inNet) / (p.ra * BPS + inNet);
      p = { ra: p.ra + o.amountIn, rb: p.rb - out };
    } else {
      const inNet = o.amountIn * (BPS - feeBps);
      out = (p.ra * inNet) / (p.rb * BPS + inNet);
      p = { ra: p.ra - out, rb: p.rb + o.amountIn };
    }
    return { out, price: priceOf(o, out), spotAfter: Number(p.rb) / Number(p.ra) };
  });
  return { fills, pool: p };
}

function priceOf(o: OrderLike, out: bigint): number {
  return o.side === "SellA" ? Number(out) / Number(o.amountIn) : Number(o.amountIn) / Number(out);
}

/**
 * Arbitrage between windows (an explicit model assumption): the pool's spot
 * price closes `1 - 0.5^(dt/halfLife)` of its gap to the external price,
 * through a trade along the curve (k unchanged).
 */
export function arbitrage(pool: Pool, external: number, dtMs: number, halfLifeMs: number): Pool {
  if (halfLifeMs <= 0) return pool;
  const spot = Number(pool.rb) / Number(pool.ra);
  const keep = Math.pow(0.5, dtMs / halfLifeMs);
  const target = external + (spot - external) * keep;
  const k = Number(pool.ra) * Number(pool.rb);
  const ra = Math.sqrt(k / target);
  return { ra: BigInt(Math.round(ra)), rb: BigInt(Math.round(ra * target)) };
}

export type HerdWindow = {
  t: number;
  orders: number;
  price: number;
  spotAfter: number;
  moveBps: number;
  capped: boolean;
};

/** Herd Breaker: windows, uniform price, cap, cooldown, arbitrage between. */
export function simulateHerdBreaker(
  pool0: Pool,
  orders: readonly OrderLike[],
  params: Params,
  opts: { externalPrice: number; arbHalfLifeMs: number; maxWindows?: number },
) {
  let pool = { ...pool0 };
  let ref = { num: pool.rb, den: pool.ra };
  let waiting = orders.map((o, i) => ({ ...o, i }));
  const fills = new Array<{ out: bigint; price: number; window: number } | null>(orders.length).fill(null);
  const windows: HerdWindow[] = [];
  let t = 0;
  for (let w = 0; waiting.length > 0 && w < (opts.maxWindows ?? 200); w++) {
    const batch = selectBatch(pool, ref, waiting, params, -1e15);
    if (batch === null) break;
    const price = Number(batch.num) / Number(PRICE_DEN);
    for (const o of batch.included) fills[o.i] = { out: payout(o, batch.num), price, window: w };
    const ids = new Set(batch.included.map((o) => o.i));
    waiting = waiting.filter((o) => !ids.has(o.i));
    pool = batch.pool;
    windows.push({
      t, orders: batch.included.length, price,
      spotAfter: Number(pool.rb) / Number(pool.ra),
      moveBps: batch.moveBps, capped: batch.capped,
    });
    const wait = batch.capped ? Math.max(params.cooldownMs, params.windowMs) : params.windowMs;
    t += wait;
    pool = arbitrage(pool, opts.externalPrice, wait, opts.arbHalfLifeMs);
    ref = { num: pool.rb, den: pool.ra }; // a Clear resets p_ref to spot
  }
  return { fills, windows, pool };
}

export type CompareResult = {
  startPrice: number;
  sequential: { prices: number[]; worst: number; avg: number; minSpot: number; maxDropPct: number };
  herd: { prices: (number | null)[]; worst: number; avg: number; minSpot: number; maxDropPct: number; windows: HerdWindow[]; totalMs: number };
};

/** Same herd, both pools. Prices are B per A. Sell-side herd assumed for "worst". */
export function compare(
  pool: Pool,
  orders: readonly OrderLike[],
  params: Params = DEFAULT_PARAMS,
  arbHalfLifeMs = 30_000,
): CompareResult {
  const start = Number(pool.rb) / Number(pool.ra);
  const seq = simulateSequential(pool, orders, params.feeBps);
  const herd = simulateHerdBreaker(pool, orders, params, { externalPrice: start, arbHalfLifeMs });
  const sp = seq.fills.map((f) => f.price);
  const hp = herd.fills.map((f) => (f ? f.price : null));
  const filled = hp.filter((p): p is number => p !== null);
  const seqMinSpot = Math.min(start, ...seq.fills.map((f) => f.spotAfter));
  const herdMinSpot = Math.min(start, ...herd.windows.map((w) => w.spotAfter));
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  return {
    startPrice: start,
    sequential: {
      prices: sp, worst: Math.min(...sp), avg: avg(sp), minSpot: seqMinSpot,
      maxDropPct: ((start - seqMinSpot) / start) * 100,
    },
    herd: {
      prices: hp, worst: Math.min(...filled), avg: avg(filled), minSpot: herdMinSpot,
      maxDropPct: ((start - herdMinSpot) / start) * 100,
      windows: herd.windows, totalMs: herd.windows.at(-1)?.t ?? 0,
    },
  };
}
