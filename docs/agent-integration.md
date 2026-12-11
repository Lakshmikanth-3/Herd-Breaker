# Trading on Herd Breaker from an AI agent

Herd Breaker is built for automated traders. A bot doesn't need to win a race: every order in the same window clears at one shared price, so the bot only decides **how much** to trade and the **minimum** it will accept.

## Run the example

[`off-chain/examples/agent.ts`](../off-chain/examples/agent.ts) is a complete agent of about 40 lines:

```bash
cd off-chain
npx tsx examples/agent.ts 5      # sell 5 ADA on preprod
```

It reads the same root `.env` as the CLI: `CARDANO_NETWORK=preprod`, `MNEMONIC` for a test wallet, and a provider. The provider is `CHAIN_PROVIDER=koios` (no key needed) or `DEMETER_API_KEY`. It also reads `settings.json` and `pool.json`, which you can rebuild from `frontend/public/deployment.preprod.json`.

Verified on preprod (11 Dec 2026):

```
pool price 0.381125 USDM/ADA, breaker 3% per window
order placed: sell 5 ADA, min 1.842910 USDM. tx 89f2144b…
```

The order was then cleared in its batch at 0.379059, moving the pool 0.49% ([tx 1644775a…](https://preprod.cardanoscan.io/transaction/1644775a34372e42626be835eb1aaf025c17e27199e4093454cd877548390b51)).

## The four calls an agent needs

```ts
import { createHerdFromEnv, loadDeployment, loadEnv, loadPool } from "herd-breaker-off-chain/node";

const { herd, settings } = await createHerdFromEnv({ env: loadEnv().env, deployment: loadDeployment() });
const pool = loadPool();

const { ra, rb } = await herd.readPool(pool);          // 1. pool state
const { params } = await settings.read();              // 2. fee, window, breaker, cooldown
const tx = await herd.placeOrder(pool, {               // 3. order for the next batch
  side: "SellA", amountIn: 5_000_000n, minOut, deadline: Date.now() + 30 * 60_000,
});
await tx.sign(); await tx.submit();
// 4. optional: herd.cancelOrder(pool, order), or let it expire for a full refund
```

## Choosing `minOut`

The breaker caps how far one window can move the price, so an agent can compute its worst case before it trades:

```
worst price = spot × (1 − max_batch_move_bps / 10,000) × (1 − fee_bps / 10,000)
minOut      = amount × worst price
```

With today's settings (3% breaker, 0.30% fee) a seller knows it will get at least about 96.7% of the current pool price, or its order stays waiting.

## Why this suits agents

| Normal pool | Herd Breaker |
|---|---|
| Speed decides the price: the first bot wins, the last loses | Same price for every order in the window |
| Bots raise fees to jump the queue | Order of arrival doesn't matter |
| A herd can crash the pool in one block | At most 3% per window, then a cooldown |
| Worst case unknown | Worst case known from on-chain Settings |

## Running a clearer

Clearing is permissionless and paid: each order carries `clearer_fee_lovelace` (0.3 ADA today) for whoever clears it. Run one with:

```bash
npm start -- clearer 50
```

Or use the scheduled keeper in [`.github/workflows/clearer.yml`](../.github/workflows/clearer.yml). The validator checks every batch, so a clearer can't cheat.
