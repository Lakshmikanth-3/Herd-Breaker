# Herd Breaker

**A pool that stays calm when the bots panic.**

When many traders, more and more of them AI agents running the same strategy,
hit a pool in the same direction at once, a normal AMM fills them one after
another: each pays the price the previous one left, the last one gets the
worst price, and the pool overshoots. Herd Breaker clears them **together, at
one price**, and **caps how far the pool price can move per window**, with a
cooldown after a capped window so arbitrage can refill the pool.

Built on Cardano for the Cardano DevX Hackathon (Dec 2026), scaffolded with
`cardano-init --contracts-library -d yaci`.

## How it works

1. Traders place **orders** (UTxOs at the pool's order script).
2. Any **clearer** submits a batch with a uniform price it computed off-chain.
3. The `herd_pool` validator **verifies** (doesn't solve) the batch: every
   order paid at that price, reserves updated exactly, constant product held,
   the price is the best the pool can give (no skimming), the pool moved at most
   the cap, the window and cooldown respected.
4. Parameters (fee, window, cap, cooldown, …) live in a contracts-library
   **Settings** UTxO, changed only through its delayed propose/apply flow.

Full rules: [spec/herd-breaker.md](spec/herd-breaker.md).

## Example (from `just -f off-chain/Justfile compare`)

Pool 1,000,000 ADA / 400,000 USDM (0.40). 10 agents each sell 5,000 ADA at once.

|                 | worst fill | avg fill | deepest pool drop |
|-----------------|-----------:|---------:|------------------:|
| Sequential AMM  | 0.3635     | 0.3798   | 9.28%             |
| Herd Breaker    | 0.3922     | 0.3928   | 3.11% (4 windows, 360 s) |

The Herd Breaker numbers assume arbitrage closes half the gap to 0.40 every
30 s between windows. **With no arbitrage, the average is the same as the
sequential pool**: batching spreads the loss evenly, and the gain comes from
slowing down. The Herd Lab lets you set that assumption to zero.

## Layout

| Dir | What |
|---|---|
| `on-chain/` | Aiken: `herd_pool` (pool + NFT/LP policy), `herd_order`, `lib/hb/clearing.ak` (verifier math), tests |
| `off-chain/` | MeshJS: `math.ts` (solver, batch selection, simulator), `herd.ts` (transactions), `settings.ts`, CLI |
| `frontend/` | Vite + React: Herd Lab (offline simulator) and Pool & Trade (CIP-30 wallet) |
| `devnet/` | Yaci DevKit throwaway devnet for the end-to-end test |
| `spec/` | Protocol specification |
| `blueprint/` | CIP-57 blueprint produced by the on-chain build |

## Commands

```bash
just build        # on-chain → blueprint → off-chain → frontend
just test         # Aiken tests, off-chain unit tests, devnet end-to-end test
just frontend     # dev server (Herd Lab works with no setup)

just -f off-chain/Justfile compare 10 5000 30   # sequential vs Herd Breaker, offline
just -f off-chain/Justfile settings-init        # launch Settings (default HerdParams)
just -f off-chain/Justfile pool-create 1000000 400000
just -f off-chain/Justfile order sell 100
just -f off-chain/Justfile herd 20 5000         # 20 agent wallets sell at once
just -f off-chain/Justfile clearer              # clear batches until none left
```

Off-chain needs `off-chain/.env.local` with `MNEMONIC` (a throwaway test
wallet) and, without a local devnet, `DEMETER_API_KEY`. The frontend's Pool &
Trade tab needs `frontend/.env.local` (see `frontend/.env.example`) with your
own Blockfrost or Koios key, and the `deployment.<network>.json` that
`pool-create` writes, copied to `frontend/public/`.

## Tests

- **On-chain:** 54 Aiken tests, covering the clearing math, valid batches (sells, buys, mixed), and attacks: underpayment by one unit, wrong address, missing tag, skimmed price, `k` decrease, breaker, window, cooldown, back-dated validity, deadline, batch size, pause, cooldown not recorded, reserves taken, junk tokens, unparseable order input, missing NFT, order Fill without Clear, a pool naming another order script, cancel/expire, create and LP paths.
- **Off-chain:** 24 vitest tests, including 200 random batches checked against the TypeScript mirror of the on-chain verifier, and owner address round-trips.
- **Devnet end-to-end:** `off-chain/src/e2e.integration.test.ts` covers 10 sellers in one batch, a capped batch with the cooldown enforced on-chain, cancel, expire, and LP. It runs under `just test` when Yaci DevKit is available (Linux / macOS); all 4 pass on a Yaci devnet. Measured: a 15-order Clear uses 7.7M mem / 3.2B steps and is 11.5 KB.

## Deployment

| Item | Preprod |
|---|---|
| Settings NFT policy | _not deployed yet_ |
| Pool script (NFT + LP policy) | _not deployed yet_ |
| Order script | _not deployed yet_ |

## Known limits

Batch latency (one window, plus cooldowns), inclusion order not enforced
on-chain (residual clearer censorship, as with other Cardano batchers),
cooldown can be triggered on purpose at a price, execution budget per batch.
Details in the spec.

## Team

_To fill in._

## Third-party code

- Scaffold: [`cardano-init`](https://github.com/input-output-hk/cardano-init) 0.6.1 (first commit, untouched).
- [`aiken-lang/stdlib`](https://github.com/aiken-lang/stdlib) v4.0.0; [`contracts-library-aiken`](https://github.com/input-output-hk/contracts-library) v0.1.0 (Settings reader).
- [`@meshsdk/core`](https://meshjs.dev) 2.0.1; [`@contracts-library/meshjs`](https://www.npmjs.com/package/@contracts-library/meshjs) 0.2.0 (Settings validator and transactions).
- React, Vite; chart colors from a validated colorblind-safe palette.
