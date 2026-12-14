import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) {
  throw new Error(
    'TEST_DATABASE_URL is not set: start the test Postgres with pnpm --filter @skill-scope/web test-db and set TEST_DATABASE_URL',
  );
}

export default defineConfig({
  testDir: './e2e',
  reporter: 'list',
  use: { baseURL: 'http://localhost:3000' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // Migrates, seeds, then serves server.ts in dev mode, Runtime WebSocket included.
    command: 'pnpm dev:server',
    url: 'http://localhost:3000/login',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      DATABASE_URL: databaseUrl,
      // Test-only, made on each run: nothing is committed.
      AUTH_SECRET: randomBytes(32).toString('base64url'),
      USE_MOCK: '',
    },
  },
});
