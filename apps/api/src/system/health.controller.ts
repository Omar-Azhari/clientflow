import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { sql } from 'drizzle-orm';
import { config } from '../config';
import { Public } from '../common/context';
import { AppError } from '../common/errors';
import { DB, type Db } from '../db/db.module';

@ApiTags('health')
@Controller('health')
@Public()
@SkipThrottle()
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Process is up. Used by container liveness checks. */
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  /** Ready to serve: database reachable and migrated. Reports queue backlog for operators. */
  @Get('ready')
  async ready() {
    try {
      const result = await this.db.execute<{ migrations: string; pending: string; dead: string }>(sql`
        select (select count(*) from drizzle.__drizzle_migrations) as migrations,
               (select count(*) from jobs where status = 'pending' and run_at < now() - interval '5 minutes') as pending,
               (select count(*) from jobs where status = 'dead') as dead`);
      const row = result.rows[0]!;
      return {
        status: 'ok',
        database: 'ok',
        migrations: Number(row.migrations),
        jobs: { overdue: Number(row.pending), dead: Number(row.dead) },
        paymentProvider: config().paymentProvider,
        emailProvider: config().emailProvider,
        demoMode: config().demoMode,
      };
    } catch {
      throw new AppError(503, 'NOT_READY', 'Database unavailable or not migrated');
    }
  }
}
