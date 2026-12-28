/**
 * Database schema. Conventions:
 * - Every tenant-owned table has `organization_id` and a unique (organization_id, id)
 *   pair; children reference parents through composite foreign keys on that pair,
 *   so a row can never point at another tenant's data.
 * - Money is bigint minor units next to a currency code. Instants are timestamptz.
 * - Constraints Drizzle cannot express (GiST exclusion for bookings) live in a
 *   hand-written migration: drizzle/0001_constraints.sql.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().defaultRandom();
const orgId = () => uuid('organization_id').notNull();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();
const updatedAt = () => ts('updated_at').notNull().defaultNow();
const money = (name: string) => bigint(name, { mode: 'number' });

export const roleEnum = pgEnum('role', ['owner', 'staff', 'readonly']);
export const enquiryStageEnum = pgEnum('enquiry_stage', [
  'new',
  'contacted',
  'quoted',
  'booked',
  'completed',
  'lost',
]);
export const quoteStatusEnum = pgEnum('quote_status', ['draft', 'sent', 'accepted', 'declined', 'expired']);
export const invoiceStatusEnum = pgEnum('invoice_status', ['draft', 'issued', 'paid', 'void']);
export const invoiceKindEnum = pgEnum('invoice_kind', ['deposit', 'balance', 'standard']);
export const bookingStatusEnum = pgEnum('booking_status', [
  'tentative',
  'confirmed',
  'completed',
  'cancelled',
]);
export const attemptStatusEnum = pgEnum('payment_attempt_status', [
  'pending',
  'processing',
  'succeeded',
  'failed',
  'expired',
]);
export const jobStatusEnum = pgEnum('job_status', ['pending', 'running', 'done', 'dead']);
export const emailStatusEnum = pgEnum('email_status', ['queued', 'previewed', 'sent', 'failed']);
export const webhookStatusEnum = pgEnum('webhook_status', ['received', 'processed', 'ignored', 'failed']);
export const reminderStatusEnum = pgEnum('reminder_status', ['scheduled', 'sent', 'skipped', 'cancelled']);
export const actorTypeEnum = pgEnum('actor_type', ['user', 'client', 'system', 'webhook']);

// ---------------------------------------------------------------------------
// Identity and tenancy
// ---------------------------------------------------------------------------

export const organizations = pgTable('organizations', {
  id: id(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  timezone: text('timezone').notNull(),
  currency: text('currency').notNull(),
  locale: text('locale').notNull().default('en-AU'),
  email: text('email'),
  phone: text('phone'),
  address: text('address'),
  website: text('website'),
  taxLabel: text('tax_label').notNull().default('GST'),
  taxRateBps: integer('tax_rate_bps').notNull().default(1000),
  taxMode: text('tax_mode').$type<'exclusive' | 'inclusive'>().notNull().default('inclusive'),
  taxRegistration: text('tax_registration'),
  roundingMode: text('rounding_mode').$type<'half_up' | 'half_even'>().notNull().default('half_up'),
  quotePrefix: text('quote_prefix').notNull().default('Q-'),
  invoicePrefix: text('invoice_prefix').notNull().default('INV-'),
  nextQuoteNumber: integer('next_quote_number').notNull().default(1),
  nextInvoiceNumber: integer('next_invoice_number').notNull().default(1),
  defaultDepositBps: integer('default_deposit_bps').notNull().default(3000),
  depositDueDays: integer('deposit_due_days').notNull().default(7),
  balanceDueDaysBeforeEvent: integer('balance_due_days_before_event').notNull().default(14),
  quoteValidityDays: integer('quote_validity_days').notNull().default(14),
  paymentTermsDays: integer('payment_terms_days').notNull().default(14),
  brandColor: text('brand_color').notNull().default('#7A2E3A'),
  portalDisplayName: text('portal_display_name'),
  portalIntro: text('portal_intro'),
  cancellationPolicy: text('cancellation_policy'),
  defaultTerms: text('default_terms'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    lastLoginAt: ts('last_login_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('users_email_lower_unique').on(sql`lower(${t.email})`)],
);

export const memberships = pgTable(
  'memberships',
  {
    id: id(),
    organizationId: orgId().references(() => organizations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: roleEnum('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('memberships_org_user_unique').on(t.organizationId, t.userId),
    index('memberships_user_idx').on(t.userId),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    activeOrganizationId: uuid('active_organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    csrfToken: text('csrf_token').notNull(),
    expiresAt: ts('expires_at').notNull(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const invites = pgTable(
  'invites',
  {
    id: id(),
    organizationId: orgId().references(() => organizations.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: roleEnum('role').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    invitedBy: uuid('invited_by').references(() => users.id),
    expiresAt: ts('expires_at').notNull(),
    acceptedAt: ts('accepted_at'),
    revokedAt: ts('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [index('invites_org_idx').on(t.organizationId)],
);

// ---------------------------------------------------------------------------
// CRM
// ---------------------------------------------------------------------------

export const clients = pgTable(
  'clients',
  {
    id: id(),
    organizationId: orgId().references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    email: text('email'),
    phone: text('phone'),
    company: text('company'),
    notes: text('notes'),
    archivedAt: ts('archived_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('clients_org_id_unique').on(t.organizationId, t.id),
    index('clients_org_name_idx').on(t.organizationId, sql`lower(${t.name})`),
    index('clients_org_email_idx').on(t.organizationId, sql`lower(${t.email})`),
  ],
);

export const contacts = pgTable(
  'contacts',
  {
    id: id(),
    organizationId: orgId(),
    clientId: uuid('client_id').notNull(),
    name: text('name').notNull(),
    email: text('email'),
    phone: text('phone'),
    role: text('role').notNull().default('primary'),
    isPrimary: boolean('is_primary').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'contacts_client_fk',
      columns: [t.organizationId, t.clientId],
      foreignColumns: [clients.organizationId, clients.id],
    }).onDelete('cascade'),
    index('contacts_client_idx').on(t.organizationId, t.clientId),
  ],
);

export const resources = pgTable(
  'resources',
  {
    id: id(),
    organizationId: orgId().references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').$type<'photographer' | 'studio' | 'equipment'>().notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [unique('resources_org_id_unique').on(t.organizationId, t.id)],
);

export const availabilityRules = pgTable(
  'availability_rules',
  {
    id: id(),
    organizationId: orgId(),
    resourceId: uuid('resource_id').notNull(),
    /** ISO weekday, 1 = Monday … 7 = Sunday, in the organisation's timezone. */
    weekday: smallint('weekday').notNull(),
    startMinute: integer('start_minute').notNull(),
    endMinute: integer('end_minute').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'availability_rules_resource_fk',
      columns: [t.organizationId, t.resourceId],
      foreignColumns: [resources.organizationId, resources.id],
    }).onDelete('cascade'),
    check(
      'availability_rules_range',
      sql`${t.weekday} between 1 and 7 and ${t.startMinute} >= 0 and ${t.endMinute} <= 1440 and ${t.endMinute} > ${t.startMinute}`,
    ),
  ],
);

export const availabilityBlocks = pgTable(
  'availability_blocks',
  {
    id: id(),
    organizationId: orgId(),
    resourceId: uuid('resource_id').notNull(),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    reason: text('reason').notNull(),
    createdBy: uuid('created_by').references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'availability_blocks_resource_fk',
      columns: [t.organizationId, t.resourceId],
      foreignColumns: [resources.organizationId, resources.id],
    }).onDelete('cascade'),
    check('availability_blocks_order', sql`${t.endsAt} > ${t.startsAt}`),
    index('availability_blocks_range_idx').on(t.organizationId, t.startsAt),
  ],
);

export const enquiries = pgTable(
  'enquiries',
  {
    id: id(),
    organizationId: orgId(),
    clientId: uuid('client_id').notNull(),
    title: text('title').notNull(),
    eventType: text('event_type').notNull(),
    eventDate: date('event_date', { mode: 'string' }),
    venue: text('venue'),
    guestCount: integer('guest_count'),
    source: text('source').notNull(),
    stage: enquiryStageEnum('stage').notNull().default('new'),
    estimatedValueMinor: money('estimated_value_minor'),
    message: text('message'),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    nextStep: text('next_step'),
    nextFollowUpAt: ts('next_follow_up_at'),
    lastActivityAt: ts('last_activity_at').notNull().defaultNow(),
    lostReason: text('lost_reason'),
    completedAt: ts('completed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('enquiries_org_id_unique').on(t.organizationId, t.id),
    foreignKey({
      name: 'enquiries_client_fk',
      columns: [t.organizationId, t.clientId],
      foreignColumns: [clients.organizationId, clients.id],
    }),
    index('enquiries_org_stage_idx').on(t.organizationId, t.stage),
    index('enquiries_org_event_idx').on(t.organizationId, t.eventDate),
    index('enquiries_org_follow_up_idx').on(t.organizationId, t.nextFollowUpAt),
    index('enquiries_org_created_idx').on(t.organizationId, t.createdAt),
  ],
);

export const enquiryStageHistory = pgTable(
  'enquiry_stage_history',
  {
    id: id(),
    organizationId: orgId(),
    enquiryId: uuid('enquiry_id').notNull(),
    fromStage: enquiryStageEnum('from_stage'),
    toStage: enquiryStageEnum('to_stage').notNull(),
    actorType: actorTypeEnum('actor_type').notNull(),
    changedBy: uuid('changed_by').references(() => users.id, { onDelete: 'set null' }),
    reason: text('reason'),
    changedAt: ts('changed_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'stage_history_enquiry_fk',
      columns: [t.organizationId, t.enquiryId],
      foreignColumns: [enquiries.organizationId, enquiries.id],
    }).onDelete('cascade'),
    index('stage_history_enquiry_idx').on(t.organizationId, t.enquiryId),
  ],
);

export const enquiryNotes = pgTable(
  'enquiry_notes',
  {
    id: id(),
    organizationId: orgId(),
    enquiryId: uuid('enquiry_id').notNull(),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'enquiry_notes_enquiry_fk',
      columns: [t.organizationId, t.enquiryId],
      foreignColumns: [enquiries.organizationId, enquiries.id],
    }).onDelete('cascade'),
    index('enquiry_notes_enquiry_idx').on(t.organizationId, t.enquiryId),
  ],
);

// ---------------------------------------------------------------------------
// Services and quoting
// ---------------------------------------------------------------------------

export const services = pgTable(
  'services',
  {
    id: id(),
    organizationId: orgId().references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    kind: text('kind').$type<'service' | 'package'>().notNull().default('service'),
    unitLabel: text('unit_label').notNull().default('item'),
    unitPriceMinor: money('unit_price_minor').notNull(),
    defaultQuantityX100: integer('default_quantity_x100').notNull().default(100),
    taxable: boolean('taxable').notNull().default(true),
    inclusions: jsonb('inclusions').$type<string[]>().notNull().default([]),
    durationMinutes: integer('duration_minutes'),
    active: boolean('active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('services_org_id_unique').on(t.organizationId, t.id),
    check('services_price_nonneg', sql`${t.unitPriceMinor} >= 0`),
  ],
);

export const quotes = pgTable(
  'quotes',
  {
    id: id(),
    organizationId: orgId(),
    enquiryId: uuid('enquiry_id').notNull(),
    clientId: uuid('client_id').notNull(),
    number: integer('number').notNull(),
    reference: text('reference').notNull(),
    title: text('title').notNull(),
    status: quoteStatusEnum('status').notNull().default('draft'),
    currentVersion: integer('current_version').notNull().default(1),
    sentVersion: integer('sent_version'),
    expiresAt: ts('expires_at'),
    sentAt: ts('sent_at'),
    acceptedAt: ts('accepted_at'),
    declinedAt: ts('declined_at'),
    declinedReason: text('declined_reason'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('quotes_org_id_unique').on(t.organizationId, t.id),
    unique('quotes_org_number_unique').on(t.organizationId, t.number),
    foreignKey({
      name: 'quotes_enquiry_fk',
      columns: [t.organizationId, t.enquiryId],
      foreignColumns: [enquiries.organizationId, enquiries.id],
    }),
    foreignKey({
      name: 'quotes_client_fk',
      columns: [t.organizationId, t.clientId],
      foreignColumns: [clients.organizationId, clients.id],
    }),
    index('quotes_org_status_idx').on(t.organizationId, t.status),
    index('quotes_org_enquiry_idx').on(t.organizationId, t.enquiryId),
  ],
);

export const quoteVersions = pgTable(
  'quote_versions',
  {
    id: id(),
    organizationId: orgId(),
    quoteId: uuid('quote_id').notNull(),
    version: integer('version').notNull(),
    currency: text('currency').notNull(),
    discountType: text('discount_type').$type<'none' | 'percent' | 'fixed'>().notNull().default('none'),
    /** Basis points for percent discounts, minor units for fixed discounts. */
    discountValue: bigint('discount_value', { mode: 'number' }).notNull().default(0),
    depositType: text('deposit_type').$type<'none' | 'percent' | 'fixed'>().notNull().default('percent'),
    depositValue: bigint('deposit_value', { mode: 'number' }).notNull().default(0),
    depositDueDays: integer('deposit_due_days').notNull().default(7),
    expiresAt: ts('expires_at'),
    notesToClient: text('notes_to_client'),
    terms: text('terms'),
    subtotalMinor: money('subtotal_minor').notNull().default(0),
    discountMinor: money('discount_minor').notNull().default(0),
    netMinor: money('net_minor').notNull().default(0),
    taxableBaseMinor: money('taxable_base_minor').notNull().default(0),
    taxMinor: money('tax_minor').notNull().default(0),
    totalMinor: money('total_minor').notNull().default(0),
    depositMinor: money('deposit_minor').notNull().default(0),
    balanceMinor: money('balance_minor').notNull().default(0),
    rules: jsonb('rules').$type<Record<string, unknown>>().notNull(),
    contentHash: text('content_hash'),
    sentAt: ts('sent_at'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('quote_versions_org_id_unique').on(t.organizationId, t.id),
    unique('quote_versions_quote_version_unique').on(t.quoteId, t.version),
    foreignKey({
      name: 'quote_versions_quote_fk',
      columns: [t.organizationId, t.quoteId],
      foreignColumns: [quotes.organizationId, quotes.id],
    }),
  ],
);

export const quoteItems = pgTable(
  'quote_items',
  {
    id: id(),
    organizationId: orgId(),
    quoteVersionId: uuid('quote_version_id').notNull(),
    serviceId: uuid('service_id'),
    description: text('description').notNull(),
    details: text('details'),
    quantityX100: integer('quantity_x100').notNull(),
    unitLabel: text('unit_label').notNull().default('item'),
    unitPriceMinor: money('unit_price_minor').notNull(),
    taxable: boolean('taxable').notNull().default(true),
    lineTotalMinor: money('line_total_minor').notNull(),
    discountMinor: money('discount_minor').notNull().default(0),
    netMinor: money('net_minor').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [
    foreignKey({
      name: 'quote_items_version_fk',
      columns: [t.organizationId, t.quoteVersionId],
      foreignColumns: [quoteVersions.organizationId, quoteVersions.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'quote_items_service_fk',
      columns: [t.organizationId, t.serviceId],
      foreignColumns: [services.organizationId, services.id],
    }),
    index('quote_items_version_idx').on(t.quoteVersionId),
    check('quote_items_quantity_positive', sql`${t.quantityX100} > 0`),
  ],
);

export const quoteAcceptances = pgTable(
  'quote_acceptances',
  {
    id: id(),
    organizationId: orgId(),
    quoteId: uuid('quote_id').notNull(),
    quoteVersionId: uuid('quote_version_id').notNull(),
    version: integer('version').notNull(),
    signerName: text('signer_name').notNull(),
    confirmationText: text('confirmation_text').notNull(),
    contentHash: text('content_hash').notNull(),
    acceptedAt: ts('accepted_at').notNull(),
    ipHash: text('ip_hash'),
    userAgent: text('user_agent'),
    portalTokenId: uuid('portal_token_id'),
  },
  (t) => [
    // One acceptance per quote, ever: the database rejects a duplicate even under a race.
    unique('quote_acceptances_quote_unique').on(t.quoteId),
    foreignKey({
      name: 'quote_acceptances_quote_fk',
      columns: [t.organizationId, t.quoteId],
      foreignColumns: [quotes.organizationId, quotes.id],
    }),
    foreignKey({
      name: 'quote_acceptances_version_fk',
      columns: [t.organizationId, t.quoteVersionId],
      foreignColumns: [quoteVersions.organizationId, quoteVersions.id],
    }),
  ],
);

// ---------------------------------------------------------------------------
// Bookings
// ---------------------------------------------------------------------------

export const bookings = pgTable(
  'bookings',
  {
    id: id(),
    organizationId: orgId(),
    enquiryId: uuid('enquiry_id'),
    clientId: uuid('client_id').notNull(),
    resourceId: uuid('resource_id').notNull(),
    quoteId: uuid('quote_id'),
    title: text('title').notNull(),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    timezone: text('timezone').notNull(),
    venue: text('venue'),
    status: bookingStatusEnum('status').notNull().default('confirmed'),
    internalNotes: text('internal_notes'),
    cancelledAt: ts('cancelled_at'),
    cancelReason: text('cancel_reason'),
    completedAt: ts('completed_at'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('bookings_org_id_unique').on(t.organizationId, t.id),
    foreignKey({
      name: 'bookings_enquiry_fk',
      columns: [t.organizationId, t.enquiryId],
      foreignColumns: [enquiries.organizationId, enquiries.id],
    }),
    foreignKey({
      name: 'bookings_client_fk',
      columns: [t.organizationId, t.clientId],
      foreignColumns: [clients.organizationId, clients.id],
    }),
    foreignKey({
      name: 'bookings_resource_fk',
      columns: [t.organizationId, t.resourceId],
      foreignColumns: [resources.organizationId, resources.id],
    }),
    foreignKey({
      name: 'bookings_quote_fk',
      columns: [t.organizationId, t.quoteId],
      foreignColumns: [quotes.organizationId, quotes.id],
    }),
    check('bookings_time_order', sql`${t.endsAt} > ${t.startsAt}`),
    index('bookings_org_start_idx').on(t.organizationId, t.startsAt),
    index('bookings_org_resource_idx').on(t.organizationId, t.resourceId, t.startsAt),
    index('bookings_org_enquiry_idx').on(t.organizationId, t.enquiryId),
  ],
);

// ---------------------------------------------------------------------------
// Invoicing and payments
// ---------------------------------------------------------------------------

export const invoices = pgTable(
  'invoices',
  {
    id: id(),
    organizationId: orgId(),
    number: integer('number').notNull(),
    reference: text('reference').notNull(),
    clientId: uuid('client_id').notNull(),
    enquiryId: uuid('enquiry_id'),
    quoteId: uuid('quote_id'),
    bookingId: uuid('booking_id'),
    kind: invoiceKindEnum('kind').notNull(),
    status: invoiceStatusEnum('status').notNull().default('draft'),
    title: text('title').notNull(),
    currency: text('currency').notNull(),
    subtotalMinor: money('subtotal_minor').notNull(),
    discountMinor: money('discount_minor').notNull().default(0),
    taxMinor: money('tax_minor').notNull(),
    totalMinor: money('total_minor').notNull(),
    amountPaidMinor: money('amount_paid_minor').notNull().default(0),
    rules: jsonb('rules').$type<Record<string, unknown>>().notNull(),
    notes: text('notes'),
    issuedAt: ts('issued_at'),
    dueAt: ts('due_at'),
    paidAt: ts('paid_at'),
    voidedAt: ts('voided_at'),
    voidReason: text('void_reason'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('invoices_org_id_unique').on(t.organizationId, t.id),
    unique('invoices_org_number_unique').on(t.organizationId, t.number),
    // Converting the same accepted quote twice cannot create a second deposit/balance invoice.
    uniqueIndex('invoices_quote_kind_unique')
      .on(t.organizationId, t.quoteId, t.kind)
      .where(sql`${t.quoteId} is not null and ${t.status} <> 'void'`),
    foreignKey({
      name: 'invoices_client_fk',
      columns: [t.organizationId, t.clientId],
      foreignColumns: [clients.organizationId, clients.id],
    }),
    foreignKey({
      name: 'invoices_enquiry_fk',
      columns: [t.organizationId, t.enquiryId],
      foreignColumns: [enquiries.organizationId, enquiries.id],
    }),
    foreignKey({
      name: 'invoices_quote_fk',
      columns: [t.organizationId, t.quoteId],
      foreignColumns: [quotes.organizationId, quotes.id],
    }),
    foreignKey({
      name: 'invoices_booking_fk',
      columns: [t.organizationId, t.bookingId],
      foreignColumns: [bookings.organizationId, bookings.id],
    }),
    check('invoices_amounts_valid', sql`${t.totalMinor} >= 0 and ${t.amountPaidMinor} >= 0`),
    index('invoices_org_status_due_idx').on(t.organizationId, t.status, t.dueAt),
    index('invoices_org_client_idx').on(t.organizationId, t.clientId),
    index('invoices_org_enquiry_idx').on(t.organizationId, t.enquiryId),
  ],
);

export const invoiceItems = pgTable(
  'invoice_items',
  {
    id: id(),
    organizationId: orgId(),
    invoiceId: uuid('invoice_id').notNull(),
    description: text('description').notNull(),
    quantityX100: integer('quantity_x100').notNull(),
    unitPriceMinor: money('unit_price_minor').notNull(),
    taxable: boolean('taxable').notNull().default(true),
    lineTotalMinor: money('line_total_minor').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [
    foreignKey({
      name: 'invoice_items_invoice_fk',
      columns: [t.organizationId, t.invoiceId],
      foreignColumns: [invoices.organizationId, invoices.id],
    }).onDelete('cascade'),
    index('invoice_items_invoice_idx').on(t.invoiceId),
  ],
);

export const paymentAttempts = pgTable(
  'payment_attempts',
  {
    id: id(),
    organizationId: orgId(),
    invoiceId: uuid('invoice_id').notNull(),
    provider: text('provider').$type<'simulator' | 'stripe'>().notNull(),
    providerRef: text('provider_ref'),
    checkoutUrl: text('checkout_url'),
    amountMinor: money('amount_minor').notNull(),
    currency: text('currency').notNull(),
    status: attemptStatusEnum('status').notNull().default('pending'),
    failureReason: text('failure_reason'),
    needsReview: boolean('needs_review').notNull().default(false),
    reviewReason: text('review_reason'),
    lastEventAt: ts('last_event_at'),
    expiresAt: ts('expires_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('payment_attempts_org_id_unique').on(t.organizationId, t.id),
    unique('payment_attempts_provider_ref_unique').on(t.provider, t.providerRef),
    foreignKey({
      name: 'payment_attempts_invoice_fk',
      columns: [t.organizationId, t.invoiceId],
      foreignColumns: [invoices.organizationId, invoices.id],
    }),
    index('payment_attempts_invoice_idx').on(t.organizationId, t.invoiceId),
    check('payment_attempts_amount_positive', sql`${t.amountMinor} > 0`),
  ],
);

export const payments = pgTable(
  'payments',
  {
    id: id(),
    organizationId: orgId(),
    invoiceId: uuid('invoice_id').notNull(),
    paymentAttemptId: uuid('payment_attempt_id').unique(),
    provider: text('provider').$type<'simulator' | 'stripe' | 'manual'>().notNull(),
    providerPaymentId: text('provider_payment_id'),
    amountMinor: money('amount_minor').notNull(),
    currency: text('currency').notNull(),
    method: text('method').notNull(),
    reference: text('reference'),
    receivedAt: ts('received_at').notNull(),
    isSynthetic: boolean('is_synthetic').notNull().default(false),
    recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('payments_provider_payment_unique').on(t.provider, t.providerPaymentId),
    foreignKey({
      name: 'payments_invoice_fk',
      columns: [t.organizationId, t.invoiceId],
      foreignColumns: [invoices.organizationId, invoices.id],
    }),
    foreignKey({
      name: 'payments_attempt_fk',
      columns: [t.organizationId, t.paymentAttemptId],
      foreignColumns: [paymentAttempts.organizationId, paymentAttempts.id],
    }),
    check('payments_amount_positive', sql`${t.amountMinor} > 0`),
    index('payments_org_received_idx').on(t.organizationId, t.receivedAt),
    index('payments_invoice_idx').on(t.organizationId, t.invoiceId),
  ],
);

export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: id(),
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    type: text('type').notNull(),
    organizationId: uuid('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: webhookStatusEnum('status').notNull().default('received'),
    statusReason: text('status_reason'),
    deliveries: integer('deliveries').notNull().default(1),
    eventCreatedAt: ts('event_created_at'),
    receivedAt: ts('received_at').notNull().defaultNow(),
    processedAt: ts('processed_at'),
  },
  (t) => [
    // Deduplication key: a provider re-delivering the same event is recognised here.
    unique('webhook_events_provider_event_unique').on(t.provider, t.eventId),
    index('webhook_events_org_received_idx').on(t.organizationId, t.receivedAt),
  ],
);

// ---------------------------------------------------------------------------
// Jobs, outbox, reminders, automation, email
// ---------------------------------------------------------------------------

export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    organizationId: uuid('organization_id').references(() => organizations.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: jobStatusEnum('status').notNull().default('pending'),
    runAt: ts('run_at').notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(6),
    timeoutMs: integer('timeout_ms').notNull().default(30_000),
    lastError: text('last_error'),
    lockedAt: ts('locked_at'),
    lockedBy: text('locked_by'),
    dedupeKey: text('dedupe_key').unique(),
    createdAt: createdAt(),
    completedAt: ts('completed_at'),
  },
  (t) => [
    index('jobs_due_idx').on(t.status, t.runAt),
    index('jobs_org_created_idx').on(t.organizationId, t.createdAt),
  ],
);

export const automationRules = pgTable(
  'automation_rules',
  {
    id: id(),
    organizationId: orgId().references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    trigger: text('trigger').$type<'quote_sent' | 'invoice_due' | 'booking_start'>().notNull(),
    /** Minutes relative to the trigger's anchor time. Negative means before. */
    offsetMinutes: integer('offset_minutes').notNull(),
    templateKey: text('template_key').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique('automation_rules_org_id_unique').on(t.organizationId, t.id)],
);

export const reminders = pgTable(
  'reminders',
  {
    id: id(),
    organizationId: orgId().references(() => organizations.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'follow_up' | 'invoice_due' | 'quote_follow_up' | 'booking_start'>().notNull(),
    automationRuleId: uuid('automation_rule_id'),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    channel: text('channel').$type<'email' | 'internal'>().notNull(),
    templateKey: text('template_key'),
    dueAt: ts('due_at').notNull(),
    status: reminderStatusEnum('status').notNull().default('scheduled'),
    note: text('note'),
    jobId: uuid('job_id'),
    firedAt: ts('fired_at'),
    skipReason: text('skip_reason'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('reminders_org_due_idx').on(t.organizationId, t.status, t.dueAt),
    index('reminders_target_idx').on(t.organizationId, t.targetType, t.targetId),
  ],
);

export const emailTemplates = pgTable(
  'email_templates',
  {
    id: id(),
    organizationId: orgId().references(() => organizations.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: updatedAt(),
  },
  (t) => [unique('email_templates_org_key_unique').on(t.organizationId, t.key)],
);

export const emailMessages = pgTable(
  'email_messages',
  {
    id: id(),
    organizationId: orgId().references(() => organizations.id, { onDelete: 'cascade' }),
    toEmail: text('to_email').notNull(),
    toName: text('to_name'),
    subject: text('subject').notNull(),
    bodyText: text('body_text').notNull(),
    bodyHtml: text('body_html').notNull(),
    templateKey: text('template_key'),
    relatedType: text('related_type'),
    relatedId: uuid('related_id'),
    status: emailStatusEnum('status').notNull().default('queued'),
    provider: text('provider'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    sentAt: ts('sent_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('email_messages_org_created_idx').on(t.organizationId, t.createdAt),
    index('email_messages_related_idx').on(t.organizationId, t.relatedType, t.relatedId),
  ],
);

export const portalTokens = pgTable(
  'portal_tokens',
  {
    id: id(),
    organizationId: orgId(),
    clientId: uuid('client_id').notNull(),
    enquiryId: uuid('enquiry_id').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: ts('expires_at').notNull(),
    revokedAt: ts('revoked_at'),
    revokedBy: uuid('revoked_by').references(() => users.id, { onDelete: 'set null' }),
    lastUsedAt: ts('last_used_at'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'portal_tokens_client_fk',
      columns: [t.organizationId, t.clientId],
      foreignColumns: [clients.organizationId, clients.id],
    }),
    foreignKey({
      name: 'portal_tokens_enquiry_fk',
      columns: [t.organizationId, t.enquiryId],
      foreignColumns: [enquiries.organizationId, enquiries.id],
    }),
    index('portal_tokens_enquiry_idx').on(t.organizationId, t.enquiryId),
  ],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: id(),
    organizationId: orgId().references(() => organizations.id, { onDelete: 'cascade' }),
    actorType: actorTypeEnum('actor_type').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorLabel: text('actor_label').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id'),
    /** The enquiry this event belongs to, so the enquiry timeline is one indexed query. */
    enquiryId: uuid('enquiry_id'),
    summary: text('summary').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    requestId: text('request_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_org_created_idx').on(t.organizationId, t.createdAt),
    index('audit_org_entity_idx').on(t.organizationId, t.entityType, t.entityId),
    index('audit_org_enquiry_idx').on(t.organizationId, t.enquiryId, t.createdAt),
  ],
);

export const systemSettings = pgTable('system_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  updatedAt: updatedAt(),
});
