import { Inject, Injectable } from '@nestjs/common';
import {
  ENQUIRY_STAGES,
  toCsv,
  type EnquiryStage,
  type ReportSummary,
  type TodayResponse,
} from '@clientflow/shared';
import { eq, gte, lt, ne, sql } from 'drizzle-orm';
import { DateTime } from 'luxon';
import type { Ctx } from '../common/context';
import { badRequest } from '../common/errors';
import { EnquiriesService } from '../crm/enquiries.service';
import { DB, type Db } from '../db/db.module';
import { bookings, invoices, organizations, quotes } from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { PaymentsService } from '../payments/payments.service';
import { bookingSummaries, invoiceSummaries, quoteSummaries } from '../read/read-models';

export const METRIC_DEFINITIONS: Record<string, string> = {
  enquiriesReceived: 'Enquiries created in the period (by created date, in the studio timezone).',
  enquiriesConverted:
    'Of the enquiries received in the period, how many have reached Booked at any time since.',
  conversionRate: 'Converted ÷ received for the same cohort. Blank when nothing was received.',
  bookedValue: 'Total of proposals accepted in the period (the accepted version, tax included).',
  collected:
    'Money recorded in the payments ledger with a received date in the period, from every method. Simulated payments are included and shown separately.',
  outstanding: 'Issued invoices not yet fully paid, as of now (not limited to the period).',
  overdue: 'Outstanding invoices whose due date has passed, as of now.',
};

@Injectable()
export class ReportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly clock: ClockService,
    private readonly enquiries: EnquiriesService,
    private readonly payments: PaymentsService,
  ) {}

  private async org(orgId: string) {
    const [org] = await this.db.select().from(organizations).where(eq(organizations.id, orgId));
    return org!;
  }

  async today(ctx: Ctx): Promise<TodayResponse> {
    const now = await this.clock.refresh();
    const org = await this.org(ctx.orgId);
    const { from, to } = EnquiriesService.zonedRange(now, org.timezone, 7);
    const endOfToday = DateTime.fromJSDate(now).setZone(org.timezone).endOf('day').toJSDate();
    const [schedule, followUps, unpaid, quotesAwaiting, pipelineRows, onboarding] = await Promise.all([
      bookingSummaries(
        this.db,
        ctx.orgId,
        [gte(bookings.endsAt, from), lt(bookings.startsAt, to), ne(bookings.status, 'cancelled')],
        50,
      ),
      this.enquiries.todayFollowUps(ctx.orgId, endOfToday),
      invoiceSummaries(
        this.db,
        ctx.orgId,
        now,
        [sql`${invoices.status} = 'issued' and ${invoices.totalMinor} > ${invoices.amountPaidMinor}`],
        {
          limit: 8,
          offset: 0,
          order: sql`${invoices.dueAt} asc nulls last`,
        },
      ),
      quoteSummaries(
        this.db,
        ctx.orgId,
        now,
        [
          eq(quotes.status, 'sent'),
          sql`(${quotes.expiresAt} is null or ${quotes.expiresAt} > ${now.toISOString()}::timestamptz)`,
        ],
        8,
      ),
      this.db.execute<{ stage: EnquiryStage; n: string; value: string | null }>(sql`
        select e.stage, count(*) as n, sum(coalesce(lq.total_minor, e.estimated_value_minor, 0)) as value
        from enquiries e
        left join lateral (
          select qv.total_minor from quotes q
          join quote_versions qv on qv.quote_id = q.id and qv.version = q.current_version
          where q.organization_id = e.organization_id and q.enquiry_id = e.id
          order by q.created_at desc limit 1
        ) lq on true
        where e.organization_id = ${ctx.orgId} and e.stage in ('new','contacted','quoted','booked')
        group by e.stage`),
      this.onboarding(ctx.orgId),
    ]);
    const pipeline = ENQUIRY_STAGES.filter((s) => s !== 'completed' && s !== 'lost').map((stage) => {
      const row = pipelineRows.rows.find((r) => r.stage === stage);
      return { stage, count: Number(row?.n ?? 0), valueMinor: Number(row?.value ?? 0) };
    });
    return {
      timezone: org.timezone,
      now,
      range: { from, to, label: 'Today and the next 7 days' },
      schedule,
      followUps: followUps.rows.map((f) => ({
        ...f,
        overdue: !!f.nextFollowUpAt && new Date(f.nextFollowUpAt) < now,
      })),
      unpaidInvoices: unpaid,
      pipeline,
      quotesAwaiting,
      currency: org.currency,
      onboarding,
    };
  }

  private async onboarding(orgId: string): Promise<TodayResponse['onboarding']> {
    const org = await this.org(orgId);
    const counts = await this.db.execute<{
      services: string;
      members: string;
      enquiries: string;
      sent: string;
      bookings: string;
    }>(sql`
      select
        (select count(*) from services where organization_id = ${orgId} and active) as services,
        (select count(*) from memberships where organization_id = ${orgId}) + (select count(*) from invites where organization_id = ${orgId} and accepted_at is null and revoked_at is null) as members,
        (select count(*) from enquiries where organization_id = ${orgId}) as enquiries,
        (select count(*) from quotes where organization_id = ${orgId} and sent_version is not null) as sent,
        (select count(*) from bookings where organization_id = ${orgId}) as bookings`);
    const c = counts.rows[0]!;
    return [
      {
        key: 'profile',
        label: 'Add your studio’s contact details',
        done: Boolean(org.email && org.phone),
        href: '/settings',
      },
      {
        key: 'services',
        label: 'Add the services and packages you sell',
        done: Number(c.services) > 0,
        href: '/settings/services',
      },
      {
        key: 'enquiry',
        label: 'Record your first enquiry',
        done: Number(c.enquiries) > 0,
        href: '/enquiries?new=1',
      },
      { key: 'quote', label: 'Send a quote to a client', done: Number(c.sent) > 0, href: '/quotes' },
      {
        key: 'team',
        label: 'Invite someone to your team (optional)',
        done: Number(c.members) > 1,
        href: '/settings/team',
      },
    ];
  }

  /** Inclusive local dates (YYYY-MM-DD) to a half-open instant range in the studio timezone. */
  private range(org: { timezone: string }, fromDate?: string, toDate?: string, now = this.clock.now()) {
    const zone = org.timezone;
    const end = toDate ? DateTime.fromISO(toDate, { zone }) : DateTime.fromJSDate(now).setZone(zone);
    const start = fromDate ? DateTime.fromISO(fromDate, { zone }) : end.minus({ months: 5 }).startOf('month');
    if (!start.isValid || !end.isValid) throw badRequest('INVALID_DATE', 'Invalid report dates');
    const from = start.startOf('day');
    const to = end.plus({ days: 1 }).startOf('day');
    if (to <= from) throw badRequest('INVALID_RANGE', 'The end date must be on or after the start date');
    if (to.diff(from, 'days').days > 731)
      throw badRequest('RANGE_TOO_LONG', 'Reports cover at most two years at a time');
    return { from, to };
  }

  async summary(ctx: Ctx, fromDate?: string, toDate?: string): Promise<ReportSummary> {
    const now = await this.clock.refresh();
    const org = await this.org(ctx.orgId);
    const { from, to } = this.range(org, fromDate, toDate, now);
    const f = from.toJSDate().toISOString();
    const t = to.toJSDate().toISOString();
    const nowIso = now.toISOString();
    const o = ctx.orgId;

    const [metricsRes, monthlyRes, sourceRes, overdue, recon, review] = await Promise.all([
      this.db.execute<Record<string, string | null>>(sql`
        with cohort as (
          select e.id, e.source,
                 exists (select 1 from enquiry_stage_history h where h.organization_id = e.organization_id and h.enquiry_id = e.id and h.to_stage = 'booked') as converted
          from enquiries e
          where e.organization_id = ${o} and e.created_at >= ${f}::timestamptz and e.created_at < ${t}::timestamptz
        )
        select
          (select count(*) from cohort) as received,
          (select count(*) from cohort where converted) as converted,
          (select coalesce(sum(qv.total_minor), 0) from quotes q join quote_versions qv on qv.quote_id = q.id and qv.version = q.sent_version
             where q.organization_id = ${o} and q.status = 'accepted' and q.accepted_at >= ${f}::timestamptz and q.accepted_at < ${t}::timestamptz) as booked,
          (select coalesce(sum(amount_minor), 0) from payments where organization_id = ${o} and received_at >= ${f}::timestamptz and received_at < ${t}::timestamptz) as collected,
          (select coalesce(sum(amount_minor), 0) from payments where organization_id = ${o} and is_synthetic and received_at >= ${f}::timestamptz and received_at < ${t}::timestamptz) as collected_synthetic,
          (select coalesce(sum(total_minor - amount_paid_minor), 0) from invoices where organization_id = ${o} and status = 'issued' and total_minor > amount_paid_minor) as outstanding,
          (select coalesce(sum(total_minor - amount_paid_minor), 0) from invoices where organization_id = ${o} and status = 'issued' and total_minor > amount_paid_minor and due_at < ${nowIso}::timestamptz) as overdue`),
      this.db.execute<{ month: string; booked: string; collected: string }>(sql`
        with months as (
          select generate_series(date_trunc('month', ${f}::timestamptz at time zone ${org.timezone}),
                                 date_trunc('month', (${t}::timestamptz - interval '1 second') at time zone ${org.timezone}),
                                 interval '1 month') as m
        )
        select to_char(m, 'YYYY-MM') as month,
          (select coalesce(sum(qv.total_minor), 0) from quotes q join quote_versions qv on qv.quote_id = q.id and qv.version = q.sent_version
             where q.organization_id = ${o} and q.status = 'accepted'
               and q.accepted_at >= greatest(${f}::timestamptz, m at time zone ${org.timezone})
               and q.accepted_at < least(${t}::timestamptz, (m + interval '1 month') at time zone ${org.timezone})) as booked,
          (select coalesce(sum(p.amount_minor), 0) from payments p
             where p.organization_id = ${o}
               and p.received_at >= greatest(${f}::timestamptz, m at time zone ${org.timezone})
               and p.received_at < least(${t}::timestamptz, (m + interval '1 month') at time zone ${org.timezone})) as collected
        from months order by m`),
      this.db.execute<{ source: string; received: string; converted: string }>(sql`
        select e.source, count(*) as received,
          count(*) filter (where exists (select 1 from enquiry_stage_history h where h.organization_id = e.organization_id and h.enquiry_id = e.id and h.to_stage = 'booked')) as converted
        from enquiries e
        where e.organization_id = ${o} and e.created_at >= ${f}::timestamptz and e.created_at < ${t}::timestamptz
        group by e.source order by count(*) desc`),
      invoiceSummaries(
        this.db,
        o,
        now,
        [
          sql`${invoices.status} = 'issued' and ${invoices.totalMinor} > ${invoices.amountPaidMinor} and ${invoices.dueAt} < ${nowIso}::timestamptz`,
        ],
        {
          limit: 50,
          offset: 0,
          order: sql`${invoices.dueAt} asc`,
        },
      ),
      this.db.execute<{
        id: string;
        reference: string;
        recorded: string;
        ledger: string;
        total: string;
        status: string;
      }>(sql`
        select i.id, i.reference, i.amount_paid_minor as recorded, i.total_minor as total, i.status,
               coalesce((select sum(p.amount_minor) from payments p where p.organization_id = i.organization_id and p.invoice_id = i.id), 0) as ledger
        from invoices i
        where i.organization_id = ${o} and i.status <> 'draft'`),
      this.payments.attemptsNeedingReview(this.db, o),
    ]);

    const m = metricsRes.rows[0]!;
    const received = Number(m.received ?? 0);
    const converted = Number(m.converted ?? 0);
    const reconRows = recon.rows.map((r) => ({
      ...r,
      recorded: Number(r.recorded),
      ledger: Number(r.ledger),
      total: Number(r.total),
    }));
    return {
      from: from.toJSDate(),
      to: to.toJSDate(),
      timezone: org.timezone,
      currency: org.currency,
      generatedAt: now,
      metrics: {
        enquiriesReceived: received,
        enquiriesConverted: converted,
        conversionRateBps: received ? Math.round((converted * 10_000) / received) : null,
        bookedValueMinor: Number(m.booked ?? 0),
        collectedMinor: Number(m.collected ?? 0),
        collectedSyntheticMinor: Number(m.collected_synthetic ?? 0),
        outstandingMinor: Number(m.outstanding ?? 0),
        overdueMinor: Number(m.overdue ?? 0),
      },
      definitions: METRIC_DEFINITIONS,
      monthly: monthlyRes.rows.map((r) => ({
        month: r.month,
        label: DateTime.fromISO(`${r.month}-01`).toFormat('LLL yyyy'),
        bookedMinor: Number(r.booked),
        collectedMinor: Number(r.collected),
      })),
      bySource: sourceRes.rows.map((r) => ({
        source: r.source,
        received: Number(r.received),
        converted: Number(r.converted),
      })),
      overdue,
      reconciliation: {
        invoicesChecked: reconRows.length,
        mismatchedInvoices: reconRows
          .filter((r) => r.recorded !== r.ledger)
          .map((r) => ({
            id: r.id,
            reference: r.reference,
            recordedPaidMinor: r.recorded,
            ledgerPaidMinor: r.ledger,
          })),
        attemptsNeedingReview: review,
        overpaidInvoices: reconRows
          .filter((r) => r.ledger > r.total)
          .map((r) => ({ id: r.id, reference: r.reference, overpaidMinor: r.ledger - r.total })),
      },
    };
  }

  // ------------------------------------------------------------------ CSV exports

  async exportCsv(
    ctx: Ctx,
    kind: string,
    fromDate?: string,
    toDate?: string,
  ): Promise<{ filename: string; body: string }> {
    const org = await this.org(ctx.orgId);
    const zone = org.timezone;
    const local = (d: Date | string | null | undefined) =>
      d ? DateTime.fromJSDate(new Date(d)).setZone(zone).toFormat('yyyy-MM-dd HH:mm') : '';
    const amount = (minor: number | string | null | undefined) =>
      minor === null || minor === undefined ? '' : (Number(minor) / 100).toFixed(2);
    const stamp = DateTime.fromJSDate(this.clock.now()).setZone(zone).toFormat('yyyyMMdd');
    const o = ctx.orgId;

    switch (kind) {
      case 'clients': {
        const rows = await this.db.execute<Record<string, string | null>>(sql`
          select c.name, c.email, c.phone, c.company, c.created_at,
                 (select count(*) from enquiries e where e.organization_id = c.organization_id and e.client_id = c.id) as enquiries,
                 (select coalesce(sum(p.amount_minor), 0) from payments p join invoices i on i.id = p.invoice_id where i.organization_id = c.organization_id and i.client_id = c.id) as paid
          from clients c where c.organization_id = ${o} and c.archived_at is null order by lower(c.name)`);
        return {
          filename: `clients-${stamp}.csv`,
          body: toCsv(
            ['Name', 'Email', 'Phone', 'Company', 'Created', 'Enquiries', `Paid (${org.currency})`],
            rows.rows.map((r) => [
              r.name,
              r.email,
              r.phone,
              r.company,
              local(r.created_at),
              r.enquiries,
              amount(r.paid),
            ]),
          ),
        };
      }
      case 'invoices': {
        const { from, to } = this.range(org, fromDate, toDate);
        const rows = await this.db.execute<Record<string, string | null>>(sql`
          select i.reference, i.kind, i.status, i.title, c.name as client, i.currency, i.subtotal_minor, i.tax_minor, i.total_minor,
                 i.amount_paid_minor, i.issued_at, i.due_at, i.paid_at
          from invoices i join clients c on c.organization_id = i.organization_id and c.id = i.client_id
          where i.organization_id = ${o} and i.status <> 'draft'
            and coalesce(i.issued_at, i.created_at) >= ${from.toJSDate().toISOString()}::timestamptz
            and coalesce(i.issued_at, i.created_at) < ${to.toJSDate().toISOString()}::timestamptz
          order by i.number`);
        return {
          filename: `invoices-${stamp}.csv`,
          body: toCsv(
            [
              'Reference',
              'Kind',
              'Status',
              'Title',
              'Client',
              'Currency',
              'Subtotal',
              org.taxLabel,
              'Total',
              'Paid',
              'Outstanding',
              'Issued',
              'Due',
              'Paid on',
            ],
            rows.rows.map((r) => [
              r.reference,
              r.kind,
              r.status,
              r.title,
              r.client,
              r.currency,
              amount(r.subtotal_minor),
              amount(r.tax_minor),
              amount(r.total_minor),
              amount(r.amount_paid_minor),
              r.status === 'void' ? '0.00' : amount(Number(r.total_minor) - Number(r.amount_paid_minor)),
              local(r.issued_at),
              local(r.due_at),
              local(r.paid_at),
            ]),
          ),
        };
      }
      case 'payments': {
        const { from, to } = this.range(org, fromDate, toDate);
        const rows = await this.db.execute<Record<string, string | boolean | null>>(sql`
          select p.received_at, i.reference as invoice, c.name as client, p.amount_minor, p.currency, p.method, p.provider, p.reference, p.is_synthetic
          from payments p
          join invoices i on i.organization_id = p.organization_id and i.id = p.invoice_id
          join clients c on c.organization_id = i.organization_id and c.id = i.client_id
          where p.organization_id = ${o} and p.received_at >= ${from.toJSDate().toISOString()}::timestamptz and p.received_at < ${to.toJSDate().toISOString()}::timestamptz
          order by p.received_at`);
        return {
          filename: `payments-${stamp}.csv`,
          body: toCsv(
            [
              'Received',
              'Invoice',
              'Client',
              'Amount',
              'Currency',
              'Method',
              'Provider',
              'Reference',
              'Simulated',
            ],
            rows.rows.map((r) => [
              local(r.received_at as string),
              r.invoice as string,
              r.client as string,
              amount(r.amount_minor as string),
              r.currency as string,
              r.method as string,
              r.provider as string,
              r.reference as string | null,
              r.is_synthetic ? 'yes' : 'no',
            ]),
          ),
        };
      }
      case 'enquiries': {
        const { from, to } = this.range(org, fromDate, toDate);
        const rows = await this.db.execute<Record<string, string | null>>(sql`
          select e.created_at, e.title, c.name as client, c.email, e.event_type, e.event_date::text as event_date, e.venue, e.source, e.stage, e.lost_reason
          from enquiries e join clients c on c.organization_id = e.organization_id and c.id = e.client_id
          where e.organization_id = ${o} and e.created_at >= ${from.toJSDate().toISOString()}::timestamptz and e.created_at < ${to.toJSDate().toISOString()}::timestamptz
          order by e.created_at`);
        return {
          filename: `enquiries-${stamp}.csv`,
          body: toCsv(
            [
              'Received',
              'Title',
              'Client',
              'Email',
              'Event type',
              'Event date',
              'Venue',
              'Source',
              'Stage',
              'Lost reason',
            ],
            rows.rows.map((r) => [
              local(r.created_at),
              r.title,
              r.client,
              r.email,
              r.event_type,
              r.event_date,
              r.venue,
              r.source,
              r.stage,
              r.lost_reason,
            ]),
          ),
        };
      }
      default:
        throw badRequest('UNKNOWN_EXPORT', 'Unknown export');
    }
  }
}
