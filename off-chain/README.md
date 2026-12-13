# herd-breaker-off-chain

TypeScript SDK, CLI and MCP server for [Herd Breaker](https://github.com/Lakshmikanth-3/Herd-Breaker), a Cardano pool that clears every order in a window at one price and limits how far the price can move. Preprod only, not audited.

## SDK

```ts
import { HerdBreaker, quoteOrder, worstCaseOut } from "herd-breaker-off-chain";   // browser-safe
import { compare } from "herd-breaker-off-chain/math";                            // pure math, no Mesh
import { createHerdFromEnv } from "herd-breaker-off-chain/node";                  // Node helpers
import { PREPROD } from "herd-breaker-off-chain/deployments";                     // the live pool
```

The guide is in [docs/agent-integration.md](https://github.com/Lakshmikanth-3/Herd-Breaker/blob/main/docs/agent-integration.md).

## MCP server

`herd-breaker-mcp` lets an AI assistant read the live pool, quote, simulate a herd, and prepare an **unsigned** order. It needs no key or wallet, and it never signs or submits.
