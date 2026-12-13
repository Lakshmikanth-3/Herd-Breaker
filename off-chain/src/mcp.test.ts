import { readFileSync } from "node:fs";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { PREPROD } from "./deployments.js";
import { createHerdMcpServer, type HerdChain } from "./mcp-server.js";
import { DEFAULT_PARAMS, type OrderLike, payout } from "./math.js";
import { quoteOrder, worstCaseOut } from "./quote.js";

const U = 1_000_000n;
const pool = { ra: 2_000n * U, rb: 800n * U };
const ref = { num: pool.rb, den: pool.ra };
const NOW = 1_800_000_000_000;

describe("quoteOrder", () => {
  it("never expects less than the worst case, on both sides", () => {
    for (const side of ["SellA", "BuyA"] as const) {
      for (const n of [1n, 3n, 7n, 11n]) {
        const q = quoteOrder(pool, ref, [], { side, amountIn: n * U }, DEFAULT_PARAMS, NOW);
        expect(q.fitsNextBatch).toBe(true);
        expect(q.expectedOut! >= q.worstCaseOut).toBe(true);
      }
    }
  });

  it("gives a worse price when other sellers are waiting", () => {
    const waiting: OrderLike[] = [{ side: "SellA", amountIn: 15n * U, minOut: 1n, submittedAt: 1, deadline: NOW + 3_600_000 }];
    const alone = quoteOrder(pool, ref, [], { side: "SellA", amountIn: 5n * U }, DEFAULT_PARAMS, NOW);
    const crowd = quoteOrder(pool, ref, waiting, { side: "SellA", amountIn: 5n * U }, DEFAULT_PARAMS, NOW);
    expect(crowd.expectedPrice!).toBeLessThan(alone.expectedPrice!);
  });

  it("says an order too big for the breaker has to wait", () => {
    const q = quoteOrder(pool, ref, [], { side: "SellA", amountIn: 500n * U }, DEFAULT_PARAMS, NOW);
    expect(q.fitsNextBatch).toBe(false);
    expect(q.expectedOut).toBeNull();
  });
});

async function connect(built: unknown[] = [], paused = false) {
  const chain: HerdChain = {
    network: "preprod",
    appUrl: "https://example.test",
    snapshot: async () => ({
      state: {
        assetA: PREPROD.pool.assetA, assetB: PREPROD.pool.assetB, orderHash: "",
        pRefNum: ref.num, pRefDen: ref.den, lastClear: 0, cooldownUntil: 0, lpSupply: pool.ra,
      },
      ...pool,
      params: { ...DEFAULT_PARAMS, pauseOrders: paused },
      orders: [],
      nextClearAt: 0,
    }),
    buildOrder: async (address, order, fee) => {
      built.push({ address, order, fee });
      return { tx: "84a0", txHash: "ab".repeat(32) };
    },
  };
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([createHerdMcpServer(chain).connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0]!.text;
    return { error: r.isError === true, text, data: r.isError ? null : JSON.parse(text) };
  };
  return { client, call };
}

const ADDRESS = "addr_test1" + "q".repeat(98);

describe("MCP server", () => {
  it("offers five tools, none that signs or submits", async () => {
    const { client } = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["build_order", "get_pool", "list_orders", "quote", "simulate_herd"]);
  });

  it("reads the pool and simulates the README example", async () => {
    const { call } = await connect();
    expect((await call("get_pool")).data.priceUsdmPerAda).toBeCloseTo(0.4, 9);
    const sim = (await call("simulate_herd")).data;
    expect(sim.normalPool.worstPrice).toBeCloseTo(0.3635, 4);
    expect(sim.herdBreaker.worstPrice).toBeCloseTo(0.3922, 4);
  });

  it("builds an unsigned order with the worst case as minOut", async () => {
    const built: { order: { minOut: bigint; amountIn: bigint } }[] = [];
    const { call } = await connect(built);
    const r = await call("build_order", { address: ADDRESS, side: "sell", amount: 5 });
    expect(r.data.status).toContain("unsigned");
    expect(built[0]!.order.amountIn).toBe(5n * U);
    expect(built[0]!.order.minOut).toBe(worstCaseOut(pool, "SellA", 5n * U, DEFAULT_PARAMS));
    expect(payout({ side: "SellA", amountIn: 5n * U }, 400_000_000_000n) > built[0]!.order.minOut).toBe(true);
  });

  it("refuses mainnet addresses, bad amounts and a paused pool", async () => {
    const built: unknown[] = [];
    const { call } = await connect(built);
    expect((await call("build_order", { address: "addr1" + "q".repeat(98), side: "sell", amount: 5 })).error).toBe(true);
    expect((await call("build_order", { address: ADDRESS, side: "sell", amount: -1 })).error).toBe(true);
    const paused = await connect(built, true);
    expect((await paused.call("build_order", { address: ADDRESS, side: "sell", amount: 5 })).error).toBe(true);
    expect(built).toEqual([]);
  });

  it("uses the same deployment as the live app", () => {
    expect(PREPROD).toEqual(JSON.parse(readFileSync("../frontend/public/deployment.preprod.json", "utf-8")));
  });
});
