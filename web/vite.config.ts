import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative asset URLs, so the build works from any path (a gno.land link, a subfolder, a file share).
  base: './',
  resolve: {
    // tm2-js-client imports Node's crypto for randomFillSync only; the shim maps it to WebCrypto.
    alias: [{ find: /^crypto$/, replacement: fileURLToPath(new URL('./src/chain/crypto-shim.ts', import.meta.url)) }],
  },
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
