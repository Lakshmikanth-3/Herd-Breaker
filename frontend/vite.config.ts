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
  // Mesh's CBOR deps have circular CommonJS requires: keep Node's require order
  // in the production bundle, or a base class is still undefined when extended.
  // Same /koios forwarding as vercel.json, for `vite dev` and `vite preview`.
  server: { proxy: { "/koios": { target: "https://preprod.koios.rest", changeOrigin: true, rewrite: (p) => p.replace(/^\/koios/, "/api/v1") } } },
  preview: { proxy: { "/koios": { target: "https://preprod.koios.rest", changeOrigin: true, rewrite: (p) => p.replace(/^\/koios/, "/api/v1") } } },
  build: { target: "esnext", commonjsOptions: { strictRequires: true } },
});
