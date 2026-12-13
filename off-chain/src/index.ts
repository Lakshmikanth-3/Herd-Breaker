// Library entry point: framework-agnostic core, safe for a browser bundle.
//
//   import { HerdBreaker, HerdSettingsInstance, compare } from "herd-breaker-off-chain";
//
// Node-only helpers (env, wallet from mnemonic, deployment files) live behind
// the "herd-breaker-off-chain/node" subpath.
export * from "./herd.js";
export * from "./math.js";
export * from "./quote.js";
export * from "./settings.js";
