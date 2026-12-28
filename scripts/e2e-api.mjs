#!/usr/bin/env node
/**
 * Starts the API for the Playwright suite against its own database.
 *
 * 1. Creates the `clientflow_e2e` database if it does not exist.
 * 2. Resets it: drops the schema, applies migrations, loads the demo seed.
 * 3. Runs the compiled API (with the inline worker) until Playwright stops it.
 *
 * Requires a built API (npm run build -w @clientflow/api) and a running PostgreSQL.
 */
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const databaseUrl =
  process.env.E2E_DATABASE_URL ?? 'postgres://clientflow:clientflow@localhost:54320/clientflow_e2e';
const dbName = new URL(databaseUrl).pathname.slice(1);
if (!dbName.endsWith('_e2e')) {
  console.error(`[e2e-api] Refusing to reset "${dbName}": the E2E database name must end in _e2e.`);
  process.exit(1);
}

const admin = new URL(databaseUrl);
admin.pathname = '/postgres';
const client = new pg.Client({ connectionString: admin.toString() });
await client.connect();
try {
  const exists = await client.query('select 1 from pg_database where datname = $1', [dbName]);
  if (exists.rowCount === 0) await client.query(`create database "${dbName}"`);
} finally {
  await client.end();
}

const env = {
  ...process.env,
  NODE_ENV: 'development',
  DATABASE_URL: databaseUrl,
  PORT: process.env.E2E_API_PORT ?? '4100',
  APP_URL: process.env.E2E_BASE_URL ?? 'http://localhost:3300',
  API_INTERNAL_URL: `http://127.0.0.1:${process.env.E2E_API_PORT ?? '4100'}`,
  DEMO_MODE: 'true',
  PAYMENT_PROVIDER: 'simulator',
  EMAIL_PROVIDER: 'preview',
  RUN_WORKER_INLINE: 'true',
  WORKER_POLL_MS: '500',
  LOG_LEVEL: 'warn',
};

const reset = spawnSync(process.execPath, [path.join(root, 'apps/api/dist/cli/reset.js')], {
  env,
  stdio: 'inherit',
});
if (reset.status !== 0) process.exit(reset.status ?? 1);

const api = spawn(process.execPath, [path.join(root, 'apps/api/dist/main.js')], { env, stdio: 'inherit' });
const stop = () => api.kill();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
api.on('exit', (code) => process.exit(code ?? 0));
