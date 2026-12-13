# Herd Breaker — protocol specification

A constant-product pool (assets A, B) whose swaps happen only in **batches**.
Every order in a batch gets **one uniform price**; the pool price may move at
most `max_batch_move_bps` per batch (the **breaker**); a batch that moves it by
at least `cap_trigger_bps` starts a **cooldown**.

Prices are B per A, as a rational `num / den`. Payouts are floored; rounding
dust stays in the pool.

## Actors

| Actor | Does |
|---|---|
| Trader / agent | Places an order (locks the input asset at the order script); may cancel it. |
| Clearer (anyone) | Submits a Clear with a solver-computed price; keeps `clearer_fee_lovelace` per order. |
| LP | Deposits / withdraws proportionally, receives / burns LP tokens. |
| Settings admin | Changes `HerdParams` via the contracts-library Settings propose → apply flow. |

## Scripts

| Script | Kind | Parameters |
|---|---|---|
| `herd_pool` | spend + mint (pool NFT `HB_POOL`, LP token `HB_LP`) | settings policy, settings token name, seed `OutputReference` |
| `herd_order` | spend | pool script hash |

The pool id is the `herd_pool` hash (one pool per deployment). The order script
is parameterised by it, so each pool has its own order address.

## Settings (`HerdSettings { params: HerdParams }`)

`pause_orders, fee_bps, window_ms, max_batch_move_bps, cap_trigger_bps,
cooldown_ms, price_tick_bps, clearer_fee_lovelace, max_orders_per_batch`.
Read from the Settings UTxO as a reference input on every Clear.

Hard limits (`within_limits`), so the Settings key can tune the pool but not take funds: `0 ≤ fee_bps ≤ 300`, `0 < cap_trigger_bps ≤ max_batch_move_bps ≤ 1000`, `0 < price_tick_bps ≤ 50`, `0 ≤ clearer_fee_lovelace ≤ 500,000`, `0 ≤ window_ms ≤ cooldown_ms ≤ 1 day`, `max_orders_per_batch ≥ 1`.

## Datums

**PoolDatum** `{ asset_a, asset_b, order_hash, p_ref_num, p_ref_den, last_clear, cooldown_until, lp_supply }`
— `p_ref` is the pool spot price after the last batch (`Rb/Ra`); `last_clear` is the **upper** validity bound of the last batch. The lower bound can be back-dated, so counting from it would let several batches land at once.

**OrderDatum** `{ owner (key hash), owner_addr, side (SellA | BuyA), amount_in, min_out, submitted_at, deadline }`
— the UTxO carries `amount_in` of the input asset + 2 ADA min-UTxO + the clearer fee.

## Transactions

### Create pool (`herd_pool` mint `Create`)
- Spends the seed UTxO; mints exactly 1 `HB_POOL` and `HB_LP = Ra`.
- One output at the pool script holding **exactly** reserves + NFT (+ ADA only when neither reserve is ADA).
- Datum: `p_ref = Rb/Ra`, `cooldown_until = 0`, `lp_supply = Ra`, `asset_a ≠ asset_b`.

### Place order
Plain payment to the order address with an inline `OrderDatum`. No script runs.

### Clear (`herd_pool` spend `Clear { p_num, p_den }`; each order spend `Fill`)
The pool validator checks, with the Settings `params`:
1. Pool input holds the NFT; exactly one output at the pool address, holding the NFT, whose value equals the input's with **only** the A and B quantities changed.
2. `!pause_orders`; every Settings value inside the hard limits below; validity range finite with `upper − lower ≤ 120 s`;
   `lower ≥ last_clear + window_ms` and `lower ≥ cooldown_until`.
3. Every input at `order_hash` must decode as an `OrderDatum` (else the tx fails). `1 ≤ n ≤ max_orders_per_batch`.
4. Each order: `upper ≤ deadline`; payout `floor(amount_in·p)` (SellA) or `floor(amount_in/p)` (BuyA), `> 0` and `≥ min_out`; an output to `owner_addr` **tagged with an inline datum = the order's OutputReference** holding at least the order value − `amount_in` − clearer fee + payout.
5. Reserves change exactly by the net flow: `Ra' = Ra + X − PA`, `Rb' = Rb + Y − PB`.
6. Constant product with the fee on the net input: `(Ra + Δa(1−f))·Rb' ≥ Ra·Rb` (or the symmetric case).
7. Optimality (no skimming): at `p·(1+tick)`, if sellers are still net, the pool must be unable to pay (exact, unfloored amounts); at `p·(1−tick)`, if buyers are still net, likewise.
8. Breaker: `|Rb'/Ra' − p_ref| ≤ p_ref · max_batch_move_bps`.
9. New datum = old with `p_ref = Rb'/Ra'`, `last_clear = upper`, `cooldown_until = upper + cooldown_ms` if the move ≥ `cap_trigger_bps`, else 0. No LP minted.

The order validator (`Fill`) only requires that the pool UTxO (NFT holder at the parameterised pool hash) is spent with `Clear` **and** that its datum names this order script.

### Cancel (`Cancel`)
Owner key signs. Always allowed (also when paused).

### Expire (`Expire`)
Anyone; `lower > deadline`; an output to `owner_addr` tagged with the order's OutputReference holding at least the whole order value.

### Deposit / Withdraw (`herd_pool` spend; mint `Lp`)
Pool output value changes only in A and B; `lp_supply` updated by the LP minted / burned.
Deposit: `minted·Ra ≤ lp·ΔA` and `minted·Rb ≤ lp·ΔB`. Withdraw: `(Ra−Ra')·lp ≤ Ra·burned`, same for B, `lp − burned > 0`.

## Invariants (tested)

| # | Invariant | Where |
|---|---|---|
| I1 | All orders in a batch get the same price (up to flooring) | Aiken `clear_*`, vitest property test, e2e |
| I2 | `k` never decreases | `cpmm_ok`, property test |
| I3 | Clearer can't extract value beyond the clearer fees | optimality check, `fail_clearer_skims_price`, `fail_clearer_takes_reserves` |
| I4 | Pool price moves ≤ cap per batch | `fail_breaker_beyond_cap`, batch selection test, e2e |
| I8 | Two batches are at least `window_ms` (or `cooldown_ms` after a capped one) apart in real time | `fail_chained_batches_at_the_same_moment`, `fail_capped_batch_then_backdated_batch` |
| I9 | The Settings key can't take funds | `limits_reject_*`, `fail_admin_clearer_fee_takes_payout` |
| I5 | Orders never stuck: Cancel any time, Expire after deadline | order tests, e2e |
| I6 | No order paid below `min_out` | `settle_order` |
| I7 | Pool UTxO can't be bloated with junk tokens | `fail_junk_token_*` |

## Known limits

- **Batching alone does not reduce the herd's total loss.** In a constant-product pool, one combined trade gives the same total as the same trades in sequence; a uniform price spreads the loss evenly. The gain in worst fill and overshoot comes from the breaker + cooldown giving arbitrage time to refill the pool (an explicit model parameter in the simulator).
- **Inclusion order is not enforced on-chain.** Oldest-first is the clearer's policy (the validator can't see excluded orders). A clearer can delay orders; anyone can run a competing clearer. `submitted_at` is self-reported.
- **Cooldown griefing.** One large order near the cap starts a cooldown; repeated, it slows the pool. Costs the attacker price impact.
- **Latency.** At least one window per batch, plus cooldowns, counted from the end of the last batch's validity range (up to 120 s).
- **Execution budget.** Measured on a Yaci devnet (scripts inline, no reference scripts): 10 orders 5.0M mem / 2.0B steps / 10.5 KB; 15 orders 7.7M mem / 3.2B steps / 11.5 KB. About +0.5M mem and +210 B per order, so 20 orders ≈ 10.2M mem / 4.2B steps / 12.6 KB, under the 14M / 10B / 16 KB limits. `max_orders_per_batch = 20`.
- **One pool per deployment; single pool UTxO** (clearers and LPs contend for it).
