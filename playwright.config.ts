import { defineConfig } from '@playwright/test';

// Boots both the mock bridge (7173) and the web dev server (5173) via
// Vite. The web app's Vite proxy forwards /ws to 7173, so nothing else
// needs to know it's a test run.
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:19174',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 8_000,
    navigationTimeout: 15_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
  webServer: [
    {
      command: 'PORT=19173 node tests/e2e/mock-bridge.mjs',
      port: 19173,
      timeout: 10_000,
      reuseExistingServer: false,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      command:
        'cd apps/web && pnpm exec vite --config vite.e2e.config.ts',
      port: 19174,
      timeout: 60_000,
      reuseExistingServer: false,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
