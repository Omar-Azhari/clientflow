import { Inject, Injectable } from '@nestjs/common';
import {
  effectiveQuoteStatus,
  invoiceDisplayStatus,
  type CalcRules,
  type PortalInvoice,
  type PortalQuote,
  type PortalView,
} from '@clientflow/shared';
import { and, asc, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm';
import { config } from '../config';
import { badRequest, notFound } from '../common/errors';
import { DB, type Db } from '../db/db.module';
import {
  bookings,
  clients,
  enquiries,
  invoiceItems,
  invoices,
  organizations,
  paymentAttempts,
  payments,
  quoteAcceptances,
  quoteItems,
  quotes,
  quoteVersions,
} from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { confirmationText, QuotesService } from '../quoting/quotes.service';
import type { AcceptQuoteDto } from '../quoting/quotes.dto';
import { PortalTokenService, type PortalTokenRow } from './portal-token.service';

/**
 * The client portal. Every read and write here is scoped by the resolved
 * link: organisation, client and enquiry. A link for one project can never
 * see another project's quotes or invoices, even for the same client.
 */
@Injectable()
export class PortalService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tokens: PortalTokenService,
    private readonly clock: ClockService,
    private readonly quotes: QuotesService,
  ) {}

  resolve(token: string): Promise<PortalTokenRow> {
    return this.tokens.resolve(token);
  }

  async view(link: PortalTokenRow): Promise<PortalView> {
    const now = await this.clock.refresh();
    const scope = { org: link.organizationId, enquiry: link.enquiryId, client: link.clientId };
    const [[org], [client], [enquiry]] = await Promise.all([
      this.db.select().from(organizations).where(eq(organizations.id, scope.org)),
      this.db
        .select({ name: clients.name })
        .from(clients)
        .where(and(eq(clients.organizationId, scope.org), eq(clients.id, scope.client))),
      this.db
        .select({ title: enquiries.title, eventDate: enquiries.eventDate, venue: enquiries.venue })
        .from(enquiries)
        .where(and(eq(enquiries.organizationId, scope.org), eq(enquiries.id, scope.enquiry))),
    ]);
    const studio = org!.portalDisplayName || org!.name;

    const quoteRows = await this.db
      .select()
      .from(quotes)
      .where(
        and(
          eq(quotes.organizationId, scope.org),
          eq(quotes.enquiryId, scope.enquiry),
          eq(quotes.clientId, scope.client),
          isNotNull(quotes.sentVersion),
        ),
      )
      .orderBy(desc(quotes.createdAt));
    const portalQuotes: PortalQuote[] = [];
    for (const q of quoteRows) {
      const [version] = await this.db
        .select()
        .from(quoteVersions)
        .where(
          and(
            eq(quoteVersions.organizationId, scope.org),
            eq(quoteVersions.quoteId, q.id),
            eq(quoteVersions.version, q.sentVersion!),
          ),
        );
      if (!version) continue;
      const [items, [acceptance]] = await Promise.all([
        this.db
          .select()
          .from(quoteItems)
          .where(and(eq(quoteItems.organizationId, scope.org), eq(quoteItems.quoteVersionId, version.id)))
          .orderBy(asc(quoteItems.sortOrder)),
        this.db
          .select()
          .from(quoteAcceptances)
          .where(and(eq(quoteAcceptances.organizationId, scope.org), eq(quoteAcceptances.quoteId, q.id))),
      ]);
      const effective = effectiveQuoteStatus(q.status, q.expiresAt, now);
      const state: PortalQuote['state'] =
        effective === 'accepted'
          ? 'accepted'
          : effective === 'declined'
            ? 'declined'
            : effective === 'expired'
              ? 'expired'
              : effective === 'draft'
                ? 'revising'
                : 'open';
      portalQuotes.push({
        id: q.id,
        reference: q.reference,
        title: q.title,
        state,
        version: version.version,
        expiresAt: version.expiresAt,
        sentAt: version.sentAt,
        currency: version.currency,
        items: items.map((i) => ({
          description: i.description,
          details: i.details,
          quantityX100: i.quantityX100,
          unitLabel: i.unitLabel,
          unitPriceMinor: i.unitPriceMinor,
          lineTotalMinor: i.lineTotalMinor,
          taxable: i.taxable,
        })),
        subtotalMinor: version.subtotalMinor,
        discountMinor: version.discountMinor,
        taxMinor: version.taxMinor,
        totalMinor: version.totalMinor,
        depositMinor: version.depositMinor,
        balanceMinor: version.balanceMinor,
        depositDueDays: version.depositDueDays,
        rules: version.rules as unknown as CalcRules,
        notesToClient: version.notesToClient,
        terms: version.terms,
        contentHash: state === 'open' ? version.contentHash : null,
        acceptance: acceptance
          ? {
              signerName: acceptance.signerName,
              acceptedAt: acceptance.acceptedAt,
              version: acceptance.version,
            }
          : null,
        confirmationText: confirmationText(q.reference, version.version, studio),
      });
    }

    const [booking] = await this.db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.organizationId, scope.org),
          eq(bookings.enquiryId, scope.enquiry),
          ne(bookings.status, 'cancelled'),
        ),
      )
      .orderBy(asc(bookings.startsAt))
      .limit(1);

    const invoiceRows = await this.db
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.organizationId, scope.org),
          eq(invoices.enquiryId, scope.enquiry),
          eq(invoices.clientId, scope.client),
          inArray(invoices.status, ['issued', 'paid']),
        ),
      )
      .orderBy(asc(invoices.dueAt), asc(invoices.number));
    const ids = invoiceRows.map((i) => i.id);
    const [itemRows, paymentRows, attemptRows] = ids.length
      ? await Promise.all([
          this.db
            .select()
            .from(invoiceItems)
            .where(and(eq(invoiceItems.organizationId, scope.org), inArray(invoiceItems.invoiceId, ids)))
            .orderBy(asc(invoiceItems.sortOrder)),
          this.db
            .select()
            .from(payments)
            .where(and(eq(payments.organizationId, scope.org), inArray(payments.invoiceId, ids)))
            .orderBy(asc(payments.receivedAt)),
          this.db
            .select()
            .from(paymentAttempts)
            .where(
              and(
                eq(paymentAttempts.organizationId, scope.org),
                inArray(paymentAttempts.invoiceId, ids),
                sql`${paymentAttempts.status} in ('pending','processing')`,
              ),
            )
            .orderBy(desc(paymentAttempts.createdAt)),
        ])
      : [[], [], []];
    const portalInvoices: PortalInvoice[] = invoiceRows.map((inv) => {
      const attempt = attemptRows.find((a) => a.invoiceId === inv.id && (!a.expiresAt || a.expiresAt > now));
      return {
        id: inv.id,
        reference: inv.reference,
        title: inv.title,
        kind: inv.kind,
        displayStatus: invoiceDisplayStatus(inv, now),
        currency: inv.currency,
        subtotalMinor: inv.subtotalMinor,
        taxMinor: inv.taxMinor,
        totalMinor: inv.totalMinor,
        amountPaidMinor: inv.amountPaidMinor,
        outstandingMinor: Math.max(0, inv.totalMinor - inv.amountPaidMinor),
        dueAt: inv.dueAt,
        issuedAt: inv.issuedAt,
        items: itemRows
          .filter((i) => i.invoiceId === inv.id)
          .map((i) => ({
            description: i.description,
            quantityX100: i.quantityX100,
            unitPriceMinor: i.unitPriceMinor,
            lineTotalMinor: i.lineTotalMinor,
          })),
        payments: paymentRows
          .filter((p) => p.invoiceId === inv.id)
          .map((p) => ({
            amountMinor: p.amountMinor,
            receivedAt: p.receivedAt,
            method: p.method,
            isSynthetic: p.isSynthetic,
          })),
        pendingAttempt: attempt ? { id: attempt.id, status: attempt.status } : null,
      };
    });

    return {
      organization: {
        name: org!.name,
        displayName: studio,
        email: org!.email,
        phone: org!.phone,
        website: org!.website,
        brandColor: org!.brandColor,
        intro: org!.portalIntro,
        timezone: org!.timezone,
        locale: org!.locale,
        address: org!.address,
        taxRegistration: org!.taxRegistration,
      },
      client: { name: client?.name ?? '' },
      project: {
        title: enquiry?.title ?? '',
        eventDate: enquiry?.eventDate ?? null,
        venue: enquiry?.venue ?? null,
      },
      expiresAt: link.expiresAt,
      quotes: portalQuotes,
      booking: booking
        ? {
            title: booking.title,
            startsAt: booking.startsAt,
            endsAt: booking.endsAt,
            timezone: booking.timezone,
            venue: booking.venue,
            status: booking.status,
          }
        : null,
      invoices: portalInvoices,
      paymentProvider: config().paymentProvider,
      serverNow: now,
    };
  }

  async accept(
    link: PortalTokenRow,
    quoteId: string,
    dto: AcceptQuoteDto,
    meta: { ip?: string; userAgent?: string },
  ): Promise<PortalView> {
    if (!dto.confirm)
      throw badRequest('CONFIRMATION_REQUIRED', 'Tick the box to confirm you accept the proposal.');
    await this.quotes.accept({
      orgId: link.organizationId,
      enquiryId: link.enquiryId,
      quoteId,
      version: dto.version,
      contentHash: dto.contentHash,
      signerName: dto.signerName,
      portalTokenId: link.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    return this.view(link);
  }

  async decline(link: PortalTokenRow, quoteId: string, reason: string | undefined): Promise<PortalView> {
    const [q] = await this.db
      .select({ enquiryId: quotes.enquiryId, clientId: quotes.clientId })
      .from(quotes)
      .where(and(eq(quotes.organizationId, link.organizationId), eq(quotes.id, quoteId)));
    if (!q || q.enquiryId !== link.enquiryId || q.clientId !== link.clientId) {
      throw notFound('Proposal');
    }
    await this.quotes.decline(quoteId, link.organizationId, reason?.trim() || null, {
      type: 'client',
      label: 'Client (portal)',
    });
    return this.view(link);
  }
}
