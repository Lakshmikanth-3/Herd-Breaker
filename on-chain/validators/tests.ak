// Validator tests: one pool (1,000,000 ADA / 400,000 USDM), a herd of sell
// orders, and attacks on the clear / order / LP paths.
use aiken/collection/list
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address.{Address}
use cardano/assets.{Assets, add, from_asset, from_lovelace, zero}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, Spend, Transaction, placeholder,
}
use hb/clearing.{cpmm_ok, move_within, pay_buy, pay_sell}
use hb/types.{
  Asset, BuyA, Cancel, Clear, Create, Deposit, Expire, Fill, Lp, OrderDatum,
  OrderRedeemer, PoolDatum, PoolRedeemer, SellA, Side, Withdraw, lp_token_name,
  pool_nft_name,
}
use helpers.{
  alice, alice_addr, bob, bob_addr, default_params, order_addr, order_hash, oref,
  pool_addr, pool_hash, settings_input, test_settings_policy,
  test_settings_token_name, usdm_policy,
}
use herd_order
use herd_pool
use protocol_settings.{HerdParams, within_limits}

const ra0 = 1_000_000_000_000

const rb0 = 400_000_000_000

const den = 1_000_000_000_000

const lo0 = 1_000_000

const fee = 300_000

/// Length of a batch's validity range in these tests.
const ttl = 60_000

const usdm = "USDM"

fn ada() -> Asset {
  Asset { policy: "", name: "" }
}

fn usd() -> Asset {
  Asset { policy: usdm_policy, name: usdm }
}

fn pool_datum() -> PoolDatum {
  PoolDatum {
    asset_a: ada(),
    asset_b: usd(),
    order_hash,
    p_ref_num: rb0,
    p_ref_den: ra0,
    last_clear: 0,
    cooldown_until: 0,
    lp_supply: ra0,
  }
}

fn pool_value(ra: Int, rb: Int) -> Assets {
  from_lovelace(ra)
    |> add(usdm_policy, usdm, rb)
    |> add(pool_hash, pool_nft_name, 1)
}

fn pool_input(d: PoolDatum) -> Input {
  Input {
    output_reference: oref(0, 0),
    output: Output {
      address: pool_addr(),
      value: pool_value(ra0, rb0),
      datum: InlineDatum(d),
      reference_script: None,
    },
  }
}

type Ord {
  side: Side,
  amount: Int,
  owner_addr: Address,
  deadline: Int,
}

fn sell(amount: Int) -> Ord {
  Ord { side: SellA, amount, owner_addr: alice_addr(), deadline: 10_000_000 }
}

fn buy(amount: Int) -> Ord {
  Ord { side: BuyA, amount, owner_addr: bob_addr(), deadline: 10_000_000 }
}

fn order_datum(o: Ord) -> OrderDatum {
  OrderDatum {
    owner: alice,
    owner_addr: o.owner_addr,
    side: o.side,
    amount_in: o.amount,
    min_out: 1,
    submitted_at: 0,
    deadline: o.deadline,
  }
}

fn order_value(o: Ord) -> Assets {
  when o.side is {
    SellA -> from_lovelace(o.amount + 2_000_000 + fee)
    BuyA -> from_lovelace(2_000_000 + fee) |> add(usdm_policy, usdm, o.amount)
  }
}

fn order_input(i: Int, o: Ord) -> Input {
  Input {
    output_reference: oref(1, i),
    output: Output {
      address: order_addr(),
      value: order_value(o),
      datum: InlineDatum(order_datum(o)),
      reference_script: None,
    },
  }
}

fn payout(o: Ord, num: Int) -> Int {
  when o.side is {
    SellA -> pay_sell(o.amount, num, den)
    BuyA -> pay_buy(o.amount, num, den)
  }
}

fn payout_output(i: Int, o: Ord, num: Int) -> Output {
  let ref: Data = oref(1, i)
  let p = payout(o, num)
  let v = when o.side is {
    SellA -> from_lovelace(2_000_000) |> add(usdm_policy, usdm, p)
    BuyA -> from_lovelace(2_000_000 + p)
  }
  Output {
    address: o.owner_addr,
    value: v,
    datum: InlineDatum(ref),
    reference_script: None,
  }
}

/// Totals (x, y, pa, pb) for the given orders at price num/den.
fn totals(orders: List<Ord>, num: Int) -> (Int, Int, Int, Int) {
  list.foldl(
    orders,
    (0, 0, 0, 0),
    fn(o, (x, y, pa, pb)) {
      when o.side is {
        SellA -> (x + o.amount, y, pa, pb + payout(o, num))
        BuyA -> (x, y + o.amount, pa + payout(o, num), pb)
      }
    },
  )
}

/// Largest price the pool can pay for this batch (the off-chain solver).
fn solve(orders: List<Ord>) -> Int {
  do_solve(orders, 1, rb0 * den / ra0 * 2, 90)
}

fn do_solve(orders: List<Ord>, lo: Int, hi: Int, iters: Int) -> Int {
  if iters == 0 || hi - lo <= 1 {
    // net sell keeps `lo` feasible; net buy keeps `hi` feasible
    let (x, y, pa, pb) = totals(orders, lo)
    if x * lo >= y * den && cpmm_ok(ra0, rb0, ra0 + x - pa, rb0 + y - pb, 30) {
      lo
    } else {
      hi
    }
  } else {
    let mid = ( lo + hi ) / 2
    let (x, y, pa, pb) = totals(orders, mid)
    let net_sell = x * mid >= y * den
    let ok = cpmm_ok(ra0, rb0, ra0 + x - pa, rb0 + y - pb, 30)
    // net sell: higher p is harder for the pool → search up while ok.
    // net buy: lower p is harder → search down while ok.
    if net_sell {
      if ok {
        do_solve(orders, mid, hi, iters - 1)
      } else {
        do_solve(orders, lo, mid, iters - 1)
      }
    } else if ok {
      do_solve(orders, lo, mid, iters - 1)
    } else {
      do_solve(orders, mid, hi, iters - 1)
    }
  }
}

fn new_pool_datum(
  d: PoolDatum,
  orders: List<Ord>,
  num: Int,
  lo: Int,
) -> PoolDatum {
  let (x, y, pa, pb) = totals(orders, num)
  let ra2 = ra0 + x - pa
  let rb2 = rb0 + y - pb
  let capped = !move_within(d.p_ref_num, d.p_ref_den, ra2, rb2, 240)
  PoolDatum {
    ..d,
    p_ref_num: rb2,
    p_ref_den: ra2,
    last_clear: lo + ttl,
    cooldown_until: if capped {
      lo + ttl + 120_000
    } else {
      0
    },
  }
}

fn validity(lo: Int, hi: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lo), is_inclusive: True },
    upper_bound: IntervalBound { bound_type: Finite(hi), is_inclusive: True },
  }
}

fn clear_tx(
  d: PoolDatum,
  orders: List<Ord>,
  num: Int,
  lo: Int,
  params: HerdParams,
) -> Transaction {
  let (x, y, pa, pb) = totals(orders, num)
  let pool_out = Output {
    address: pool_addr(),
    value: pool_value(ra0 + x - pa, rb0 + y - pb),
    datum: InlineDatum(new_pool_datum(d, orders, num, lo)),
    reference_script: None,
  }
  let indexed = list.indexed_map(orders, fn(i, o) { (i, o) })
  let redeemer: Data = Clear { p_num: num, p_den: den }
  Transaction {
    ..placeholder,
    inputs: [
      pool_input(d),
      ..list.map(indexed, fn((i, o)) { order_input(i, o) })
    ],
    reference_inputs: [settings_input(params)],
    outputs: [
      pool_out,
      ..list.map(indexed, fn((i, o)) { payout_output(i, o, num) })
    ],
    validity_range: validity(lo, lo + ttl),
    redeemers: [Pair(Spend(oref(0, 0)), redeemer)],
  }
}

fn run_pool(d: PoolDatum, r: PoolRedeemer, tx: Transaction) -> Bool {
  herd_pool.herd_pool.spend(
    test_settings_policy,
    test_settings_token_name,
    oref(2, 0),
    Some(d),
    r,
    oref(0, 0),
    tx,
  )
}

fn run_clear(
  d: PoolDatum,
  _orders: List<Ord>,
  num: Int,
  tx: Transaction,
) -> Bool {
  run_pool(d, Clear { p_num: num, p_den: den }, tx)
}

fn herd(n: Int) -> List<Ord> {
  list.repeat(sell(5_000_000_000), n)
}

// ------------------------------------------------------------- clear: success

test clear_three_sellers_same_price() {
  let orders = herd(3)
  let num = solve(orders)
  let d = pool_datum()
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, default_params()))
}

test clear_mixed_buys_and_sells() {
  let orders = [sell(5_000_000_000), buy(1_000_000_000), sell(2_000_000_000)]
  let num = solve(orders)
  let d = pool_datum()
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, default_params()))
}

test clear_net_buy_batch() {
  let orders = [buy(3_000_000_000), buy(2_000_000_000), sell(1_000_000_000)]
  let num = solve(orders)
  let d = pool_datum()
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, default_params()))
}

test clear_sets_cooldown_when_near_cap() {
  // 3 × 5,000 ADA moves spot ≈ 2.96% ≥ 2.4% trigger → cooldown recorded
  let orders = herd(3)
  let num = solve(orders)
  new_pool_datum(pool_datum(), orders, num, lo0).cooldown_until == lo0 + ttl + 120_000
}

// ------------------------------------------------------------- clear: attacks

test fail_underpaid_by_one() fail {
  let orders = herd(3)
  let num = solve(orders)
  let d = pool_datum()
  let tx = clear_tx(d, orders, num, lo0, default_params())
  expect [pool_out, first, ..rest] = tx.outputs
  let short = Output { ..first, value: add(first.value, usdm_policy, usdm, -1) }
  run_clear(
    d,
    orders,
    num,
    Transaction { ..tx, outputs: [pool_out, short, ..rest] },
  )
}

test fail_paid_to_wrong_address() fail {
  let orders = herd(3)
  let num = solve(orders)
  let d = pool_datum()
  let tx = clear_tx(d, orders, num, lo0, default_params())
  expect [pool_out, first, ..rest] = tx.outputs
  let stolen = Output { ..first, address: bob_addr() }
  run_clear(
    d,
    orders,
    num,
    Transaction { ..tx, outputs: [pool_out, stolen, ..rest] },
  )
}

test fail_missing_tag() fail {
  let orders = herd(3)
  let num = solve(orders)
  let d = pool_datum()
  let tx = clear_tx(d, orders, num, lo0, default_params())
  expect [pool_out, first, ..rest] = tx.outputs
  let untagged = Output { ..first, datum: NoDatum }
  run_clear(
    d,
    orders,
    num,
    Transaction { ..tx, outputs: [pool_out, untagged, ..rest] },
  )
}

test fail_clearer_skims_price() fail {
  // 0.5% below the optimal price, with pool and payouts consistent with it:
  // only the optimality check catches it.
  let orders = herd(3)
  let num = solve(orders) * 9_950 / 10_000
  let d = pool_datum()
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, default_params()))
}

test fail_price_too_generous_breaks_k() fail {
  let orders = herd(3)
  let num = solve(orders) * 10_050 / 10_000
  let d = pool_datum()
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, default_params()))
}

test fail_breaker_beyond_cap() fail {
  // 10 × 5,000 ADA moves spot ≈ 9% > 3% cap
  let orders = herd(10)
  let num = solve(orders)
  let d = pool_datum()
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, default_params()))
}

test fail_before_window() fail {
  let orders = herd(1)
  let num = solve(orders)
  let d = PoolDatum { ..pool_datum(), last_clear: lo0 - 10_000 }
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, default_params()))
}

test fail_during_cooldown() fail {
  let orders = herd(1)
  let num = solve(orders)
  let d = PoolDatum { ..pool_datum(), cooldown_until: lo0 + 1 }
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, default_params()))
}

test fail_long_validity_range() fail {
  let orders = herd(1)
  let num = solve(orders)
  let d = pool_datum()
  let tx = clear_tx(d, orders, num, lo0, default_params())
  run_clear(
    d,
    orders,
    num,
    Transaction { ..tx, validity_range: validity(lo0, lo0 + 200_000) },
  )
}

test fail_order_past_deadline() fail {
  let orders = [Ord { ..sell(5_000_000_000), deadline: lo0 + 1 }]
  let num = solve(orders)
  let d = pool_datum()
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, default_params()))
}

test fail_too_many_orders() fail {
  let orders = list.repeat(sell(100_000_000), 3)
  let num = solve(orders)
  let d = pool_datum()
  let params = HerdParams { ..default_params(), max_orders_per_batch: 2 }
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, params))
}

test fail_when_paused() fail {
  let orders = herd(1)
  let num = solve(orders)
  let d = pool_datum()
  let params = HerdParams { ..default_params(), pause_orders: True }
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, params))
}

test fail_cooldown_not_recorded() fail {
  let orders = herd(3)
  let num = solve(orders)
  let d = pool_datum()
  let tx = clear_tx(d, orders, num, lo0, default_params())
  expect [pool_out, ..rest] = tx.outputs
  let bad = Output {
    ..pool_out,
    datum: InlineDatum(
      PoolDatum { ..new_pool_datum(d, orders, num, lo0), cooldown_until: 0 },
    ),
  }
  run_clear(d, orders, num, Transaction { ..tx, outputs: [bad, ..rest] })
}

test fail_clearer_takes_reserves() fail {
  let orders = herd(3)
  let num = solve(orders)
  let d = pool_datum()
  let tx = clear_tx(d, orders, num, lo0, default_params())
  expect [pool_out, ..rest] = tx.outputs
  let bad = Output {
    ..pool_out,
    value: add(pool_out.value, "", "", -1_000_000),
  }
  run_clear(d, orders, num, Transaction { ..tx, outputs: [bad, ..rest] })
}

test fail_junk_token_in_pool_output() fail {
  let orders = herd(3)
  let num = solve(orders)
  let d = pool_datum()
  let tx = clear_tx(d, orders, num, lo0, default_params())
  expect [pool_out, ..rest] = tx.outputs
  let stuffed = Output {
    ..pool_out,
    value: add(pool_out.value, usdm_policy, "JUNK", 1),
  }
  run_clear(d, orders, num, Transaction { ..tx, outputs: [stuffed, ..rest] })
}

test fail_deposit_with_junk_token() fail {
  let tx = lp_tx(ra0 + 10_000_000_000, rb0 + 4_000_000_000, 10_000_000_000)
  expect [out] = tx.outputs
  let stuffed = Output { ..out, value: add(out.value, usdm_policy, "JUNK", 1) }
  run_pool(pool_datum(), Deposit, Transaction { ..tx, outputs: [stuffed] })
}

test fail_create_with_junk_token() fail {
  let tx = create_tx(ra0, pool_datum())
  expect [out] = tx.outputs
  let stuffed = Output { ..out, value: add(out.value, usdm_policy, "JUNK", 1) }
  run_mint(Create, Transaction { ..tx, outputs: [stuffed] })
}

test fail_unparseable_order_input() fail {
  // An input at the order script the pool can't account for fails the batch
  let orders = herd(1)
  let num = solve(orders)
  let d = pool_datum()
  let tx = clear_tx(d, orders, num, lo0, default_params())
  let junk = Input {
    output_reference: oref(1, 50),
    output: Output {
      address: order_addr(),
      value: from_lovelace(9_000_000_000),
      datum: InlineDatum(42),
      reference_script: None,
    },
  }
  run_clear(
    d,
    orders,
    num,
    Transaction { ..tx, inputs: list.concat(tx.inputs, [junk]) },
  )
}

test fail_spend_without_pool_nft() fail {
  let orders = herd(1)
  let num = solve(orders)
  let d = pool_datum()
  let tx = clear_tx(d, orders, num, lo0, default_params())
  expect [pool_in, ..rest] = tx.inputs
  let fake = Input {
    ..pool_in,
    output: Output {
      ..pool_in.output,
      value: pool_value(ra0, rb0) |> add(pool_hash, pool_nft_name, -1),
    },
  }
  run_clear(d, orders, num, Transaction { ..tx, inputs: [fake, ..rest] })
}

// ------------------------------------------------------------- orders

fn run_order(r: OrderRedeemer, i: Int, o: Ord, tx: Transaction) -> Bool {
  herd_order.herd_order.spend(
    pool_hash,
    Some(order_datum(o)),
    r,
    oref(1, i),
    tx,
  )
}

test fill_inside_clear() {
  let orders = herd(2)
  let num = solve(orders)
  let tx = clear_tx(pool_datum(), orders, num, lo0, default_params())
  run_order(Fill, 0, sell(5_000_000_000), tx)
}

test fail_fill_without_clear() fail {
  let orders = herd(1)
  let num = solve(orders)
  let tx = clear_tx(pool_datum(), orders, num, lo0, default_params())
  let r: Data = Deposit
  run_order(
    Fill,
    0,
    sell(5_000_000_000),
    Transaction { ..tx, redeemers: [Pair(Spend(oref(0, 0)), r)] },
  )
}

test fail_fill_pool_names_other_order_script() fail {
  // A pool whose datum points at another order script can't pull our orders
  let orders = herd(1)
  let num = solve(orders)
  let d = PoolDatum { ..pool_datum(), order_hash: usdm_policy }
  let tx = clear_tx(d, orders, num, lo0, default_params())
  run_order(Fill, 0, sell(5_000_000_000), tx)
}

test cancel_by_owner() {
  let o = sell(1_000_000)
  let tx = Transaction {
    ..placeholder,
    inputs: [order_input(0, o)],
    extra_signatories: [alice],
  }
  run_order(Cancel, 0, o, tx)
}

test fail_cancel_by_other() fail {
  let o = sell(1_000_000)
  let tx = Transaction {
    ..placeholder,
    inputs: [order_input(0, o)],
    extra_signatories: [bob],
  }
  run_order(Cancel, 0, o, tx)
}

fn expire_tx(o: Ord, lo: Int) -> Transaction {
  let tag: Data = oref(1, 0)
  Transaction {
    ..placeholder,
    inputs: [order_input(0, o)],
    outputs: [
      Output {
        address: o.owner_addr,
        value: order_value(o),
        datum: InlineDatum(tag),
        reference_script: None,
      },
    ],
    validity_range: validity(lo, lo + ttl),
  }
}

test expire_after_deadline() {
  let o = sell(1_000_000)
  run_order(Expire, 0, o, expire_tx(o, o.deadline + 1))
}

test fail_expire_before_deadline() fail {
  let o = sell(1_000_000)
  run_order(Expire, 0, o, expire_tx(o, o.deadline - 1))
}

test fail_expire_refund_short() fail {
  let o = sell(1_000_000)
  let tx = expire_tx(o, o.deadline + 1)
  expect [out] = tx.outputs
  run_order(
    Expire,
    0,
    o,
    Transaction { ..tx, outputs: [Output { ..out, value: from_lovelace(1) }] },
  )
}

// ------------------------------------------------------------- create / LP

fn create_tx(lp: Int, d: PoolDatum) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: oref(2, 0),
        output: Output {
          address: alice_addr(),
          value: zero,
          datum: NoDatum,
          reference_script: None,
        },
      },
    ],
    outputs: [
      Output {
        address: pool_addr(),
        value: pool_value(ra0, rb0),
        datum: InlineDatum(d),
        reference_script: None,
      },
    ],
    mint: from_asset(pool_hash, pool_nft_name, 1)
      |> add(pool_hash, lp_token_name, lp),
  }
}

fn run_mint(r, tx: Transaction) -> Bool {
  herd_pool.herd_pool.mint(
    test_settings_policy,
    test_settings_token_name,
    oref(2, 0),
    r,
    pool_hash,
    tx,
  )
}

test create_pool() {
  run_mint(Create, create_tx(ra0, pool_datum()))
}

test fail_create_without_seed() fail {
  let tx = create_tx(ra0, pool_datum())
  run_mint(Create, Transaction { ..tx, inputs: [] })
}

test fail_create_extra_lp() fail {
  run_mint(
    Create,
    create_tx(ra0 + 1, PoolDatum { ..pool_datum(), lp_supply: ra0 + 1 }),
  )
}

test fail_create_wrong_ref_price() fail {
  run_mint(Create, create_tx(ra0, PoolDatum { ..pool_datum(), p_ref_num: 1 }))
}

fn lp_tx(ra2: Int, rb2: Int, minted: Int) -> Transaction {
  let d = pool_datum()
  Transaction {
    ..placeholder,
    inputs: [pool_input(d)],
    outputs: [
      Output {
        address: pool_addr(),
        value: pool_value(ra2, rb2),
        datum: InlineDatum(PoolDatum { ..d, lp_supply: d.lp_supply + minted }),
        reference_script: None,
      },
    ],
    mint: from_asset(pool_hash, lp_token_name, minted),
  }
}

test deposit_proportional() {
  // +1% of both reserves → +1% LP
  let tx = lp_tx(ra0 + 10_000_000_000, rb0 + 4_000_000_000, 10_000_000_000)
  run_pool(pool_datum(), Deposit, tx) && run_mint(Lp, tx)
}

test fail_deposit_overmint() fail {
  let tx = lp_tx(ra0 + 10_000_000_000, rb0 + 4_000_000_000, 10_000_000_001)
  run_pool(pool_datum(), Deposit, tx)
}

test fail_deposit_one_sided() fail {
  // only A: would shift the price; LP mint bounded by B side = 0
  let tx = lp_tx(ra0 + 10_000_000_000, rb0, 10_000_000_000)
  run_pool(pool_datum(), Deposit, tx)
}

test withdraw_proportional() {
  let tx = lp_tx(ra0 - 10_000_000_000, rb0 - 4_000_000_000, -10_000_000_000)
  run_pool(pool_datum(), Withdraw, tx)
}

test fail_withdraw_too_much() fail {
  let tx = lp_tx(ra0 - 10_000_000_000, rb0 - 4_000_000_001, -10_000_000_000)
  run_pool(pool_datum(), Withdraw, tx)
}

test fail_lp_mint_without_pool() fail {
  let tx = lp_tx(ra0, rb0, 5)
  run_mint(Lp, Transaction { ..tx, inputs: [] })
}

// ------------------------------------------------------------- budget

test bench_clear_20_orders() {
  let orders = list.repeat(sell(500_000_000), 20)
  let num = solve(orders)
  let d = pool_datum()
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, default_params()))
}

test bench_fill_one_of_20() {
  let orders = list.repeat(sell(500_000_000), 20)
  let num = solve(orders)
  let tx = clear_tx(pool_datum(), orders, num, lo0, default_params())
  run_order(Fill, 19, sell(500_000_000), tx)
}

test bench_baseline_20() {
  let orders = list.repeat(sell(500_000_000), 20)
  let num = solve(orders)
  let tx = clear_tx(pool_datum(), orders, num, lo0, default_params())
  list.length(tx.outputs) == 21
}

// ------------------------------------- findings from our own review (fixed)

/// The pool a first batch leaves behind, as the validator makes it record it,
/// with reserves back at the start so `orders` fits again.
fn after_batch(orders: List<Ord>, num: Int) -> PoolDatum {
  let first = new_pool_datum(pool_datum(), orders, num, lo0)
  PoolDatum {
    ..pool_datum(),
    last_clear: first.last_clear,
    cooldown_until: first.cooldown_until,
  }
}

// Batch 1 is valid over [lo0, lo0 + ttl]. A batch 2 that could land at the
// same moment must start by lo0 + ttl. While the pool recorded `lo`, a chain
// of such batches passed the window, each just under the cooldown trigger.
test fail_chained_batches_at_the_same_moment() fail {
  let orders = herd(1)
  let num = solve(orders)
  let d = after_batch(orders, num)
  let lo = lo0 + ttl
  run_clear(d, orders, num, clear_tx(d, orders, num, lo, default_params()))
}

test fail_capped_batch_then_backdated_batch() fail {
  let orders = herd(3)
  let num = solve(orders)
  let d = after_batch(orders, num)
  // the old rule's cooldown end
  let lo = lo0 + 120_000
  run_clear(d, orders, num, clear_tx(d, orders, num, lo, default_params()))
}

test clear_after_window_from_upper_bound() {
  let orders = herd(1)
  let num = solve(orders)
  let d = after_batch(orders, num)
  let lo = lo0 + ttl + 20_000
  run_clear(d, orders, num, clear_tx(d, orders, num, lo, default_params()))
}

test fail_lower_bound_recorded_as_last_clear() fail {
  let orders = herd(1)
  let num = solve(orders)
  let d = pool_datum()
  let tx = clear_tx(d, orders, num, lo0, default_params())
  expect [pool_out, ..rest] = tx.outputs
  let bad = Output {
    ..pool_out,
    datum: InlineDatum(
      PoolDatum { ..new_pool_datum(d, orders, num, lo0), last_clear: lo0 },
    ),
  }
  run_clear(d, orders, num, Transaction { ..tx, outputs: [bad, ..rest] })
}

// A stolen Settings key sets the clearer fee to 100,000 ADA: the buyer would
// get 1 lovelace instead of the ADA they bought.
test fail_admin_clearer_fee_takes_payout() fail {
  let orders = [buy(3_000_000_000)]
  let num = solve(orders)
  let d = pool_datum()
  let params = HerdParams {
    ..default_params(),
    clearer_fee_lovelace: 100_000_000_000,
  }
  let tx = clear_tx(d, orders, num, lo0, params)
  expect [pool_out, first] = tx.outputs
  let robbed = Output { ..first, value: from_lovelace(1) }
  run_clear(d, orders, num, Transaction { ..tx, outputs: [pool_out, robbed] })
}

test limits_accept_the_live_values() {
  within_limits(default_params())
}

test limits_reject_values_that_take_funds_or_disable_the_breaker() {
  let p = default_params()
  list.all(
    [
      HerdParams { ..p, fee_bps: -1 },
      HerdParams { ..p, fee_bps: 301 },
      HerdParams { ..p, window_ms: -1 },
      HerdParams { ..p, window_ms: 120_001 },
      HerdParams { ..p, cooldown_ms: 86_400_001 },
      HerdParams { ..p, cap_trigger_bps: 0 },
      HerdParams { ..p, cap_trigger_bps: 301 },
      HerdParams { ..p, max_batch_move_bps: 1_001 },
      HerdParams { ..p, price_tick_bps: 0 },
      HerdParams { ..p, price_tick_bps: 51 },
      HerdParams { ..p, clearer_fee_lovelace: -1 },
      HerdParams { ..p, clearer_fee_lovelace: 500_001 },
      HerdParams { ..p, max_orders_per_batch: 0 },
    ],
    fn(bad) { !within_limits(bad) },
  )
}

test fail_negative_fee() fail {
  let orders = herd(1)
  let num = solve(orders)
  let d = pool_datum()
  let params = HerdParams { ..default_params(), fee_bps: -1 }
  run_clear(d, orders, num, clear_tx(d, orders, num, lo0, params))
}
