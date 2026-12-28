import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { resolve } from 'node:path';
import { createDb, createPool } from '../db/db.module';

export const MIGRATIONS_FOLDER = resolve(__dirname, '../../drizzle');

/** Apply pending migrations. Idempotent; safe to run on every deploy. */
export async function runMigrations(url?: string): Promise<void> {
  const pool = createPool(url);
  try {
    await migrate(createDb(pool), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  runMigrations()
    .then(() => console.log('Migrations applied.'))
    .catch((err) => {
      console.error('Migration failed:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
