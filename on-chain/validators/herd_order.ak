use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite}
use cardano/address.{Script}
use cardano/assets.{quantity_of}
use cardano/transaction.{
  InlineDatum, OutputReference, Spend, Transaction, find_input,
}
use hb/types.{
  Cancel, Clear, Expire, Fill, OrderDatum, OrderRedeemer, PoolDatum,
  PoolRedeemer, pool_nft_name,
}
use herd_pool.{geq}

// Orders waiting for the next Herd Breaker batch. Parameterised by the pool
// script hash, so each pool has its own order address.
//   Fill   — only inside a Clear of *this* pool, and only if that pool names
//            this script as its order script. Payout checks live in the pool.
//   Cancel — the owner signs. Always allowed, even when paused.
//   Expire — anyone, after the deadline; the full value goes back to the
//            owner, tagged with this order's reference.

validator herd_order(pool_hash: ScriptHash) {
  spend(
    datum: Option<OrderDatum>,
    redeemer: OrderRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(od) = datum
    expect Some(own_in) = find_input(tx.inputs, own_ref)
    when redeemer is {
      Fill -> {
        expect Script(own_hash) = own_in.output.address.payment_credential
        expect Some(pool_in) =
          list.find(
            tx.inputs,
            fn(i) {
              i.output.address.payment_credential == Script(pool_hash) && quantity_of(
                i.output.value,
                pool_hash,
                pool_nft_name,
              ) == 1
            },
          )
        expect InlineDatum(raw) = pool_in.output.datum
        expect pd: PoolDatum = raw
        expect Some(rd) =
          pairs.get_first(tx.redeemers, Spend(pool_in.output_reference))
        expect pr: PoolRedeemer = rd
        let is_clear =
          when pr is {
            Clear { .. } -> True
            _ -> False
          }
        is_clear && pd.order_hash == own_hash
      }
      Cancel -> list.has(tx.extra_signatories, od.owner)
      Expire -> {
        expect Finite(lo) = tx.validity_range.lower_bound.bound_type
        let tag: Data = own_ref
        lo > od.deadline && list.any(
          tx.outputs,
          fn(o) {
            o.address == od.owner_addr && o.datum == InlineDatum(tag) && geq(
              o.value,
              own_in.output.value,
            )
          },
        )
      }
    }
  }

  else(_) {
    fail
  }
}
