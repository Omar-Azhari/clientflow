import type { TemplateValues } from '@clientflow/shared';
import { formatDateLong, formatDateTime, money } from '../infra/format';
import type { organizations } from '../db/schema';

type Org = typeof organizations.$inferSelect;

export function studioValues(org: Org): TemplateValues {
  return { studio_name: org.portalDisplayName || org.name, studio_email: org.email ?? '' };
}

export function quoteValues(
  org: Org,
  quote: { reference: string; title: string },
  version: { totalMinor: number; currency: string; expiresAt: Date | null },
  enquiry: { title: string; eventDate: string | null; venue: string | null },
): TemplateValues {
  return {
    quote_reference: quote.reference,
    quote_total: money(version.totalMinor, version.currency, org.locale),
    expires_on: version.expiresAt
      ? formatDateLong(version.expiresAt, org.timezone, org.locale)
      : 'further notice',
    event_title: enquiry.title,
    event_date: enquiry.eventDate
      ? formatDateLong(enquiry.eventDate, org.timezone, org.locale)
      : 'to be confirmed',
    venue: enquiry.venue ?? 'the venue',
  };
}

export function invoiceValues(
  org: Org,
  invoice: {
    reference: string;
    totalMinor: number;
    amountPaidMinor: number;
    currency: string;
    dueAt: Date | null;
  },
): TemplateValues {
  return {
    invoice_reference: invoice.reference,
    amount_due: money(invoice.totalMinor - invoice.amountPaidMinor, invoice.currency, org.locale),
    due_on: invoice.dueAt ? formatDateLong(invoice.dueAt, org.timezone, org.locale) : 'on receipt',
  };
}

export function bookingValues(
  org: Org,
  booking: { title: string; startsAt: Date; timezone: string; venue: string | null },
): TemplateValues {
  return {
    event_title: booking.title,
    booking_start: formatDateTime(booking.startsAt, booking.timezone, org.locale),
    venue: booking.venue ?? 'the agreed location',
  };
}
