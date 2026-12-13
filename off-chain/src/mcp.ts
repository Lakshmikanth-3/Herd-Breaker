#!/usr/bin/env node
// Herd Breaker MCP server over stdio, on the live preprod pool:
//
//   node dist/mcp.js
//
// Needs no key and no wallet. KOIOS_TOKEN is optional (higher rate limits).
// stdout carries the protocol, so any log goes to stderr.
console.log = console.error;

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { KoiosProvider } from "@meshsdk/core";

import { PREPROD } from "./deployments.js";
import { HerdBreaker } from "./herd.js";
import { createHerdMcpServer, type HerdChain } from "./mcp-server.js";
import { HerdSettingsInstance } from "./settings.js";

const network = "preprod" as const;
// Koios answers 403 to an empty token, so pass one only when it is set.
const token = process.env.KOIOS_TOKEN;
const provider = token ? new KoiosProvider(network, token) : new KoiosProvider(network);

// A wallet that can only say where it lives: Mesh reads its UTxOs from the
// chain, and it has no way to sign.
const watchOnly = (address: string) => ({ getChangeAddress: async () => address });
const clientFor = (address: string) =>
  new HerdBreaker({ provider, network, wallet: watchOnly(address), networkId: 0 });

const herd = clientFor("");
const settings = new HerdSettingsInstance({ provider, network, wallet: watchOnly(""), deployment: PREPROD.settings });

const chain: HerdChain = {
  network,
  appUrl: "https://herd-breaker.vercel.app",
  async snapshot() {
    const [{ params }, pool] = await Promise.all([settings.read(), herd.readPool(PREPROD.pool)]);
    const orders = await herd.listOrders(PREPROD.pool, params.clearerFeeLovelace);
    return {
      state: pool.state, ra: pool.ra, rb: pool.rb, params,
      orders: orders.map((o) => ({ ...o, ref: `${o.utxo.input.txHash}#${o.utxo.input.outputIndex}` })),
      nextClearAt: herd.nextClearAt(pool.state, params),
    };
  },
  async buildOrder(address, order, clearerFee) {
    const built = await clientFor(address).placeOrder(PREPROD.pool, order, clearerFee);
    return { tx: built.tx, txHash: built.txHash };
  },
};

await createHerdMcpServer(chain).connect(new StdioServerTransport());
