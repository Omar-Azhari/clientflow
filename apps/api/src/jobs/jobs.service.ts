import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { hostname } from 'node:os';
import { config } from '../config';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import { jobs } from '../db/schema';
import { ClockService } from '../infra/clock.service';

export interface JobRecord {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  timeoutMs: number;
  organizationId: string | null;
}

export type JobHandler = (job: JobRecord, signal: AbortSignal) => Promise<void>;

/** Raised by a handler to stop retrying (bad input that will never succeed). */
export class PermanentJobError extends Error {}

export interface EnqueueInput {
  type: string;
  payload: Record<string, unknown>;
  organizationId?: string | null;
  runAt?: Date;
  dedupeKey?: string;
  maxAttempts?: number;
  timeoutMs?: number;
}

@Injectable()
export class JobRegistry {
  private readonly handlers = new Map<string, JobHandler>();

  register(type: string, handler: JobHandler): void {
    this.handlers.set(type, handler);
  }

  get(type: string): JobHandler | undefined {
    return this.handlers.get(type);
  }
}

/**
 * Transactional outbox + queue on PostgreSQL. Callers enqueue inside their
 * business transaction, so a job exists if and only if the change committed.
 */
@Injectable()
export class JobsService {
  async enqueue(tx: DbOrTx, input: EnqueueInput): Promise<string | null> {
    const [row] = await tx
      .insert(jobs)
      .values({
        type: input.type,
        payload: input.payload,
        organizationId: input.organizationId ?? null,
        runAt: input.runAt ?? new Date(),
        dedupeKey: input.dedupeKey ?? null,
        maxAttempts: input.maxAttempts ?? 6,
        timeoutMs: input.timeoutMs ?? 30_000,
      })
      .onConflictDoNothing({ target: jobs.dedupeKey })
      .returning({ id: jobs.id });
    return row?.id ?? null;
  }

  /** Cancel a not-yet-run job (e.g. a reminder that is no longer needed). */
  async cancel(tx: DbOrTx, jobId: string): Promise<void> {
    await tx
      .update(jobs)
      .set({ status: 'done', lastError: 'cancelled', completedAt: new Date() })
      .where(and(eq(jobs.id, jobId), eq(jobs.status, 'pending')));
  }
}

export function backoffMs(attempt: number): number {
  const base = 5_000 * 2 ** Math.max(0, attempt - 1);
  const capped = Math.min(base, 60 * 60_000);
  const jitter = capped * 0.2 * (Math.random() * 2 - 1);
  return Math.round(capped + jitter);
}

@Injectable()
export class JobRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('JobRunner');
  private readonly workerId = `${hostname()}:${process.pid}`;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;
  private stopping = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: JobRegistry,
    private readonly clock: ClockService,
  ) {}

  onApplicationBootstrap(): void {
    if (
      process.env.CLIENTFLOW_PROCESS === 'worker' ||
      (config().runWorkerInline && process.env.NODE_ENV !== 'test')
    ) {
      this.start(config().workerPollMs);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stop();
  }

  start(pollMs: number): void {
    if (this.timer) return;
    this.logger.log(`Job runner started (${this.workerId}, poll ${pollMs}ms)`);
    const tick = async () => {
      if (this.stopping) return;
      try {
        this.running = this.runDue(10);
        const result = (await this.running) as { processed: number };
        // Drain quickly when there is a backlog, otherwise wait for the next poll.
        this.timer = setTimeout(tick, result.processed > 0 ? 50 : pollMs);
      } catch (err) {
        this.logger.error({ err }, 'Job runner tick failed');
        this.timer = setTimeout(tick, pollMs * 5);
      } finally {
        this.running = null;
      }
    };
    this.timer = setTimeout(tick, 10);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.running) await this.running.catch(() => undefined);
  }

  /** Claim and run due jobs once. Safe to call from several processes at the same time. */
  async runDue(limit = 25): Promise<{ processed: number; succeeded: number; failed: number }> {
    const now = await this.clock.refresh(true);
    // Jobs whose worker died mid-run become visible again after five minutes.
    await this.db.execute(
      sql`update jobs set status = 'pending', locked_at = null, locked_by = null
          where status = 'running' and locked_at < now() - interval '5 minutes'`,
    );
    const claimed = await this.db.execute<{
      id: string;
      type: string;
      payload: Record<string, unknown>;
      attempts: number;
      max_attempts: number;
      timeout_ms: number;
      organization_id: string | null;
    }>(sql`
      update jobs set status = 'running', locked_at = now(), locked_by = ${this.workerId}, attempts = attempts + 1
      where id in (
        select id from jobs
        where status = 'pending' and run_at <= ${now.toISOString()}::timestamptz
        order by run_at
        limit ${limit}
        for update skip locked
      )
      returning id, type, payload, attempts, max_attempts, timeout_ms, organization_id`);

    let succeeded = 0;
    let failed = 0;
    for (const row of claimed.rows) {
      const job: JobRecord = {
        id: row.id,
        type: row.type,
        payload: row.payload,
        attempts: row.attempts,
        maxAttempts: row.max_attempts,
        timeoutMs: row.timeout_ms,
        organizationId: row.organization_id,
      };
      const ok = await this.execute(job);
      if (ok) succeeded += 1;
      else failed += 1;
    }
    return { processed: claimed.rows.length, succeeded, failed };
  }

  private async execute(job: JobRecord): Promise<boolean> {
    const handler = this.registry.get(job.type);
    const controller = new AbortController();
    let timeout: NodeJS.Timeout | undefined;
    try {
      if (!handler) throw new PermanentJobError(`No handler registered for job type "${job.type}"`);
      await Promise.race([
        handler(job, controller.signal),
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            controller.abort();
            reject(new Error(`Timed out after ${job.timeoutMs}ms`));
          }, job.timeoutMs);
        }),
      ]);
      await this.db
        .update(jobs)
        .set({ status: 'done', completedAt: new Date(), lastError: null, lockedAt: null, lockedBy: null })
        .where(eq(jobs.id, job.id));
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const permanent = err instanceof PermanentJobError;
      const dead = permanent || job.attempts >= job.maxAttempts;
      const nextRun = new Date(this.clock.now().getTime() + backoffMs(job.attempts));
      await this.db
        .update(jobs)
        .set({
          status: dead ? 'dead' : 'pending',
          lastError: message.slice(0, 2000),
          runAt: dead ? undefined : nextRun,
          lockedAt: null,
          lockedBy: null,
          completedAt: dead ? new Date() : null,
        })
        .where(eq(jobs.id, job.id));
      this.logger.warn(
        { jobId: job.id, type: job.type, attempt: job.attempts, dead, error: message },
        'Job failed',
      );
      return false;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}
