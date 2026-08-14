import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'tests/unit/**/*.test.ts',
      'tests/unit/**/*.test.tsx',
      // Plugin packages own their own tests under packages/**/tests.
      'packages/**/tests/*.test.ts',
    ],
    environment: 'node',
  },
});
