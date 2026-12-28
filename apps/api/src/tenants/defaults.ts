import type { TemplateKey } from '@clientflow/shared';

/** Starting email templates for a new workspace. Editable in Settings → Templates. */
export const DEFAULT_TEMPLATES: Record<TemplateKey, { subject: string; body: string }> = {
  quote_sent: {
    subject: 'Your proposal from {{studio_name}} ({{quote_reference}})',
    body: `Hi {{client_name}},

Thank you for thinking of us for {{event_title}}. Your proposal is ready to review:

{{portal_link}}

The total is {{quote_total}}. The proposal is open until {{expires_on}}; after that we will need to reissue it so the details stay accurate.

If anything needs adjusting, just reply to this email.

{{studio_name}}
{{studio_email}}`,
  },
  quote_follow_up: {
    subject: 'Checking in on your proposal ({{quote_reference}})',
    body: `Hi {{client_name}},

Just checking you received the proposal for {{event_title}}. It stays open until {{expires_on}}:

{{portal_link}}

Happy to answer any questions.

{{studio_name}}`,
  },
  invoice_issued: {
    subject: 'Invoice {{invoice_reference}} from {{studio_name}}',
    body: `Hi {{client_name}},

Invoice {{invoice_reference}} for {{amount_due}} is due on {{due_on}}.

You can view it and pay online here:
{{portal_link}}

Thank you,
{{studio_name}}`,
  },
  invoice_reminder: {
    subject: 'Reminder: {{invoice_reference}} is due {{due_on}}',
    body: `Hi {{client_name}},

A friendly reminder that {{amount_due}} on invoice {{invoice_reference}} is due on {{due_on}}.

{{portal_link}}

If you have already paid, thank you, and please ignore this message.

{{studio_name}}`,
  },
  payment_receipt: {
    subject: 'Payment received: {{invoice_reference}}',
    body: `Hi {{client_name}},

We received your payment of {{amount_paid}} for invoice {{invoice_reference}}. Thank you.

Your booking details and invoices are always available here:
{{portal_link}}

{{studio_name}}`,
  },
  booking_confirmed: {
    subject: 'Booking confirmed: {{event_title}}',
    body: `Hi {{client_name}},

Your booking is confirmed for {{booking_start}} at {{venue}}.

Everything about your booking, including invoices, is here:
{{portal_link}}

{{studio_name}}`,
  },
  booking_reminder: {
    subject: 'Coming up: {{event_title}}',
    body: `Hi {{client_name}},

A reminder that we are booked for {{booking_start}} at {{venue}}. We will be in touch with final timings.

{{studio_name}}`,
  },
  enquiry_follow_up: {
    subject: 'Following up on your enquiry',
    body: `Hi {{client_name}},

Thanks again for your enquiry about {{event_title}}. Would you like to set up a short call to talk through the day?

{{studio_name}}
{{studio_email}}`,
  },
  team_invite: {
    subject: 'You have been invited to {{studio_name}} on ClientFlow',
    body: `Hello,

You have been invited to join {{studio_name}} on ClientFlow as {{role}}.

Accept the invitation here (the link expires in 7 days):
{{invite_link}}`,
  },
};

export const DEFAULT_AUTOMATIONS: {
  name: string;
  trigger: 'quote_sent' | 'invoice_due' | 'booking_start';
  offsetMinutes: number;
  templateKey: TemplateKey;
}[] = [
  {
    name: 'Follow up on an unanswered proposal',
    trigger: 'quote_sent',
    offsetMinutes: 3 * 1440,
    templateKey: 'quote_follow_up',
  },
  {
    name: 'Remind client before an invoice is due',
    trigger: 'invoice_due',
    offsetMinutes: -3 * 1440,
    templateKey: 'invoice_reminder',
  },
  {
    name: 'Remind client a week before the booking',
    trigger: 'booking_start',
    offsetMinutes: -7 * 1440,
    templateKey: 'booking_reminder',
  },
];

export const DEFAULT_TERMS = `A deposit secures your date. The balance is due before the event as shown on the balance invoice.
If the booking is cancelled, the deposit covers time already reserved and is not refunded; other payments are refunded less any costs already incurred.
Edited images are delivered through an online gallery within the turnaround stated in the proposal.`;

export const DEFAULT_CANCELLATION_POLICY = `Cancelling releases the date for other clients. Paid deposits are kept to cover the reserved date; any refund of other payments is handled with the client directly. Invoices are never deleted: unpaid invoices can be voided with a reason.`;
