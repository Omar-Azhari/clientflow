import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
import { TEST_ENV } from './test/env';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    env: TEST_ENV,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // Test files share one PostgreSQL database and one port; each file creates its own tenants.
    fileParallelism: false,
  },
  // Nest relies on decorator metadata, which esbuild does not emit; SWC does.
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
