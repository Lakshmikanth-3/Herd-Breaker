<p align="center">
  <img src="docs/assets/banner.png" alt="Herd Breaker: the pool that stays calm when the bots panic" width="100%">
</p>

<p align="center">
  <a href="https://github.com/Lakshmikanth-3/Herd-Breaker/actions/workflows/test.yml"><img src="https://github.com/Lakshmikanth-3/Herd-Breaker/actions/workflows/test.yml/badge.svg?branch=main" alt="build and test"></a>
  <img src="https://img.shields.io/badge/Cardano-preprod-4b9dff" alt="Cardano preprod">
  <img src="https://img.shields.io/badge/Aiken-v1.1.24-c8c3ff" alt="Aiken v1.1.24">
  <img src="https://img.shields.io/badge/Plutus-V3-c8c3ff" alt="Plutus V3">
  <img src="https://img.shields.io/badge/on--chain_checks-962-46d368" alt="962 on-chain checks">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-ff7a36" alt="Apache-2.0"></a>
</p>

<p align="center">
  <b><a href="https://herd-breaker.vercel.app">Live app</a></b> ·
  <b><a href="https://cdn.jsdelivr.net/gh/Lakshmikanth-3/Herd-Breaker@main/docs/assets/demo.mp4">Demo video (3 min)</a></b> ·
  <a href="docs/herd-breaker-pitch.pdf">Pitch</a> ·
  <a href="docs/PROJECT_REPORT.md">Project report</a> ·
  <a href="docs/SECURITY.md">Threat model</a> ·
  <a href="spec/herd-breaker.md">Specification</a>
</p>

**Herd Breaker is a Cardano trading pool for a market full of bots.** When many traders sell at the same moment, it clears their orders together at one price, limits how far that batch can move the pool, and then makes the pool cool down. An Aiken contract checks every batch.

## Demo

<p align="center">
  <a href="https://cdn.jsdelivr.net/gh/Lakshmikanth-3/Herd-Breaker@main/docs/assets/demo.mp4"><img src="docs/assets/live-demo.gif" alt="A live run on Cardano preprod: ten orders are placed, one batch is cleared, and both transactions are opened in a block explorer" width="820"></a>
  <br>
  <b><a href="https://cdn.jsdelivr.net/gh/Lakshmikanth-3/Herd-Breaker@main/docs/assets/demo.mp4">▶ Watch the full 3-minute demo</a></b>
</p>

The clip is a real run on Cardano preprod from 13 December 2026, signed by an automated test wallet, with the waiting time cut. Both transactions are public:

| What happened | Result | Transaction |
|---|---|---|
| Ten sell orders placed from the website | 10 orders, one transaction | [e2c1af9a…](https://preprod.cexplorer.io/tx/e2c1af9a765c5584ae5b6d617de73123137516819d81ed71e4d80534e2ab80c4) |
| One batch cleared from the website | 3 orders at **one price, 0.324925**. The pool moved −2.67%, so the cooldown started | [f435f3aa…](https://preprod.cexplorer.io/tx/f435f3aa80822673d59d9235a277d8369bf755a17bd678464fee84c4a9069c82) |

## The problem

Trading bots often follow the same signals. When one alarm fires, they all sell at once. A normal pool fills those orders one after another, so:

- **the queue sets your price:** each sale makes the next one worse;
- **nothing limits the fall:** the pool can drop far below the market in one block;
- **there is no pause:** other traders get no time to bring the price back.

The last bot in line pays for everyone.

## The solution

| Rule | What it does |
|---|---|
| **Batch** | Orders in the same batch all get the same price |
| **Breaker** | One batch can move the pool price by at most 3% |
| **Cooldown** | After a batch that moves the price by 2.4% or more, the pool pauses for 2 minutes so other traders can bring the price back |

Example: 10 agents each sell 5,000 ADA at once into a pool of 1,000,000 ADA and 400,000 USDM, at a price of 0.4000.

| | Normal pool | Herd Breaker |
|---|---:|---:|
| Worst price an agent gets | 0.3635 | **0.3922** |
| Average price | 0.3798 | **0.3928** |
| Deepest pool drop | 9.28% | **3.11%** |
| Time to fill everyone | 1 block | 4 batches, 360 s |

This is a simulation. It assumes other traders close half of the gap to 0.4000 every 30 seconds. **Without them, the average price is the same in both pools:** batching shares the loss evenly, and the gain comes from slowing down. You can change that assumption in the [Herd Lab](https://herd-breaker.vercel.app/#/lab), or run `just -f off-chain/Justfile compare`.

## Architecture

```mermaid
flowchart TB
  web["Website<br/>React + CIP-30 wallet"]
  cli["Command line<br/>pool, herd, clearer"]
  ai["AI agent<br/>via MCP server"]

  subgraph off["Off-chain: TypeScript + MeshJS"]
    direction LR
    pick["1. Pick orders<br/>under the breaker"] --> price["2. Find one<br/>uniform price"] --> build["3. Build the<br/>transaction"]
  end

  subgraph chain["On Cardano: Aiken, Plutus V3"]
    order["herd_order<br/>holds each order"]
    pool["herd_pool<br/>checks price, payouts,<br/>breaker, cooldown"]
    settings["Settings<br/>fee, limits, pause"]
    order -- "Fill needs a Clear" --> pool
    settings -. "reference input" .-> pool
  end

  web --> off
  cli --> off
  ai --> off
  off -- "one Clear transaction" --> chain
```

The price is worked out **off-chain** and only checked **on-chain**. The person who clears a batch is never trusted: the contract rejects a wrong price, a short payout or a move above the limit.

| Part | Role |
|---|---|
| [`herd_pool`](on-chain/validators/herd_pool.ak) | Holds the reserves and checks every batch. Also issues the pool NFT and the LP tokens |
| [`herd_order`](on-chain/validators/herd_order.ak) | Holds each order until it is filled, cancelled by its owner, or refunded after its deadline |
| [`clearing.ak`](on-chain/lib/hb/clearing.ak) | The maths the contract uses to check a price |
| [`math.ts`](off-chain/src/math.ts), [`herd.ts`](off-chain/src/herd.ts) | Batch selection, the price solver, the simulator and the transactions |
| [`mcp-server.ts`](off-chain/src/mcp-server.ts) | Tools for AI agents. Holds no keys and never signs |

## How it works

```mermaid
sequenceDiagram
  autonumber
  actor T as Traders and bots
  participant O as herd_order
  actor C as Clearer (anyone)
  participant P as herd_pool
  participant S as Settings

  T->>O: Place orders (amount, minimum, deadline)
  C->>O: Read the waiting orders
  C->>C: Choose a batch and one price
  C->>P: Submit one Clear transaction
  P->>S: Read the fee and limits
  P->>P: Check price, payouts, reserves, 3% limit, timing
  alt every check passes
    P->>T: Pay every order in the batch at the same price
    P->>C: Pay 0.3 ADA per order
  else any check fails
    P-->>C: Reject the whole transaction
  end
  Note over P: A move of 2.4% or more starts the cooldown
```

An order always has a way out:

```mermaid
stateDiagram-v2
  [*] --> Waiting: place order
  Waiting --> Filled: cleared in a batch
  Waiting --> Cancelled: owner cancels at any time
  Waiting --> Refunded: anyone refunds it after the deadline
  Filled --> [*]
  Cancelled --> [*]
  Refunded --> [*]
```

## Why Cardano

- **Each order is its own UTxO.** A whole batch settles in one transaction: all of it, or none of it.
- **Checking is cheaper than solving.** The search for a price stays off-chain. A 15-order batch uses 7.8M memory units and 3.2B steps.
- **Settings are a reference input.** Every batch reads the same on-chain limits without spending them.
- **Results are known before sending.** A transaction can be evaluated first, so a clearer sees a bad batch before paying for it.

## Features

- One uniform price per batch, for sells, buys or both
- A 3% breaker and a cooldown, enforced by the contract
- Cancel at any time; expired orders go back to their owner
- Open clearing: anyone can clear a batch and earn 0.3 ADA per order
- Live quotes with a safe minimum that respects the breaker
- Liquidity deposits and withdrawals with LP tokens
- Hard on-chain limits on every setting, so the settings key cannot take funds
- Herd Lab: a simulator that needs no wallet
- An [MCP server](docs/agent-integration.md#mcp-server): an AI assistant can read the pool, get a quote, simulate a herd and prepare an order that only you can sign

## Screenshots

<table>
  <tr>
    <td width="50%"><b>Home</b><br><img src="docs/assets/screenshots/home.jpg" alt="Home page with the headline Trading that stays calm when the bots panic"></td>
    <td width="50%"><b>Same herd, two pools</b><br><img src="docs/assets/screenshots/same-herd-two-pools.jpg" alt="A normal pool and Herd Breaker side by side during the same panic"></td>
  </tr>
  <tr>
    <td width="50%"><b>Herd Lab</b><br><img src="docs/assets/screenshots/herd-lab.jpg" alt="Herd Lab simulator with sliders and charts"></td>
    <td width="50%"><b>Pool &amp; Trade</b><br><img src="docs/assets/screenshots/pool-and-trade.jpg" alt="Live pool page with reserves, price, breaker status and transactions"></td>
  </tr>
  <tr>
    <td width="50%"><b>Clearing a batch</b><br><img src="docs/assets/screenshots/live-run-clear.jpg" alt="The site after clearing three orders at one price"></td>
    <td width="50%"><b>The same payouts in a block explorer</b><br><img src="docs/assets/screenshots/live-run-explorer-payouts.jpg" alt="Block explorer showing three equal payouts of 3.25 USDM"></td>
  </tr>
</table>

The last two are frames from the demo video.

## Try it

**In the browser, no setup:** open the [Herd Lab](https://herd-breaker.vercel.app/#/lab).

**On preprod:**

1. Set a Cardano wallet to **Preprod** and get test ADA from the [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).
2. Open [Pool & Trade](https://herd-breaker.vercel.app/#/pool) and connect. Place an order, or press **Release the herd** for ten sells at once.
3. When the orders show under Waiting orders, press **Clear this batch**.

**From source:** you need [Aiken](https://aiken-lang.org) v1.1.24, Node.js 22 and [just](https://just.systems).

```bash
git clone https://github.com/Lakshmikanth-3/Herd-Breaker.git
cd Herd-Breaker
just build        # contracts, blueprint, off-chain library, website
just test         # Aiken tests, off-chain tests, devnet end-to-end tests
just frontend     # local website; the Herd Lab needs no keys
```

The end-to-end tests use Yaci DevKit, which runs on Linux and macOS. On Windows, use WSL.

<details>
<summary><b>Command line and configuration</b></summary>

```bash
just -f off-chain/Justfile compare 10 5000 30          # normal pool vs Herd Breaker, offline
just -f off-chain/Justfile settings-init               # launch the Settings contract
just -f off-chain/Justfile pool-create 1000000 400000
just -f off-chain/Justfile order sell 100
just -f off-chain/Justfile herd 20 5000                # 20 orders at once
just -f off-chain/Justfile clearer                     # clear batches until none are left
```

The command line reads the root `.env`, which git ignores. Set `MNEMONIC` to a throwaway test wallet. On preprod, also set `CARDANO_NETWORK=preprod` and either `CHAIN_PROVIDER=koios` (no key needed) or `DEMETER_API_KEY`.

To run Pool & Trade locally, copy `frontend/.env.example` to `frontend/.env.local` and choose Koios or Blockfrost.

</details>

## Project structure

```text
Herd-Breaker/
├── on-chain/              Aiken contracts
│   ├── validators/        herd_pool, herd_order, example and attack tests
│   └── lib/hb/            clearing maths, types, property tests
├── off-chain/             TypeScript library, command line, MCP server, tests
│   ├── src/
│   └── examples/agent.ts  a complete trading agent
├── frontend/              React website: story, Herd Lab, Pool & Trade
├── devnet/                local Yaci devnet for end-to-end tests
├── blueprint/             CIP-57 blueprint built from the contracts
├── spec/                  protocol specification
├── docs/
│   ├── PROJECT_REPORT.md  full report
│   ├── SECURITY.md        threat model and review findings
│   ├── agent-integration.md
│   ├── herd-breaker-pitch.pdf
│   ├── evidence/          logs of the devnet and preprod runs
│   └── assets/            logo, banner, screenshots, demo video
└── .github/workflows/     build and test, optional preprod clearer
```

## Tests

| Suite | What it covers | Count |
|---|---|---:|
| On-chain examples | Valid batches, and attacks such as short payouts, skimmed prices, broken limits and stolen reserves | 62 |
| On-chain properties | Rounding, order splitting, the pool invariant and the breaker, with 100 random cases each | 9 × 100 |
| Off-chain | The solver against a mirror of the on-chain check on 200 random batches, transactions, MCP server | 32 |
| End to end | A full batch, a capped batch with cooldown, cancel, refund and liquidity on a local devnet | 4 |

GitHub Actions runs `just build` and `just test` on code pushes to `main`, and fails if the devnet cannot start.

## Security

We attacked our own contract and found two weaknesses:

1. **Back-dated batches** could land at almost the same moment and move the pool past 3%.
2. **Settings had no on-chain limits**, so a stolen key could set extreme fees and take funds.

We fixed both, kept the attacks as regression tests, and deployed a new pool. The [threat model](docs/SECURITY.md) lists each attack, the check that stops it and the test that proves it. **There has been no outside audit, so this is a preprod project only.**

## Deployment on Cardano preprod

| Contract | Address or ID |
|---|---|
| Pool address | `addr_test1wrt54cngprrmegkrw8gg4q9lmua365hw58ftnhj43xcadrgkgyc0r` |
| Pool script hash (also the policy ID of `HB_POOL` and `HB_LP`) | `d74ae26808c7bca2c371d08a80bfdf3b1d52eea1d2b9de5589b1d68d` |
| Order address | `addr_test1wz8254xk7qqa5pqqxasaw5mavl0aul46yanc8wam22wyz5clzqshw` |
| Order script hash | `8eaa54d6f001da04003761d7537d67dfde7eba276783bbbb529c4153` |
| Settings address | `addr_test1wq4qulhyld82z84qxnek49y0pf2u9kserp8t04agesgttcg6uaejq` |
| Settings NFT policy ID | `2a0e7ee4fb4ea11ea034f36a948f0a55c2da19184eb7d7a8cc10b5e1` (token `settings`) |

<details>
<summary><b>All recorded transactions</b></summary>

| Step | Result | Transaction |
|---|---|---|
| Launch Settings | Default parameters | [2345c0b1…](https://preprod.cardanoscan.io/transaction/2345c0b13edf04b93373e8282845d31bfb676e1d3046b9b5a8a326a0a7595697) |
| Create the pool | 2,000 ADA and 800 USDM | [a5bf96ec…](https://preprod.cardanoscan.io/transaction/a5bf96ec92e4a3d562079da491b2b236de5252c2a2dc1e6fd6fb32352e6db740) |
| 10-agent panic, batch 1 | 3 orders at 0.393504, −2.64%, cooldown | [003ce698…](https://preprod.cardanoscan.io/transaction/003ce69814a1128b32b2202d1109e83f698ecd56807d2e347a45bceb2241c6c2) |
| Batch 2 | 2 orders at 0.384293, −2.04% | [f9537967…](https://preprod.cardanoscan.io/transaction/f95379679124746085c99624d74dc27acad4c5042dfa4ac15de43dba5a4d0a87) |
| Batch 3 | 3 orders at 0.374877, −2.86%, cooldown | [431094a5…](https://preprod.cardanoscan.io/transaction/431094a56aeb1c8624468434261df9d9890cdef7a65e18f43350e3ff5c45dca2) |
| Batch 4 | 2 orders at 0.365780, −1.99% | [0c75a663…](https://preprod.cardanoscan.io/transaction/0c75a66371ef25b8ed85567f895f839eee06a18a4deb56c9f404455e1b8d8879) |
| 10 sells from the website | 10 orders | [e299bc7e…](https://preprod.cardanoscan.io/transaction/e299bc7e8234365aec7db1717950b000fb11d5dae1df85a3a3b6895d8382ac29) |
| Batch cleared in the browser | 3 orders at 0.363132, −2.82%, cooldown | [74b483fe…](https://preprod.cardanoscan.io/transaction/74b483fea343614dfeaeaa88aa1ba3b2e1adb631d1c1d6702bd6c02138fd7999) |
| Demo video: 10 sells from the website | 10 orders | [e2c1af9a…](https://preprod.cardanoscan.io/transaction/e2c1af9a765c5584ae5b6d617de73123137516819d81ed71e4d80534e2ab80c4) |
| Demo video: batch cleared in the browser | 3 orders at 0.324925, −2.67%, cooldown | [f435f3aa…](https://preprod.cardanoscan.io/transaction/f435f3aa80822673d59d9235a277d8369bf755a17bd678464fee84c4a9069c82) |

Logs: [hardened pool](docs/evidence/preprod-run-v2.log), [first pool](docs/evidence/preprod-run.log), [devnet](docs/evidence/devnet-run.log). The first pool (`d61169f7…`) had the two weaknesses above and is retired. The website reads the deployment from [`deployment.preprod.json`](frontend/public/deployment.preprod.json).

</details>

## Business model

| Income | Status |
|---|---|
| 0.30% swap fee | **Live.** All of it goes to liquidity providers today |
| A share of the swap fee for the protocol | **Planned.** Needs a contract upgrade |
| 0.3 ADA per order for the clearer | **Live.** Open to anyone |
| Licensing the design to other exchanges and agent platforms | **Planned** |

The [pitch](docs/herd-breaker-pitch.pdf) has the full case.

## Known limits

- **Slower fills.** A large herd needs several batches, so some orders wait minutes.
- **Clearers choose which orders go first.** The contract does not enforce the order, as with other Cardano batchers.
- **The cooldown can be triggered on purpose,** at a cost to whoever does it.
- **One trading pair per pool.**
- **Wallets.** The website was tested on preprod with an automated CIP-30 test wallet. Eternl and Lace have not been tested by hand yet.

## Next steps

1. Outside audit
2. Shared control of the settings, with a delay before changes
3. More trading pairs
4. Protocol fee share, then mainnet

## Team

Solo entry: **Lakshmi Kanth S** ([@Lakshmikanth-3](https://github.com/Lakshmikanth-3)). Built for the Cardano DevX Hackathon, December 2026.

## Third-party code

- Scaffold: [`cardano-init`](https://github.com/input-output-hk/cardano-init) 0.6.1 with `--contracts-library -d yaci` (first commit)
- On-chain: [`aiken-lang/stdlib`](https://github.com/aiken-lang/stdlib) v4.0.0, [`contracts-library-aiken`](https://github.com/input-output-hk/contracts-library) v0.1.0
- Off-chain: [`@meshsdk/core`](https://meshjs.dev) 2.0.1, [`@contracts-library/meshjs`](https://www.npmjs.com/package/@contracts-library/meshjs) 0.2.0, [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk), `zod`
- Website: React, Vite, three.js, Space Grotesk and JetBrains Mono

## License

[Apache-2.0](LICENSE)
