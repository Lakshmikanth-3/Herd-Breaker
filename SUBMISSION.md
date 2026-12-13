# Herd Breaker: submission kit

Everything needed to finish the submission. Deadline: **13 Dec 2026, 18:00 UTC (23:30 IST)**. Only the commit you name in the final form is judged.

## Final form (opens on the hackathon page)

| Field | Value |
|---|---|
| Repository URL | https://github.com/Lakshmikanth-3/Herd-Breaker |
| Final commit SHA | run `git rev-parse HEAD` after your last push |
| Hosted frontend (optional) | https://herd-breaker.vercel.app |

The pitch PDF is in this repo at `docs/herd-breaker-pitch.pdf`, so the project stays in the running even without the 15 Dec call.

- Pitch PDF: `docs/herd-breaker-pitch.pdf`
- Live app: https://herd-breaker.vercel.app
- Repo: https://github.com/Lakshmikanth-3/Herd-Breaker

## 1. Deploy to preprod

Done (see form answers below). To redo it: the CLI can use the public Koios API with no key (`CHAIN_PROVIDER=koios` in `.env`), or a Demeter key. You need a free Demeter API key for Cardano preprod (https://demeter.run) and a test wallet funded from the preprod faucet (https://docs.cardano.org/cardano-testnets/tools/faucet).

Add these to the root `.env` yourself; never commit it:

```
CARDANO_NETWORK=preprod
DEMETER_API_KEY=<your key>
MNEMONIC=<24 words of a TEST wallet only>
```

Leave `INDEXER_URL` blank so the CLI uses Demeter instead of the devnet. Then:

```
just build
cd off-chain
npm start -- status            # shows the wallet and balance
npm start -- settings-init     # creates the Settings UTxO (cap, cooldown, fees)
npm start -- pool-create       # mints the pool NFT; writes deployment.preprod.json
npm start -- order ...         # place a few test orders
npm start -- clear             # clear them in one batch
```

Copy the transaction hashes from the output into the form (step 3) and the README.

## 2. Demo video script (about 3 minutes)

| Time | Show | Say |
|---|---|---|
| 0:00 | Landing page hero | “AI trading bots read the same signals and sell at the same moment. In a normal pool that crashes the price, and the last bot in line pays for everyone.” |
| 0:25 | Scroll: bots, panic, fire | “Here ten bots panic. Each sale moves the price for the next one: 10 different prices, and a 9.3% crash in one block.” |
| 0:50 | Scroll: Batch / Breaker / Cooldown | “Herd Breaker batches orders in the same window at one fair price, caps the move at 3% per window, then cools down so arbitrage can refill the pool.” |
| 1:20 | Herd Lab, move the sliders | “Same panic, side by side. The worst-off agent gets 0.3922 instead of 0.3635, and the pool never drops more than 3% per window.” |
| 1:50 | Terminal: `npm start -- clear`, then the tx on a preprod explorer | “The clearer proposes the price off-chain. The Aiken contract checks every payout, the price, the cap and the cooldown before it accepts the batch.” |
| 2:30 | Test output: 962 on-chain checks, 4/4 e2e | “62 attack and happy-path tests plus property tests on random inputs, 962 on-chain checks, and end-to-end tests on a devnet.” |
| 2:50 | Closing slide | “Herd Breaker: fair prices, calm pools.” |

## 3. Form answers

**Project name:** Herd Breaker

**One-liner:** A Cardano trading pool that stays fair when AI bots panic together: one uniform price per window, a price breaker and a cooldown, all verified on-chain.

**Problem:** More DEX trading is done by AI agents that share signals and strategies. When one alarm fires, they sell at once. A normal constant-product pool fills them one after another, so the price crashes and the last seller gets the worst price.

**Solution:** Orders in the same time window clear together at a single uniform price. A clearer computes the price off-chain; the Aiken validator verifies it (CPMM invariant, optimal to one tick, correct payout per order), limits the post-clear price move to 3% per window, and enforces a cooldown. Users can cancel or reclaim expired orders.

**Results (simulation, 10 agents × 5,000 ADA, 1M ADA / 400k USDM pool):** worst price 0.3922 vs 0.3635 in a normal pool; max drop 3% per window vs 9.3% in one block; one price per window vs ten.

**For AI agents:** an MCP server lets an assistant read the live pool, quote, simulate a herd, and prepare an unsigned order. It holds no keys (docs/agent-integration.md).

**Tech:** Aiken (Plutus V3), contracts-library Settings, MeshJS 2, React + three.js frontend, Yaci DevKit devnet.

**Testing:** 962 on-chain checks (62 example tests + 9 property tests × 100 random cases), 32 off-chain unit tests, 4/4 end-to-end tests on a devnet. Threat model: docs/SECURITY.md.

**Devnet run (CLI, 11 Dec 2026):** 10 agents sold 10 ADA each in one window; one transaction cleared all 10 at 0.394902 USDM/ADA, pool moved -1.95% (cap 3%). Full log: `demo-run/devnet-run.log`.

**Live on preprod (hardened pool, 13 Dec 2026):** a 10-agent panic, capped and cooled down on-chain. Full log: `demo-run/preprod-run-v2.log`.
- Settings: [2345c0b1…](https://preprod.cardanoscan.io/transaction/2345c0b13edf04b93373e8282845d31bfb676e1d3046b9b5a8a326a0a7595697)
- Pool created (2,000 ADA / 800 USDM): [a5bf96ec…](https://preprod.cardanoscan.io/transaction/a5bf96ec92e4a3d562079da491b2b236de5252c2a2dc1e6fd6fb32352e6db740)
- Batch 1, 3 orders at one price 0.393504, pool −2.64% → cooldown: [003ce698…](https://preprod.cardanoscan.io/transaction/003ce69814a1128b32b2202d1109e83f698ecd56807d2e347a45bceb2241c6c2)
- Batch 2, 2 orders at one price 0.384293, pool −2.04%: [f9537967…](https://preprod.cardanoscan.io/transaction/f95379679124746085c99624d74dc27acad4c5042dfa4ac15de43dba5a4d0a87)
- Batch 3, 3 orders at one price 0.374877, pool −2.86% → cooldown: [431094a5…](https://preprod.cardanoscan.io/transaction/431094a56aeb1c8624468434261df9d9890cdef7a65e18f43350e3ff5c45dca2)
- Batch 4, 2 orders at one price 0.365780, pool −1.99%: [0c75a663…](https://preprod.cardanoscan.io/transaction/0c75a66371ef25b8ed85567f895f839eee06a18a4deb56c9f404455e1b8d8879)

**Security review:** we attacked our own contract, found two weaknesses, fixed them with regression tests and redeployed (docs/SECURITY.md).

**Team:** Lakshmi Kanth S (solo)
