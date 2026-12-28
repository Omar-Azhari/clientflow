import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { Ctx } from '../common/context';
import { pageArgs, type Page } from '../common/validation';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import { auditEvents } from '../db/schema';

export type Actor =
  | { type: 'user'; userId: string; label: string }
  | { type: 'client'; label: string }
  | { type: 'system'; label?: string }
  | { type: 'webhook'; label: string };

export function userActor(ctx: Ctx): Actor {
  return { type: 'user', userId: ctx.userId, label: ctx.userName };
}

export interface AuditInput {
  organizationId: string;
  actor: Actor;
  action: string;
  entityType: string;
  entityId?: string | null;
  enquiryId?: string | null;
  summary: string;
  data?: Record<string, unknown>;
  requestId?: string;
}

const SENSITIVE = /pass(word)?|token|secret|authorization|cookie|signature|card/i;

/** Remove anything that looks like a credential before it reaches the audit log. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE.test(k) ? '[redacted]' : redact(v, depth + 1);
  }
  return out;
}

export interface AuditEventView {
  id: string;
  actorType: string;
  actorLabel: string;
  action: string;
  entityType: string;
  entityId: string | null;
  enquiryId: string | null;
  summary: string;
  data: Record<string, unknown>;
  createdAt: Date;
}

@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Always called inside the same transaction as the change it describes. */
  async record(tx: DbOrTx, input: AuditInput): Promise<void> {
    await tx.insert(auditEvents).values({
      organizationId: input.organizationId,
      actorType: input.actor.type,
      actorUserId: input.actor.type === 'user' ? input.actor.userId : null,
      actorLabel: input.actor.label ?? 'System',
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      enquiryId: input.enquiryId ?? null,
      summary: input.summary,
      data: (redact(input.data ?? {}) as Record<string, unknown>) ?? {},
      requestId: input.requestId ?? null,
    });
  }

  async list(
    ctx: Ctx,
    q: { entityType?: string; entityId?: string; action?: string; page?: number; pageSize?: number },
  ): Promise<Page<AuditEventView>> {
    const { limit, offset, page, pageSize } = pageArgs(q);
    const where: SQL[] = [eq(auditEvents.organizationId, ctx.orgId)];
    if (q.entityType) where.push(eq(auditEvents.entityType, q.entityType));
    if (q.entityId) where.push(eq(auditEvents.entityId, q.entityId));
    if (q.action) where.push(sql`${auditEvents.action} like ${q.action.replace(/[%_]/g, '') + '%'}`);
    const [rows, [totalRow]] = await Promise.all([
      this.db
        .select({
          id: auditEvents.id,
          actorType: auditEvents.actorType,
          actorLabel: auditEvents.actorLabel,
          action: auditEvents.action,
          entityType: auditEvents.entityType,
          entityId: auditEvents.entityId,
          enquiryId: auditEvents.enquiryId,
          summary: auditEvents.summary,
          data: auditEvents.data,
          createdAt: auditEvents.createdAt,
        })
        .from(auditEvents)
        .where(and(...where))
        .orderBy(desc(auditEvents.createdAt))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(auditEvents)
        .where(and(...where)),
    ]);
    return { data: rows, page, pageSize, total: totalRow?.n ?? 0 };
  }
}
