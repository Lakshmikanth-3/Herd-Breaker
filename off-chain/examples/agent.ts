// A minimal trading agent on Herd Breaker (preprod).
//
//   cd off-chain && npx tsx examples/agent.ts 5      # sell 5 ADA
//
// Reads the same ../.env as the CLI (CARDANO_NETWORK, MNEMONIC and a provider:
// CHAIN_PROVIDER=koios, DEMETER_API_KEY, or a local INDEXER_URL) and the
// deployment written by `pool-create` (settings.json, pool.json).
//
// The agent never has to race other bots: every order in the same window gets
// the same price, so it only sets a minimum it is willing to accept.

import { PRICE_DEN } from "../src/math.js";
import { createHerdFromEnv, loadDeployment, loadEnv, loadPool, waitForTx } from "../src/node.js";

const UNIT = 1_000_000n;

async function main() {
  const ada = BigInt(process.argv[2] ?? "5");
  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing: ${env.missing.join(", ")}`);
  const deployment = loadDeployment();
  const pool = loadPool();
  if (!deployment || !pool) throw new Error("Run settings-init and pool-create first.");

  const { herd, settings, provider, wallet } = await createHerdFromEnv({ env: env.env, deployment });

  // 1. Read the pool and the protocol limits.
  const { ra, rb } = await herd.readPool(pool);
  const { params } = await settings.read();
  const spot = Number(rb) / Number(ra);
  console.log(`pool price ${spot.toFixed(6)} USDM/ADA, breaker ${Number(params.maxBatchMoveBps) / 100}% per window`);

  // 2. Accept at most the breaker's worst case below today's price, minus the fee.
  const worst = spot * (1 - Number(params.maxBatchMoveBps) / 10_000) * (1 - Number(params.feeBps) / 10_000);
  const minOut = (ada * UNIT * BigInt(Math.floor(worst * Number(PRICE_DEN)))) / PRICE_DEN;

  // 3. Place the order. It waits for the next batch; no gas war, no front-running.
  const built = await herd.placeOrder(pool, {
    side: "SellA",
    amountIn: ada * UNIT,
    minOut,
    deadline: Date.now() + 30 * 60_000,
  }, params.clearerFeeLovelace);
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, await wallet.getChangeAddress());
  console.log(`order placed: sell ${ada} ADA, min ${(Number(minOut) / 1e6).toFixed(6)} USDM. tx ${built.txHash}`);
  console.log("It clears with everyone else in its window, at one shared price.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
