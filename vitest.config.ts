import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // All test files share one PostgreSQL database and truncate it between tests,
    // so files must run one after another.
    fileParallelism: false,
    testTimeout: 60_000,
  },
});
