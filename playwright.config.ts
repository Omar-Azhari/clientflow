import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests run a production build of the web app against the compiled
 * API and a freshly reset and seeded `clientflow_e2e` database.
 *
 *   npm run build            # shared, API and web (the web build must know the API address, see below)
 *   npm run e2e
 *
 * The web app's /api rewrite is fixed when Next builds, so the E2E web build is
 * made with API_INTERNAL_URL pointing at the E2E API (port 4100). Set
 * E2E_SKIP_BUILD=1 to reuse an existing E2E build while iterating on tests.
 */
const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3300';
const API_PORT = process.env.E2E_API_PORT ?? '4100';
const WEB_PORT = new URL(BASE_URL).port || '3300';
const next = 'node node_modules/next/dist/bin/next';

export default defineConfig({
  testDir: './e2e',
  // The flows share one seeded studio and the demo clock, so run them one at a time.
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: BASE_URL,
    timezoneId: 'Australia/Melbourne',
    locale: 'en-AU',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Locally, use the installed Microsoft Edge or Chrome when Playwright's own browsers are not downloaded.
    ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}),
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
  ],
  webServer: [
    {
      command: 'node scripts/e2e-api.mjs',
      url: `http://127.0.0.1:${API_PORT}/api/health/ready`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { E2E_API_PORT: API_PORT, E2E_BASE_URL: BASE_URL },
    },
    {
      command: process.env.E2E_SKIP_BUILD
        ? `${next} start apps/web --port ${WEB_PORT}`
        : `${next} build apps/web && ${next} start apps/web --port ${WEB_PORT}`,
      url: `${BASE_URL}/login`,
      reuseExistingServer: false,
      timeout: 300_000,
      env: { API_INTERNAL_URL: `http://127.0.0.1:${API_PORT}`, NEXT_TELEMETRY_DISABLED: '1' },
    },
  ],
});
