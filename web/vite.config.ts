import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative asset URLs, so the build works from any path (a gno.land link, a subfolder, a file share).
  base: './',
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
