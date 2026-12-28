/**
 * Minimal, safe template rendering for email templates.
 * Only `{{ name }}` placeholders from an explicit allow-list are replaced; there
 * is no logic, no helpers and no raw HTML injection. Unknown placeholders are
 * left visible so an editor notices the mistake in the preview.
 */

export const TEMPLATE_KEYS = [
  'quote_sent',
  'quote_follow_up',
  'invoice_issued',
  'invoice_reminder',
  'payment_receipt',
  'booking_confirmed',
  'booking_reminder',
  'enquiry_follow_up',
  'team_invite',
] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export const TEMPLATE_LABELS: Record<TemplateKey, string> = {
  quote_sent: 'Quote sent to client',
  quote_follow_up: 'Quote follow-up',
  invoice_issued: 'Invoice issued',
  invoice_reminder: 'Invoice payment reminder',
  payment_receipt: 'Payment receipt',
  booking_confirmed: 'Booking confirmed',
  booking_reminder: 'Upcoming booking reminder',
  enquiry_follow_up: 'Enquiry follow-up',
  team_invite: 'Team invitation',
};

export const TEMPLATE_VARIABLES = [
  'client_name',
  'studio_name',
  'studio_email',
  'portal_link',
  'quote_reference',
  'quote_total',
  'expires_on',
  'invoice_reference',
  'amount_due',
  'due_on',
  'amount_paid',
  'event_title',
  'event_date',
  'booking_start',
  'venue',
  'invite_link',
  'role',
] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];
export type TemplateValues = Partial<Record<TemplateVariable, string>>;

const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*\}\}/g;

export function renderTemplate(template: string, values: TemplateValues): string {
  return template.replace(PLACEHOLDER, (match, name: string) => {
    if (!(TEMPLATE_VARIABLES as readonly string[]).includes(name)) return match;
    const value = values[name as TemplateVariable];
    return value === undefined ? match : value;
  });
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Plain-text body to minimal HTML: escaped, paragraphs, and bare https links made clickable. */
export function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => {
      const escaped = escapeHtml(para).replace(/\n/g, '<br>');
      const linked = escaped.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
      return `<p>${linked}</p>`;
    })
    .join('\n');
}
