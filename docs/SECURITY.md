# Herd Breaker: threat model

This document lists who can attack the protocol, what each attacker can try, which on-chain check stops it, and which test proves the check works. Test names refer to [`on-chain/validators/tests.ak`](../on-chain/validators/tests.ak), [`on-chain/lib/hb/clearing.ak`](../on-chain/lib/hb/clearing.ak) and the property tests in [`on-chain/lib/hb/properties.ak`](../on-chain/lib/hb/properties.ak).

Run them all with `just test`: 54 example tests plus 9 property tests at 100 random cases each, 954 checks in total.

## Actors and trust

| Actor | Trusted? | Can do |
|---|---|---|
| Trader (order owner) | No | Place, cancel and refund their own orders |
| Clearer | **No** | Build a `Clear` transaction for any waiting orders. Anyone may be a clearer; it is paid a fixed fee per order (`clearer_fee_lovelace`). |
| Liquidity provider | No | Deposit and withdraw proportionally, for LP tokens |
| Settings authority | Yes, for parameters only | Change the fee, window, cap, cooldown or pause flag through the contracts-library Settings UTxO. It cannot move user funds. |
| Anyone else | No | Send arbitrary UTxOs to the script addresses; refund expired orders to their owners |

The key design choice: **the clearer is never trusted.** It proposes a price and payouts off-chain, and the validator rejects anything that isn't exactly right.

## Threats and mitigations

### Clearer manipulating prices and payouts

| Attack | On-chain check | Test(s) |
|---|---|---|
| Pay one order less than the batch price | Each payout ≥ `pay_sell` / `pay_buy` at the batch price | `fail_underpaid_by_one` |
| Pay an order to the wrong address | Payout must go to the owner address in the order datum | `fail_paid_to_wrong_address` |
| Pay one output for two orders, or swap payouts | Each payout carries its order's `OutputReference` as a tag | `fail_missing_tag` |
| Skim by choosing a worse price than possible | `is_optimal`: the batch must fail at the price one tick better for the net side | `fail_clearer_skims_price`, `skimmed_price_is_not_optimal`, `solved_price_is_optimal` |
| Pick a price so generous it drains the pool | `cpmm_ok`: the constant product (fee on net input) must hold | `fail_price_too_generous_breaks_k`, `cpmm_overpay_fails`, **`prop_cpmm_sell_exact_bound`**, **`prop_cpmm_buy_exact_bound`** |
| Match buyers and sellers at an unfair crossing price | Uniform price plus optimality on the net side | `crossing_at_unfair_price_rejected`, `clear_mixed_buys_and_sells` |
| Take reserves for itself | The new pool output must hold exactly the old value, with only the two reserves changed by the batch totals | `fail_clearer_takes_reserves` |
| Drain both sides at once | Rejected by `cpmm_ok` | `cpmm_both_decrease_fails`, **`prop_cpmm_both_down_rejected`** |

### Breaker and timing

| Attack | On-chain check | Test(s) |
|---|---|---|
| Crash the price in one batch | `move_within`: the post-clear spot moves ≤ `max_batch_move_bps` from the window reference | `fail_breaker_beyond_cap`, `breaker_within_and_beyond`, **`prop_breaker_rejects_big_move`**, **`prop_breaker_no_move_ok`**, **`prop_breaker_monotone`** |
| Clear before the window ends, splitting the herd into many prices | Validity range must start at or after `next_clear_at` | `fail_before_window` |
| Clear again during the cooldown | Validity range must start after `cooldown_until` | `fail_during_cooldown` |
| Skip recording the cooldown after a capped batch | The new pool datum must set `cooldown_until` when the move ≥ `cap_trigger_bps` | `fail_cooldown_not_recorded`, `clear_sets_cooldown_when_near_cap` |
| Use a long validity range to game time checks | Range length ≤ `max_validity_ms` (180 s) | `fail_long_validity_range` |
| Fill an order after its deadline | Each order's deadline is checked against the validity range | `fail_order_past_deadline` |
| Trade while the protocol is paused | `pause_orders` in Settings blocks clears | `fail_when_paused` |
| Oversized batch that can't fit or blocks others | Number of orders ≤ `max_orders_per_batch` | `fail_too_many_orders`, `bench_clear_20_orders` |

### Rounding and order splitting

| Attack | Mitigation | Test(s) |
|---|---|---|
| Extract rounding dust | Payouts always round down, so dust stays in the pool for LPs | `pay_floors`, **`prop_pay_sell_rounds_down`**, **`prop_pay_buy_rounds_down`** |
| Split one order into many to gain from rounding | The sum of split payouts ≤ the payout of the combined order | **`prop_split_never_pays_more`** |

### Pool integrity (bloat and spoofing)

| Attack | On-chain check | Test(s) |
|---|---|---|
| Add junk tokens to the pool, making it costly to spend | The pool output may only change the two reserve assets | `fail_junk_token_in_pool_output`, `fail_deposit_with_junk_token`, `fail_create_with_junk_token` |
| Spend a fake pool | The pool input must hold the one-shot `HB_POOL` NFT | `fail_spend_without_pool_nft` |
| Create a second pool with the same NFT | NFT minting requires consuming the seed UTxO | `fail_create_without_seed`, `create_pool` |
| Start a pool with a wrong reference price, or extra LP tokens | Checked at creation | `fail_create_wrong_ref_price`, `fail_create_extra_lp` |
| Put a malformed UTxO at the order address to break batches | On-chain: every input at the order script must parse as an order. Off-chain: `isSafeOrder` skips bad UTxOs | `fail_unparseable_order_input`, `herd.test.ts` |

### Orders and user funds

| Attack | On-chain check | Test(s) |
|---|---|---|
| Steal an order by spending it with `Fill` outside a clear | `Fill` is valid only inside a pool `Clear` | `fail_fill_without_clear`, `fill_inside_clear` |
| Point an order at a different pool's order script | The order script is bound to its pool hash | `fail_fill_pool_names_other_order_script` |
| Cancel someone else's order | `Cancel` needs the owner's signature | `fail_cancel_by_other`, `cancel_by_owner` |
| Refund an order early, or short | `Expire` only after the deadline, and pays the full amount to the owner | `fail_expire_before_deadline`, `fail_expire_refund_short`, `expire_after_deadline` |
| Funds stuck forever | The owner can always cancel; anyone can refund after the deadline | `cancel_by_owner`, `expire_after_deadline` |

### Liquidity

| Attack | On-chain check | Test(s) |
|---|---|---|
| Mint more LP tokens than the deposit is worth | LP minted ≤ the proportional share | `fail_deposit_overmint`, `deposit_proportional` |
| One-sided deposit to move the price | LP minted is capped by the smaller side, so a one-sided deposit mints nothing | `fail_deposit_one_sided` |
| Withdraw more than your share | Withdrawal ≤ the proportional share | `fail_withdraw_too_much`, `withdraw_proportional` |
| Mint LP tokens without touching the pool | LP minting requires the pool to be spent | `fail_lp_mint_without_pool` |

## Property tests (what "always" means)

Property tests run each statement on 100 random inputs per run, with amounts up to 10^15 base units:

| Property | Statement |
|---|---|
| `prop_pay_sell_rounds_down`, `prop_pay_buy_rounds_down` | A payout is never above the exact value and never short by a full unit |
| `prop_split_never_pays_more` | Splitting an order never pays more |
| `prop_cpmm_sell_exact_bound`, `prop_cpmm_buy_exact_bound` | A fair constant-product trade passes, and paying even one more unit fails |
| `prop_cpmm_both_down_rejected` | The pool can never lose on both sides |
| `prop_breaker_no_move_ok`, `prop_breaker_monotone`, `prop_breaker_rejects_big_move` | No move always passes, a larger cap never rejects more, and a move past the cap always fails |

## Off-chain safeguards

- **The clearer bot holds no special power.** The scheduled GitHub Actions clearer uses a test-only wallet stored as a repository secret. A compromised clearer can only build transactions the validator still has to accept.
- **The MCP server holds no keys.** It reads the chain and returns unsigned transactions; it has no code that signs or submits. The owner reviews and signs in their own wallet.
- **No secrets in the frontend.** The public site reads the chain through Koios via a same-origin proxy, with no keys.
- **Secrets stay local.** `.env` is git-ignored; mnemonics and provider keys never leave the machine.

## Open findings from our own review (13 Dec 2026)

| Finding | Severity | Planned fix |
|---|---|---|
| **Batches can be chained by back-dating.** A clear records the *start* of its validity range as `last_clear`, and that start may be up to 180 s in the past. After a quiet period, several clears can land at almost the same moment, so the pool can move by more than one window's limit. Each order's `min_out` still holds. | High | Record the *end* of the range instead |
| **Settings values are not bounded on-chain.** A stolen Settings key could set a negative fee or a very large clearer fee and take funds. | High, needs the admin key | Hard limits in the validator |

## Known limits and residual risks

- **No external audit yet.** contracts-library is pre-release (v0.x) and unaudited, as its authors state.
- **Settings authority is a single key on preprod.** It can change every parameter, and the contract sets no limits on them (see open findings). For mainnet it should be a multisig with a time-lock (`applyDelay`).
- **Arbitrage is assumed, not enforced.** The cooldown gives arbitrageurs time to refill the pool, but the protocol can't force them to.
- **Batch size limits.** About 15–20 orders fit in one transaction; a larger herd takes more windows.
- **Clearer liveness.** If no clearer runs, orders wait; owners can still cancel or let them expire for a refund.
