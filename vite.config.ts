import { defineConfig } from 'vite';

export default defineConfig({
  // satellite.js 7 bundles an optional WASM build that uses top-level await; ES-module workers
  // support it (the default IIFE worker format does not).
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1000 },
});
