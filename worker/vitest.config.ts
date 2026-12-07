import { defineConfig } from 'vitest/config'

// Own config so vitest does not pick up the app's vite.config.ts one level up.
// Crypto and validation are plain WebCrypto/TS and run in Node; the Durable Object is
// exercised end to end with `wrangler dev` (scripts/e2e.mjs).
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
})
