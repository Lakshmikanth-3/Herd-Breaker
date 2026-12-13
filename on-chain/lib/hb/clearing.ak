// Herd Breaker clearing math: pure integer functions the pool validator uses
// to *verify* a batch. The clearing price is found off-chain (binary search in
// off-chain/src/math.ts); on-chain we only check it.
//
// Price p = num / den is "B per A". Payouts are floored, so rounding dust
// stays in the pool (for LPs).

/// B a seller of `amount_a` A receives at price num/den.
pub fn pay_sell(amount_a: Int, num: Int, den: Int) -> Int {
  amount_a * num / den
}

/// A a buyer paying `amount_b` B receives at price num/den.
pub fn pay_buy(amount_b: Int, num: Int, den: Int) -> Int {
  amount_b * den / num
}

/// Constant-product check with the fee charged on the asset the pool
/// receives net. True when the new reserves keep k (net of fee) ≥ the old k.
pub fn cpmm_ok(ra: Int, rb: Int, ra_new: Int, rb_new: Int, fee_bps: Int) -> Bool {
  let da = ra_new - ra
  let db = rb_new - rb
  if ra_new <= 0 || rb_new <= 0 {
    False
  } else if da >= 0 && db >= 0 {
    True
  } else if da > 0 {
    // pool took A, paid B
    ( ra * 10_000 + da * ( 10_000 - fee_bps ) ) * rb_new >= ra * rb * 10_000
  } else if db > 0 {
    // pool took B, paid A
    ra_new * ( rb * 10_000 + db * ( 10_000 - fee_bps ) ) >= ra * rb * 10_000
  } else {
    False
  }
}

/// Optimality: the clearer must not under-price. Moving the price one tick in
/// favour of the net side must make the pool constraint fail (computed with
/// exact, unfloored payouts). `x` = total A sold, `y` = total B paid by buyers.
///
/// - Price one tick UP: if sellers would still be net (they get more B), the
///   pool must be unable to absorb it.
/// - Price one tick DOWN: if buyers would still be net (they get more A), the
///   pool must be unable to absorb it.
pub fn is_optimal(
  ra: Int,
  rb: Int,
  fee_bps: Int,
  x: Int,
  y: Int,
  num: Int,
  den: Int,
  tick_bps: Int,
) -> Bool {
  let k = ra * rb
  let up_ok = {
    let n = num * ( 10_000 + tick_bps )
    let d = den * 10_000
    let s = x * n - y * d
    if s > 0 {
      // (Ra + S(1-f)/N)(Rb - S/D) < k, scaled by N·D·10000
      ( ra * n * 10_000 + s * ( 10_000 - fee_bps ) ) * ( rb * d - s ) < k * n * d * 10_000
    } else {
      True
    }
  }
  let down_ok = {
    let n = num * ( 10_000 - tick_bps )
    let d = den * 10_000
    let s = y * d - x * n
    if s > 0 {
      // (Ra - S/N)(Rb + S(1-f)/D) < k, scaled by N·D·10000
      ( ra * n - s ) * ( rb * d * 10_000 + s * ( 10_000 - fee_bps ) ) < k * n * d * 10_000
    } else {
      True
    }
  }
  up_ok && down_ok
}

/// Breaker: |spot_new − p_ref| / p_ref, in bps, as a ratio check.
/// spot_new = rb_new / ra_new, p_ref = ref_num / ref_den.
/// Returns the move scaled: move_bps·(ref_num·ra_new) compared by caller.
pub fn move_within(
  ref_num: Int,
  ref_den: Int,
  ra_new: Int,
  rb_new: Int,
  limit_bps: Int,
) -> Bool {
  let diff = rb_new * ref_den - ref_num * ra_new
  let abs = if diff < 0 {
    -diff
  } else {
    diff
  }
  abs * 10_000 <= limit_bps * ref_num * ra_new
}

// ---------------------------------------------------------------- tests

const ra0 = 1_000_000_000_000

const rb0 = 400_000_000_000

test pay_floors() {
  pay_sell(10, 2, 3) == 6 && pay_buy(10, 3, 7) == 23
}

test cpmm_sell_into_pool_ok() {
  // sell 10_000 A at fair CPMM output with 30bps fee
  let da = 10_000_000_000
  let out = rb0 * da * 9_970 / ( ra0 * 10_000 + da * 9_970 )
  cpmm_ok(ra0, rb0, ra0 + da, rb0 - out, 30)
}

test cpmm_overpay_fails() {
  let da = 10_000_000_000
  let out = rb0 * da * 9_970 / ( ra0 * 10_000 + da * 9_970 )
  !cpmm_ok(ra0, rb0, ra0 + da, rb0 - out - 2, 30)
}

test cpmm_buy_ok_and_overpay_fails() {
  let db = 4_000_000_000
  let out = ra0 * db * 9_970 / ( rb0 * 10_000 + db * 9_970 )
  cpmm_ok(ra0, rb0, ra0 - out, rb0 + db, 30) && !cpmm_ok(
    ra0,
    rb0,
    ra0 - out - 2,
    rb0 + db,
    30,
  )
}

test cpmm_both_increase_ok() {
  cpmm_ok(10, 10, 11, 10, 30)
}

test cpmm_both_decrease_fails() {
  !cpmm_ok(10, 10, 9, 9, 30)
}

// Find the exact-optimal price for a single seller by bisection, as the
// off-chain solver does, then check is_optimal accepts it and rejects a
// price 50 bps lower (clearer skimming).
fn solve_sell(x: Int, den: Int) -> Int {
  do_solve(x, den, 0, rb0 * den / ra0 + 1, 80)
}

fn do_solve(x: Int, den: Int, lo: Int, hi: Int, iters: Int) -> Int {
  if iters == 0 || hi - lo <= 1 {
    lo
  } else {
    let mid = ( lo + hi ) / 2
    let pb = pay_sell(x, mid, den)
    if cpmm_ok(ra0, rb0, ra0 + x, rb0 - pb, 30) {
      do_solve(x, den, mid, hi, iters - 1)
    } else {
      do_solve(x, den, lo, mid, iters - 1)
    }
  }
}

const den1 = 1_000_000_000_000

test solved_price_is_optimal() {
  let x = 50_000_000_000
  let p = solve_sell(x, den1)
  is_optimal(ra0, rb0, 30, x, 0, p, den1, 1)
}

test skimmed_price_is_not_optimal() {
  let x = 50_000_000_000
  let p = solve_sell(x, den1)
  !is_optimal(ra0, rb0, 30, x, 0, p * 9_950 / 10_000, den1, 1)
}

test crossing_at_unfair_price_rejected() {
  // 100 A sellers vs 10 B buyers "matched" internally at 0.1 while the pool
  // is at 0.4: raising the price is absorbable by the pool, so rejected.
  !is_optimal(ra0, rb0, 30, 100_000_000, 10_000_000, 1, 10, 1)
}

test breaker_within_and_beyond() {
  // ref 0.4; new spot 0.388 (−3%) ok at 300 bps; 0.387 not
  move_within(4, 10, 1000, 388, 300) && !move_within(4, 10, 1000, 387, 300)
}
