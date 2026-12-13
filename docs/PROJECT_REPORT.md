# Herd Breaker: project report

A batch-clearing pool on Cardano that stays fair when many AI trading agents react to the same signal at once.

| | |
|---|---|
| Event | Cardano DevX Hackathon, 10–15 Dec 2026 |
| Repository | https://github.com/Lakshmikanth-3/Herd-Breaker |
| Live app | https://herd-breaker.vercel.app |
| Demo video | [Watch (3 min)](https://cdn.jsdelivr.net/gh/Lakshmikanth-3/Herd-Breaker@main/docs/assets/demo.mp4) |
| Pitch | [`docs/herd-breaker-pitch.pdf`](herd-breaker-pitch.pdf) |
| Network | Cardano preprod (validators deployed 11 Dec 2026) |
| Team | Lakshmi Kanth S (solo) |

---

## 1. Summary

More and more DEX trading is done by AI agents. Many of them read the same feeds and run similar strategies, so a single alarm can make them all sell in the same moment. A normal constant-product pool fills those orders one after another: each order moves the price for the next, the pool crashes far below the market, and the last agent in line gets the worst price.

Herd Breaker changes how a panic is handled:

1. **Batch.** Orders that arrive in the same time window clear together at one uniform price.
2. **Breaker.** The pool's price after a batch may move at most 3% per window. Orders that don't fit wait for the next window.
3. **Cooldown.** After a window that hits the trigger, the pool pauses so arbitrage can bring the price back toward the market.

The clearing price is computed off-chain by a clearer that anyone can run. The Aiken validators verify every batch on-chain, so the clearer is never trusted.

**Result (simulation, 10 agents × 5,000 ADA into a 1M ADA / 400k USDM pool, both pools given the same arbitrage):**

| | Herd Breaker | Normal pool |
|---|---|---|
| Worst price an agent got (USDM per ADA, market 0.4000) | **0.3922** | 0.3635 |
| Pool price drop | **at most 3% per window** | 9.3% in one block |
| Prices paid in the same window | **1** | 10 |
| Time to fill everyone | 4 windows | 1 block |

The worst-off agent receives about 7.9% more. The trade-off is time: a few windows instead of one block.

---

## 2. Architecture

The project was generated with `cardano-init 0.6.1 --contracts-library -d yaci`, so the first commit is the scaffold. Components talk only through the blueprint and `.env`, as the scaffold's interface contract requires.

```
herd-breaker/
├── on-chain/     Aiken validators (Plutus V3) → blueprint/plutus.json
├── off-chain/    MeshJS: solver, simulator, transaction builders, CLI, tests
├── devnet/       Yaci DevKit local chain for end-to-end tests
├── frontend/     React + three.js: landing, How it works, Herd Lab, Pool & Trade
├── spec/         Protocol specification (Markdown)
├── blueprint/    CIP-57 blueprint built from the contracts
└── docs/         This report, threat model, pitch, run logs (evidence/), images and video (assets/)
```

| Layer | Technology |
|---|---|
| On-chain | Aiken v1.1.24, Plutus V3, stdlib v4.0.0, contracts-library-aiken v0.1.0 |
| Off-chain | MeshJS 2.0.1, `@contracts-library/meshjs` 0.2.0, TypeScript, Vitest |
| Devnet | Yaci DevKit |
| Frontend | Vite 5, React 18, three.js / @react-three/fiber |
| Chain access | Demeter (Blockfrost-compatible), Blockfrost, or the public Koios API |
| Hosting | Vercel |

### 2.1 On-chain

**Settings (contracts-library).** Protocol parameters live in a contracts-library Settings UTxO, read as a reference input. This keeps the risk limits on-chain and changeable only by the Settings authority:

| Parameter | Default |
|---|---|
| `pause_orders` | false |
| `fee_bps` (swap fee) | 30 (0.30%) |
| `window_ms` (batch window) | 20,000 ms |
| `max_batch_move_bps` (breaker) | 300 (3%) |
| `cap_trigger_bps` (cooldown trigger) | 240 (2.4%) |
| `cooldown_ms` | 120,000 ms |
| `price_tick_bps` | 1 |
| `clearer_fee_lovelace` | 300,000 (0.3 ADA per order) |
| `max_orders_per_batch` | 20 |

**`herd_pool` validator** (spend + mint), parameterised by the Settings policy and a one-shot seed UTxO:

- *Mint:* `Create` mints exactly one `HB_POOL` NFT from the seed; `Lp` mints or burns `HB_LP` liquidity tokens.
- *Spend, `Clear { p_num, p_den }`*, the batch clear. The contract checks:
  - every order input is paid at the batch price, with each payout tagged with that order's `OutputReference` so payouts can't be swapped or merged;
  - the CPMM invariant holds after the swap, with the fee charged on the net input;
  - the price is **optimal to one tick** for whichever side is net: the batch must fail at the price one tick better;
  - the post-clear spot price moved at most `max_batch_move_bps` within the window, and the window and cooldown since the last batch are respected, counted from the end of its validity range;
  - every Settings value is inside hard limits written in the contract;
  - the new pool output equals the old value with only the two reserves changed, so no junk tokens can be added to the pool;
  - every input at the order script parses as an order.
- *Spend, `Deposit` / `Withdraw`:* liquidity in and out at the current price.

**`herd_order` validator.** An order is a UTxO at the order script with a datum (side, amount, minimum out, deadline, owner). Redeemers:

- `Fill`: only inside a valid pool `Clear`;
- `Cancel`: the owner's signature;
- `Expire`: anyone may refund it to the owner after the deadline.

Funds can therefore never be stuck.

The clearing maths lives in `on-chain/lib/hb/clearing.ak` (`pay_sell`, `pay_buy`, `cpmm_ok`, `is_optimal`, `move_within`), and the types in `on-chain/lib/hb/types.ak`.

### 2.2 Off-chain

- `math.ts` mirrors the on-chain checks exactly, plus `solveClearingPrice`, `selectBatch`, `simulateSequential`, `simulateHerdBreaker` and an arbitrage model.
- `herd.ts` contains the `HerdBreaker` class. It reads the pool and lists safe orders, skipping any UTxO that would break a batch. It also has builders for: mint test token, create pool, place order(s), cancel, expire, clear, deposit and withdraw.
- `settings.ts` launches and decodes the Settings instance.
- `cli.ts` is the `herd` CLI, with these commands:
  - `status`, `compare`
  - `settings-init`, `pool-create`
  - `order`, `orders`, `cancel`, `expire`
  - `clear`, `clearer`
  - `herd <n> <ada>`, which spawns n agent wallets that sell at once
  - `deposit`, `withdraw`
- `node.ts` handles provider selection from `.env`:
  - `INDEXER_URL` set → the local Yaci devnet;
  - `CHAIN_PROVIDER=koios` → public Koios;
  - otherwise → Demeter.

### 2.3 Frontend

| Route | What it is |
|---|---|
| `#/` | Landing page with a fixed 3D scene that changes as you scroll: calm pool → AI bots → panic and fire → batch box, breaker gate and cooldown clock → on-chain blocks → trust facts |
| `#/learn` | "How it works": a 5-chapter story simple enough for a child, with a live market-price vs pool-price meter and the 3% cap marked |
| `#/lab` | Herd Lab: change the number of agents, order size, cap and arbitrage speed, and compare a normal pool with Herd Breaker on two charts |
| `#/pool` | Pool & Trade: live preprod pool state (reserves, price, next batch, breaker status), waiting orders, and order placement with a CIP-30 wallet |

The 3D chunk loads only on the landing and How-it-works pages, and the wallet chunk only on Pool & Trade.

---

## 3. Deployment (Cardano preprod)

| Item | Value |
|---|---|
| Settings NFT policy ID | `2a0e7ee4fb4ea11ea034f36a948f0a55c2da19184eb7d7a8cc10b5e1` |
| Settings script address | `addr_test1wq4qulhyld82z84qxnek49y0pf2u9kserp8t04agesgttcg6uaejq` |
| Pool script hash (= `HB_POOL` / `HB_LP` policy ID) | `d74ae26808c7bca2c371d08a80bfdf3b1d52eea1d2b9de5589b1d68d` |
| Pool script address | `addr_test1wrt54cngprrmegkrw8gg4q9lmua365hw58ftnhj43xcadrgkgyc0r` |
| Order script hash | `8eaa54d6f001da04003761d7537d67dfde7eba276783bbbb529c4153` |
| Order script address | `addr_test1wz8254xk7qqa5pqqxasaw5mavl0aul46yanc8wam22wyz5clzqshw` |

### Live run on preprod (hardened pool, 13 Dec 2026)

| Step | Result | Transaction |
|---|---|---|
| Launch Settings (11 Dec) | Default parameters | [2345c0b1…](https://preprod.cardanoscan.io/transaction/2345c0b13edf04b93373e8282845d31bfb676e1d3046b9b5a8a326a0a7595697) |
| Create pool | 2,000 ADA / 800 USDM (0.4000) | [a5bf96ec…](https://preprod.cardanoscan.io/transaction/a5bf96ec92e4a3d562079da491b2b236de5252c2a2dc1e6fd6fb32352e6db740) |
| 10 agents sell about 10 ADA each in one window | 10 orders | [order address](https://preprod.cardanoscan.io/address/addr_test1wz8254xk7qqa5pqqxasaw5mavl0aul46yanc8wam22wyz5clzqshw) |
| Batch 1 | 3 orders at one price, 0.393504; pool −2.64% → cooldown | [003ce698…](https://preprod.cardanoscan.io/transaction/003ce69814a1128b32b2202d1109e83f698ecd56807d2e347a45bceb2241c6c2) |
| Batch 2 | 2 orders at one price, 0.384293; pool −2.04% | [f9537967…](https://preprod.cardanoscan.io/transaction/f95379679124746085c99624d74dc27acad4c5042dfa4ac15de43dba5a4d0a87) |
| Batch 3 | 3 orders at one price, 0.374877; pool −2.86% → cooldown | [431094a5…](https://preprod.cardanoscan.io/transaction/431094a56aeb1c8624468434261df9d9890cdef7a65e18f43350e3ff5c45dca2) |
| Batch 4 | 2 orders at one price, 0.365780; pool −1.99% | [0c75a663…](https://preprod.cardanoscan.io/transaction/0c75a66371ef25b8ed85567f895f839eee06a18a4deb56c9f404455e1b8d8879) |

The full log is in [`evidence/preprod-run-v2.log`](evidence/preprod-run-v2.log). The first pool (11 Dec, [`evidence/preprod-run.log`](evidence/preprod-run.log)) is retired: it had the two weaknesses described in [SECURITY.md](SECURITY.md#findings-from-our-own-review-fixed).

This run shows all three rules on a public chain: one price per batch, the breaker stopping each batch under 3%, and the contract enforcing the wait between batches.

---

## 4. Testing

| Suite | Count | Where it runs |
|---|---|---|
| Aiken example tests (on-chain) | 62 | `just test` (on-chain stage) |
| Aiken property tests (on-chain) | 9 × 100 random cases | `just test` (on-chain stage) |
| Off-chain unit tests | 32 | `just test` (off-chain stage) |
| End-to-end tests | 4 / 4 passing | local Yaci DevKit devnet |

**On-chain checks** cover the happy paths and attack cases:

- payouts at the wrong price or swapped between orders
- a non-optimal price
- going past the breaker cap
- clearing during the cooldown
- junk tokens added to the pool output
- foreign inputs at the order script
- cancel without the owner's signature
- expiring before the deadline

**End-to-end tests** on the devnet:

1. 10 sellers clear in one batch at one price.
2. A big herd is capped, the cooldown is enforced on-chain, then the rest clears.
3. Cancel by the owner, and expire after the deadline.
4. LP deposit and withdraw keep the price.

**Measured costs** on the devnet:

| Batch size | Memory | CPU steps | Transaction size |
|---|---|---|---|
| 10 orders | ≈ 5.0M | ≈ 2.0B | ≈ 10.5 KB |
| 15 orders | ≈ 7.7M | ≈ 3.2B | ≈ 11.5 KB |

A separate devnet run of the CLI is in [`evidence/devnet-run.log`](evidence/devnet-run.log): 10 agents cleared in one transaction at 0.394902, a −1.95% move.

---

## 5. Security notes

The full threat model, with every attack mapped to the check that stops it and the test that proves it, is in [SECURITY.md](SECURITY.md).

- **The clearer is untrusted.** Every value it proposes (the price, the payouts, the new pool state) is checked by the validator. The price must be optimal to one tick, so a clearer can't skim by choosing a worse price.
- **No payout swapping.** Each payout carries its order's `OutputReference`.
- **No pool bloat.** The pool output must keep its value exactly, except for the two reserves.
- **Order hygiene.** On-chain, every input at the order script must parse as an order. Off-chain, `isSafeOrder` skips UTxOs that would break a batch: a datum claiming more than the UTxO holds, extra tokens, a reference script, or a script owner.
- **No stuck funds.** Owners can cancel, and anyone can refund an expired order to its owner.
- **Risk limits on-chain.** The cap, cooldown, fee and pause switch live in a contracts-library Settings UTxO.
- **Secrets stay local.** `.env` is git-ignored. The public frontend uses no secret keys: it reads preprod through Koios via a same-origin `/koios` proxy.

**Not done:** there has been no external audit. contracts-library is pre-release (v0.x) and unaudited, as its authors state.

---

## 6. How to run

```bash
just build                    # on-chain → blueprint → off-chain → frontend
just test                     # on-chain, off-chain and devnet end-to-end tests
just frontend                 # dev server; Herd Lab needs no setup
```

To run Pool & Trade against preprod:

1. Copy `frontend/.env.example` to `frontend/.env.local`.
2. Choose a provider:
   - Blockfrost: set `VITE_BLOCKFROST_PROJECT_ID`, or
   - Koios: set `VITE_PROVIDER=koios`, with an optional `VITE_KOIOS_TOKEN`.

The CLI on preprod reads the root `.env`, which is git-ignored:

- `CARDANO_NETWORK=preprod`
- `MNEMONIC=<a test-only wallet>`
- either `DEMETER_API_KEY`, or `CHAIN_PROVIDER=koios` for no key

Then, from `off-chain/`:

```bash
npm start -- settings-init
npm start -- pool-create 2000 800
npm start -- herd 10 5
npm start -- clearer 6
```

---

## 7. Business model

| Revenue | Status |
|---|---|
| 0.30% swap fee | **Live.** Set on-chain in Settings; today all of it goes to liquidity providers. |
| Protocol share of the swap fee | **Plan.** Needs a validator upgrade. |
| 0.3 ADA per order, paid to the clearer | **Live.** Clearing is open to anyone; the repo includes a scheduled keeper. |
| Licensing the batch-and-breaker design to other DEXs/AMMs and AI-agent platforms | **Plan** |

Who pays: AI-agent operators, who get fair fills in a panic, and liquidity providers, whose pools don't crash.

---

## 8. Known limits and next steps

- **Slower fills.** Settlement takes a few windows instead of one block. This is the cost of fairness.
- **Batch size.** Batches are limited by transaction size and execution units; about 15–20 orders per transaction were measured.
- **One pair.** Each pool is a single trading pair.
- **Wallets.** Placing orders and clearing a batch from the website were tested on preprod with an automated CIP-30 test wallet. Eternl and Lace still need a manual test.
- **Windows.** `just test` stops at the devnet stage on Windows, because Yaci DevKit's CLI supports only Linux and macOS. It passes there and under WSL.
- **Next:** an open clearer bot, more trading pairs, the protocol fee share, an external audit, then mainnet.

---

## 9. Third-party code

| Component | Use |
|---|---|
| cardano-init 0.6.1 | Project scaffold (first commit) |
| contracts-library (Aiken + `@contracts-library/meshjs`) | Settings contract and builders |
| MeshJS | Transaction building, wallets, providers |
| Aiken stdlib | On-chain standard library |
| Yaci DevKit | Local devnet |
| React, three.js, @react-three/fiber/drei, Vite | Frontend |
| Space Grotesk, JetBrains Mono (@fontsource) | Fonts |

Everything else (the validators, clearing maths, solver, simulator, CLI, tests and frontend) was written for this hackathon.

---

## 10. Hackathon checklist

| Requirement | Status |
|---|---|
| Public repo created during the Hackathon Period | Yes (10 Dec, 18:51 UTC) |
| First commit generated by cardano-init; uses contracts-library | Yes |
| `just build` / `just test` pass, including devnet end-to-end tests | Yes (Linux/macOS/WSL) |
| Tests written for our own validators | 62 on-chain examples + 9 property tests (962 checks), 32 off-chain, 4 end-to-end |
| Validators on preprod; addresses and policy IDs in the README | Yes |
| Frontend: one command, `.env.example`, external provider key | `just frontend`; Blockfrost or Koios |
| Pitch with profitability, as a PDF in the repo | `docs/herd-breaker-pitch.pdf` |
| Team members and overview in the README | Yes |
| Kickoff and final forms | Done by the team on the hackathon site |
