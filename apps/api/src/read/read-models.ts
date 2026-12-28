/**
 * Read models shared across modules (enquiry detail shows quotes, bookings and
 * invoices; the portal shows invoices; reports list overdue invoices). Each
 * function takes the organisation id explicitly and filters by it.
 */
import {
  effectiveQuoteStatus,
  invoiceDisplayStatus,
  type BookingSummary,
  type InvoiceSummary,
  type QuoteSummary,
} from '@clientflow/shared';
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '../db/db.module';
import { bookings, clients, enquiries, invoices, quotes, quoteVersions, resources } from '../db/schema';

export async function quoteSummaries(
  tx: DbOrTx,
  orgId: string,
  now: Date,
  extra: SQL[] = [],
  limit = 200,
  offset = 0,
): Promise<QuoteSummary[]> {
  const rows = await tx
    .select({
      quote: quotes,
      totalMinor: quoteVersions.totalMinor,
      depositMinor: quoteVersions.depositMinor,
      currency: quoteVersions.currency,
      clientName: clients.name,
      enquiryTitle: enquiries.title,
    })
    .from(quotes)
    .innerJoin(
      quoteVersions,
      and(eq(quoteVersions.quoteId, quotes.id), eq(quoteVersions.version, quotes.currentVersion)),
    )
    .innerJoin(
      clients,
      and(eq(clients.organizationId, quotes.organizationId), eq(clients.id, quotes.clientId)),
    )
    .innerJoin(
      enquiries,
      and(eq(enquiries.organizationId, quotes.organizationId), eq(enquiries.id, quotes.enquiryId)),
    )
    .where(and(eq(quotes.organizationId, orgId), ...extra))
    .orderBy(desc(quotes.createdAt))
    .limit(limit)
    .offset(offset);
  return rows.map((r) => ({
    id: r.quote.id,
    reference: r.quote.reference,
    title: r.quote.title,
    status: r.quote.status,
    effectiveStatus: effectiveQuoteStatus(r.quote.status, r.quote.expiresAt, now),
    currentVersion: r.quote.currentVersion,
    sentVersion: r.quote.sentVersion,
    totalMinor: r.totalMinor,
    depositMinor: r.depositMinor,
    currency: r.currency,
    expiresAt: r.quote.expiresAt,
    sentAt: r.quote.sentAt,
    acceptedAt: r.quote.acceptedAt,
    createdAt: r.quote.createdAt,
    client: { id: r.quote.clientId, name: r.clientName },
    enquiryId: r.quote.enquiryId,
    enquiryTitle: r.enquiryTitle,
  }));
}

export async function bookingSummaries(
  tx: DbOrTx,
  orgId: string,
  extra: SQL[] = [],
  limit = 500,
): Promise<BookingSummary[]> {
  const rows = await tx
    .select({ booking: bookings, resourceName: resources.name, clientName: clients.name })
    .from(bookings)
    .innerJoin(
      resources,
      and(eq(resources.organizationId, bookings.organizationId), eq(resources.id, bookings.resourceId)),
    )
    .innerJoin(
      clients,
      and(eq(clients.organizationId, bookings.organizationId), eq(clients.id, bookings.clientId)),
    )
    .where(and(eq(bookings.organizationId, orgId), ...extra))
    .orderBy(asc(bookings.startsAt))
    .limit(limit);
  return rows.map(({ booking, resourceName, clientName }) => ({
    id: booking.id,
    title: booking.title,
    status: booking.status,
    startsAt: booking.startsAt,
    endsAt: booking.endsAt,
    timezone: booking.timezone,
    venue: booking.venue,
    resource: { id: booking.resourceId, name: resourceName },
    client: { id: booking.clientId, name: clientName },
    enquiryId: booking.enquiryId,
  }));
}

export function toInvoiceSummary(
  row: typeof invoices.$inferSelect,
  clientName: string,
  now: Date,
): InvoiceSummary {
  return {
    id: row.id,
    reference: row.reference,
    title: row.title,
    kind: row.kind,
    status: row.status,
    displayStatus: invoiceDisplayStatus(row, now),
    currency: row.currency,
    totalMinor: row.totalMinor,
    amountPaidMinor: row.amountPaidMinor,
    outstandingMinor: row.status === 'void' ? 0 : Math.max(0, row.totalMinor - row.amountPaidMinor),
    issuedAt: row.issuedAt,
    dueAt: row.dueAt,
    paidAt: row.paidAt,
    client: { id: row.clientId, name: clientName },
    enquiryId: row.enquiryId,
  };
}

export async function invoiceSummaries(
  tx: DbOrTx,
  orgId: string,
  now: Date,
  extra: SQL[] = [],
  opts: { limit?: number; offset?: number; order?: SQL } = {},
): Promise<InvoiceSummary[]> {
  const rows = await tx
    .select({ invoice: invoices, clientName: clients.name })
    .from(invoices)
    .innerJoin(
      clients,
      and(eq(clients.organizationId, invoices.organizationId), eq(clients.id, invoices.clientId)),
    )
    .where(and(eq(invoices.organizationId, orgId), ...extra))
    .orderBy(opts.order ?? sql`${invoices.dueAt} asc nulls last, ${invoices.number} asc`)
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return rows.map((r) => toInvoiceSummary(r.invoice, r.clientName, now));
}
