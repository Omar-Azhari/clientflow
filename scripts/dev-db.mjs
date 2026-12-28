#!/usr/bin/env node
/**
 * Local PostgreSQL without Docker.
 *
 * Runs real PostgreSQL 17 binaries from the `embedded-postgres` npm package,
 * keeps data in ./.data/pg, and creates the `clientflow` and `clientflow_test`
 * databases on first start. Stop with Ctrl+C.
 *
 * Usage: node scripts/dev-db.mjs            (foreground, keeps running)
 *        PG_PORT=54320 node scripts/dev-db.mjs
 *
 * If you already run PostgreSQL (Docker or native), skip this and set DATABASE_URL.
 */
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const port = Number(process.env.PG_PORT ?? 54320);
const dataDir = path.resolve(process.env.PG_DATA_DIR ?? '.data/pg');
const user = 'clientflow';
const password = 'clientflow';

const server = new EmbeddedPostgres({
  databaseDir: dataDir,
  user,
  password,
  port,
  persistent: true,
  onLog: () => {},
  onError: (message) => {
    const text = String(message);
    if (/ERROR|FATAL|PANIC/.test(text)) console.error(`[postgres] ${text.trim()}`);
  },
});

async function ensureDatabase(name) {
  const client = new pg.Client({ host: 'localhost', port, user, password, database: 'postgres' });
  await client.connect();
  try {
    const exists = await client.query('select 1 from pg_database where datname = $1', [name]);
    if (exists.rowCount === 0) {
      await client.query(`create database "${name}"`);
      console.log(`[dev-db] created database ${name}`);
    }
  } finally {
    await client.end();
  }
}

if (!fs.existsSync(path.join(dataDir, 'PG_VERSION'))) {
  console.log(`[dev-db] initialising cluster in ${dataDir}`);
  await server.initialise();
}
await server.start();
await ensureDatabase('clientflow');
await ensureDatabase('clientflow_test');
console.log(`[dev-db] PostgreSQL ready on postgres://${user}:${password}@localhost:${port}/clientflow`);

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log('[dev-db] stopping');
  await server.stop().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// Keep the process alive.
setInterval(() => {}, 1 << 30);
