# Herd Breaker

[![build and test](https://github.com/Lakshmikanth-3/Herd-Breaker/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Lakshmikanth-3/Herd-Breaker/actions/workflows/test.yml)

**A pool that stays calm when the bots panic.**

When many traders, more and more of them AI agents running the same strategy,
hit a pool in the same direction at once, a normal AMM fills them one after
another: each pays the price the previous one left, the last one gets the
worst price, and the pool overshoots. Herd Breaker clears them **together, at
one price**, and **caps how far the pool price can move per window**, with a
cooldown after a capped window so arbitrage can refill the pool.

Built on Cardano for the Cardano DevX Hackathon (Dec 2026), scaffolded with
`cardano-init --contracts-library -d yaci`.

**Live app:** https://herd-breaker.vercel.app (Pool & Trade reads the live preprod pool)

**Pitch:** [docs/herd-breaker-pitch.pdf](docs/herd-breaker-pitch.pdf) · **Full report:** [docs/PROJECT_REPORT.md](docs/PROJECT_REPORT.md) · **Threat model:** [docs/SECURITY.md](docs/SECURITY.md) · **For AI agents:** [docs/agent-integration.md](docs/agent-integration.md)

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

## Try it on preprod

1. Set a Cardano wallet (Eternl, Lace, …) to **Preprod** and get test ADA from the [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).
2. Open [Pool & Trade](https://herd-breaker.vercel.app/#/pool), connect, and place an order, or press **Release the herd** for ten sells at once.
3. When they show under Waiting orders, press **Clear this batch**. Clearing needs no permission: the contract checks the batch, and you earn 0.3 ADA per order.

Or ask an AI assistant: the [MCP server](docs/agent-integration.md#mcp-server) lets one read the live pool, quote, simulate a herd, and prepare an order that only you can sign.

## Layout

| Dir | What |
|---|---|
| `on-chain/` | Aiken: `herd_pool` (pool + NFT/LP policy), `herd_order`, `lib/hb/clearing.ak` (verifier math), tests |
| `off-chain/` | MeshJS: `math.ts` (solver, batch selection, simulator), `herd.ts` (transactions), `settings.ts`, CLI, MCP server (`mcp.ts`) |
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

- **On-chain:** 962 checks: 62 example tests plus 9 property tests (`on-chain/lib/hb/properties.ak`, 100 random cases each) for rounding, order splitting, the constant-product bound and the breaker. The example tests cover the clearing math, valid batches (sells, buys, mixed), and attacks: underpayment by one unit, wrong address, missing tag, skimmed price, `k` decrease, breaker, window, cooldown, over-long validity, batches chained by back-dating, Settings values outside the hard limits, deadline, batch size, pause, cooldown not recorded, reserves taken, junk tokens, unparseable order input, missing NFT, order Fill without Clear, a pool naming another order script, cancel/expire, create and LP paths.
- **Off-chain:** 32 vitest tests, including 200 random batches checked against the TypeScript mirror of the on-chain verifier, owner address round-trips, and the MCP server (offline, through a real MCP client).
- **Devnet end-to-end:** `off-chain/src/e2e.integration.test.ts` covers 10 sellers in one batch, a capped batch with the cooldown enforced on-chain, cancel, expire, and LP. It runs under `just test` when Yaci DevKit is available (Linux / macOS); all 4 pass on a Yaci devnet. GitHub Actions runs `just build` and `just test` on every code push, and fails if the devnet cannot start. Measured: a 15-order Clear uses 7.8M mem / 3.2B steps and is 11.8 KB.

## Deployment

Live on Cardano preprod (hardened pool, 13 Dec 2026; full log: `demo-run/preprod-run-v2.log`, deployment: `frontend/public/deployment.preprod.json`).

| Item | Preprod |
|---|---|
| Settings NFT policy ID (contracts-library) | `2a0e7ee4fb4ea11ea034f36a948f0a55c2da19184eb7d7a8cc10b5e1` (token `settings`) |
| Settings script address | `addr_test1wq4qulhyld82z84qxnek49y0pf2u9kserp8t04agesgttcg6uaejq` |
| Pool script hash = pool NFT + LP policy ID | `d74ae26808c7bca2c371d08a80bfdf3b1d52eea1d2b9de5589b1d68d` (tokens `HB_POOL`, `HB_LP`) |
| Pool script address | `addr_test1wrt54cngprrmegkrw8gg4q9lmua365hw58ftnhj43xcadrgkgyc0r` |
| Order script hash | `8eaa54d6f001da04003761d7537d67dfde7eba276783bbbb529c4153` |
| Order script address | `addr_test1wz8254xk7qqa5pqqxasaw5mavl0aul46yanc8wam22wyz5clzqshw` |
| Settings launch tx | [2345c0b1…](https://preprod.cardanoscan.io/transaction/2345c0b13edf04b93373e8282845d31bfb676e1d3046b9b5a8a326a0a7595697) |
| Pool creation tx | [a5bf96ec…](https://preprod.cardanoscan.io/transaction/a5bf96ec92e4a3d562079da491b2b236de5252c2a2dc1e6fd6fb32352e6db740) |
| 10-agent panic, batch 1: 3 orders at 0.393504, pool −2.64%, cooldown | [003ce698…](https://preprod.cardanoscan.io/transaction/003ce69814a1128b32b2202d1109e83f698ecd56807d2e347a45bceb2241c6c2) |
| 10-agent panic, batch 2: 2 orders at 0.384293, pool −2.04% | [f9537967…](https://preprod.cardanoscan.io/transaction/f95379679124746085c99624d74dc27acad4c5042dfa4ac15de43dba5a4d0a87) |
| 10-agent panic, batch 3: 3 orders at 0.374877, pool −2.86%, cooldown | [431094a5…](https://preprod.cardanoscan.io/transaction/431094a56aeb1c8624468434261df9d9890cdef7a65e18f43350e3ff5c45dca2) |
| 10-agent panic, batch 4: 2 orders at 0.365780, pool −1.99% | [0c75a663…](https://preprod.cardanoscan.io/transaction/0c75a66371ef25b8ed85567f895f839eee06a18a4deb56c9f404455e1b8d8879) |
| 10 sells placed from the web app (test wallet) | [e299bc7e…](https://preprod.cardanoscan.io/transaction/e299bc7e8234365aec7db1717950b000fb11d5dae1df85a3a3b6895d8382ac29) |
| Batch built and cleared in the browser: 3 orders at 0.363132, pool −2.82%, cooldown | [74b483fe…](https://preprod.cardanoscan.io/transaction/74b483fea343614dfeaeaa88aa1ba3b2e1adb631d1c1d6702bd6c02138fd7999) |

**Why there are two pools.** Our own review on 13 Dec found two weaknesses in the first version (batches could be chained by back-dating, and Settings values had no on-chain limits). We fixed both and deployed this hardened pool; the Settings instance is the same. The first pool (`d61169f7…`, [2f50acba…](https://preprod.cardanoscan.io/transaction/2f50acba464e7890d840287dffa7bc39ed73fe7a3777509994f293b3bf70dec6), log: `demo-run/preprod-run.log`) is retired. Details: [docs/SECURITY.md](docs/SECURITY.md#findings-from-our-own-review-fixed).

The CLI reaches preprod through Demeter (`DEMETER_API_KEY`) or, with no key, the public Koios API (`CHAIN_PROVIDER=koios`).

## Known limits

Batch latency (the window counts from the end of the last batch's validity range,
up to 2 minutes, plus cooldowns), inclusion order not enforced
on-chain (residual clearer censorship, as with other Cardano batchers),
cooldown can be triggered on purpose at a price, execution budget per batch.
Details in the spec.

## Team

Solo entry: **Lakshmi Kanth S** ([@Lakshmikanth-3](https://github.com/Lakshmikanth-3))

## Third-party code

- Scaffold: [`cardano-init`](https://github.com/input-output-hk/cardano-init) 0.6.1 (first commit, untouched).
- [`aiken-lang/stdlib`](https://github.com/aiken-lang/stdlib) v4.0.0; [`contracts-library-aiken`](https://github.com/input-output-hk/contracts-library) v0.1.0 (Settings reader).
- [`@meshsdk/core`](https://meshjs.dev) 2.0.1; [`@contracts-library/meshjs`](https://www.npmjs.com/package/@contracts-library/meshjs) 0.2.0 (Settings validator and transactions).
- [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk) and `zod` (MCP server).
- React, Vite; chart colors from a validated colorblind-safe palette.

## License

[Apache-2.0](LICENSE)
