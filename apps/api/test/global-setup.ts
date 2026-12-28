/**
 * Runs once before the API test files: wipes the *test* database and applies
 * the real migrations, so every run starts from the production schema.
 *
 * Refuses to touch any database whose name does not end in `_test`.
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { resolve } from 'node:path';
import pg from 'pg';
import { TEST_DATABASE_URL } from './env';

export default async function setup(): Promise<void> {
  const name = new URL(TEST_DATABASE_URL).pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to reset "${name}": the test database name must end in _test.`);
  }
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
  try {
    await pool.query(
      'drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;',
    );
    await migrate(drizzle(pool), { migrationsFolder: resolve(__dirname, '../drizzle') });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Could not prepare the test database at ${TEST_DATABASE_URL.replace(/:[^:@/]+@/, ':***@')}: ${message}\n` +
        'Start PostgreSQL first (npm run db:start) or set TEST_DATABASE_URL.',
    );
  } finally {
    await pool.end();
  }
}
