/**
 * Lifecycle rules for the main records. The API is the authority; the web app
 * uses the same tables to decide which actions to offer.
 */

export const ENQUIRY_STAGES = ['new', 'contacted', 'quoted', 'booked', 'completed', 'lost'] as const;
export type EnquiryStage = (typeof ENQUIRY_STAGES)[number];

export const ENQUIRY_STAGE_LABELS: Record<EnquiryStage, string> = {
  new: 'New',
  contacted: 'Contacted',
  quoted: 'Quoted',
  booked: 'Booked',
  completed: 'Completed',
  lost: 'Lost',
};

/** Moves a person may make by hand (board drag, "Move to" menu). */
export const MANUAL_ENQUIRY_TRANSITIONS: Record<EnquiryStage, readonly EnquiryStage[]> = {
  new: ['contacted', 'quoted', 'lost'],
  contacted: ['new', 'quoted', 'lost'],
  quoted: ['contacted', 'lost'],
  booked: [],
  completed: [],
  lost: ['new', 'contacted'],
};

/** Why a stage cannot be entered by hand; shown in the UI instead of a silent no-op. */
export const SYSTEM_ONLY_STAGE_REASON: Partial<Record<EnquiryStage, string>> = {
  booked: 'An enquiry becomes Booked when its accepted quote is converted to a booking.',
  completed: 'Use "Mark project complete" on a booked enquiry.',
};

export function canMoveEnquiry(from: EnquiryStage, to: EnquiryStage): boolean {
  return MANUAL_ENQUIRY_TRANSITIONS[from].includes(to);
}

export const QUOTE_STATUSES = ['draft', 'sent', 'accepted', 'declined', 'expired'] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];
export const QUOTE_STATUS_LABELS: Record<QuoteStatus, string> = {
  draft: 'Draft',
  sent: 'Sent',
  accepted: 'Accepted',
  declined: 'Declined',
  expired: 'Expired',
};

/** Effective status: a sent quote past its expiry is expired even before the expiry job runs. */
export function effectiveQuoteStatus(
  status: QuoteStatus,
  expiresAt: Date | string | null,
  now: Date,
): QuoteStatus {
  if (status === 'sent' && expiresAt && new Date(expiresAt).getTime() <= now.getTime()) return 'expired';
  return status;
}

export const INVOICE_STATUSES = ['draft', 'issued', 'paid', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  draft: 'Draft',
  issued: 'Issued',
  paid: 'Paid',
  void: 'Void',
};

export type InvoiceDisplayStatus = InvoiceStatus | 'partially_paid' | 'overdue';
export const INVOICE_DISPLAY_LABELS: Record<InvoiceDisplayStatus, string> = {
  ...INVOICE_STATUS_LABELS,
  partially_paid: 'Part paid',
  overdue: 'Overdue',
};

export function invoiceDisplayStatus(
  invoice: {
    status: InvoiceStatus;
    totalMinor: number;
    amountPaidMinor: number;
    dueAt: Date | string | null;
  },
  now: Date,
): InvoiceDisplayStatus {
  if (invoice.status !== 'issued') return invoice.status;
  const outstanding = invoice.totalMinor - invoice.amountPaidMinor;
  if (outstanding > 0 && invoice.dueAt && new Date(invoice.dueAt).getTime() < now.getTime()) return 'overdue';
  if (invoice.amountPaidMinor > 0 && outstanding > 0) return 'partially_paid';
  return 'issued';
}

export const BOOKING_STATUSES = ['tentative', 'confirmed', 'completed', 'cancelled'] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];
export const BOOKING_STATUS_LABELS: Record<BookingStatus, string> = {
  tentative: 'Tentative',
  confirmed: 'Confirmed',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export const PAYMENT_ATTEMPT_STATUSES = ['pending', 'processing', 'succeeded', 'failed', 'expired'] as const;
export type PaymentAttemptStatus = (typeof PAYMENT_ATTEMPT_STATUSES)[number];

/**
 * Payment attempt transitions. `succeeded` is terminal: a late `failed` or
 * `processing` event for the same attempt is recorded but cannot undo money that
 * was received. `failed → succeeded` is allowed because providers can report a
 * later success for the same checkout (e.g. a retried bank debit).
 */
export const PAYMENT_ATTEMPT_TRANSITIONS: Record<PaymentAttemptStatus, readonly PaymentAttemptStatus[]> = {
  pending: ['processing', 'succeeded', 'failed', 'expired'],
  processing: ['succeeded', 'failed', 'expired'],
  failed: ['succeeded'],
  expired: ['succeeded'],
  succeeded: [],
};

export function canTransitionAttempt(from: PaymentAttemptStatus, to: PaymentAttemptStatus): boolean {
  return PAYMENT_ATTEMPT_TRANSITIONS[from].includes(to);
}

export const ROLES = ['owner', 'staff', 'readonly'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  staff: 'Staff',
  readonly: 'Read-only',
};

export const EVENT_TYPES = ['wedding', 'portrait', 'corporate', 'event', 'other'] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const EVENT_TYPE_LABELS: Record<EventType, string> = {
  wedding: 'Wedding',
  portrait: 'Portrait',
  corporate: 'Corporate',
  event: 'Event',
  other: 'Other',
};

export const ENQUIRY_SOURCES = [
  'website',
  'referral',
  'instagram',
  'email',
  'phone',
  'directory',
  'other',
] as const;
export type EnquirySource = (typeof ENQUIRY_SOURCES)[number];
export const ENQUIRY_SOURCE_LABELS: Record<EnquirySource, string> = {
  website: 'Website form',
  referral: 'Referral',
  instagram: 'Instagram',
  email: 'Email',
  phone: 'Phone',
  directory: 'Directory listing',
  other: 'Other',
};
