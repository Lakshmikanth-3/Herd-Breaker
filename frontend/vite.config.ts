import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";

// Mesh (wallet + tx building) needs WASM and a few Node globals in the
// browser. The Herd Lab only imports the pure `herd-breaker-off-chain/math`.
export default defineConfig({
  plugins: [react(), wasm(), nodePolyfills({ include: ["buffer", "crypto", "stream", "util"] })],
  // The off-chain package is linked (file:../off-chain): use one copy of Mesh
  // and the contracts-library, from this package, so the polyfills apply.
  resolve: { dedupe: ["@meshsdk/core", "@contracts-library/meshjs"] },
  build: { target: "esnext" },
});
