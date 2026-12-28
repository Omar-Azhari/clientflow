import { Inject, Injectable } from '@nestjs/common';
import {
  calculateDocument,
  CalculationError,
  formatMoney,
  splitInstalments,
  type InvoiceDetail,
  type InvoiceSummary,
  type Paginated,
} from '@clientflow/shared';
import { and, asc, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { DateTime } from 'luxon';
import { AuditService, userActor, type Actor } from '../audit/audit.service';
import type { Ctx } from '../common/context';
import { badRequest, notFound, unprocessable } from '../common/errors';
import { likePattern, pageArgs } from '../common/validation';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import {
  auditEvents,
  bookings,
  clients,
  enquiries,
  invoiceItems,
  invoices,
  organizations,
  paymentAttempts,
  payments,
  quotes,
} from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { allocateNumber } from '../infra/numbering';
import { EmailService } from '../notifications/email.service';
import { invoiceValues, studioValues } from '../notifications/message-values';
import { RemindersService } from '../notifications/reminders.service';
import { PortalTokenService } from '../portal/portal-token.service';
import { invoiceSummaries, toInvoiceSummary } from '../read/read-models';
import type { CreateInvoiceDto, InvoiceListQueryDto, ManualPaymentDto } from './invoices.dto';

type InvoiceRow = typeof invoices.$inferSelect;
type OrgRow = typeof organizations.$inferSelect;

const SORTS: Record<string, SQL> = {
  due_asc: sql`${invoices.dueAt} asc nulls last, ${invoices.number} asc`,
  number_desc: sql`${invoices.number} desc`,
  total_desc: sql`${invoices.totalMinor} desc`,
  outstanding_desc: sql`(${invoices.totalMinor} - ${invoices.amountPaidMinor}) desc`,
};

@Injectable()
export class InvoicesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly email: EmailService,
    private readonly reminders: RemindersService,
    private readonly portal: PortalTokenService,
  ) {}

  endOfDay(date: string, zone: string): Date {
    const dt = DateTime.fromISO(date, { zone });
    if (!dt.isValid) throw badRequest('INVALID_DATE', 'Invalid date');
    return dt.endOf('day').toJSDate();
  }

  /**
   * Deposit + balance invoices for an accepted quote. Tax is split between them
   * proportionally (largest remainder) so the two invoices sum exactly to the
   * accepted quote. Called inside the conversion transaction.
   */
  async createFromAcceptedQuote(
    tx: DbOrTx,
    org: OrgRow,
    input: {
      quote: typeof quotes.$inferSelect;
      version: {
        totalMinor: number;
        taxMinor: number;
        discountMinor: number;
        depositMinor: number;
        currency: string;
        depositDueDays: number;
        rules: Record<string, unknown>;
      };
      booking: { id: string; startsAt: Date };
      acceptedAt: Date;
    },
    actor: Actor,
  ): Promise<InvoiceRow[]> {
    const { quote, version, booking } = input;
    const now = this.clock.now();
    const total = version.totalMinor;
    const deposit = version.depositMinor;
    const parts: { kind: 'deposit' | 'balance' | 'standard'; amount: number; title: string; due: Date }[] =
      [];
    const depositDue = new Date(
      Math.max(input.acceptedAt.getTime(), now.getTime()) + version.depositDueDays * 86_400_000,
    );
    let balanceDue = DateTime.fromJSDate(booking.startsAt)
      .setZone(org.timezone)
      .minus({ days: org.balanceDueDaysBeforeEvent })
      .endOf('day')
      .toJSDate();
    if (balanceDue < depositDue) balanceDue = depositDue;
    if (deposit > 0 && deposit < total) {
      parts.push({ kind: 'deposit', amount: deposit, title: `Deposit for ${quote.title}`, due: depositDue });
      parts.push({
        kind: 'balance',
        amount: total - deposit,
        title: `Balance for ${quote.title}`,
        due: balanceDue,
      });
    } else {
      parts.push({
        kind: 'standard',
        amount: total,
        title: quote.title,
        due: deposit > 0 ? depositDue : balanceDue,
      });
    }
    const split = splitInstalments(
      total,
      version.taxMinor,
      parts.map((p) => p.amount),
    );
    const created: InvoiceRow[] = [];
    for (const [i, part] of parts.entries()) {
      const tax = split[i]!.taxMinor;
      const { number, reference } = await allocateNumber(tx, org.id, 'invoice');
      const inclusive = version.rules.taxMode === 'inclusive';
      const [row] = await tx
        .insert(invoices)
        .values({
          organizationId: org.id,
          number,
          reference,
          clientId: quote.clientId,
          enquiryId: quote.enquiryId,
          quoteId: quote.id,
          bookingId: booking.id,
          kind: part.kind,
          status: 'issued',
          title: part.title,
          currency: version.currency,
          subtotalMinor: inclusive ? part.amount : part.amount - tax,
          discountMinor: 0,
          taxMinor: tax,
          totalMinor: part.amount,
          rules: {
            ...version.rules,
            source: 'accepted_quote',
            quoteReference: quote.reference,
            quoteVersion: quote.sentVersion,
            split: 'proportional_largest_remainder',
          },
          notes: `Per accepted proposal ${quote.reference} (version ${quote.sentVersion}).`,
          issuedAt: now,
          dueAt: part.due,
          createdBy: actor.type === 'user' ? actor.userId : null,
        })
        .returning();
      await tx.insert(invoiceItems).values({
        organizationId: org.id,
        invoiceId: row!.id,
        description:
          part.kind === 'deposit'
            ? `Deposit to secure the date (${quote.reference})`
            : part.kind === 'balance'
              ? `Balance for ${quote.title} (${quote.reference})`
              : `${quote.title} (${quote.reference})`,
        quantityX100: 100,
        unitPriceMinor: inclusive ? part.amount : part.amount - tax,
        taxable: tax > 0,
        lineTotalMinor: inclusive ? part.amount : part.amount - tax,
        sortOrder: 0,
      });
      await this.audit.record(tx, {
        organizationId: org.id,
        actor,
        action: 'invoice.issued',
        entityType: 'invoice',
        entityId: row!.id,
        enquiryId: quote.enquiryId,
        summary: `Issued ${reference} (${part.kind}) for ${formatMoney(part.amount, version.currency, org.locale)}, due ${DateTime.fromJSDate(part.due).setZone(org.timezone).toFormat('d LLL yyyy')}`,
        data: { totalMinor: part.amount, taxMinor: tax, kind: part.kind },
      });
      await this.reminders.onTrigger(tx, {
        organizationId: org.id,
        trigger: 'invoice_due',
        targetId: row!.id,
        anchor: part.due,
      });
      created.push(row!);
    }
    return created;
  }

  async create(ctx: Ctx, dto: CreateInvoiceDto): Promise<InvoiceDetail> {
    const id = await this.db.transaction(async (tx) => {
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, ctx.orgId));
      const [client] = await tx
        .select()
        .from(clients)
        .where(and(eq(clients.organizationId, ctx.orgId), eq(clients.id, dto.clientId)));
      if (!client) throw notFound('Client');
      if (dto.enquiryId) {
        const [enq] = await tx
          .select({ clientId: enquiries.clientId })
          .from(enquiries)
          .where(and(eq(enquiries.organizationId, ctx.orgId), eq(enquiries.id, dto.enquiryId)));
        if (!enq) throw notFound('Enquiry');
        if (enq.clientId !== dto.clientId)
          throw badRequest('CLIENT_MISMATCH', 'The invoice client must match the enquiry client');
      }
      let calc;
      try {
        calc = calculateDocument({
          lines: dto.items,
          discount: { type: 'none' },
          deposit: { type: 'none' },
          tax: { label: org!.taxLabel, rateBps: org!.taxRateBps, mode: org!.taxMode },
          rounding: org!.roundingMode,
        });
      } catch (err) {
        if (err instanceof CalculationError) throw unprocessable(err.code, err.message);
        throw err;
      }
      if (calc.totalMinor <= 0) throw unprocessable('EMPTY_INVOICE', 'An invoice needs a total above zero');
      const { number, reference } = await allocateNumber(tx, ctx.orgId, 'invoice');
      const dueAt = this.endOfDay(dto.dueOn, org!.timezone);
      const issue = dto.issue ?? false;
      const [row] = await tx
        .insert(invoices)
        .values({
          organizationId: ctx.orgId,
          number,
          reference,
          clientId: dto.clientId,
          enquiryId: dto.enquiryId ?? null,
          kind: 'standard',
          status: issue ? 'issued' : 'draft',
          title: dto.title.trim(),
          currency: org!.currency,
          subtotalMinor: calc.subtotalMinor,
          discountMinor: 0,
          taxMinor: calc.taxMinor,
          totalMinor: calc.totalMinor,
          rules: { ...calc.rules, source: 'manual' },
          notes: dto.notes ?? null,
          issuedAt: issue ? this.clock.now() : null,
          dueAt,
          createdBy: ctx.userId,
        })
        .returning();
      await tx.insert(invoiceItems).values(
        dto.items.map((item, i) => ({
          organizationId: ctx.orgId,
          invoiceId: row!.id,
          description: item.description.trim(),
          quantityX100: item.quantityX100,
          unitPriceMinor: item.unitPriceMinor,
          taxable: item.taxable,
          lineTotalMinor: calc.lines[i]!.lineTotalMinor,
          sortOrder: i,
        })),
      );
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: issue ? 'invoice.issued' : 'invoice.created',
        entityType: 'invoice',
        entityId: row!.id,
        enquiryId: row!.enquiryId,
        summary: `${issue ? 'Issued' : 'Drafted'} ${reference} for ${formatMoney(calc.totalMinor, org!.currency, org!.locale)}`,
        data: { totalMinor: calc.totalMinor, taxMinor: calc.taxMinor },
        requestId: ctx.requestId,
      });
      if (issue) await this.afterIssue(tx, org!, row!, client, ctx.userId);
      return row!.id;
    });
    return this.detail(ctx, id);
  }

  private async afterIssue(
    tx: DbOrTx,
    org: OrgRow,
    invoice: InvoiceRow,
    client: typeof clients.$inferSelect,
    userId: string | null,
  ): Promise<void> {
    if (invoice.dueAt)
      await this.reminders.onTrigger(tx, {
        organizationId: org.id,
        trigger: 'invoice_due',
        targetId: invoice.id,
        anchor: invoice.dueAt,
        createdBy: userId,
      });
    await this.sendInvoiceEmail(tx, org, invoice, client, 'invoice_issued');
  }

  async sendInvoiceEmail(
    tx: DbOrTx,
    org: OrgRow,
    invoice: InvoiceRow,
    client: typeof clients.$inferSelect,
    templateKey: 'invoice_issued' | 'invoice_reminder',
  ): Promise<string | null> {
    if (!client.email) return null;
    const link = invoice.enquiryId
      ? (
          await this.portal.issue(tx, {
            organizationId: org.id,
            clientId: client.id,
            enquiryId: invoice.enquiryId,
          })
        ).url
      : 'Reply to this email to arrange payment.';
    return this.email.queue(tx, {
      organizationId: org.id,
      templateKey,
      to: { email: client.email, name: client.name },
      values: {
        ...studioValues(org),
        ...invoiceValues(org, invoice),
        client_name: client.name,
        portal_link: link,
      },
      related: { type: 'invoice', id: invoice.id },
    });
  }

  async getRow(tx: DbOrTx, orgId: string, id: string, lock = false): Promise<InvoiceRow> {
    const q = tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.organizationId, orgId), eq(invoices.id, id)));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw notFound('Invoice');
    return row;
  }

  async issue(ctx: Ctx, id: string): Promise<InvoiceDetail> {
    await this.db.transaction(async (tx) => {
      const row = await this.getRow(tx, ctx.orgId, id, true);
      if (row.status !== 'draft')
        throw unprocessable(
          'INVALID_TRANSITION',
          `Only a draft invoice can be issued (this one is ${row.status}).`,
        );
      const [updated] = await tx
        .update(invoices)
        .set({ status: 'issued', issuedAt: this.clock.now(), updatedAt: new Date() })
        .where(eq(invoices.id, id))
        .returning();
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, ctx.orgId));
      const [client] = await tx
        .select()
        .from(clients)
        .where(and(eq(clients.organizationId, ctx.orgId), eq(clients.id, row.clientId)));
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'invoice.issued',
        entityType: 'invoice',
        entityId: id,
        enquiryId: row.enquiryId,
        summary: `Issued ${row.reference}`,
        requestId: ctx.requestId,
      });
      await this.afterIssue(tx, org!, updated!, client!, ctx.userId);
    });
    return this.detail(ctx, id);
  }

  /** Voiding keeps the record and its number. Refused once any money has been received. */
  async void(ctx: Ctx, id: string, reason: string): Promise<InvoiceDetail> {
    await this.db.transaction(async (tx) => {
      const row = await this.getRow(tx, ctx.orgId, id, true);
      if (row.status === 'void') throw unprocessable('ALREADY_VOID', 'This invoice is already void.');
      if (row.status === 'paid' || row.amountPaidMinor > 0) {
        throw unprocessable(
          'HAS_PAYMENTS',
          'An invoice with payments cannot be voided. Refunds are handled outside ClientFlow in this version.',
        );
      }
      const [pending] = await tx
        .select({ id: paymentAttempts.id })
        .from(paymentAttempts)
        .where(
          and(
            eq(paymentAttempts.organizationId, ctx.orgId),
            eq(paymentAttempts.invoiceId, id),
            sql`${paymentAttempts.status} in ('pending','processing')`,
          ),
        );
      if (pending)
        throw unprocessable(
          'PAYMENT_IN_PROGRESS',
          'A payment for this invoice is in progress. Wait for it to finish or expire.',
        );
      await tx
        .update(invoices)
        .set({ status: 'void', voidedAt: this.clock.now(), voidReason: reason, updatedAt: new Date() })
        .where(eq(invoices.id, id));
      await this.reminders.cancelForTarget(tx, ctx.orgId, 'invoice', id, 'Invoice voided');
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'invoice.voided',
        entityType: 'invoice',
        entityId: id,
        enquiryId: row.enquiryId,
        summary: `Voided ${row.reference}. Reason: ${reason}`,
        data: { reason, totalMinor: row.totalMinor },
        requestId: ctx.requestId,
      });
    });
    return this.detail(ctx, id);
  }

  /**
   * The single place an invoice's paid amount changes. It is recomputed from
   * the payments ledger under a row lock, never incremented from a request
   * value, so duplicate or concurrent events cannot double count.
   */
  async reconcilePaid(
    tx: DbOrTx,
    orgId: string,
    invoiceId: string,
  ): Promise<{ invoice: InvoiceRow; becamePaid: boolean }> {
    const before = await this.getRow(tx, orgId, invoiceId, true);
    const [ledger] = await tx
      .select({ sum: sql<number>`coalesce(sum(${payments.amountMinor}), 0)`.mapWith(Number) })
      .from(payments)
      .where(and(eq(payments.organizationId, orgId), eq(payments.invoiceId, invoiceId)));
    const paid = ledger?.sum ?? 0;
    const fullyPaid = paid >= before.totalMinor && before.status !== 'void';
    const status = before.status === 'issued' && fullyPaid ? 'paid' : before.status;
    const [invoice] = await tx
      .update(invoices)
      .set({
        amountPaidMinor: paid,
        status,
        paidAt: status === 'paid' && !before.paidAt ? this.clock.now() : before.paidAt,
        updatedAt: new Date(),
      })
      .where(eq(invoices.id, invoiceId))
      .returning();
    const becamePaid = before.status !== 'paid' && status === 'paid';
    if (becamePaid) await this.reminders.cancelForTarget(tx, orgId, 'invoice', invoiceId, 'Invoice paid');
    return { invoice: invoice!, becamePaid };
  }

  async sendReceipt(tx: DbOrTx, orgId: string, invoice: InvoiceRow, amountMinor: number): Promise<void> {
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
    const [client] = await tx
      .select()
      .from(clients)
      .where(and(eq(clients.organizationId, orgId), eq(clients.id, invoice.clientId)));
    if (!client?.email) return;
    const link = invoice.enquiryId
      ? (
          await this.portal.issue(tx, {
            organizationId: orgId,
            clientId: client.id,
            enquiryId: invoice.enquiryId,
          })
        ).url
      : '';
    await this.email.queue(tx, {
      organizationId: orgId,
      templateKey: 'payment_receipt',
      to: { email: client.email, name: client.name },
      values: {
        ...studioValues(org!),
        ...invoiceValues(org!, invoice),
        client_name: client.name,
        amount_paid: formatMoney(amountMinor, invoice.currency, org!.locale),
        portal_link: link,
      },
      related: { type: 'invoice', id: invoice.id },
    });
  }

  async recordManualPayment(ctx: Ctx, id: string, dto: ManualPaymentDto): Promise<InvoiceDetail> {
    await this.db.transaction(async (tx) => {
      const row = await this.getRow(tx, ctx.orgId, id, true);
      if (row.status !== 'issued')
        throw unprocessable(
          'INVALID_STATE',
          `Payments can only be recorded on issued invoices (this one is ${row.status}).`,
        );
      const outstanding = row.totalMinor - row.amountPaidMinor;
      if (dto.amountMinor > outstanding) {
        throw unprocessable(
          'OVERPAYMENT',
          `That is more than the ${formatMoney(outstanding, row.currency)} outstanding.`,
        );
      }
      const receivedAt = new Date(dto.receivedAt);
      if (receivedAt.getTime() > this.clock.now().getTime() + 60_000)
        throw badRequest('FUTURE_DATE', 'A payment cannot be received in the future');
      await tx.insert(payments).values({
        organizationId: ctx.orgId,
        invoiceId: id,
        provider: 'manual',
        amountMinor: dto.amountMinor,
        currency: row.currency,
        method: dto.method,
        reference: dto.reference ?? null,
        receivedAt,
        recordedBy: ctx.userId,
      });
      const { invoice } = await this.reconcilePaid(tx, ctx.orgId, id);
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'payment.recorded',
        entityType: 'invoice',
        entityId: id,
        enquiryId: row.enquiryId,
        summary: `Recorded ${formatMoney(dto.amountMinor, row.currency)} by ${dto.method.replace('_', ' ')} on ${row.reference}${invoice.status === 'paid' ? '. Now paid in full' : ''}`,
        data: { amountMinor: dto.amountMinor, method: dto.method, reference: dto.reference ?? null },
        requestId: ctx.requestId,
      });
      if (dto.sendReceipt ?? true) await this.sendReceipt(tx, ctx.orgId, invoice, dto.amountMinor);
    });
    return this.detail(ctx, id);
  }

  async remind(ctx: Ctx, id: string): Promise<{ emailId: string }> {
    return this.db.transaction(async (tx) => {
      const row = await this.getRow(tx, ctx.orgId, id);
      if (row.status !== 'issued')
        throw unprocessable('INVALID_STATE', 'Only an issued, unpaid invoice can be reminded.');
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, ctx.orgId));
      const [client] = await tx
        .select()
        .from(clients)
        .where(and(eq(clients.organizationId, ctx.orgId), eq(clients.id, row.clientId)));
      const emailId = await this.sendInvoiceEmail(tx, org!, row, client!, 'invoice_reminder');
      if (!emailId) throw unprocessable('NO_EMAIL', 'This client has no email address');
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'invoice.reminder_sent',
        entityType: 'invoice',
        entityId: id,
        enquiryId: row.enquiryId,
        summary: `Sent a payment reminder for ${row.reference} to ${client!.email}`,
        requestId: ctx.requestId,
      });
      return { emailId };
    });
  }

  async list(ctx: Ctx, q: InvoiceListQueryDto): Promise<Paginated<InvoiceSummary>> {
    const now = await this.clock.refresh();
    const { limit, offset, page, pageSize } = pageArgs(q);
    const where: SQL[] = [];
    const nowIso = now.toISOString();
    switch (q.status) {
      case 'unpaid':
        where.push(
          sql`${invoices.status} = 'issued' and ${invoices.totalMinor} > ${invoices.amountPaidMinor}`,
        );
        break;
      case 'overdue':
        where.push(
          sql`${invoices.status} = 'issued' and ${invoices.totalMinor} > ${invoices.amountPaidMinor} and ${invoices.dueAt} < ${nowIso}::timestamptz`,
        );
        break;
      case 'part_paid':
        where.push(sql`${invoices.status} = 'issued' and ${invoices.amountPaidMinor} > 0`);
        break;
      case undefined:
        break;
      default:
        where.push(sql`${invoices.status} = ${q.status}`);
    }
    if (q.kind) where.push(sql`${invoices.kind} = ${q.kind}`);
    if (q.clientId) where.push(eq(invoices.clientId, q.clientId));
    if (q.dueFrom) where.push(sql`${invoices.dueAt} >= ${q.dueFrom}::date`);
    if (q.dueTo) where.push(sql`${invoices.dueAt} < (${q.dueTo}::date + 1)`);
    if (q.q?.trim()) {
      const p = likePattern(q.q.trim());
      where.push(or(ilike(invoices.reference, p), ilike(invoices.title, p), ilike(clients.name, p))!);
    }
    const [data, [total]] = await Promise.all([
      invoiceSummaries(this.db, ctx.orgId, now, where, { limit, offset, order: SORTS[q.sort ?? 'due_asc'] }),
      this.db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(invoices)
        .innerJoin(
          clients,
          and(eq(clients.organizationId, invoices.organizationId), eq(clients.id, invoices.clientId)),
        )
        .where(and(eq(invoices.organizationId, ctx.orgId), ...where)),
    ]);
    return { data, page, pageSize, total: total?.n ?? 0 };
  }

  async detail(ctx: Ctx, id: string): Promise<InvoiceDetail> {
    const now = await this.clock.refresh();
    const row = await this.getRow(this.db, ctx.orgId, id);
    const [[client], [org], items, paymentRows, attemptRows, history, quoteRef, bookingRef] =
      await Promise.all([
        this.db
          .select()
          .from(clients)
          .where(and(eq(clients.organizationId, ctx.orgId), eq(clients.id, row.clientId))),
        this.db.select().from(organizations).where(eq(organizations.id, ctx.orgId)),
        this.db
          .select()
          .from(invoiceItems)
          .where(and(eq(invoiceItems.organizationId, ctx.orgId), eq(invoiceItems.invoiceId, id)))
          .orderBy(asc(invoiceItems.sortOrder)),
        this.db
          .select()
          .from(payments)
          .where(and(eq(payments.organizationId, ctx.orgId), eq(payments.invoiceId, id)))
          .orderBy(asc(payments.receivedAt)),
        this.db
          .select()
          .from(paymentAttempts)
          .where(and(eq(paymentAttempts.organizationId, ctx.orgId), eq(paymentAttempts.invoiceId, id)))
          .orderBy(desc(paymentAttempts.createdAt)),
        this.db
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.organizationId, ctx.orgId),
              eq(auditEvents.entityType, 'invoice'),
              eq(auditEvents.entityId, id),
            ),
          )
          .orderBy(desc(auditEvents.createdAt))
          .limit(50),
        row.quoteId
          ? this.db
              .select({ id: quotes.id, reference: quotes.reference })
              .from(quotes)
              .where(and(eq(quotes.organizationId, ctx.orgId), eq(quotes.id, row.quoteId)))
          : Promise.resolve([]),
        row.bookingId
          ? this.db
              .select({
                id: bookings.id,
                title: bookings.title,
                startsAt: bookings.startsAt,
                timezone: bookings.timezone,
              })
              .from(bookings)
              .where(and(eq(bookings.organizationId, ctx.orgId), eq(bookings.id, row.bookingId)))
          : Promise.resolve([]),
      ]);
    return {
      ...toInvoiceSummary(row, client!.name, now),
      subtotalMinor: row.subtotalMinor,
      discountMinor: row.discountMinor,
      taxMinor: row.taxMinor,
      rules: row.rules,
      notes: row.notes,
      voidReason: row.voidReason,
      voidedAt: row.voidedAt,
      quote: quoteRef[0] ?? null,
      booking: bookingRef[0] ?? null,
      items: items.map((i) => ({
        id: i.id,
        description: i.description,
        quantityX100: i.quantityX100,
        unitPriceMinor: i.unitPriceMinor,
        taxable: i.taxable,
        lineTotalMinor: i.lineTotalMinor,
      })),
      payments: paymentRows.map((p) => ({
        id: p.id,
        provider: p.provider,
        amountMinor: p.amountMinor,
        currency: p.currency,
        method: p.method,
        reference: p.reference,
        receivedAt: p.receivedAt,
        isSynthetic: p.isSynthetic,
      })),
      attempts: attemptRows.map((a) => ({
        id: a.id,
        provider: a.provider,
        providerRef: a.providerRef,
        amountMinor: a.amountMinor,
        currency: a.currency,
        status: a.status,
        failureReason: a.failureReason,
        needsReview: a.needsReview,
        reviewReason: a.reviewReason,
        createdAt: a.createdAt,
        lastEventAt: a.lastEventAt,
      })),
      clientDetail: { id: client!.id, name: client!.name, email: client!.email, phone: client!.phone },
      organization: {
        name: org!.name,
        email: org!.email,
        phone: org!.phone,
        address: org!.address,
        taxRegistration: org!.taxRegistration,
        brandColor: org!.brandColor,
        timezone: org!.timezone,
      },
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
}
