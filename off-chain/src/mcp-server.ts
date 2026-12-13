// The Herd Breaker MCP tools: lets an AI assistant read the live pool, quote
// and simulate, and prepare an order. It never holds a key: `build_order`
// returns an UNSIGNED transaction, and nothing here signs or submits.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { compare, DEFAULT_PARAMS, type OrderLike, type Params, type Side } from "./math.js";
import type { PoolState } from "./herd.js";
import { quoteOrder } from "./quote.js";

const UNIT = 1_000_000;

/** What the tools need from the chain. Tests pass a fake one. */
export type HerdChain = {
  network: string;
  appUrl: string;
  snapshot(): Promise<{
    state: PoolState;
    ra: bigint;
    rb: bigint;
    params: Params;
    orders: (OrderLike & { ref: string })[];
    nextClearAt: number;
  }>;
  buildOrder(
    address: string,
    order: { side: Side; amountIn: bigint; minOut: bigint; deadline: number },
    clearerFee: bigint,
  ): Promise<{ tx: string; txHash: string }>;
};

const units = (x: bigint) => Number(x) / UNIT;
const base = (x: number) => BigInt(Math.round(x * UNIT));
const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });

const side = z.enum(["sell", "buy"]).describe("sell = sell ADA for USDM; buy = buy ADA with USDM");
const amount = z.number().min(0.000001).max(1_000_000_000).describe("Amount paid in: ADA when selling, USDM when buying");
const toSide = (s: "sell" | "buy"): Side => (s === "sell" ? "SellA" : "BuyA");

export function createHerdMcpServer(chain: HerdChain): McpServer {
  const server = new McpServer({ name: "herd-breaker", version: "0.1.0" });
  const read = { readOnlyHint: true, openWorldHint: true };

  server.registerTool("get_pool", {
    title: "Pool state",
    description: "Live pool: price, reserves, breaker status, when the next batch can clear, and the protocol limits.",
    annotations: read,
  }, async () => {
    const s = await chain.snapshot();
    const now = Date.now();
    return json({
      network: chain.network,
      priceUsdmPerAda: units(s.rb) / units(s.ra),
      reserves: { ada: units(s.ra), usdm: units(s.rb) },
      breaker: s.state.cooldownUntil > now ? "cooling down" : "open",
      nextBatchInSeconds: Math.max(0, Math.ceil((s.nextClearAt - now) / 1000)),
      waitingOrders: s.orders.filter((o) => o.deadline > now).length,
      limits: {
        ordersPaused: s.params.pauseOrders,
        feePercent: Number(s.params.feeBps) / 100,
        windowSeconds: s.params.windowMs / 1000,
        maxMovePerBatchPercent: Number(s.params.maxBatchMoveBps) / 100,
        cooldownSeconds: s.params.cooldownMs / 1000,
        clearerFeeAda: units(s.params.clearerFeeLovelace),
        maxOrdersPerBatch: s.params.maxOrdersPerBatch,
      },
    });
  });

  server.registerTool("list_orders", {
    title: "Waiting orders",
    description: "Orders at the pool, oldest first. An expired one can no longer trade; anyone can refund it to its owner.",
    annotations: read,
  }, async () => {
    const { orders } = await chain.snapshot();
    return json([...orders].sort((a, b) => a.submittedAt - b.submittedAt).map((o) => ({
      ref: o.ref,
      side: o.side === "SellA" ? "sell" : "buy",
      amountIn: units(o.amountIn),
      minOut: units(o.minOut),
      deadline: new Date(o.deadline).toISOString(),
      expired: o.deadline <= Date.now(),
    })));
  });

  server.registerTool("quote", {
    title: "Quote an order",
    description: "What an order would receive in the next batch together with the orders already waiting, and the worst case while the breaker holds (a safe minOut).",
    inputSchema: { side, amount },
    annotations: read,
  }, async (a) => {
    const s = await chain.snapshot();
    const q = quoteOrder({ ra: s.ra, rb: s.rb }, { num: s.state.pRefNum, den: s.state.pRefDen }, s.orders,
      { side: toSide(a.side), amountIn: base(a.amount) }, s.params, Date.now());
    return json({
      receives: a.side === "sell" ? "USDM" : "ADA",
      priceNow: q.spot,
      fitsNextBatch: q.fitsNextBatch,
      expectedPrice: q.expectedPrice,
      expectedOut: q.expectedOut === null ? null : units(q.expectedOut),
      safeMinOut: units(q.worstCaseOut),
      note: q.fitsNextBatch
        ? "An estimate: orders that arrive before the batch clears change the shared price."
        : "Too large for the next batch under the breaker, or behind orders that fill it. It would wait; split it into smaller orders if it is too large on its own.",
    });
  });

  server.registerTool("simulate_herd", {
    title: "Simulate a herd",
    description: "Offline model, no transaction: many agents sell at once. Compares a normal pool, which fills them one by one, with Herd Breaker.",
    inputSchema: {
      agents: z.number().int().min(1).max(100).default(10),
      adaEach: z.number().positive().max(1_000_000).default(5_000),
      poolAda: z.number().positive().max(1_000_000_000).default(1_000_000),
      poolUsdm: z.number().positive().max(1_000_000_000).default(400_000),
      arbitrageHalfLifeSeconds: z.number().min(0).max(86_400).default(30)
        .describe("Model assumption: arbitrage closes half the price gap this often. 0 = no arbitrage"),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (a) => {
    const orders: OrderLike[] = Array.from({ length: a.agents }, (_, i) => ({
      side: "SellA", amountIn: base(a.adaEach), minOut: 1n, submittedAt: i, deadline: 1e15,
    }));
    const r = compare({ ra: base(a.poolAda), rb: base(a.poolUsdm) }, orders, DEFAULT_PARAMS, a.arbitrageHalfLifeSeconds * 1000);
    const filled = r.herd.prices.filter((p) => p !== null).length;
    return json({
      startPrice: r.startPrice,
      normalPool: { worstPrice: r.sequential.worst, averagePrice: r.sequential.avg, deepestDropPercent: r.sequential.maxDropPct },
      herdBreaker: filled === 0 ? { filledOrders: 0 } : {
        filledOrders: filled, worstPrice: r.herd.worst, averagePrice: r.herd.avg,
        deepestDropPercent: r.herd.maxDropPct, batches: r.herd.windows.length, seconds: r.herd.totalMs / 1000,
      },
      assumption: a.arbitrageHalfLifeSeconds === 0
        ? "No arbitrage between batches."
        : `Arbitrage closes half the gap to the start price every ${a.arbitrageHalfLifeSeconds} s. Without it, the average price is about the same in both pools.`,
      ...(filled < a.agents ? { note: "Some orders are too large for the breaker in this pool and stay unfilled." } : {}),
    });
  });

  server.registerTool("build_order", {
    title: "Prepare an order",
    description: "Build an UNSIGNED order transaction for a wallet address. This server holds no keys and submits nothing: the owner must review, sign and submit it. Uses the breaker's worst case as minOut unless one is given.",
    inputSchema: {
      address: z.string().regex(/^addr_test1[a-z0-9]{40,}$/, "a preprod bech32 address (addr_test1…)").describe("The address that pays for and owns the order"),
      side,
      amount,
      minOut: z.number().positive().optional().describe("Least to accept, in the token received"),
      deadlineMinutes: z.number().min(5).max(1440).default(60),
    },
    annotations: read,
  }, async (a) => {
    const s = await chain.snapshot();
    if (s.params.pauseOrders) throw new Error("Orders are paused in the on-chain Settings.");
    const amountIn = base(a.amount);
    const q = quoteOrder({ ra: s.ra, rb: s.rb }, { num: s.state.pRefNum, den: s.state.pRefDen }, s.orders,
      { side: toSide(a.side), amountIn }, s.params, Date.now());
    const minOut = a.minOut === undefined ? q.worstCaseOut : base(a.minOut);
    if (minOut <= 0n) throw new Error("The amount is too small to receive anything.");
    const deadline = Date.now() + a.deadlineMinutes * 60_000;
    const built = await chain.buildOrder(a.address, { side: toSide(a.side), amountIn, minOut, deadline }, s.params.clearerFeeLovelace);
    return json({
      status: "unsigned: nothing was sent",
      order: { side: a.side, amountIn: a.amount, minOut: units(minOut), deadline: new Date(deadline).toISOString() },
      txHash: built.txHash,
      unsignedTxCbor: built.tx,
      signInBrowser: `${chain.appUrl}/#/pool?side=${a.side}&amount=${a.amount}&min=${units(minOut)}&minutes=${a.deadlineMinutes}`,
    });
  });

  return server;
}
