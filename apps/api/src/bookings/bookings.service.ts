import { Inject, Injectable } from '@nestjs/common';
import type {
  AvailabilityWarning,
  BookingConflict,
  BookingDetail,
  BookingSummary,
  CalendarResponse,
} from '@clientflow/shared';
import { and, desc, eq, gt, lt, ne, sql } from 'drizzle-orm';
import { DateTime } from 'luxon';
import { AuditService, userActor, type Actor } from '../audit/audit.service';
import type { Ctx } from '../common/context';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import {
  auditEvents,
  availabilityBlocks,
  availabilityRules,
  bookings,
  clients,
  enquiries,
  invoices,
  organizations,
  resources,
} from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { EmailService } from '../notifications/email.service';
import { bookingValues, studioValues } from '../notifications/message-values';
import { RemindersService } from '../notifications/reminders.service';
import { bookingSummaries, invoiceSummaries } from '../read/read-models';
import { CatalogService } from '../tenants/catalog.service';
import { isValidTimezone } from '../tenants/provision';
import type { CreateBookingDto, RescheduleDto } from './bookings.dto';

export interface BookingInput {
  enquiryId?: string | null;
  clientId: string;
  resourceId: string;
  quoteId?: string | null;
  title: string;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  venue?: string | null;
  status?: 'tentative' | 'confirmed';
  internalNotes?: string | null;
  allowOutsideAvailability?: boolean;
}

const MAX_BOOKING_HOURS = 24 * 3;

@Injectable()
export class BookingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly catalog: CatalogService,
    private readonly reminders: RemindersService,
    private readonly email: EmailService,
  ) {}

  validateRange(startsAt: Date, endsAt: Date, timezone: string): void {
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()))
      throw badRequest('INVALID_TIME', 'Invalid start or end time');
    if (endsAt <= startsAt) throw badRequest('INVALID_RANGE', 'The booking must end after it starts');
    if (endsAt.getTime() - startsAt.getTime() > MAX_BOOKING_HOURS * 3_600_000) {
      throw badRequest('TOO_LONG', `A single booking cannot be longer than ${MAX_BOOKING_HOURS} hours`);
    }
    if (!isValidTimezone(timezone)) throw badRequest('INVALID_TIMEZONE', 'Unknown timezone');
  }

  async findConflicts(
    tx: DbOrTx,
    orgId: string,
    resourceId: string,
    startsAt: Date,
    endsAt: Date,
    excludeId?: string,
  ): Promise<BookingConflict[]> {
    const rows = await tx
      .select({
        id: bookings.id,
        title: bookings.title,
        startsAt: bookings.startsAt,
        endsAt: bookings.endsAt,
        resourceName: resources.name,
      })
      .from(bookings)
      .innerJoin(
        resources,
        and(eq(resources.organizationId, bookings.organizationId), eq(resources.id, bookings.resourceId)),
      )
      .where(
        and(
          eq(bookings.organizationId, orgId),
          eq(bookings.resourceId, resourceId),
          ne(bookings.status, 'cancelled'),
          lt(bookings.startsAt, endsAt),
          gt(bookings.endsAt, startsAt),
          excludeId ? ne(bookings.id, excludeId) : undefined,
        ),
      );
    return rows;
  }

  /** Soft rules: working hours (in the organisation's zone) and blocked time. Shown as warnings the user can override. */
  async availabilityWarnings(
    tx: DbOrTx,
    orgId: string,
    resourceId: string,
    startsAt: Date,
    endsAt: Date,
    orgZone: string,
  ): Promise<AvailabilityWarning[]> {
    const warnings: AvailabilityWarning[] = [];
    const rules = await tx
      .select()
      .from(availabilityRules)
      .where(and(eq(availabilityRules.organizationId, orgId), eq(availabilityRules.resourceId, resourceId)));
    if (rules.length) {
      const start = DateTime.fromJSDate(startsAt).setZone(orgZone);
      const end = DateTime.fromJSDate(endsAt).setZone(orgZone);
      const sameDay = start.hasSame(end.minus({ milliseconds: 1 }), 'day');
      const startMin = start.hour * 60 + start.minute;
      const endMin = sameDay ? end.hour * 60 + end.minute || 1440 : 1440;
      const fits = rules.some(
        (r) => r.weekday === start.weekday && r.startMinute <= startMin && r.endMinute >= endMin,
      );
      if (!fits || !sameDay) {
        warnings.push({
          kind: 'outside_hours',
          message: `Outside working hours for ${start.toFormat('cccc')} (${orgZone}).`,
        });
      }
    }
    const blocks = await tx
      .select()
      .from(availabilityBlocks)
      .where(
        and(
          eq(availabilityBlocks.organizationId, orgId),
          eq(availabilityBlocks.resourceId, resourceId),
          lt(availabilityBlocks.startsAt, endsAt),
          gt(availabilityBlocks.endsAt, startsAt),
        ),
      );
    for (const b of blocks) warnings.push({ kind: 'blocked', message: `Overlaps blocked time: ${b.reason}` });
    return warnings;
  }

  async preview(
    ctx: Ctx,
    resourceId: string,
    startsAt: Date,
    endsAt: Date,
    excludeId?: string,
  ): Promise<{ conflicts: BookingConflict[]; warnings: AvailabilityWarning[] }> {
    if (!(endsAt > startsAt)) return { conflicts: [], warnings: [] };
    const [org] = await this.db
      .select({ timezone: organizations.timezone })
      .from(organizations)
      .where(eq(organizations.id, ctx.orgId));
    const [conflicts, warnings] = await Promise.all([
      this.findConflicts(this.db, ctx.orgId, resourceId, startsAt, endsAt, excludeId),
      this.availabilityWarnings(this.db, ctx.orgId, resourceId, startsAt, endsAt, org!.timezone),
    ]);
    return { conflicts, warnings };
  }

  /**
   * Create a booking inside the caller's transaction.
   *
   * Concurrency: the resource row is locked FOR UPDATE first, so two
   * operators booking the same photographer serialise here; the second one
   * sees the first booking and gets a clear conflict. The GiST exclusion
   * constraint (bookings_no_overlap) backs this up for any path that skips
   * the check.
   */
  async createInTx(
    tx: DbOrTx,
    orgId: string,
    input: BookingInput,
    actor: Actor,
    requestId?: string,
  ): Promise<typeof bookings.$inferSelect> {
    this.validateRange(input.startsAt, input.endsAt, input.timezone);
    const locked = await tx.execute(
      sql`select id from resources where organization_id = ${orgId} and id = ${input.resourceId} for update`,
    );
    if (!locked.rows.length) throw notFound('Resource');
    const [client] = await tx
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.organizationId, orgId), eq(clients.id, input.clientId)));
    if (!client) throw notFound('Client');

    const conflicts = await this.findConflicts(tx, orgId, input.resourceId, input.startsAt, input.endsAt);
    if (conflicts.length) {
      throw conflict(
        'BOOKING_CONFLICT',
        `${conflicts[0]!.resourceName} is already booked then (“${conflicts[0]!.title}”).`,
        { conflicts },
      );
    }
    const [org] = await tx
      .select({ timezone: organizations.timezone })
      .from(organizations)
      .where(eq(organizations.id, orgId));
    const warnings = await this.availabilityWarnings(
      tx,
      orgId,
      input.resourceId,
      input.startsAt,
      input.endsAt,
      org!.timezone,
    );
    if (warnings.length && !input.allowOutsideAvailability) {
      throw unprocessable('OUTSIDE_AVAILABILITY', warnings.map((w) => w.message).join(' '), { warnings });
    }

    const [row] = await tx
      .insert(bookings)
      .values({
        organizationId: orgId,
        enquiryId: input.enquiryId ?? null,
        clientId: input.clientId,
        resourceId: input.resourceId,
        quoteId: input.quoteId ?? null,
        title: input.title.trim(),
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        timezone: input.timezone,
        venue: input.venue ?? null,
        status: input.status ?? 'confirmed',
        internalNotes: input.internalNotes ?? null,
        createdBy: actor.type === 'user' ? actor.userId : null,
      })
      .returning();
    await this.audit.record(tx, {
      organizationId: orgId,
      actor,
      action: 'booking.created',
      entityType: 'booking',
      entityId: row!.id,
      enquiryId: row!.enquiryId,
      summary: `Booked “${row!.title}” ${DateTime.fromJSDate(row!.startsAt).setZone(row!.timezone).toFormat('ccc d LLL yyyy, h:mm a ZZZZ')}${warnings.length ? ' (outside availability, confirmed by user)' : ''}`,
      data: {
        startsAt: row!.startsAt.toISOString(),
        endsAt: row!.endsAt.toISOString(),
        resourceId: row!.resourceId,
        warnings: warnings.map((w) => w.kind),
      },
      requestId,
    });
    if (row!.status === 'confirmed') {
      await this.reminders.onTrigger(tx, {
        organizationId: orgId,
        trigger: 'booking_start',
        targetId: row!.id,
        anchor: row!.startsAt,
        createdBy: actor.type === 'user' ? actor.userId : null,
      });
    }
    return row!;
  }

  async create(ctx: Ctx, dto: CreateBookingDto): Promise<BookingDetail> {
    const row = await this.db.transaction(async (tx) => {
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, ctx.orgId));
      if (dto.enquiryId) {
        const [enq] = await tx
          .select({ clientId: enquiries.clientId })
          .from(enquiries)
          .where(and(eq(enquiries.organizationId, ctx.orgId), eq(enquiries.id, dto.enquiryId)));
        if (!enq) throw notFound('Enquiry');
        if (enq.clientId !== dto.clientId)
          throw badRequest('CLIENT_MISMATCH', 'The booking client must match the enquiry client');
      }
      return this.createInTx(
        tx,
        ctx.orgId,
        {
          ...dto,
          startsAt: new Date(dto.startsAt),
          endsAt: new Date(dto.endsAt),
          timezone: dto.timezone ?? org!.timezone,
        },
        userActor(ctx),
        ctx.requestId,
      );
    });
    return this.detail(ctx, row.id);
  }

  async getRow(tx: DbOrTx, orgId: string, id: string, lock = false) {
    const q = tx
      .select()
      .from(bookings)
      .where(and(eq(bookings.organizationId, orgId), eq(bookings.id, id)));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw notFound('Booking');
    return row;
  }

  async update(
    ctx: Ctx,
    id: string,
    dto: {
      title?: string;
      venue?: string | null;
      internalNotes?: string | null;
      status?: 'tentative' | 'confirmed';
    },
  ): Promise<BookingDetail> {
    await this.db.transaction(async (tx) => {
      const before = await this.getRow(tx, ctx.orgId, id, true);
      if (before.status === 'cancelled' || before.status === 'completed') {
        throw unprocessable(
          'BOOKING_CLOSED',
          `This booking is ${before.status} and can no longer be edited.`,
        );
      }
      await tx
        .update(bookings)
        .set({ ...dto, updatedAt: new Date() })
        .where(eq(bookings.id, id));
      const changed = Object.keys(dto).filter(
        (k) => (before as Record<string, unknown>)[k] !== (dto as Record<string, unknown>)[k],
      );
      if (changed.length) {
        await this.audit.record(tx, {
          organizationId: ctx.orgId,
          actor: userActor(ctx),
          action: 'booking.updated',
          entityType: 'booking',
          entityId: id,
          enquiryId: before.enquiryId,
          summary: `Updated booking ${changed.filter((c) => c !== 'internalNotes').join(', ') || 'notes'}`,
          requestId: ctx.requestId,
        });
      }
      if (dto.status === 'confirmed' && before.status === 'tentative') {
        await this.reminders.onTrigger(tx, {
          organizationId: ctx.orgId,
          trigger: 'booking_start',
          targetId: id,
          anchor: before.startsAt,
          createdBy: ctx.userId,
        });
      }
    });
    return this.detail(ctx, id);
  }

  async reschedule(ctx: Ctx, id: string, dto: RescheduleDto): Promise<BookingDetail> {
    await this.db.transaction(async (tx) => {
      const before = await this.getRow(tx, ctx.orgId, id, true);
      if (before.status === 'cancelled' || before.status === 'completed') {
        throw unprocessable('BOOKING_CLOSED', `A ${before.status} booking cannot be rescheduled.`);
      }
      const startsAt = new Date(dto.startsAt);
      const endsAt = new Date(dto.endsAt);
      const resourceId = dto.resourceId ?? before.resourceId;
      const timezone = dto.timezone ?? before.timezone;
      this.validateRange(startsAt, endsAt, timezone);
      const locked = await tx.execute(
        sql`select id from resources where organization_id = ${ctx.orgId} and id = ${resourceId} for update`,
      );
      if (!locked.rows.length) throw notFound('Resource');
      const conflicts = await this.findConflicts(tx, ctx.orgId, resourceId, startsAt, endsAt, id);
      if (conflicts.length) {
        throw conflict(
          'BOOKING_CONFLICT',
          `${conflicts[0]!.resourceName} is already booked then (“${conflicts[0]!.title}”).`,
          { conflicts },
        );
      }
      const [org] = await tx
        .select({ timezone: organizations.timezone })
        .from(organizations)
        .where(eq(organizations.id, ctx.orgId));
      const warnings = await this.availabilityWarnings(
        tx,
        ctx.orgId,
        resourceId,
        startsAt,
        endsAt,
        org!.timezone,
      );
      if (warnings.length && !dto.allowOutsideAvailability) {
        throw unprocessable('OUTSIDE_AVAILABILITY', warnings.map((w) => w.message).join(' '), { warnings });
      }
      await tx
        .update(bookings)
        .set({ startsAt, endsAt, resourceId, timezone, updatedAt: new Date() })
        .where(eq(bookings.id, id));
      await this.reminders.cancelForTarget(tx, ctx.orgId, 'booking', id, 'Booking rescheduled');
      if (before.status === 'confirmed') {
        await this.reminders.onTrigger(tx, {
          organizationId: ctx.orgId,
          trigger: 'booking_start',
          targetId: id,
          anchor: startsAt,
          createdBy: ctx.userId,
        });
      }
      const fmt = (d: Date) =>
        DateTime.fromJSDate(d).setZone(timezone).toFormat('ccc d LLL yyyy, h:mm a ZZZZ');
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'booking.rescheduled',
        entityType: 'booking',
        entityId: id,
        enquiryId: before.enquiryId,
        summary: `Rescheduled from ${fmt(before.startsAt)} to ${fmt(startsAt)}. Reason: ${dto.reason}`,
        data: {
          from: {
            startsAt: before.startsAt.toISOString(),
            endsAt: before.endsAt.toISOString(),
            resourceId: before.resourceId,
          },
          to: { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), resourceId },
          reason: dto.reason,
        },
        requestId: ctx.requestId,
      });
    });
    return this.detail(ctx, id);
  }

  /**
   * Cancelling releases the slot. It never deletes or voids invoices: money
   * already received stays recorded and unpaid invoices are left for a person
   * to void with a reason (see the cancellation policy in Settings).
   */
  async cancel(
    ctx: Ctx,
    id: string,
    reason: string,
    markEnquiryLost: boolean,
    onLost?: (tx: DbOrTx, enquiryId: string) => Promise<void>,
  ): Promise<BookingDetail> {
    await this.db.transaction(async (tx) => {
      const before = await this.getRow(tx, ctx.orgId, id, true);
      if (before.status === 'cancelled')
        throw unprocessable('ALREADY_CANCELLED', 'This booking is already cancelled.');
      if (before.status === 'completed')
        throw unprocessable('BOOKING_CLOSED', 'A completed booking cannot be cancelled.');
      await tx
        .update(bookings)
        .set({
          status: 'cancelled',
          cancelledAt: this.clock.now(),
          cancelReason: reason,
          updatedAt: new Date(),
        })
        .where(eq(bookings.id, id));
      await this.reminders.cancelForTarget(tx, ctx.orgId, 'booking', id, 'Booking cancelled');
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'booking.cancelled',
        entityType: 'booking',
        entityId: id,
        enquiryId: before.enquiryId,
        summary: `Cancelled booking “${before.title}”. Reason: ${reason}`,
        data: { reason, startsAt: before.startsAt.toISOString() },
        requestId: ctx.requestId,
      });
      if (markEnquiryLost && before.enquiryId && onLost) await onLost(tx, before.enquiryId);
    });
    return this.detail(ctx, id);
  }

  async detail(ctx: Ctx, id: string): Promise<BookingDetail> {
    const now = await this.clock.refresh();
    const [summary] = await bookingSummaries(this.db, ctx.orgId, [eq(bookings.id, id)], 1);
    if (!summary) throw notFound('Booking');
    const row = await this.getRow(this.db, ctx.orgId, id);
    const [client] = await this.db
      .select()
      .from(clients)
      .where(and(eq(clients.organizationId, ctx.orgId), eq(clients.id, row.clientId)));
    const [invoiceRows, history] = await Promise.all([
      invoiceSummaries(this.db, ctx.orgId, now, [eq(invoices.bookingId, id)]),
      this.db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.organizationId, ctx.orgId),
            eq(auditEvents.entityType, 'booking'),
            eq(auditEvents.entityId, id),
          ),
        )
        .orderBy(desc(auditEvents.createdAt))
        .limit(50),
    ]);
    return {
      ...summary,
      internalNotes: row.internalNotes,
      cancelReason: row.cancelReason,
      cancelledAt: row.cancelledAt,
      completedAt: row.completedAt,
      quoteId: row.quoteId,
      clientEmail: client?.email ?? null,
      clientPhone: client?.phone ?? null,
      invoices: invoiceRows,
      history: history.map((h) => ({
        id: h.id,
        kind: 'audit',
        at: h.createdAt,
        actor: h.actorLabel,
        summary: h.summary,
        action: h.action,
      })),
    };
  }

  async calendar(
    ctx: Ctx,
    fromIso: string,
    toIso: string,
    resourceId: string | undefined,
    unbooked: CalendarResponse['unbookedEvents'],
  ): Promise<CalendarResponse> {
    const from = new Date(fromIso);
    const to = new Date(toIso);
    if (to <= from) throw badRequest('INVALID_RANGE', '`to` must be after `from`');
    if (to.getTime() - from.getTime() > 62 * 86_400_000)
      throw badRequest('RANGE_TOO_LARGE', 'Calendar range is limited to 62 days');
    const [org] = await this.db
      .select({ timezone: organizations.timezone })
      .from(organizations)
      .where(eq(organizations.id, ctx.orgId));
    const where = [
      lt(bookings.startsAt, to),
      gt(bookings.endsAt, from),
      resourceId ? eq(bookings.resourceId, resourceId) : undefined,
    ].filter(Boolean) as ReturnType<typeof eq>[];
    const [list, blocks, resourceList] = await Promise.all([
      bookingSummaries(this.db, ctx.orgId, where),
      this.catalog.listBlocks(ctx.orgId, from, to),
      this.catalog.listResources(ctx.orgId),
    ]);
    return {
      timezone: org!.timezone,
      from,
      to,
      bookings: list,
      blocks: resourceId ? blocks.filter((b) => b.resourceId === resourceId) : blocks,
      resources: resourceList,
      unbookedEvents: unbooked,
    };
  }

  async upcoming(orgId: string, from: Date, to: Date): Promise<BookingSummary[]> {
    return bookingSummaries(this.db, orgId, [
      lt(bookings.startsAt, to),
      gt(bookings.endsAt, from),
      ne(bookings.status, 'cancelled'),
    ]);
  }

  async sendConfirmation(
    tx: DbOrTx,
    orgId: string,
    booking: typeof bookings.$inferSelect,
    portalUrl: string | null,
  ): Promise<void> {
    const [client] = await tx
      .select()
      .from(clients)
      .where(and(eq(clients.organizationId, orgId), eq(clients.id, booking.clientId)));
    if (!client?.email) return;
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
    await this.email.queue(tx, {
      organizationId: orgId,
      templateKey: 'booking_confirmed',
      to: { email: client.email, name: client.name },
      values: {
        ...studioValues(org!),
        ...bookingValues(org!, booking),
        client_name: client.name,
        portal_link: portalUrl ?? '',
      },
      related: { type: 'booking', id: booking.id },
    });
  }

  /** iCalendar export of upcoming bookings (RFC 5545). Times are UTC with a TZID-free Z suffix. */
  async ics(ctx: Ctx): Promise<string> {
    const [org] = await this.db.select().from(organizations).where(eq(organizations.id, ctx.orgId));
    const now = await this.clock.refresh();
    const rows = await bookingSummaries(
      this.db,
      ctx.orgId,
      [gt(bookings.endsAt, new Date(now.getTime() - 30 * 86_400_000)), ne(bookings.status, 'cancelled')],
      1000,
    );
    const stamp = (d: Date | string) =>
      new Date(d)
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}/, '');
    const esc = (s: string) =>
      s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
    const fold = (line: string) => (line.length <= 74 ? line : line.match(/.{1,74}/g)!.join('\r\n '));
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//ClientFlow//Bookings//EN',
      'CALSCALE:GREGORIAN',
      `X-WR-CALNAME:${esc(org!.name)} bookings`,
    ];
    for (const b of rows) {
      lines.push(
        'BEGIN:VEVENT',
        `UID:${b.id}@clientflow`,
        `DTSTAMP:${stamp(now)}`,
        `DTSTART:${stamp(b.startsAt)}`,
        `DTEND:${stamp(b.endsAt)}`,
        fold(`SUMMARY:${esc(`${b.title} · ${b.client.name}`)}`),
        ...(b.venue ? [fold(`LOCATION:${esc(b.venue)}`)] : []),
        fold(`DESCRIPTION:${esc(`Photographer: ${b.resource.name}. Status: ${b.status}.`)}`),
        `STATUS:${b.status === 'tentative' ? 'TENTATIVE' : 'CONFIRMED'}`,
        'END:VEVENT',
      );
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }
}
