import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  renderTemplate,
  TEMPLATE_KEYS,
  TEMPLATE_LABELS,
  textToHtml,
  type EmailMessageView,
  type EmailTemplateView,
  type Paginated,
  type TemplateKey,
  type TemplateValues,
} from '@clientflow/shared';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { AuditService, userActor } from '../audit/audit.service';
import type { Ctx } from '../common/context';
import { badRequest, notFound } from '../common/errors';
import { pageArgs } from '../common/validation';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import { emailMessages, emailTemplates } from '../db/schema';
import { JobRegistry, JobsService, PermanentJobError, type JobRecord } from '../jobs/jobs.service';
import { DEFAULT_TEMPLATES } from '../tenants/defaults';
import { createEmailAdapter, type EmailAdapter } from './email.adapters';

export interface QueueEmailInput {
  organizationId: string;
  templateKey: TemplateKey;
  to: { email: string; name?: string | null };
  values: TemplateValues;
  related?: { type: string; id: string };
  runAt?: Date;
}

const SAMPLE_VALUES: TemplateValues = {
  client_name: 'Ava & Sam',
  studio_name: 'Your studio',
  studio_email: 'hello@studio.example',
  portal_link: 'https://app.example/portal/…',
  quote_reference: 'Q-0042',
  quote_total: '$2,400.00',
  expires_on: 'Friday 12 March 2027',
  invoice_reference: 'INV-0108',
  amount_due: '$720.00',
  due_on: 'Monday 15 March 2027',
  amount_paid: '$720.00',
  event_title: 'Wedding at Abbotsford Convent',
  event_date: 'Saturday 20 November 2027',
  booking_start: 'Saturday 20 November 2027, 1:00 pm',
  venue: 'Abbotsford Convent',
  invite_link: 'https://app.example/invite/…',
  role: 'Staff',
};

@Injectable()
export class EmailService implements OnModuleInit {
  private readonly adapter: EmailAdapter = createEmailAdapter();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: JobsService,
    private readonly registry: JobRegistry,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.registry.register('email.send', (job) => this.deliver(job));
  }

  async loadTemplate(
    tx: DbOrTx,
    organizationId: string,
    key: TemplateKey,
  ): Promise<{ subject: string; body: string }> {
    const [row] = await tx
      .select({ subject: emailTemplates.subject, body: emailTemplates.body })
      .from(emailTemplates)
      .where(and(eq(emailTemplates.organizationId, organizationId), eq(emailTemplates.key, key)));
    return row ?? DEFAULT_TEMPLATES[key];
  }

  /** Render and store an email in the outbox, plus the job that delivers it. Call inside the business transaction. */
  async queue(tx: DbOrTx, input: QueueEmailInput): Promise<string> {
    const template = await this.loadTemplate(tx, input.organizationId, input.templateKey);
    const subject = renderTemplate(template.subject, input.values)
      .replace(/[\r\n]+/g, ' ')
      .slice(0, 250);
    const bodyText = renderTemplate(template.body, input.values);
    const [row] = await tx
      .insert(emailMessages)
      .values({
        organizationId: input.organizationId,
        toEmail: input.to.email,
        toName: input.to.name ?? null,
        subject,
        bodyText,
        bodyHtml: textToHtml(bodyText),
        templateKey: input.templateKey,
        relatedType: input.related?.type ?? null,
        relatedId: input.related?.id ?? null,
        provider: this.adapter.name,
      })
      .returning({ id: emailMessages.id });
    await this.jobs.enqueue(tx, {
      type: 'email.send',
      payload: { emailId: row!.id },
      organizationId: input.organizationId,
      runAt: input.runAt,
      dedupeKey: `email:${row!.id}`,
      maxAttempts: 5,
    });
    return row!.id;
  }

  private async deliver(job: JobRecord): Promise<void> {
    const emailId = String(job.payload.emailId ?? '');
    const [message] = await this.db.select().from(emailMessages).where(eq(emailMessages.id, emailId));
    if (!message) throw new PermanentJobError(`Email ${emailId} not found`);
    if (message.status !== 'queued') return; // already delivered by an earlier attempt
    try {
      const status = await this.adapter.send({
        id: message.id,
        to: message.toEmail,
        toName: message.toName,
        subject: message.subject,
        text: message.bodyText,
        html: message.bodyHtml,
        attempt: job.attempts,
      });
      await this.db
        .update(emailMessages)
        .set({ status, sentAt: new Date(), attempts: job.attempts, lastError: null })
        .where(eq(emailMessages.id, message.id));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await this.db
        .update(emailMessages)
        .set({
          attempts: job.attempts,
          lastError: error,
          status: job.attempts >= job.maxAttempts ? 'failed' : 'queued',
        })
        .where(eq(emailMessages.id, message.id));
      throw err;
    }
  }

  async list(
    ctx: Ctx,
    q: { status?: string; relatedType?: string; relatedId?: string; page?: number; pageSize?: number },
  ): Promise<Paginated<EmailMessageView>> {
    const { limit, offset, page, pageSize } = pageArgs(q);
    const where: SQL[] = [eq(emailMessages.organizationId, ctx.orgId)];
    if (q.status) where.push(sql`${emailMessages.status} = ${q.status}`);
    if (q.relatedType) where.push(eq(emailMessages.relatedType, q.relatedType));
    if (q.relatedId) where.push(eq(emailMessages.relatedId, q.relatedId));
    const [rows, [total]] = await Promise.all([
      this.db
        .select()
        .from(emailMessages)
        .where(and(...where))
        .orderBy(desc(emailMessages.createdAt))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(emailMessages)
        .where(and(...where)),
    ]);
    return { data: rows.map(toEmailView), page, pageSize, total: total?.n ?? 0 };
  }

  async get(ctx: Ctx, id: string): Promise<EmailMessageView> {
    const [row] = await this.db
      .select()
      .from(emailMessages)
      .where(and(eq(emailMessages.organizationId, ctx.orgId), eq(emailMessages.id, id)));
    if (!row) throw notFound('Email');
    return toEmailView(row);
  }

  async listTemplates(ctx: Ctx): Promise<EmailTemplateView[]> {
    const rows = await this.db
      .select()
      .from(emailTemplates)
      .where(eq(emailTemplates.organizationId, ctx.orgId));
    return TEMPLATE_KEYS.map((key) => {
      const row = rows.find((r) => r.key === key);
      return {
        key,
        label: TEMPLATE_LABELS[key],
        subject: row?.subject ?? DEFAULT_TEMPLATES[key].subject,
        body: row?.body ?? DEFAULT_TEMPLATES[key].body,
        updatedAt: row?.updatedAt ?? new Date(0),
      };
    });
  }

  async updateTemplate(ctx: Ctx, key: string, subject: string, body: string): Promise<EmailTemplateView> {
    if (!(TEMPLATE_KEYS as readonly string[]).includes(key)) throw notFound('Template');
    if (/[\r\n]/.test(subject)) throw badRequest('INVALID_SUBJECT', 'Subject must be a single line');
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(emailTemplates)
        .values({ organizationId: ctx.orgId, key, subject, body, updatedBy: ctx.userId })
        .onConflictDoUpdate({
          target: [emailTemplates.organizationId, emailTemplates.key],
          set: { subject, body, updatedBy: ctx.userId, updatedAt: new Date() },
        })
        .returning();
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'template.updated',
        entityType: 'email_template',
        entityId: row!.id,
        summary: `Edited the “${TEMPLATE_LABELS[key as TemplateKey]}” email template`,
        requestId: ctx.requestId,
      });
      return {
        key,
        label: TEMPLATE_LABELS[key as TemplateKey],
        subject: row!.subject,
        body: row!.body,
        updatedAt: row!.updatedAt,
      };
    });
  }

  preview(
    subject: string,
    body: string,
    studioName: string,
  ): { subject: string; bodyText: string; bodyHtml: string } {
    const values = { ...SAMPLE_VALUES, studio_name: studioName };
    const text = renderTemplate(body, values);
    return { subject: renderTemplate(subject, values), bodyText: text, bodyHtml: textToHtml(text) };
  }
}

function toEmailView(row: typeof emailMessages.$inferSelect): EmailMessageView {
  return {
    id: row.id,
    toEmail: row.toEmail,
    toName: row.toName,
    subject: row.subject,
    bodyText: row.bodyText,
    bodyHtml: row.bodyHtml,
    templateKey: row.templateKey,
    relatedType: row.relatedType,
    relatedId: row.relatedId,
    status: row.status,
    provider: row.provider,
    attempts: row.attempts,
    lastError: row.lastError,
    sentAt: row.sentAt,
    createdAt: row.createdAt,
  };
}
