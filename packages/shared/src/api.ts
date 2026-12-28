/**
 * Response shapes of the ClientFlow HTTP API. The API's services are typed
 * against these interfaces and the web app consumes them, so a breaking change
 * fails type checking on both sides. Dates travel as ISO 8601 strings.
 */
import type { CalcRules, TaxMode } from './quote-math';
import type { RoundingMode } from './money';
import type {
  BookingStatus,
  EnquiryStage,
  InvoiceDisplayStatus,
  InvoiceStatus,
  PaymentAttemptStatus,
  QuoteStatus,
  Role,
} from './states';

export type IsoDate = string;
/** Wire type for date-time fields: ISO 8601 string in JSON (a Date before serialisation on the server). */
export type IsoDateTime = string | Date;

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}

export interface Paginated<T> {
  data: T[];
  page: number;
  pageSize: number;
  total: number;
}

// ---------------------------------------------------------------- identity

export interface OrganizationSettings {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  currency: string;
  locale: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  website: string | null;
  taxLabel: string;
  taxRateBps: number;
  taxMode: TaxMode;
  taxRegistration: string | null;
  roundingMode: RoundingMode;
  quotePrefix: string;
  invoicePrefix: string;
  defaultDepositBps: number;
  depositDueDays: number;
  balanceDueDaysBeforeEvent: number;
  quoteValidityDays: number;
  paymentTermsDays: number;
  brandColor: string;
  portalDisplayName: string | null;
  portalIntro: string | null;
  cancellationPolicy: string | null;
  defaultTerms: string | null;
  currencyLocked: boolean;
}

export interface MeResponse {
  user: { id: string; name: string; email: string };
  organization: OrganizationSettings | null;
  role: Role | null;
  memberships: { organizationId: string; organizationName: string; role: Role }[];
  csrfToken: string;
  environment: {
    demoMode: boolean;
    serverNow: IsoDateTime;
    clockOffsetMs: number;
    paymentProvider: 'simulator' | 'stripe';
    emailProvider: 'preview' | 'smtp';
  };
}

export interface TeamMember {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: IsoDateTime;
  isYou: boolean;
}

export interface PendingInvite {
  id: string;
  email: string;
  role: Role;
  expiresAt: IsoDateTime;
  createdAt: IsoDateTime;
}

export interface UserRef {
  id: string;
  name: string;
}

// ---------------------------------------------------------------- catalogue and resources

export interface ServiceItem {
  id: string;
  name: string;
  description: string | null;
  kind: 'service' | 'package';
  unitLabel: string;
  unitPriceMinor: number;
  defaultQuantityX100: number;
  taxable: boolean;
  inclusions: string[];
  durationMinutes: number | null;
  active: boolean;
  sortOrder: number;
}

export interface Resource {
  id: string;
  name: string;
  kind: 'photographer' | 'studio' | 'equipment';
  userId: string | null;
  active: boolean;
  availability: { weekday: number; startMinute: number; endMinute: number }[];
}

export interface AvailabilityBlock {
  id: string;
  resourceId: string;
  startsAt: IsoDateTime;
  endsAt: IsoDateTime;
  reason: string;
}

// ---------------------------------------------------------------- CRM

export interface ClientSummary {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  archivedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  openEnquiries: number;
  billedMinor: number;
  paidMinor: number;
}

export interface ClientDetail extends ClientSummary {
  notes: string | null;
  contacts: Contact[];
  enquiries: EnquiryListItem[];
  invoices: InvoiceSummary[];
}

export interface Contact {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  role: string;
  isPrimary: boolean;
}

export interface EnquiryListItem {
  id: string;
  title: string;
  stage: EnquiryStage;
  eventType: string;
  eventDate: IsoDate | null;
  venue: string | null;
  source: string;
  estimatedValueMinor: number | null;
  /** Value of the latest quote if there is one, otherwise the estimate. */
  valueMinor: number | null;
  valueBasis: 'quote' | 'estimate' | null;
  nextStep: string | null;
  nextFollowUpAt: IsoDateTime | null;
  lastActivityAt: IsoDateTime;
  createdAt: IsoDateTime;
  client: { id: string; name: string; email: string | null };
  owner: UserRef | null;
  latestQuote: { id: string; reference: string; status: QuoteStatus; totalMinor: number } | null;
}

export interface TimelineEntry {
  id: string;
  kind: 'audit' | 'note' | 'email';
  at: IsoDateTime;
  actor: string;
  summary: string;
  body?: string;
  action?: string;
}

export interface EnquiryDetail extends EnquiryListItem {
  message: string | null;
  guestCount: number | null;
  lostReason: string | null;
  completedAt: IsoDateTime | null;
  clientDetail: {
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    company: string | null;
  };
  contacts: Contact[];
  quotes: QuoteSummary[];
  bookings: BookingSummary[];
  invoices: InvoiceSummary[];
  portalLinks: PortalLinkSummary[];
  stageHistory: {
    fromStage: EnquiryStage | null;
    toStage: EnquiryStage;
    at: IsoDateTime;
    actor: string;
    reason: string | null;
  }[];
  timeline: TimelineEntry[];
  outstandingMinor: number;
}

export interface PortalLinkSummary {
  id: string;
  status: 'active' | 'expired' | 'revoked';
  createdAt: IsoDateTime;
  expiresAt: IsoDateTime;
  revokedAt: IsoDateTime | null;
  lastUsedAt: IsoDateTime | null;
  createdBy: string | null;
}

export interface ParsedEmailSuggestion {
  name: string | null;
  email: string | null;
  phone: string | null;
  eventDate: IsoDate | null;
  eventType: string | null;
  venue: string | null;
  message: string;
  existingClient: { id: string; name: string } | null;
}

// ---------------------------------------------------------------- quotes

export interface QuoteSummary {
  id: string;
  reference: string;
  title: string;
  status: QuoteStatus;
  effectiveStatus: QuoteStatus;
  currentVersion: number;
  sentVersion: number | null;
  totalMinor: number;
  depositMinor: number;
  currency: string;
  expiresAt: IsoDateTime | null;
  sentAt: IsoDateTime | null;
  acceptedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  client: { id: string; name: string };
  enquiryId: string;
  enquiryTitle: string;
}

export interface QuoteLine {
  id?: string;
  serviceId: string | null;
  description: string;
  details: string | null;
  quantityX100: number;
  unitLabel: string;
  unitPriceMinor: number;
  taxable: boolean;
  lineTotalMinor: number;
  discountMinor: number;
  netMinor: number;
}

export interface QuoteVersionDetail {
  id: string;
  version: number;
  currency: string;
  discountType: 'none' | 'percent' | 'fixed';
  discountValue: number;
  depositType: 'none' | 'percent' | 'fixed';
  depositValue: number;
  depositDueDays: number;
  expiresAt: IsoDateTime | null;
  notesToClient: string | null;
  terms: string | null;
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  taxableBaseMinor: number;
  taxMinor: number;
  totalMinor: number;
  depositMinor: number;
  balanceMinor: number;
  rules: CalcRules;
  contentHash: string | null;
  sentAt: IsoDateTime | null;
  items: QuoteLine[];
}

export interface QuoteAcceptanceView {
  version: number;
  signerName: string;
  confirmationText: string;
  acceptedAt: IsoDateTime;
  contentHash: string;
}

export interface QuoteDetail extends QuoteSummary {
  declinedAt: IsoDateTime | null;
  declinedReason: string | null;
  enquiry: {
    id: string;
    title: string;
    eventDate: IsoDate | null;
    venue: string | null;
    stage: EnquiryStage;
  };
  version: QuoteVersionDetail;
  versions: { version: number; totalMinor: number; sentAt: IsoDateTime | null; createdAt: IsoDateTime }[];
  acceptance: QuoteAcceptanceView | null;
  booking: BookingSummary | null;
  invoices: InvoiceSummary[];
  organization: {
    name: string;
    email: string | null;
    phone: string | null;
    address: string | null;
    taxRegistration: string | null;
    brandColor: string;
  };
}

export interface SendQuoteResult {
  quote: QuoteDetail;
  portalUrl: string;
  emailId: string;
}

// ---------------------------------------------------------------- bookings

export interface BookingSummary {
  id: string;
  title: string;
  status: BookingStatus;
  startsAt: IsoDateTime;
  endsAt: IsoDateTime;
  timezone: string;
  venue: string | null;
  resource: { id: string; name: string };
  client: { id: string; name: string };
  enquiryId: string | null;
}

export interface BookingDetail extends BookingSummary {
  internalNotes: string | null;
  cancelReason: string | null;
  cancelledAt: IsoDateTime | null;
  completedAt: IsoDateTime | null;
  quoteId: string | null;
  clientEmail: string | null;
  clientPhone: string | null;
  invoices: InvoiceSummary[];
  history: TimelineEntry[];
}

export interface BookingConflict {
  id: string;
  title: string;
  startsAt: IsoDateTime;
  endsAt: IsoDateTime;
  resourceName: string;
}

export interface AvailabilityWarning {
  kind: 'outside_hours' | 'blocked';
  message: string;
}

export interface CalendarResponse {
  timezone: string;
  from: IsoDateTime;
  to: IsoDateTime;
  bookings: BookingSummary[];
  blocks: AvailabilityBlock[];
  resources: Resource[];
  /** Enquiries with an event date in range that are not booked yet (pencilled interest). */
  unbookedEvents: {
    enquiryId: string;
    title: string;
    eventDate: IsoDate;
    stage: EnquiryStage;
    clientName: string;
  }[];
}

// ---------------------------------------------------------------- invoices and payments

export interface InvoiceSummary {
  id: string;
  reference: string;
  title: string;
  kind: 'deposit' | 'balance' | 'standard';
  status: InvoiceStatus;
  displayStatus: InvoiceDisplayStatus;
  currency: string;
  totalMinor: number;
  amountPaidMinor: number;
  outstandingMinor: number;
  issuedAt: IsoDateTime | null;
  dueAt: IsoDateTime | null;
  paidAt: IsoDateTime | null;
  client: { id: string; name: string };
  enquiryId: string | null;
}

export interface PaymentView {
  id: string;
  provider: 'simulator' | 'stripe' | 'manual';
  amountMinor: number;
  currency: string;
  method: string;
  reference: string | null;
  receivedAt: IsoDateTime;
  isSynthetic: boolean;
}

export interface PaymentAttemptView {
  id: string;
  provider: 'simulator' | 'stripe';
  providerRef: string | null;
  amountMinor: number;
  currency: string;
  status: PaymentAttemptStatus;
  failureReason: string | null;
  needsReview: boolean;
  reviewReason: string | null;
  createdAt: IsoDateTime;
  lastEventAt: IsoDateTime | null;
}

export interface InvoiceDetail extends InvoiceSummary {
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  rules: Record<string, unknown>;
  notes: string | null;
  voidReason: string | null;
  voidedAt: IsoDateTime | null;
  quote: { id: string; reference: string } | null;
  booking: { id: string; title: string; startsAt: IsoDateTime; timezone: string } | null;
  items: {
    id: string;
    description: string;
    quantityX100: number;
    unitPriceMinor: number;
    taxable: boolean;
    lineTotalMinor: number;
  }[];
  payments: PaymentView[];
  attempts: PaymentAttemptView[];
  clientDetail: { id: string; name: string; email: string | null; phone: string | null };
  organization: {
    name: string;
    email: string | null;
    phone: string | null;
    address: string | null;
    taxRegistration: string | null;
    brandColor: string;
    timezone: string;
  };
  history: TimelineEntry[];
}

// ---------------------------------------------------------------- portal

export interface PortalView {
  organization: {
    name: string;
    displayName: string;
    email: string | null;
    phone: string | null;
    website: string | null;
    brandColor: string;
    intro: string | null;
    timezone: string;
    locale: string;
    address: string | null;
    taxRegistration: string | null;
  };
  client: { name: string };
  project: { title: string; eventDate: IsoDate | null; venue: string | null };
  expiresAt: IsoDateTime;
  quotes: PortalQuote[];
  booking: {
    title: string;
    startsAt: IsoDateTime;
    endsAt: IsoDateTime;
    timezone: string;
    venue: string | null;
    status: BookingStatus;
  } | null;
  invoices: PortalInvoice[];
  paymentProvider: 'simulator' | 'stripe';
  serverNow: IsoDateTime;
}

export type PortalQuoteState = 'open' | 'accepted' | 'declined' | 'expired' | 'revising';

export interface PortalQuote {
  id: string;
  reference: string;
  title: string;
  state: PortalQuoteState;
  version: number | null;
  expiresAt: IsoDateTime | null;
  sentAt: IsoDateTime | null;
  currency: string;
  items: {
    description: string;
    details: string | null;
    quantityX100: number;
    unitLabel: string;
    unitPriceMinor: number;
    lineTotalMinor: number;
    taxable: boolean;
  }[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  depositMinor: number;
  balanceMinor: number;
  depositDueDays: number;
  rules: CalcRules | null;
  notesToClient: string | null;
  terms: string | null;
  contentHash: string | null;
  acceptance: { signerName: string; acceptedAt: IsoDateTime; version: number } | null;
  confirmationText: string;
}

export interface PortalInvoice {
  id: string;
  reference: string;
  title: string;
  kind: 'deposit' | 'balance' | 'standard';
  displayStatus: InvoiceDisplayStatus;
  currency: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  amountPaidMinor: number;
  outstandingMinor: number;
  dueAt: IsoDateTime | null;
  issuedAt: IsoDateTime | null;
  items: { description: string; quantityX100: number; unitPriceMinor: number; lineTotalMinor: number }[];
  payments: { amountMinor: number; receivedAt: IsoDateTime; method: string; isSynthetic: boolean }[];
  pendingAttempt: { id: string; status: PaymentAttemptStatus } | null;
}

export interface PortalCheckout {
  attemptId: string;
  provider: 'simulator' | 'stripe';
  redirectUrl: string;
}

export interface SimulatorCheckoutView {
  attemptId: string;
  status: PaymentAttemptStatus;
  amountMinor: number;
  currency: string;
  invoiceReference: string;
  organizationName: string;
  failureReason: string | null;
  deliveries: {
    eventId: string;
    type: string;
    status: string;
    deliveries: number;
    receivedAt: IsoDateTime;
  }[];
}

// ---------------------------------------------------------------- today, reports, notifications

export interface TodayResponse {
  timezone: string;
  now: IsoDateTime;
  range: { from: IsoDateTime; to: IsoDateTime; label: string };
  schedule: BookingSummary[];
  followUps: (EnquiryListItem & { overdue: boolean })[];
  unpaidInvoices: InvoiceSummary[];
  pipeline: { stage: EnquiryStage; count: number; valueMinor: number }[];
  quotesAwaiting: QuoteSummary[];
  currency: string;
  onboarding: { key: string; label: string; done: boolean; href: string }[];
}

export interface ReportSummary {
  from: IsoDateTime;
  to: IsoDateTime;
  timezone: string;
  currency: string;
  generatedAt: IsoDateTime;
  metrics: {
    enquiriesReceived: number;
    enquiriesConverted: number;
    conversionRateBps: number | null;
    bookedValueMinor: number;
    collectedMinor: number;
    collectedSyntheticMinor: number;
    outstandingMinor: number;
    overdueMinor: number;
  };
  definitions: Record<string, string>;
  monthly: { month: string; label: string; bookedMinor: number; collectedMinor: number }[];
  bySource: { source: string; received: number; converted: number }[];
  overdue: InvoiceSummary[];
  reconciliation: {
    invoicesChecked: number;
    mismatchedInvoices: {
      id: string;
      reference: string;
      recordedPaidMinor: number;
      ledgerPaidMinor: number;
    }[];
    attemptsNeedingReview: { id: string; invoiceReference: string; reason: string | null }[];
    overpaidInvoices: { id: string; reference: string; overpaidMinor: number }[];
  };
}

export interface EmailMessageView {
  id: string;
  toEmail: string;
  toName: string | null;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  templateKey: string | null;
  relatedType: string | null;
  relatedId: string | null;
  status: 'queued' | 'previewed' | 'sent' | 'failed';
  provider: string | null;
  attempts: number;
  lastError: string | null;
  sentAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}

export interface ReminderView {
  id: string;
  kind: string;
  targetType: string;
  targetId: string;
  targetLabel: string;
  channel: 'email' | 'internal';
  templateKey: string | null;
  dueAt: IsoDateTime;
  status: 'scheduled' | 'sent' | 'skipped' | 'cancelled';
  note: string | null;
  skipReason: string | null;
  automationRuleName: string | null;
  firedAt: IsoDateTime | null;
}

export interface AutomationRuleView {
  id: string;
  name: string;
  trigger: 'quote_sent' | 'invoice_due' | 'booking_start';
  offsetMinutes: number;
  templateKey: string;
  active: boolean;
  scheduledCount: number;
}

export interface EmailTemplateView {
  key: string;
  label: string;
  subject: string;
  body: string;
  updatedAt: IsoDateTime;
}

export interface JobView {
  id: string;
  type: string;
  status: 'pending' | 'running' | 'done' | 'dead';
  attempts: number;
  maxAttempts: number;
  runAt: IsoDateTime;
  lastError: string | null;
  createdAt: IsoDateTime;
  completedAt: IsoDateTime | null;
}

export interface WebhookEventView {
  id: string;
  provider: string;
  eventId: string;
  type: string;
  status: 'received' | 'processed' | 'ignored' | 'failed';
  statusReason: string | null;
  deliveries: number;
  receivedAt: IsoDateTime;
  processedAt: IsoDateTime | null;
  eventCreatedAt: IsoDateTime | null;
}

export interface AuditEventView {
  id: string;
  actorType: string;
  actorLabel: string;
  action: string;
  entityType: string;
  entityId: string | null;
  enquiryId: string | null;
  summary: string;
  data: Record<string, unknown>;
  createdAt: IsoDateTime;
}
