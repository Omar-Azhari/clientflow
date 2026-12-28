import { Inject, Injectable } from '@nestjs/common';
import type { JobView, Paginated, WebhookEventView } from '@clientflow/shared';
import { and, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { AuditService, userActor } from '../audit/audit.service';
import type { Ctx } from '../common/context';
import { notFound, unprocessable } from '../common/errors';
import { pageArgs } from '../common/validation';
import { DB, type Db } from '../db/db.module';
import { jobs, paymentAttempts, webhookEvents } from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { JobRunner } from '../jobs/jobs.service';

/** Operator views over the queue and webhook inbox, scoped to the caller's organisation. */
@Injectable()
export class OpsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly runner: JobRunner,
  ) {}

  async jobs(
    ctx: Ctx,
    q: { status?: string; page?: number; pageSize?: number },
  ): Promise<Paginated<JobView>> {
    const { limit, offset, page, pageSize } = pageArgs(q);
    const where: SQL[] = [eq(jobs.organizationId, ctx.orgId)];
    if (q.status) where.push(sql`${jobs.status} = ${q.status}`);
    const [rows, [total]] = await Promise.all([
      this.db
        .select()
        .from(jobs)
        .where(and(...where))
        .orderBy(desc(jobs.createdAt))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(jobs)
        .where(and(...where)),
    ]);
    return {
      data: rows.map((j) => ({
        id: j.id,
        type: j.type,
        status: j.status,
        attempts: j.attempts,
        maxAttempts: j.maxAttempts,
        runAt: j.runAt,
        lastError: j.lastError,
        createdAt: j.createdAt,
        completedAt: j.completedAt,
      })),
      page,
      pageSize,
      total: total?.n ?? 0,
    };
  }

  /** Give a dead job a fresh set of attempts. */
  async retryJob(ctx: Ctx, id: string): Promise<JobView> {
    return this.db.transaction(async (tx) => {
      const [job] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.organizationId, ctx.orgId), eq(jobs.id, id)))
        .for('update');
      if (!job) throw notFound('Job');
      if (job.status !== 'dead') throw unprocessable('NOT_DEAD', 'Only a failed (dead) job can be retried.');
      const [row] = await tx
        .update(jobs)
        .set({
          status: 'pending',
          attempts: 0,
          runAt: this.clock.now(),
          completedAt: null,
          lastError: `Retried by ${ctx.userName}; last error: ${job.lastError ?? 'none'}`.slice(0, 2000),
        })
        .where(eq(jobs.id, id))
        .returning();
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'job.retried',
        entityType: 'job',
        entityId: id,
        summary: `Retried failed ${job.type} job`,
        requestId: ctx.requestId,
      });
      return { ...row!, runAt: row!.runAt, createdAt: row!.createdAt } as JobView;
    });
  }

  /**
   * Webhook events visible to an organisation: those already attributed to
   * it, plus unattributed ones whose checkout reference belongs to it.
   */
  async webhooks(ctx: Ctx, q: { page?: number; pageSize?: number }): Promise<Paginated<WebhookEventView>> {
    const { limit, offset, page, pageSize } = pageArgs(q);
    const refs = this.db
      .select({ ref: paymentAttempts.providerRef })
      .from(paymentAttempts)
      .where(eq(paymentAttempts.organizationId, ctx.orgId));
    const where = or(
      eq(webhookEvents.organizationId, ctx.orgId),
      and(
        sql`${webhookEvents.organizationId} is null`,
        inArray(sql`${webhookEvents.payload} -> 'normalized' ->> 'attemptRef'`, refs),
      ),
    );
    const [rows, [total]] = await Promise.all([
      this.db
        .select()
        .from(webhookEvents)
        .where(where)
        .orderBy(desc(webhookEvents.receivedAt))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(webhookEvents)
        .where(where),
    ]);
    return {
      data: rows.map((w) => ({
        id: w.id,
        provider: w.provider,
        eventId: w.eventId,
        type: w.type,
        status: w.status,
        statusReason: w.statusReason,
        deliveries: w.deliveries,
        receivedAt: w.receivedAt,
        processedAt: w.processedAt,
        eventCreatedAt: w.eventCreatedAt,
      })),
      page,
      pageSize,
      total: total?.n ?? 0,
    };
  }

  /** Run due jobs now (demo/ops convenience: the worker does this every second anyway). */
  runDue() {
    return this.runner.runDue(50);
  }
}
