import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // better-sqlite3 is a native addon: run test files in child processes, not worker
    // threads, where a native crash takes the whole run down with no summary.
    pool: 'forks',
    include: ['tests/**/*.spec.ts'],
    exclude: ['tests/adapters/browser.spec.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/adapters/browser/**'],
    },
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
