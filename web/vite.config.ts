import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), '');
  // The dev key (VITE_DEV_MNEMONIC) is honoured only for the local gnodev preset. For any
  // other network it is removed before Vite builds import.meta.env, and the
  // __TB_DEV_MNEMONIC__ constant is "", so the dev-signer chunk is dropped as dead code.
  const local = (env.VITE_TB_NETWORK ?? 'onyx') === 'local';
  const devMnemonic = local ? (env.VITE_DEV_MNEMONIC ?? '') : '';
  if (!local) delete process.env.VITE_DEV_MNEMONIC;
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
