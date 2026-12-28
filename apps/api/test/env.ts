/** Environment shared by the global setup and every API test worker. */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://clientflow:clientflow@localhost:54320/clientflow_test';

export const TEST_PORT = Number(process.env.TEST_API_PORT ?? 4555);

export const TEST_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: TEST_DATABASE_URL,
  PORT: String(TEST_PORT),
  // The web origin the CSRF check compares against; tests send no Origin unless they test it.
  APP_URL: 'http://localhost:3999',
  // The simulator delivers its signed webhooks to this address: the test server itself.
  API_INTERNAL_URL: `http://127.0.0.1:${TEST_PORT}`,
  LOG_LEVEL: 'silent',
  DEMO_MODE: 'true',
  EMAIL_PROVIDER: 'preview',
  PAYMENT_PROVIDER: 'simulator',
  SIMULATOR_WEBHOOK_SECRET: 'whsec_test_only',
  RATE_LIMIT_DISABLED: 'true',
  RUN_WORKER_INLINE: 'false',
};
