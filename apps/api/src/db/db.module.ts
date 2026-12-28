import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { config } from '../config';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;

export const DB = Symbol('DB');
export const PG_POOL = Symbol('PG_POOL');

export function createPool(url = config().databaseUrl): Pool {
  return new Pool({
    connectionString: url,
    max: Number(process.env.PG_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    // Fail a request rather than hang forever if the database is unreachable.
    connectionTimeoutMillis: 5_000,
    statement_timeout: 15_000,
    application_name: 'clientflow',
    // Business-day maths always names a zone explicitly; pin the session zone so
    // text output and implicit casts never depend on the database host's locale.
    options: '-c TimeZone=UTC',
  });
}

export function createDb(pool: Pool): Db {
  return drizzle(pool, { schema });
}

@Injectable()
class PoolLifecycle implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}
  async onApplicationShutdown(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }
}

@Global()
@Module({
  providers: [
    { provide: PG_POOL, useFactory: () => createPool() },
    { provide: DB, inject: [PG_POOL], useFactory: (pool: Pool) => createDb(pool) },
    PoolLifecycle,
  ],
  exports: [DB, PG_POOL],
})
export class DbModule {}
