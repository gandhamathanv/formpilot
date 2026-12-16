import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Default environment: node (facts pipeline tests with fake-indexeddb).
    // Detection tests override per-file with `// @vitest-environment happy-dom`.
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
