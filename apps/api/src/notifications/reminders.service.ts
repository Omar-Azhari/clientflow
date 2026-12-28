import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { AutomationRuleView, Paginated, ReminderView, TemplateKey } from '@clientflow/shared';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { AuditService, userActor } from '../audit/audit.service';
import type { Ctx } from '../common/context';
import { badRequest, notFound } from '../common/errors';
import { pageArgs } from '../common/validation';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import {
  automationRules,
  bookings,
  clients,
  enquiries,
  invoices,
  organizations,
  quotes,
  quoteVersions,
  reminders,
} from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { JobRegistry, JobsService, PermanentJobError, type JobRecord } from '../jobs/jobs.service';
import { PortalTokenService } from '../portal/portal-token.service';
import type { AutomationRuleDto } from '../tenants/tenants.dto';
import { EmailService } from './email.service';
import { bookingValues, invoiceValues, quoteValues, studioValues } from './message-values';

type ReminderKind = 'follow_up' | 'invoice_due' | 'quote_follow_up' | 'booking_start';
type Trigger = 'quote_sent' | 'invoice_due' | 'booking_start';

const TRIGGER_KIND: Record<Trigger, { kind: ReminderKind; targetType: string }> = {
  quote_sent: { kind: 'quote_follow_up', targetType: 'quote' },
  invoice_due: { kind: 'invoice_due', targetType: 'invoice' },
  booking_start: { kind: 'booking_start', targetType: 'booking' },
};

export interface ScheduleInput {
  organizationId: string;
  kind: ReminderKind;
  targetType: string;
  targetId: string;
  channel: 'email' | 'internal';
  templateKey?: TemplateKey | null;
  dueAt: Date;
  note?: string | null;
  automationRuleId?: string | null;
  createdBy?: string | null;
}

/**
 * Reminders are rows people can see and cancel; each one owns a job that
 * fires at `due_at` (business time, so the demo clock can advance it). When a
 * reminder fires it re-checks its condition (is the invoice still unpaid? is
 * the quote still open?) and records "skipped" with a reason instead of
 * sending something stale.
 */
@Injectable()
export class RemindersService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: JobsService,
    private readonly registry: JobRegistry,
    private readonly email: EmailService,
    private readonly portal: PortalTokenService,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.registry.register('reminder.fire', (job) => this.fire(job));
  }

  async schedule(tx: DbOrTx, input: ScheduleInput): Promise<string> {
    const [row] = await tx
      .insert(reminders)
      .values({
        organizationId: input.organizationId,
        kind: input.kind,
        targetType: input.targetType,
        targetId: input.targetId,
        channel: input.channel,
        templateKey: input.templateKey ?? null,
        dueAt: input.dueAt,
        note: input.note ?? null,
        automationRuleId: input.automationRuleId ?? null,
        createdBy: input.createdBy ?? null,
      })
      .returning({ id: reminders.id });
    const jobId = await this.jobs.enqueue(tx, {
      type: 'reminder.fire',
      payload: { reminderId: row!.id },
      organizationId: input.organizationId,
      runAt: input.dueAt,
      dedupeKey: `reminder:${row!.id}`,
    });
    await tx.update(reminders).set({ jobId }).where(eq(reminders.id, row!.id));
    return row!.id;
  }

  /** Fire automation rules for a business event. Reminders whose time has already passed are not created. */
  async onTrigger(
    tx: DbOrTx,
    input: {
      organizationId: string;
      trigger: Trigger;
      targetId: string;
      anchor: Date;
      createdBy?: string | null;
    },
  ): Promise<number> {
    const rules = await tx
      .select()
      .from(automationRules)
      .where(
        and(
          eq(automationRules.organizationId, input.organizationId),
          eq(automationRules.trigger, input.trigger),
          eq(automationRules.active, true),
        ),
      );
    const now = this.clock.now();
    let created = 0;
    for (const rule of rules) {
      const dueAt = new Date(input.anchor.getTime() + rule.offsetMinutes * 60_000);
      if (dueAt.getTime() <= now.getTime()) continue;
      const { kind, targetType } = TRIGGER_KIND[input.trigger];
      await this.schedule(tx, {
        organizationId: input.organizationId,
        kind,
        targetType,
        targetId: input.targetId,
        channel: 'email',
        templateKey: rule.templateKey as TemplateKey,
        dueAt,
        automationRuleId: rule.id,
        createdBy: input.createdBy,
      });
      created += 1;
    }
    return created;
  }

  async cancelForTarget(
    tx: DbOrTx,
    organizationId: string,
    targetType: string,
    targetId: string,
    reason: string,
  ): Promise<void> {
    const rows = await tx
      .update(reminders)
      .set({ status: 'cancelled', skipReason: reason })
      .where(
        and(
          eq(reminders.organizationId, organizationId),
          eq(reminders.targetType, targetType),
          eq(reminders.targetId, targetId),
          eq(reminders.status, 'scheduled'),
        ),
      )
      .returning({ jobId: reminders.jobId });
    for (const row of rows) if (row.jobId) await this.jobs.cancel(tx, row.jobId);
  }

  async cancel(ctx: Ctx, id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(reminders)
        .set({ status: 'cancelled', skipReason: `Cancelled by ${ctx.userName}` })
        .where(
          and(
            eq(reminders.organizationId, ctx.orgId),
            eq(reminders.id, id),
            eq(reminders.status, 'scheduled'),
          ),
        )
        .returning();
      if (!row) throw notFound('Scheduled reminder');
      if (row.jobId) await this.jobs.cancel(tx, row.jobId);
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'reminder.cancelled',
        entityType: row.targetType,
        entityId: row.targetId,
        summary: `Cancelled a scheduled ${row.kind.replace('_', ' ')} reminder`,
        requestId: ctx.requestId,
      });
    });
  }

  private async fire(job: JobRecord): Promise<void> {
    const reminderId = String(job.payload.reminderId ?? '');
    await this.db.transaction(async (tx) => {
      const [reminder] = await tx.select().from(reminders).where(eq(reminders.id, reminderId)).for('update');
      if (!reminder) throw new PermanentJobError('Reminder not found');
      if (reminder.status !== 'scheduled') return;
      const [org] = await tx
        .select()
        .from(organizations)
        .where(eq(organizations.id, reminder.organizationId));
      if (!org) throw new PermanentJobError('Organisation not found');
      const now = this.clock.now();
      const result = await this.dispatch(tx, reminder, org, now);
      await tx
        .update(reminders)
        .set(
          result.sent
            ? { status: 'sent', firedAt: now }
            : { status: 'skipped', firedAt: now, skipReason: result.reason },
        )
        .where(eq(reminders.id, reminder.id));
      await this.audit.record(tx, {
        organizationId: org.id,
        actor: { type: 'system', label: 'Automation' },
        action: result.sent ? 'reminder.sent' : 'reminder.skipped',
        entityType: reminder.targetType,
        entityId: reminder.targetId,
        enquiryId: result.enquiryId ?? null,
        summary: result.sent ? result.summary : `Skipped a reminder: ${result.reason}`,
      });
    });
  }

  private async dispatch(
    tx: DbOrTx,
    reminder: typeof reminders.$inferSelect,
    org: typeof organizations.$inferSelect,
    now: Date,
  ): Promise<
    | { sent: true; summary: string; enquiryId?: string | null }
    | { sent: false; reason: string; enquiryId?: string | null }
  > {
    const orgId = org.id;
    const templateKey = (reminder.templateKey ?? null) as TemplateKey | null;

    if (reminder.kind === 'follow_up') {
      const [enq] = await tx
        .select({ id: enquiries.id, title: enquiries.title, stage: enquiries.stage })
        .from(enquiries)
        .where(and(eq(enquiries.organizationId, orgId), eq(enquiries.id, reminder.targetId)));
      if (!enq) return { sent: false, reason: 'enquiry no longer exists' };
      if (['booked', 'completed', 'lost'].includes(enq.stage))
        return { sent: false, reason: `enquiry is ${enq.stage}`, enquiryId: enq.id };
      return { sent: true, summary: `Follow-up due: ${reminder.note ?? enq.title}`, enquiryId: enq.id };
    }

    if (reminder.kind === 'quote_follow_up') {
      const [row] = await tx
        .select({ quote: quotes, client: clients, enquiry: enquiries, version: quoteVersions })
        .from(quotes)
        .innerJoin(
          clients,
          and(eq(clients.organizationId, quotes.organizationId), eq(clients.id, quotes.clientId)),
        )
        .innerJoin(
          enquiries,
          and(eq(enquiries.organizationId, quotes.organizationId), eq(enquiries.id, quotes.enquiryId)),
        )
        .innerJoin(
          quoteVersions,
          and(
            eq(quoteVersions.quoteId, quotes.id),
            eq(quoteVersions.version, sql`coalesce(${quotes.sentVersion}, ${quotes.currentVersion})`),
          ),
        )
        .where(and(eq(quotes.organizationId, orgId), eq(quotes.id, reminder.targetId)));
      if (!row) return { sent: false, reason: 'quote no longer exists' };
      const enquiryId = row.enquiry.id;
      if (row.quote.status !== 'sent')
        return { sent: false, reason: `quote is ${row.quote.status}`, enquiryId };
      if (row.quote.expiresAt && row.quote.expiresAt <= now)
        return { sent: false, reason: 'quote has expired', enquiryId };
      if (!row.client.email) return { sent: false, reason: 'client has no email address', enquiryId };
      const link = await this.portal.issue(tx, { organizationId: orgId, clientId: row.client.id, enquiryId });
      await this.email.queue(tx, {
        organizationId: orgId,
        templateKey: templateKey ?? 'quote_follow_up',
        to: { email: row.client.email, name: row.client.name },
        values: {
          ...studioValues(org),
          ...quoteValues(org, row.quote, row.version, row.enquiry),
          client_name: row.client.name,
          portal_link: link.url,
        },
        related: { type: 'quote', id: row.quote.id },
      });
      return {
        sent: true,
        summary: `Sent a follow-up for ${row.quote.reference} to ${row.client.email}`,
        enquiryId,
      };
    }

    if (reminder.kind === 'invoice_due') {
      const [row] = await tx
        .select({ invoice: invoices, client: clients })
        .from(invoices)
        .innerJoin(
          clients,
          and(eq(clients.organizationId, invoices.organizationId), eq(clients.id, invoices.clientId)),
        )
        .where(and(eq(invoices.organizationId, orgId), eq(invoices.id, reminder.targetId)));
      if (!row) return { sent: false, reason: 'invoice no longer exists' };
      const enquiryId = row.invoice.enquiryId;
      if (row.invoice.status !== 'issued')
        return { sent: false, reason: `invoice is ${row.invoice.status}`, enquiryId };
      if (row.invoice.totalMinor - row.invoice.amountPaidMinor <= 0)
        return { sent: false, reason: 'invoice is fully paid', enquiryId };
      if (!row.client.email) return { sent: false, reason: 'client has no email address', enquiryId };
      const link = row.invoice.enquiryId
        ? await this.portal.issue(tx, {
            organizationId: orgId,
            clientId: row.client.id,
            enquiryId: row.invoice.enquiryId,
          })
        : null;
      await this.email.queue(tx, {
        organizationId: orgId,
        templateKey: templateKey ?? 'invoice_reminder',
        to: { email: row.client.email, name: row.client.name },
        values: {
          ...studioValues(org),
          ...invoiceValues(org, row.invoice),
          client_name: row.client.name,
          portal_link: link?.url ?? `Reply to this email to arrange payment.`,
        },
        related: { type: 'invoice', id: row.invoice.id },
      });
      return { sent: true, summary: `Sent a payment reminder for ${row.invoice.reference}`, enquiryId };
    }

    if (reminder.kind === 'booking_start') {
      const [row] = await tx
        .select({ booking: bookings, client: clients })
        .from(bookings)
        .innerJoin(
          clients,
          and(eq(clients.organizationId, bookings.organizationId), eq(clients.id, bookings.clientId)),
        )
        .where(and(eq(bookings.organizationId, orgId), eq(bookings.id, reminder.targetId)));
      if (!row) return { sent: false, reason: 'booking no longer exists' };
      const enquiryId = row.booking.enquiryId;
      if (row.booking.status !== 'confirmed')
        return { sent: false, reason: `booking is ${row.booking.status}`, enquiryId };
      if (!row.client.email) return { sent: false, reason: 'client has no email address', enquiryId };
      await this.email.queue(tx, {
        organizationId: orgId,
        templateKey: templateKey ?? 'booking_reminder',
        to: { email: row.client.email, name: row.client.name },
        values: { ...studioValues(org), ...bookingValues(org, row.booking), client_name: row.client.name },
        related: { type: 'booking', id: row.booking.id },
      });
      return { sent: true, summary: `Sent a booking reminder for ${row.booking.title}`, enquiryId };
    }

    return { sent: false, reason: `unknown reminder kind ${reminder.kind}` };
  }

  async list(
    ctx: Ctx,
    q: { status?: string; page?: number; pageSize?: number },
  ): Promise<Paginated<ReminderView>> {
    const { limit, offset, page, pageSize } = pageArgs(q);
    const where: SQL[] = [eq(reminders.organizationId, ctx.orgId)];
    if (q.status) where.push(sql`${reminders.status} = ${q.status}`);
    const [rows, [total]] = await Promise.all([
      this.db
        .select({ reminder: reminders, ruleName: automationRules.name })
        .from(reminders)
        .leftJoin(automationRules, eq(automationRules.id, reminders.automationRuleId))
        .where(and(...where))
        .orderBy(q.status === 'scheduled' ? asc(reminders.dueAt) : desc(reminders.dueAt))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(reminders)
        .where(and(...where)),
    ]);
    const labels = await this.targetLabels(
      ctx.orgId,
      rows.map((r) => ({ type: r.reminder.targetType, id: r.reminder.targetId })),
    );
    return {
      data: rows.map(({ reminder, ruleName }) => ({
        id: reminder.id,
        kind: reminder.kind,
        targetType: reminder.targetType,
        targetId: reminder.targetId,
        targetLabel: labels.get(reminder.targetId) ?? reminder.targetType,
        channel: reminder.channel,
        templateKey: reminder.templateKey,
        dueAt: reminder.dueAt,
        status: reminder.status,
        note: reminder.note,
        skipReason: reminder.skipReason,
        automationRuleName: ruleName ?? null,
        firedAt: reminder.firedAt,
      })),
      page,
      pageSize,
      total: total?.n ?? 0,
    };
  }

  private async targetLabels(
    orgId: string,
    targets: { type: string; id: string }[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const ids = (type: string) => [...new Set(targets.filter((t) => t.type === type).map((t) => t.id))];
    const quoteIds = ids('quote');
    const invoiceIds = ids('invoice');
    const bookingIds = ids('booking');
    const enquiryIds = ids('enquiry');
    if (quoteIds.length) {
      for (const r of await this.db
        .select({ id: quotes.id, label: sql<string>`${quotes.reference} || ' · ' || ${quotes.title}` })
        .from(quotes)
        .where(and(eq(quotes.organizationId, orgId), inArray(quotes.id, quoteIds))))
        map.set(r.id, r.label);
    }
    if (invoiceIds.length) {
      for (const r of await this.db
        .select({ id: invoices.id, label: sql<string>`${invoices.reference} || ' · ' || ${invoices.title}` })
        .from(invoices)
        .where(and(eq(invoices.organizationId, orgId), inArray(invoices.id, invoiceIds))))
        map.set(r.id, r.label);
    }
    if (bookingIds.length) {
      for (const r of await this.db
        .select({ id: bookings.id, label: bookings.title })
        .from(bookings)
        .where(and(eq(bookings.organizationId, orgId), inArray(bookings.id, bookingIds))))
        map.set(r.id, r.label);
    }
    if (enquiryIds.length) {
      for (const r of await this.db
        .select({ id: enquiries.id, label: enquiries.title })
        .from(enquiries)
        .where(and(eq(enquiries.organizationId, orgId), inArray(enquiries.id, enquiryIds))))
        map.set(r.id, r.label);
    }
    return map;
  }

  // ------------------------------------------------------------ automation rules

  async listRules(ctx: Ctx): Promise<AutomationRuleView[]> {
    const rows = await this.db
      .select({
        rule: automationRules,
        scheduled:
          sql<number>`(select count(*) from reminders r where r.automation_rule_id = "automation_rules"."id" and r.status = 'scheduled')`.mapWith(
            Number,
          ),
      })
      .from(automationRules)
      .where(eq(automationRules.organizationId, ctx.orgId))
      .orderBy(asc(automationRules.createdAt));
    return rows.map(({ rule, scheduled }) => ({
      id: rule.id,
      name: rule.name,
      trigger: rule.trigger,
      offsetMinutes: rule.offsetMinutes,
      templateKey: rule.templateKey,
      active: rule.active,
      scheduledCount: scheduled,
    }));
  }

  async saveRule(ctx: Ctx, dto: AutomationRuleDto, id?: string): Promise<AutomationRuleView> {
    const valid: Record<string, string[]> = {
      quote_sent: ['quote_follow_up'],
      invoice_due: ['invoice_reminder'],
      booking_start: ['booking_reminder'],
    };
    if (!valid[dto.trigger]?.includes(dto.templateKey)) {
      throw badRequest(
        'INVALID_TEMPLATE',
        `Template ${dto.templateKey} cannot be used with trigger ${dto.trigger}`,
      );
    }
    if (dto.trigger === 'quote_sent' && dto.offsetMinutes <= 0) {
      throw badRequest('INVALID_OFFSET', 'A quote follow-up must be scheduled after the quote is sent');
    }
    await this.db.transaction(async (tx) => {
      if (id) {
        const [row] = await tx
          .update(automationRules)
          .set({ ...dto, updatedAt: new Date() })
          .where(and(eq(automationRules.organizationId, ctx.orgId), eq(automationRules.id, id)))
          .returning();
        if (!row) throw notFound('Automation rule');
        if (!dto.active) {
          // Turning a rule off cancels what it had already scheduled.
          const pending = await tx
            .update(reminders)
            .set({ status: 'cancelled', skipReason: 'Automation rule turned off' })
            .where(and(eq(reminders.automationRuleId, id), eq(reminders.status, 'scheduled')))
            .returning({ jobId: reminders.jobId });
          for (const p of pending) if (p.jobId) await this.jobs.cancel(tx, p.jobId);
        }
      } else {
        await tx.insert(automationRules).values({ ...dto, organizationId: ctx.orgId });
      }
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: id ? 'automation.updated' : 'automation.created',
        entityType: 'automation_rule',
        entityId: id ?? null,
        summary: `${id ? 'Updated' : 'Created'} automation “${dto.name}” (${dto.active ? 'on' : 'off'})`,
        requestId: ctx.requestId,
      });
    });
    const rules = await this.listRules(ctx);
    return id ? rules.find((r) => r.id === id)! : rules[rules.length - 1]!;
  }
}
