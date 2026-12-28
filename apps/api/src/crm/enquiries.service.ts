import { Inject, Injectable } from '@nestjs/common';
import {
  canMoveEnquiry,
  ENQUIRY_STAGE_LABELS,
  ENQUIRY_STAGES,
  SYSTEM_ONLY_STAGE_REASON,
  type EnquiryDetail,
  type EnquiryListItem,
  type EnquiryStage,
  type Paginated,
  type ParsedEmailSuggestion,
  type QuoteStatus,
  type TimelineEntry,
} from '@clientflow/shared';
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import { DateTime } from 'luxon';
import { AuditService, userActor } from '../audit/audit.service';
import type { Ctx } from '../common/context';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors';
import { likePattern, pageArgs } from '../common/validation';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import {
  auditEvents,
  bookings,
  clients,
  contacts,
  enquiries,
  enquiryNotes,
  enquiryStageHistory,
  invoices,
  memberships,
  organizations,
  quotes,
  users,
} from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { EmailService } from '../notifications/email.service';
import { studioValues } from '../notifications/message-values';
import { RemindersService } from '../notifications/reminders.service';
import { PortalTokenService } from '../portal/portal-token.service';
import { bookingSummaries, invoiceSummaries, quoteSummaries } from '../read/read-models';
import { ClientsService } from './clients.service';
import type {
  CreateEnquiryDto,
  EnquiryListQueryDto,
  FollowUpDto,
  TransitionDto,
  UpdateEnquiryDto,
} from './crm.dto';
import { parseEnquiryEmail } from './email-parser';

const SORTS: Record<string, string> = {
  created_desc: 'e.created_at desc',
  event_asc: 'e.event_date asc nulls last, e.created_at desc',
  value_desc: 'coalesce(lq.total_minor, e.estimated_value_minor) desc nulls last',
  activity_desc: 'e.last_activity_at desc',
  follow_up_asc: 'e.next_follow_up_at asc nulls last',
};

interface ListRow extends Record<string, unknown> {
  id: string;
  title: string;
  stage: EnquiryStage;
  event_type: string;
  event_date: string | null;
  venue: string | null;
  source: string;
  estimated_value_minor: string | null;
  next_step: string | null;
  next_follow_up_at: Date | string | null;
  last_activity_at: Date | string;
  created_at: Date | string;
  client_id: string;
  client_name: string;
  client_email: string | null;
  owner_id: string | null;
  owner_name: string | null;
  quote_id: string | null;
  quote_reference: string | null;
  quote_status: QuoteStatus | null;
  quote_total: string | null;
}

/** Raw `execute` results carry timestamps as Postgres text; normalise to Date so JSON is ISO 8601. */
export function pgTimestamp(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  const iso = value.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00');
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toListItem(r: ListRow): EnquiryListItem {
  const quoteTotal = r.quote_total === null ? null : Number(r.quote_total);
  const estimate = r.estimated_value_minor === null ? null : Number(r.estimated_value_minor);
  return {
    id: r.id,
    title: r.title,
    stage: r.stage,
    eventType: r.event_type,
    eventDate: r.event_date,
    venue: r.venue,
    source: r.source,
    estimatedValueMinor: estimate,
    valueMinor: quoteTotal ?? estimate,
    valueBasis: quoteTotal !== null ? 'quote' : estimate !== null ? 'estimate' : null,
    nextStep: r.next_step,
    nextFollowUpAt: pgTimestamp(r.next_follow_up_at),
    lastActivityAt: pgTimestamp(r.last_activity_at) ?? new Date(0),
    createdAt: pgTimestamp(r.created_at) ?? new Date(0),
    client: { id: r.client_id, name: r.client_name, email: r.client_email },
    owner: r.owner_id ? { id: r.owner_id, name: r.owner_name ?? '' } : null,
    latestQuote:
      r.quote_id && r.quote_reference
        ? {
            id: r.quote_id,
            reference: r.quote_reference,
            status: r.quote_status ?? 'draft',
            totalMinor: quoteTotal ?? 0,
          }
        : null,
  };
}

@Injectable()
export class EnquiriesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly clientsService: ClientsService,
    private readonly reminders: RemindersService,
    private readonly portal: PortalTokenService,
    private readonly email: EmailService,
  ) {}

  /** Raw SQL here keeps the lateral "latest quote" join readable; every predicate is parameterised. */
  async query(
    orgId: string,
    filters: SQL[],
    opts: { sort?: string; limit?: number; offset?: number } = {},
    tx: DbOrTx = this.db,
  ): Promise<{ rows: EnquiryListItem[]; total: number }> {
    const where = sql.join([sql`e.organization_id = ${orgId}`, ...filters], sql` and `);
    const order = sql.raw(SORTS[opts.sort ?? 'created_desc'] ?? SORTS.created_desc!);
    const base = sql`
      from enquiries e
      join clients c on c.organization_id = e.organization_id and c.id = e.client_id
      left join users u on u.id = e.owner_user_id
      left join lateral (
        select q.id, q.reference, q.status, qv.total_minor
        from quotes q
        join quote_versions qv on qv.quote_id = q.id and qv.version = q.current_version
        where q.organization_id = e.organization_id and q.enquiry_id = e.id
        order by q.created_at desc
        limit 1
      ) lq on true
      where ${where}`;
    const [result, count] = await Promise.all([
      tx.execute<ListRow>(sql`
        select e.id, e.title, e.stage, e.event_type, e.event_date::text as event_date, e.venue, e.source,
               e.estimated_value_minor, e.next_step, e.next_follow_up_at, e.last_activity_at, e.created_at,
               c.id as client_id, c.name as client_name, c.email as client_email,
               u.id as owner_id, u.name as owner_name,
               lq.id as quote_id, lq.reference as quote_reference, lq.status as quote_status, lq.total_minor as quote_total
        ${base}
        order by ${order}
        limit ${opts.limit ?? 500} offset ${opts.offset ?? 0}`),
      tx.execute<{ n: string }>(sql`select count(*) as n ${base}`),
    ]);
    return { rows: result.rows.map(toListItem), total: Number(count.rows[0]?.n ?? 0) };
  }

  filtersFor(ctx: Ctx, q: EnquiryListQueryDto, now: Date): SQL[] {
    const filters: SQL[] = [];
    if (q.stage) {
      const stages = q.stage
        .split(',')
        .filter((s): s is EnquiryStage => (ENQUIRY_STAGES as readonly string[]).includes(s));
      if (stages.length)
        filters.push(
          sql`e.stage in (${sql.join(
            stages.map((s) => sql`${s}`),
            sql`, `,
          )})`,
        );
    }
    if (q.source) filters.push(sql`e.source = ${q.source}`);
    if (q.owner === 'me') filters.push(sql`e.owner_user_id = ${ctx.userId}`);
    else if (q.owner === 'unassigned') filters.push(sql`e.owner_user_id is null`);
    else if (q.owner && /^[0-9a-f-]{36}$/i.test(q.owner)) filters.push(sql`e.owner_user_id = ${q.owner}`);
    if (q.eventFrom) filters.push(sql`e.event_date >= ${q.eventFrom}::date`);
    if (q.eventTo) filters.push(sql`e.event_date <= ${q.eventTo}::date`);
    if (q.followUpDue === 'true') filters.push(sql`e.next_follow_up_at <= ${now.toISOString()}::timestamptz`);
    if (q.q?.trim()) {
      const p = likePattern(q.q.trim());
      filters.push(
        sql`(e.title ilike ${p} or c.name ilike ${p} or c.email ilike ${p} or e.venue ilike ${p})`,
      );
    }
    if (q.view === 'board') {
      // The board shows open work plus recently closed cards, not years of history.
      filters.push(
        sql`(e.stage not in ('completed','lost') or e.updated_at > ${new Date(now.getTime() - 60 * 86_400_000).toISOString()}::timestamptz)`,
      );
    }
    return filters;
  }

  async list(ctx: Ctx, q: EnquiryListQueryDto): Promise<Paginated<EnquiryListItem>> {
    const now = await this.clock.refresh();
    const { limit, offset, page, pageSize } =
      q.view === 'board' ? { limit: 500, offset: 0, page: 1, pageSize: 500 } : pageArgs(q);
    const { rows, total } = await this.query(ctx.orgId, this.filtersFor(ctx, q, now), {
      sort: q.sort,
      limit,
      offset,
    });
    return { data: rows, page, pageSize, total };
  }

  async getRow(tx: DbOrTx, orgId: string, id: string, lock = false) {
    const query = tx
      .select()
      .from(enquiries)
      .where(and(eq(enquiries.organizationId, orgId), eq(enquiries.id, id)));
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw notFound('Enquiry');
    return row;
  }

  private async assertMember(tx: DbOrTx, orgId: string, userId: string | null | undefined): Promise<void> {
    if (!userId) return;
    const [m] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.organizationId, orgId), eq(memberships.userId, userId)));
    if (!m) throw badRequest('INVALID_OWNER', 'The owner must be a member of this workspace');
  }

  async create(ctx: Ctx, dto: CreateEnquiryDto): Promise<EnquiryDetail> {
    const id = await this.db.transaction(async (tx) => {
      let clientId = dto.clientId;
      let reused = false;
      if (clientId) {
        await this.clientsService.getRow(tx, ctx.orgId, clientId);
      } else if (dto.client) {
        const existing = dto.client.email
          ? await this.clientsService.findByEmail(tx, ctx.orgId, dto.client.email)
          : null;
        if (existing) {
          clientId = existing.id;
          reused = true;
        } else {
          clientId = (await this.clientsService.create(ctx, dto.client, tx)).id;
        }
      } else {
        throw badRequest('CLIENT_REQUIRED', 'Choose an existing client or enter new client details');
      }
      await this.assertMember(tx, ctx.orgId, dto.ownerUserId ?? ctx.userId);
      const [row] = await tx
        .insert(enquiries)
        .values({
          organizationId: ctx.orgId,
          clientId: clientId!,
          title: dto.title.trim(),
          eventType: dto.eventType,
          eventDate: dto.eventDate ?? null,
          venue: dto.venue?.trim() || null,
          guestCount: dto.guestCount ?? null,
          source: dto.source,
          estimatedValueMinor: dto.estimatedValueMinor ?? null,
          message: dto.message ?? null,
          ownerUserId: dto.ownerUserId === undefined ? ctx.userId : dto.ownerUserId,
          nextStep: dto.nextStep ?? 'Reply to the enquiry',
          nextFollowUpAt: dto.nextFollowUpAt ? new Date(dto.nextFollowUpAt) : null,
          lastActivityAt: this.clock.now(),
          createdAt: this.clock.now(),
        })
        .returning();
      await tx.insert(enquiryStageHistory).values({
        organizationId: ctx.orgId,
        enquiryId: row!.id,
        fromStage: null,
        toStage: 'new',
        actorType: 'user',
        changedBy: ctx.userId,
        changedAt: this.clock.now(),
      });
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'enquiry.created',
        entityType: 'enquiry',
        entityId: row!.id,
        enquiryId: row!.id,
        summary: `Created enquiry “${row!.title}”${reused ? ' for an existing client (matched by email)' : ''}`,
        data: { source: dto.source },
        requestId: ctx.requestId,
      });
      if (row!.nextFollowUpAt) {
        await this.reminders.schedule(tx, {
          organizationId: ctx.orgId,
          kind: 'follow_up',
          targetType: 'enquiry',
          targetId: row!.id,
          channel: 'internal',
          dueAt: row!.nextFollowUpAt,
          note: row!.nextStep,
          createdBy: ctx.userId,
        });
      }
      return row!.id;
    });
    return this.detail(ctx, id);
  }

  async update(ctx: Ctx, id: string, dto: UpdateEnquiryDto): Promise<EnquiryDetail> {
    await this.db.transaction(async (tx) => {
      const before = await this.getRow(tx, ctx.orgId, id, true);
      if (dto.ownerUserId) await this.assertMember(tx, ctx.orgId, dto.ownerUserId);
      await tx
        .update(enquiries)
        .set({ ...dto, updatedAt: new Date(), lastActivityAt: this.clock.now() })
        .where(and(eq(enquiries.organizationId, ctx.orgId), eq(enquiries.id, id)));
      const changed = Object.keys(dto).filter(
        (k) => (before as Record<string, unknown>)[k] !== (dto as Record<string, unknown>)[k],
      );
      if (changed.length) {
        await this.audit.record(tx, {
          organizationId: ctx.orgId,
          actor: userActor(ctx),
          action: 'enquiry.updated',
          entityType: 'enquiry',
          entityId: id,
          enquiryId: id,
          summary: `Updated ${changed.join(', ')}`,
          data: Object.fromEntries(
            changed.map((k) => [
              k,
              { from: (before as Record<string, unknown>)[k], to: (dto as Record<string, unknown>)[k] },
            ]),
          ),
          requestId: ctx.requestId,
        });
      }
    });
    return this.detail(ctx, id);
  }

  /** Manual stage change (board drag or "Move to"). System-only stages are refused with a reason. */
  async transition(ctx: Ctx, id: string, dto: TransitionDto): Promise<EnquiryDetail> {
    await this.db.transaction(async (tx) => {
      const row = await this.getRow(tx, ctx.orgId, id, true);
      if (dto.expectedStage && dto.expectedStage !== row.stage) {
        throw conflict(
          'STAGE_CHANGED',
          `Someone else moved this enquiry to ${ENQUIRY_STAGE_LABELS[row.stage]}. Refresh to see the latest.`,
          {
            currentStage: row.stage,
          },
        );
      }
      if (row.stage === dto.toStage) return;
      if (!canMoveEnquiry(row.stage, dto.toStage)) {
        throw unprocessable(
          'INVALID_TRANSITION',
          SYSTEM_ONLY_STAGE_REASON[dto.toStage] ??
            `An enquiry cannot move from ${ENQUIRY_STAGE_LABELS[row.stage]} to ${ENQUIRY_STAGE_LABELS[dto.toStage]}.`,
        );
      }
      if (dto.toStage === 'lost' && !dto.reason?.trim()) {
        throw badRequest('REASON_REQUIRED', 'Say why the enquiry was lost; it helps the conversion report');
      }
      await this.applyStage(tx, ctx.orgId, row, dto.toStage, { type: 'user', ctx }, dto.reason);
    });
    return this.detail(ctx, id);
  }

  /** Used by manual moves and by system events (quote sent, booking converted, completion). */
  async applyStage(
    tx: DbOrTx,
    orgId: string,
    row: { id: string; stage: EnquiryStage; title: string },
    toStage: EnquiryStage,
    actor: { type: 'user'; ctx: Ctx } | { type: 'system' | 'client'; label: string },
    reason?: string | null,
  ): Promise<void> {
    if (row.stage === toStage) return;
    const now = this.clock.now();
    await tx
      .update(enquiries)
      .set({
        stage: toStage,
        lastActivityAt: now,
        updatedAt: new Date(),
        lostReason: toStage === 'lost' ? (reason ?? null) : null,
        completedAt: toStage === 'completed' ? now : null,
        ...(toStage === 'lost' || toStage === 'completed' ? { nextFollowUpAt: null } : {}),
      })
      .where(and(eq(enquiries.organizationId, orgId), eq(enquiries.id, row.id)));
    await tx.insert(enquiryStageHistory).values({
      organizationId: orgId,
      enquiryId: row.id,
      fromStage: row.stage,
      toStage,
      actorType: actor.type,
      changedBy: actor.type === 'user' ? actor.ctx.userId : null,
      reason: reason ?? null,
      changedAt: now,
    });
    await this.audit.record(tx, {
      organizationId: orgId,
      actor: actor.type === 'user' ? userActor(actor.ctx) : { type: actor.type, label: actor.label },
      action: 'enquiry.stage_changed',
      entityType: 'enquiry',
      entityId: row.id,
      enquiryId: row.id,
      summary: `Moved from ${ENQUIRY_STAGE_LABELS[row.stage]} to ${ENQUIRY_STAGE_LABELS[toStage]}${reason ? `: ${reason}` : ''}`,
      data: { from: row.stage, to: toStage },
      requestId: actor.type === 'user' ? actor.ctx.requestId : undefined,
    });
    if (toStage === 'lost' || toStage === 'completed') {
      await this.reminders.cancelForTarget(tx, orgId, 'enquiry', row.id, `Enquiry ${toStage}`);
    }
  }

  async addNote(ctx: Ctx, id: string, body: string): Promise<EnquiryDetail> {
    await this.db.transaction(async (tx) => {
      await this.getRow(tx, ctx.orgId, id);
      await tx.insert(enquiryNotes).values({
        organizationId: ctx.orgId,
        enquiryId: id,
        authorUserId: ctx.userId,
        body: body.trim(),
        createdAt: this.clock.now(),
      });
      await tx
        .update(enquiries)
        .set({ lastActivityAt: this.clock.now() })
        .where(and(eq(enquiries.organizationId, ctx.orgId), eq(enquiries.id, id)));
    });
    return this.detail(ctx, id);
  }

  async scheduleFollowUp(ctx: Ctx, id: string, dto: FollowUpDto): Promise<EnquiryDetail> {
    const at = new Date(dto.at);
    await this.db.transaction(async (tx) => {
      const row = await this.getRow(tx, ctx.orgId, id, true);
      if (row.stage === 'completed' || row.stage === 'lost') {
        throw unprocessable(
          'ENQUIRY_CLOSED',
          'This enquiry is closed. Reopen it before scheduling a follow-up.',
        );
      }
      await this.reminders.cancelForTarget(tx, ctx.orgId, 'enquiry', id, 'Rescheduled');
      await tx
        .update(enquiries)
        .set({
          nextFollowUpAt: at,
          nextStep: dto.nextStep ?? row.nextStep,
          lastActivityAt: this.clock.now(),
          updatedAt: new Date(),
        })
        .where(and(eq(enquiries.organizationId, ctx.orgId), eq(enquiries.id, id)));
      await this.reminders.schedule(tx, {
        organizationId: ctx.orgId,
        kind: 'follow_up',
        targetType: 'enquiry',
        targetId: id,
        channel: 'internal',
        dueAt: at,
        note: dto.nextStep ?? row.nextStep,
        createdBy: ctx.userId,
      });
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'enquiry.follow_up_scheduled',
        entityType: 'enquiry',
        entityId: id,
        enquiryId: id,
        summary: `Scheduled a follow-up${dto.nextStep ? `: ${dto.nextStep}` : ''}`,
        data: { at: at.toISOString() },
        requestId: ctx.requestId,
      });
    });
    return this.detail(ctx, id);
  }

  async completeFollowUp(ctx: Ctx, id: string, note?: string): Promise<EnquiryDetail> {
    await this.db.transaction(async (tx) => {
      const row = await this.getRow(tx, ctx.orgId, id, true);
      await this.reminders.cancelForTarget(tx, ctx.orgId, 'enquiry', id, 'Marked done');
      await tx
        .update(enquiries)
        .set({ nextFollowUpAt: null, lastActivityAt: this.clock.now(), updatedAt: new Date() })
        .where(and(eq(enquiries.organizationId, ctx.orgId), eq(enquiries.id, id)));
      if (note?.trim()) {
        await tx.insert(enquiryNotes).values({
          organizationId: ctx.orgId,
          enquiryId: id,
          authorUserId: ctx.userId,
          body: note.trim(),
          createdAt: this.clock.now(),
        });
      }
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'enquiry.follow_up_done',
        entityType: 'enquiry',
        entityId: id,
        enquiryId: id,
        summary: `Follow-up done${row.nextStep ? `: ${row.nextStep}` : ''}`,
        requestId: ctx.requestId,
      });
    });
    return this.detail(ctx, id);
  }

  async emailFollowUp(ctx: Ctx, id: string): Promise<{ emailId: string }> {
    return this.db.transaction(async (tx) => {
      const row = await this.getRow(tx, ctx.orgId, id);
      const client = await this.clientsService.getRow(tx, ctx.orgId, row.clientId);
      if (!client.email) throw unprocessable('NO_EMAIL', 'This client has no email address');
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, ctx.orgId));
      const emailId = await this.email.queue(tx, {
        organizationId: ctx.orgId,
        templateKey: 'enquiry_follow_up',
        to: { email: client.email, name: client.name },
        values: { ...studioValues(org!), client_name: client.name, event_title: row.title },
        related: { type: 'enquiry', id },
      });
      await tx.update(enquiries).set({ lastActivityAt: this.clock.now() }).where(eq(enquiries.id, id));
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'enquiry.follow_up_emailed',
        entityType: 'enquiry',
        entityId: id,
        enquiryId: id,
        summary: `Emailed a follow-up to ${client.email}`,
        requestId: ctx.requestId,
      });
      return { emailId };
    });
  }

  /** Close a delivered project. Allowed with an outstanding balance, which is reported back so the UI can warn. */
  async complete(ctx: Ctx, id: string, note?: string): Promise<EnquiryDetail> {
    await this.db.transaction(async (tx) => {
      const row = await this.getRow(tx, ctx.orgId, id, true);
      if (row.stage !== 'booked') {
        throw unprocessable('NOT_BOOKED', 'Only a booked project can be marked complete.');
      }
      const now = this.clock.now();
      const done = await tx
        .update(bookings)
        .set({ status: 'completed', completedAt: now, updatedAt: new Date() })
        .where(
          and(
            eq(bookings.organizationId, ctx.orgId),
            eq(bookings.enquiryId, id),
            sql`${bookings.status} in ('confirmed','tentative')`,
          ),
        )
        .returning({ id: bookings.id, title: bookings.title });
      for (const b of done) {
        await this.reminders.cancelForTarget(tx, ctx.orgId, 'booking', b.id, 'Project completed');
        await this.audit.record(tx, {
          organizationId: ctx.orgId,
          actor: userActor(ctx),
          action: 'booking.completed',
          entityType: 'booking',
          entityId: b.id,
          enquiryId: id,
          summary: `Marked booking “${b.title}” complete`,
          requestId: ctx.requestId,
        });
      }
      if (note?.trim()) {
        await tx.insert(enquiryNotes).values({
          organizationId: ctx.orgId,
          enquiryId: id,
          authorUserId: ctx.userId,
          body: note.trim(),
          createdAt: now,
        });
      }
      await this.applyStage(tx, ctx.orgId, row, 'completed', { type: 'user', ctx }, note ?? null);
    });
    return this.detail(ctx, id);
  }

  parseEmail(ctx: Ctx, text: string): Promise<ParsedEmailSuggestion> {
    return parseEnquiryEmail(text, async (email) => {
      const c = await this.clientsService.findByEmail(this.db, ctx.orgId, email);
      return c ? { id: c.id, name: c.name } : null;
    });
  }

  async detail(ctx: Ctx, id: string): Promise<EnquiryDetail> {
    const now = await this.clock.refresh();
    const { rows } = await this.query(ctx.orgId, [sql`e.id = ${id}`]);
    const base = rows[0];
    if (!base) throw notFound('Enquiry');
    const row = await this.getRow(this.db, ctx.orgId, id);
    const [client, contactRows, quoteRows, bookingRows, invoiceRows, links, history, audits, notes] =
      await Promise.all([
        this.clientsService.getRow(this.db, ctx.orgId, row.clientId),
        this.db
          .select()
          .from(contacts)
          .where(and(eq(contacts.organizationId, ctx.orgId), eq(contacts.clientId, row.clientId)))
          .orderBy(sql`${contacts.isPrimary} desc`, asc(contacts.createdAt)),
        quoteSummaries(this.db, ctx.orgId, now, [eq(quotes.enquiryId, id)]),
        bookingSummaries(this.db, ctx.orgId, [eq(bookings.enquiryId, id)]),
        invoiceSummaries(this.db, ctx.orgId, now, [eq(invoices.enquiryId, id)]),
        this.portal.listForEnquiry(this.db, ctx.orgId, id),
        this.db
          .select({ h: enquiryStageHistory, actor: users.name })
          .from(enquiryStageHistory)
          .leftJoin(users, eq(users.id, enquiryStageHistory.changedBy))
          .where(
            and(eq(enquiryStageHistory.organizationId, ctx.orgId), eq(enquiryStageHistory.enquiryId, id)),
          )
          .orderBy(asc(enquiryStageHistory.changedAt)),
        this.db
          .select()
          .from(auditEvents)
          .where(and(eq(auditEvents.organizationId, ctx.orgId), eq(auditEvents.enquiryId, id)))
          .orderBy(desc(auditEvents.createdAt))
          .limit(150),
        this.db
          .select({ n: enquiryNotes, author: users.name })
          .from(enquiryNotes)
          .leftJoin(users, eq(users.id, enquiryNotes.authorUserId))
          .where(and(eq(enquiryNotes.organizationId, ctx.orgId), eq(enquiryNotes.enquiryId, id)))
          .orderBy(desc(enquiryNotes.createdAt)),
      ]);

    const timeline: TimelineEntry[] = [
      ...audits.map((a) => ({
        id: a.id,
        kind: 'audit' as const,
        at: a.createdAt,
        actor: a.actorLabel,
        summary: a.summary,
        action: a.action,
      })),
      ...notes.map(({ n, author }) => ({
        id: n.id,
        kind: 'note' as const,
        at: n.createdAt,
        actor: author ?? 'Former member',
        summary: 'Note',
        body: n.body,
      })),
    ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

    return {
      ...base,
      message: row.message,
      guestCount: row.guestCount,
      lostReason: row.lostReason,
      completedAt: row.completedAt,
      clientDetail: {
        id: client.id,
        name: client.name,
        email: client.email,
        phone: client.phone,
        company: client.company,
      },
      contacts: contactRows.map((c) => ({
        id: c.id,
        name: c.name,
        email: c.email,
        phone: c.phone,
        role: c.role,
        isPrimary: c.isPrimary,
      })),
      quotes: quoteRows,
      bookings: bookingRows,
      invoices: invoiceRows,
      portalLinks: links,
      stageHistory: history.map(({ h, actor }) => ({
        fromStage: h.fromStage,
        toStage: h.toStage,
        at: h.changedAt,
        actor:
          actor ??
          (h.actorType === 'user' ? 'Former member' : h.actorType === 'client' ? 'Client' : 'ClientFlow'),
        reason: h.reason,
      })),
      timeline,
      outstandingMinor: invoiceRows.reduce(
        (sum, i) => sum + (i.status === 'issued' ? i.outstandingMinor : 0),
        0,
      ),
    };
  }

  /** Used by the Today screen. */
  todayFollowUps(orgId: string, until: Date) {
    return this.query(
      orgId,
      [
        sql`e.next_follow_up_at <= ${until.toISOString()}::timestamptz`,
        sql`e.stage not in ('completed','lost')`,
      ],
      {
        sort: 'follow_up_asc',
        limit: 50,
      },
    );
  }

  /** Client names for an event-date range (calendar pencil marks). */
  async unbookedEvents(orgId: string, fromDate: string, toDate: string) {
    const rows = await this.db
      .select({
        id: enquiries.id,
        title: enquiries.title,
        eventDate: enquiries.eventDate,
        stage: enquiries.stage,
        clientName: clients.name,
      })
      .from(enquiries)
      .innerJoin(
        clients,
        and(eq(clients.organizationId, enquiries.organizationId), eq(clients.id, enquiries.clientId)),
      )
      .where(
        and(
          eq(enquiries.organizationId, orgId),
          sql`${enquiries.stage} in ('new','contacted','quoted')`,
          sql`${enquiries.eventDate} between ${fromDate}::date and ${toDate}::date`,
        ),
      );
    return rows
      .filter((r) => r.eventDate)
      .map((r) => ({
        enquiryId: r.id,
        title: r.title,
        eventDate: r.eventDate!,
        stage: r.stage,
        clientName: r.clientName,
      }));
  }

  static zonedRange(now: Date, zone: string, days: number): { from: Date; to: Date } {
    const start = DateTime.fromJSDate(now).setZone(zone).startOf('day');
    return { from: start.toJSDate(), to: start.plus({ days }).toJSDate() };
  }
}
