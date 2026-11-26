import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => {
  // All env (process and .env files), read here only: TB_DEV_MNEMONIC has no VITE_
  // prefix, so it never enters import.meta.env. It reaches the bundle only through
  // __TB_DEV_MNEMONIC__, and only for the local gnodev preset; for any other network
  // the constant is "" and the dev-signer chunk is dropped as dead code.
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), '');
  const local = (env.VITE_TB_NETWORK ?? 'onyx') === 'local';
  const devMnemonic = local ? (env.TB_DEV_MNEMONIC ?? '') : '';
  return {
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
    define: {
      __TB_DEV_MNEMONIC__: JSON.stringify(devMnemonic),
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  };
});
