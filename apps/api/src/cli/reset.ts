import { createPool } from '../db/db.module';
import { config } from '../config';
import { runMigrations } from './migrate';
import { runSeed } from './seed';

/** Drop everything, migrate and seed. Refuses to run in production. */
async function main(): Promise<void> {
  if (config().isProduction && !process.argv.includes('--i-understand-this-deletes-everything')) {
    throw new Error('db:reset is disabled in production.');
  }
  const pool = createPool();
  try {
    await pool.query(
      'drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;',
    );
  } finally {
    await pool.end();
  }
  await runMigrations();
  await runSeed();
}

main()
  .then(() => {
    console.log('Database reset, migrated and seeded.');
    process.exit(0);
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
