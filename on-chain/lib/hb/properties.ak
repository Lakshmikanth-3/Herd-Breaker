// Property-based tests for the clearing math. Each test runs on many random
// inputs (aiken-lang/fuzz) instead of a few hand-picked examples, and states a
// safety property the pool validator relies on.

use aiken/fuzz
use hb/clearing.{cpmm_ok, move_within, pay_buy, pay_sell}

// Realistic sizes: up to 1e15 base units (a billion ADA in lovelace).
fn amount() -> Fuzzer<Int> {
  fuzz.int_between(1, 1_000_000_000_000_000)
}

fn reserve() -> Fuzzer<Int> {
  fuzz.int_between(1_000_000, 1_000_000_000_000_000)
}

fn price_part() -> Fuzzer<Int> {
  fuzz.int_between(1, 10_000_000_000_000)
}

fn fee() -> Fuzzer<Int> {
  fuzz.int_between(0, 100)
}

/// A seller is never paid more than the exact price (payouts round down,
/// so dust stays in the pool), and never short by a whole unit.
test prop_pay_sell_rounds_down(
  (a, num, den) via fuzz.tuple3(amount(), price_part(), price_part()),
) {
  let p = pay_sell(a, num, den)
  p * den <= a * num && ( p + 1 ) * den > a * num
}

/// Same for buyers.
test prop_pay_buy_rounds_down(
  (b, num, den) via fuzz.tuple3(amount(), price_part(), price_part()),
) {
  let p = pay_buy(b, num, den)
  p * num <= b * den && ( p + 1 ) * num > b * den
}

/// Splitting an order into two never pays more than one order of the same
/// total: nobody gains by splitting into many small orders.
test prop_split_never_pays_more(
  (a1, a2, num, den) via fuzz.tuple4(
    amount(),
    amount(),
    price_part(),
    price_part(),
  ),
) {
  pay_sell(a1, num, den) + pay_sell(a2, num, den) <= pay_sell(a1 + a2, num, den)
}

/// A fair constant-product sale (fee on the input) is accepted, and paying out
/// even ONE more unit of B is rejected: the pool can never be over-drawn.
test prop_cpmm_sell_exact_bound(
  (ra, rb, da, f) via fuzz.tuple4(reserve(), reserve(), amount(), fee()),
) {
  let net = da * ( 10_000 - f )
  let out = rb * net / ( ra * 10_000 + net )
  let fair = cpmm_ok(ra, rb, ra + da, rb - out, f)
  let over = rb - out - 1 > 0 && cpmm_ok(ra, rb, ra + da, rb - out - 1, f)
  fair && !over
}

/// Same bound for buyers paying B into the pool.
test prop_cpmm_buy_exact_bound(
  (ra, rb, db, f) via fuzz.tuple4(reserve(), reserve(), amount(), fee()),
) {
  let net = db * ( 10_000 - f )
  let out = ra * net / ( rb * 10_000 + net )
  let fair = cpmm_ok(ra, rb, ra - out, rb + db, f)
  let over = ra - out - 1 > 0 && cpmm_ok(ra, rb, ra - out - 1, rb + db, f)
  fair && !over
}

/// The pool can never lose on both sides in one batch.
test prop_cpmm_both_down_rejected(
  (ra, rb, x, y) via fuzz.tuple4(reserve(), reserve(), amount(), amount()),
) {
  !cpmm_ok(ra, rb, ra - x, rb - y, 30)
}

/// Breaker: a batch that leaves the price exactly where it was is always
/// within any limit, including 0.
test prop_breaker_no_move_ok(
  (num, den, k, lim) via fuzz.tuple4(
    price_part(),
    price_part(),
    fuzz.int_between(1, 1_000_000),
    fuzz.int_between(0, 10_000),
  ),
) {
  move_within(num, den, den * k, num * k, lim)
}

/// Breaker: if a move fits a limit, it fits every larger limit (the check is
/// monotone, so raising the cap in Settings can only allow more).
test prop_breaker_monotone(
  (num, den, ra, rb, lim, extra) via fuzz.tuple6(
    price_part(),
    price_part(),
    reserve(),
    reserve(),
    fuzz.int_between(0, 10_000),
    fuzz.int_between(0, 10_000),
  ),
) {
  if move_within(num, den, ra, rb, lim) {
    move_within(num, den, ra, rb, lim + extra)
  } else {
    True
  }
}

/// Breaker: a move larger than the limit is always rejected. The new price is
/// pushed (lim + 1) bps below the reference, rounded away from the limit.
test prop_breaker_rejects_big_move(
  (num, den, k, lim) via fuzz.tuple4(
    price_part(),
    price_part(),
    fuzz.int_between(1, 1_000_000),
    fuzz.int_between(0, 9_000),
  ),
) {
  let ra_new = den * k * 10_000
  let rb_new = num * k * ( 10_000 - lim - 1 )
  !move_within(num, den, ra_new, rb_new, lim)
}
