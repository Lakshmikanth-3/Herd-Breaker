# Trading on Herd Breaker from an AI agent

Herd Breaker is built for automated traders. A bot doesn't need to win a race: every order in the same window clears at one shared price, so the bot only decides **how much** to trade and the **minimum** it will accept.

## Run the example

[`off-chain/examples/agent.ts`](../off-chain/examples/agent.ts) is a complete agent of about 40 lines:

```bash
cd off-chain
npx tsx examples/agent.ts 5      # sell 5 ADA on preprod
```

It reads the same root `.env` as the CLI: `CARDANO_NETWORK=preprod`, `MNEMONIC` for a test wallet, and a provider. The provider is `CHAIN_PROVIDER=koios` (no key needed) or `DEMETER_API_KEY`. It also reads `settings.json` and `pool.json`, which you can rebuild from `frontend/public/deployment.preprod.json`.

Verified on the first preprod pool (11 Dec 2026):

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

## MCP server

[`off-chain/src/mcp.ts`](../off-chain/src/mcp.ts) is an [MCP](https://modelcontextprotocol.io) server on the live preprod pool. It needs no key and no wallet, and it never signs or submits.

| Tool | What it does |
|---|---|
| `get_pool` | Price, reserves, breaker status, next batch time and the on-chain limits |
| `list_orders` | Orders waiting at the pool |
| `quote` | What an order would get in the next batch, and a safe `minOut` |
| `simulate_herd` | Offline: N agents sell at once, normal pool against Herd Breaker |
| `build_order` | An **unsigned** order for an address, and a link that opens it in the web app to sign |

Build it once with `just build`, then add it to your MCP client (for example Claude Desktop), with the full path to your clone:

```json
{
  "mcpServers": {
    "herd-breaker": { "command": "node", "args": ["/path/to/Herd-Breaker/off-chain/dist/mcp.js"] }
  }
}
```

Then ask things like “What is the Herd Breaker pool price?”, “Simulate 20 bots selling 5,000 ADA each”, or “Prepare a 5 ADA sell order for my address”. An agent with its own signer can sign the returned CBOR; a person can open the link instead.

`KOIOS_TOKEN` is optional and raises the Koios rate limit.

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

Or press **Clear this batch** on the [Pool & Trade](https://herd-breaker.vercel.app/#/pool) page, or use the scheduled keeper in [`.github/workflows/clearer.yml`](../.github/workflows/clearer.yml). The validator checks every batch, so a clearer can't cheat.
