use aiken/collection/dict
use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{Address, Script}
use cardano/assets.{AssetName, Assets, PolicyId, flatten, quantity_of}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
}
use hb/clearing.{cpmm_ok, is_optimal, move_within, pay_buy, pay_sell}
use hb/types.{
  Asset, BuyA, Clear, Create, Deposit, Lp, OrderDatum, PoolDatum, PoolMint,
  PoolRedeemer, SellA, Withdraw, lp_token_name, max_validity_ms, pool_nft_name,
}
use protocol_settings

// Herd Breaker pool. One script is both
//   - the minting policy of the pool NFT and LP token (one-shot on `seed`), and
//   - the spending validator holding the reserves.
// The pool id is this script's hash.

pub fn qty(v: Assets, a: Asset) -> Int {
  quantity_of(v, a.policy, a.name)
}

/// `v` holds at least every quantity in `expected` (non-positive entries pass).
pub fn geq(v: Assets, expected: Assets) -> Bool {
  list.all(flatten(expected), fn((p, n, q)) { quantity_of(v, p, n) >= q })
}

/// The pool output's value must be exactly the input's, with only the A and B
/// quantities changed: no junk tokens (which could grow the UTxO until no
/// transaction fits), no ADA taken when ADA isn't a reserve.
pub fn only_reserves_changed(
  in_v: Assets,
  out_v: Assets,
  a: Asset,
  b: Asset,
) -> Bool {
  out_v == (
    in_v
      |> assets.add(a.policy, a.name, qty(out_v, a) - qty(in_v, a))
      |> assets.add(b.policy, b.name, qty(out_v, b) - qty(in_v, b))
  )
}

/// The value a new pool must hold exactly: reserves, the NFT, and ADA for
/// min-UTxO when neither reserve is ADA.
fn exact_new_pool(
  out_v: Assets,
  a: Asset,
  b: Asset,
  policy_id: PolicyId,
) -> Bool {
  let base = if a.policy == assets.ada_policy_id || b.policy == assets.ada_policy_id {
    assets.zero
  } else {
    assets.from_lovelace(assets.lovelace_of(out_v))
  }
  out_v == (
    base
      |> assets.add(a.policy, a.name, qty(out_v, a))
      |> assets.add(b.policy, b.name, qty(out_v, b))
      |> assets.add(policy_id, pool_nft_name, 1)
  )
}

fn bounds(tx: Transaction) -> (Int, Int) {
  expect Finite(lo) = tx.validity_range.lower_bound.bound_type
  expect Finite(hi) = tx.validity_range.upper_bound.bound_type
  (lo, hi)
}

/// Running totals over a batch: A sold, B paid in, A paid out, B paid out.
type Totals {
  x: Int,
  y: Int,
  pa: Int,
  pb: Int,
}

/// Check one order's payout and add it to the totals.
fn settle_order(
  t: Totals,
  ref: OutputReference,
  od: OrderDatum,
  value: Assets,
  d: PoolDatum,
  num: Int,
  den: Int,
  fee: Int,
  hi: Int,
  outputs: List<Output>,
) -> Totals {
  let (in_asset, out_asset, payout, t2) = when od.side is {
    SellA -> {
      let p = pay_sell(od.amount_in, num, den)
      (
        d.asset_a,
        d.asset_b,
        p,
        Totals { ..t, x: t.x + od.amount_in, pb: t.pb + p },
      )
    }
    BuyA -> {
      let p = pay_buy(od.amount_in, num, den)
      (
        d.asset_b,
        d.asset_a,
        p,
        Totals { ..t, y: t.y + od.amount_in, pa: t.pa + p },
      )
    }
  }
  let expected = value
    |> assets.add(in_asset.policy, in_asset.name, -od.amount_in)
    |> assets.add(#"", #"", -fee)
    |> assets.add(out_asset.policy, out_asset.name, payout)
  let tag: Data = ref
  let paid = list.any(
    outputs,
    fn(o) {
      o.address == od.owner_addr && o.datum == InlineDatum(tag) && geq(
        o.value,
        expected,
      )
    },
  )
  expect od.amount_in > 0
  expect hi <= od.deadline
  expect payout > 0 && payout >= od.min_out
  expect paid
  t2
}

validator herd_pool(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  seed: OutputReference,
) {
  mint(redeemer: PoolMint, policy_id: PolicyId, tx: Transaction) {
    let minted = dict.to_pairs(assets.tokens(tx.mint, policy_id))
    when redeemer is {
      Create -> {
        expect Some(_) = find_input(tx.inputs, seed)
        // "HB_LP" sorts before "HB_POOL"
        expect [Pair(lp_name, lp), Pair(nft_name, 1)] = minted
        expect lp_name == lp_token_name && nft_name == pool_nft_name
        expect [out] = list.filter(
          tx.outputs,
          fn(o) { o.address.payment_credential == Script(policy_id) },
        )
        expect InlineDatum(raw) = out.datum
        expect d: PoolDatum = raw
        let ra = qty(out.value, d.asset_a)
        let rb = qty(out.value, d.asset_b)
        and {
          exact_new_pool(out.value, d.asset_a, d.asset_b, policy_id),
          d.asset_a != d.asset_b,
          ra > 0,
          rb > 0,
          lp == ra,
          d.lp_supply == lp,
          d.p_ref_num == rb,
          d.p_ref_den == ra,
          d.cooldown_until == 0,
        }
      }
      Lp -> {
        // Only LP tokens; the pool spend (Deposit/Withdraw) checks amounts.
        expect [Pair(name, _)] = minted
        name == lp_token_name && list.any(
          tx.inputs,
          fn(i) {
            i.output.address.payment_credential == Script(policy_id) && quantity_of(
              i.output.value,
              policy_id,
              pool_nft_name,
            ) == 1
          },
        )
      }
    }
  }

  spend(
    datum: Option<PoolDatum>,
    redeemer: PoolRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    expect Some(own_in) = find_input(tx.inputs, own_ref)
    let own_addr: Address = own_in.output.address
    expect Script(own_hash) = own_addr.payment_credential
    // Only the UTxO holding the pool NFT is the pool.
    expect quantity_of(own_in.output.value, own_hash, pool_nft_name) == 1
    expect [out] = list.filter(tx.outputs, fn(o) { o.address == own_addr })
    expect quantity_of(out.value, own_hash, pool_nft_name) == 1
    expect InlineDatum(raw) = out.datum
    expect nd: PoolDatum = raw
    expect
      only_reserves_changed(
        own_in.output.value,
        out.value,
        d.asset_a,
        d.asset_b,
      )
    let ra = qty(own_in.output.value, d.asset_a)
    let rb = qty(own_in.output.value, d.asset_b)
    let ra2 = qty(out.value, d.asset_a)
    let rb2 = qty(out.value, d.asset_b)
    let lp_minted = quantity_of(tx.mint, own_hash, lp_token_name)
    when redeemer is {
      Clear { p_num, p_den } -> {
        let params = protocol_settings.read(
          tx,
          settings_policy,
          settings_token_name,
        )
        let (lo, hi) = bounds(tx)
        // Every input at the order script must be a well-formed order of
        // this pool; `expect` fails the tx otherwise (no unaccounted orders).
        let orders = list.filter_map(
          tx.inputs,
          fn(i) {
            if i.output.address.payment_credential == Script(d.order_hash) {
              expect InlineDatum(od_raw) = i.output.datum
              expect od: OrderDatum = od_raw
              Some((i.output_reference, od, i.output.value))
            } else {
              None
            }
          },
        )
        let n = list.length(orders)
        let t = list.foldl(
          orders,
          Totals { x: 0, y: 0, pa: 0, pb: 0 },
          fn((ref, od, value), acc) {
            settle_order(
              acc,
              ref,
              od,
              value,
              d,
              p_num,
              p_den,
              params.clearer_fee_lovelace,
              hi,
              tx.outputs,
            )
          },
        )
        let capped = !move_within(
          d.p_ref_num,
          d.p_ref_den,
          ra2,
          rb2,
          params.cap_trigger_bps,
        )
        let expected_datum = PoolDatum {
          ..d,
          p_ref_num: rb2,
          p_ref_den: ra2,
          // From the upper bound: `lo` can be back-dated, which would let
          // several batches through at the same moment.
          last_clear: hi,
          cooldown_until: if capped {
            hi + params.cooldown_ms
          } else {
            0
          },
        }
        and {
          !params.pause_orders,
          protocol_settings.within_limits(params),
          p_num > 0,
          p_den > 0,
          hi - lo <= max_validity_ms,
          lo >= d.last_clear + params.window_ms,
          lo >= d.cooldown_until,
          n >= 1,
          n <= params.max_orders_per_batch,
          // reserves change exactly by the batch's net flow; dust stays
          ra2 == ra + t.x - t.pa,
          rb2 == rb + t.y - t.pb,
          cpmm_ok(ra, rb, ra2, rb2, params.fee_bps),
          is_optimal(
            ra,
            rb,
            params.fee_bps,
            t.x,
            t.y,
            p_num,
            p_den,
            params.price_tick_bps,
          ),
          move_within(
            d.p_ref_num,
            d.p_ref_den,
            ra2,
            rb2,
            params.max_batch_move_bps,
          ),
          nd == expected_datum,
          lp_minted == 0,
        }
      }
      Deposit -> {
        let lp = d.lp_supply
        and {
          lp_minted > 0,
          lp_minted * ra <= lp * ( ra2 - ra ),
          lp_minted * rb <= lp * ( rb2 - rb ),
          nd == PoolDatum { ..d, lp_supply: lp + lp_minted },
        }
      }
      Withdraw -> {
        let lp = d.lp_supply
        let burned = -lp_minted
        and {
          burned > 0,
          lp - burned > 0,
          ( ra - ra2 ) * lp <= ra * burned,
          ( rb - rb2 ) * lp <= rb * burned,
          nd == PoolDatum { ..d, lp_supply: lp - burned },
        }
      }
    }
  }

  else(_) {
    fail
  }
}
