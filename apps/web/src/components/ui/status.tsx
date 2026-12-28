import {
  BOOKING_STATUS_LABELS,
  ENQUIRY_STAGE_LABELS,
  INVOICE_DISPLAY_LABELS,
  QUOTE_STATUS_LABELS,
  type BookingStatus,
  type EnquiryStage,
  type InvoiceDisplayStatus,
  type PaymentAttemptStatus,
  type QuoteStatus,
} from '@clientflow/shared';

type Tone = 'stone' | 'olive' | 'ochre' | 'brick' | 'slate' | 'accent';
type Shape = 'dot' | 'ring' | 'half' | 'triangle' | 'square' | 'dash';

/**
 * Status is never colour alone: every pill has a text label and a distinct
 * shape (ring = not started, half = partial, dot = active/done,
 * triangle = needs attention, dash = closed/void).
 */
export function Pill({
  tone = 'stone',
  shape = 'dot',
  children,
  title,
}: {
  tone?: Tone;
  shape?: Shape;
  children: string;
  title?: string;
}) {
  return (
    <span className="pill" data-tone={tone} data-shape={shape} title={title}>
      {children}
    </span>
  );
}

const STAGE: Record<EnquiryStage, [Tone, Shape]> = {
  new: ['slate', 'ring'],
  contacted: ['slate', 'half'],
  quoted: ['ochre', 'dot'],
  booked: ['accent', 'dot'],
  completed: ['olive', 'square'],
  lost: ['stone', 'dash'],
};
export function StagePill({ stage }: { stage: EnquiryStage }) {
  const [tone, shape] = STAGE[stage];
  return (
    <Pill tone={tone} shape={shape}>
      {ENQUIRY_STAGE_LABELS[stage]}
    </Pill>
  );
}

const QUOTE: Record<QuoteStatus, [Tone, Shape]> = {
  draft: ['stone', 'ring'],
  sent: ['slate', 'dot'],
  accepted: ['olive', 'dot'],
  declined: ['stone', 'dash'],
  expired: ['brick', 'triangle'],
};
export function QuotePill({ status }: { status: QuoteStatus }) {
  const [tone, shape] = QUOTE[status];
  return (
    <Pill tone={tone} shape={shape}>
      {QUOTE_STATUS_LABELS[status]}
    </Pill>
  );
}

const INVOICE: Record<InvoiceDisplayStatus, [Tone, Shape]> = {
  draft: ['stone', 'ring'],
  issued: ['slate', 'dot'],
  partially_paid: ['ochre', 'half'],
  overdue: ['brick', 'triangle'],
  paid: ['olive', 'square'],
  void: ['stone', 'dash'],
};
export function InvoicePill({ status }: { status: InvoiceDisplayStatus }) {
  const [tone, shape] = INVOICE[status];
  return (
    <Pill tone={tone} shape={shape}>
      {INVOICE_DISPLAY_LABELS[status]}
    </Pill>
  );
}

const BOOKING: Record<BookingStatus, [Tone, Shape]> = {
  tentative: ['ochre', 'ring'],
  confirmed: ['accent', 'dot'],
  completed: ['olive', 'square'],
  cancelled: ['stone', 'dash'],
};
export function BookingPill({ status }: { status: BookingStatus }) {
  const [tone, shape] = BOOKING[status];
  return (
    <Pill tone={tone} shape={shape}>
      {BOOKING_STATUS_LABELS[status]}
    </Pill>
  );
}

const ATTEMPT: Record<PaymentAttemptStatus, [Tone, Shape, string]> = {
  pending: ['slate', 'ring', 'Awaiting payment'],
  processing: ['ochre', 'half', 'Processing'],
  succeeded: ['olive', 'square', 'Succeeded'],
  failed: ['brick', 'triangle', 'Failed'],
  expired: ['stone', 'dash', 'Expired'],
};
export function AttemptPill({ status }: { status: PaymentAttemptStatus }) {
  const [tone, shape, label] = ATTEMPT[status];
  return (
    <Pill tone={tone} shape={shape}>
      {label}
    </Pill>
  );
}

const GENERIC: Record<string, [Tone, Shape, string]> = {
  pending: ['slate', 'ring', 'Pending'],
  running: ['ochre', 'half', 'Running'],
  done: ['olive', 'square', 'Done'],
  dead: ['brick', 'triangle', 'Failed'],
  received: ['slate', 'ring', 'Received'],
  processed: ['olive', 'square', 'Processed'],
  ignored: ['stone', 'dash', 'Ignored'],
  failed: ['brick', 'triangle', 'Failed'],
  queued: ['slate', 'ring', 'Queued'],
  previewed: ['olive', 'dot', 'Preview only'],
  sent: ['olive', 'square', 'Sent'],
  scheduled: ['slate', 'ring', 'Scheduled'],
  skipped: ['stone', 'dash', 'Skipped'],
  cancelled: ['stone', 'dash', 'Cancelled'],
  active: ['olive', 'dot', 'Active'],
  expired: ['stone', 'dash', 'Expired'],
  revoked: ['brick', 'dash', 'Revoked'],
  paused: ['stone', 'ring', 'Paused'],
};
export function StatusPill({ status, label }: { status: string; label?: string }) {
  const [tone, shape, text] = GENERIC[status] ?? ['stone', 'dot', status];
  return (
    <Pill tone={tone} shape={shape}>
      {label ?? text}
    </Pill>
  );
}
