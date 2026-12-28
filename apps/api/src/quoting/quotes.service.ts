import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  calculateDocument,
  CalculationError,
  effectiveQuoteStatus,
  formatMoney,
  type CalcRules,
  type Paginated,
  type QuoteDetail,
  type QuoteSummary,
  type QuoteVersionDetail,
  type SendQuoteResult,
} from '@clientflow/shared';
import { and, asc, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { DateTime } from 'luxon';
import { AuditService, userActor, type Actor } from '../audit/audit.service';
import { BookingsService } from '../bookings/bookings.service';
import type { Ctx } from '../common/context';
import { badRequest, conflict, gone, notFound, unprocessable } from '../common/errors';
import { likePattern, pageArgs } from '../common/validation';
import { EnquiriesService } from '../crm/enquiries.service';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import {
  bookings,
  clients,
  enquiries,
  invoices,
  organizations,
  quoteAcceptances,
  quoteItems,
  quotes,
  quoteVersions,
  services,
} from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { canonicalJson, sha256 } from '../infra/crypto';
import { allocateNumber } from '../infra/numbering';
import { InvoicesService } from '../invoicing/invoices.service';
import { JobRegistry, JobsService, type JobRecord } from '../jobs/jobs.service';
import { EmailService } from '../notifications/email.service';
import { quoteValues, studioValues } from '../notifications/message-values';
import { RemindersService } from '../notifications/reminders.service';
import { PortalTokenService } from '../portal/portal-token.service';
import { bookingSummaries, invoiceSummaries, quoteSummaries } from '../read/read-models';
import type {
  ConvertQuoteDto,
  CreateQuoteDto,
  QuoteItemDto,
  QuoteListQueryDto,
  SaveQuoteDto,
} from './quotes.dto';

type QuoteRow = typeof quotes.$inferSelect;
type VersionRow = typeof quoteVersions.$inferSelect;
type OrgRow = typeof organizations.$inferSelect;

export function confirmationText(reference: string, version: number, studio: string): string {
  return `I accept proposal ${reference} (version ${version}) from ${studio}, including its price, deposit and terms. I understand that typing my name records my acceptance; it is not a verified electronic signature.`;
}

/** Hash of exactly what the client is shown. Acceptance must quote this hash back. */
export function contentHashFor(
  quote: Pick<QuoteRow, 'reference' | 'title'>,
  version: VersionRow,
  items: (typeof quoteItems.$inferSelect)[],
): string {
  return sha256(
    canonicalJson({
      reference: quote.reference,
      title: quote.title,
      version: version.version,
      currency: version.currency,
      items: items.map((i) => ({
        description: i.description,
        details: i.details,
        quantityX100: i.quantityX100,
        unitLabel: i.unitLabel,
        unitPriceMinor: i.unitPriceMinor,
        taxable: i.taxable,
        lineTotalMinor: i.lineTotalMinor,
      })),
      discount: { type: version.discountType, value: version.discountValue, minor: version.discountMinor },
      totals: {
        subtotal: version.subtotalMinor,
        tax: version.taxMinor,
        total: version.totalMinor,
        deposit: version.depositMinor,
        balance: version.balanceMinor,
      },
      depositDueDays: version.depositDueDays,
      expiresAt: version.expiresAt?.toISOString() ?? null,
      notesToClient: version.notesToClient,
      terms: version.terms,
      rules: version.rules,
    }),
  );
}

@Injectable()
export class QuotesService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly enquiries: EnquiriesService,
    private readonly bookingsService: BookingsService,
    private readonly invoicesService: InvoicesService,
    private readonly email: EmailService,
    private readonly reminders: RemindersService,
    private readonly portal: PortalTokenService,
    private readonly jobs: JobsService,
    private readonly registry: JobRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register('quote.expire', (job) => this.expireJob(job));
  }

  private async org(tx: DbOrTx, orgId: string): Promise<OrgRow> {
    const [row] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
    if (!row) throw notFound('Workspace');
    return row;
  }

  private endOfDay(date: string, zone: string): Date {
    const dt = DateTime.fromISO(date, { zone });
    if (!dt.isValid) throw badRequest('INVALID_DATE', 'Invalid date');
    return dt.endOf('day').toJSDate();
  }

  async getRow(tx: DbOrTx, orgId: string, id: string, lock = false): Promise<QuoteRow> {
    const q = tx
      .select()
      .from(quotes)
      .where(and(eq(quotes.organizationId, orgId), eq(quotes.id, id)));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw notFound('Quote');
    return row;
  }

  async getVersion(tx: DbOrTx, orgId: string, quoteId: string, version: number): Promise<VersionRow> {
    const [row] = await tx
      .select()
      .from(quoteVersions)
      .where(
        and(
          eq(quoteVersions.organizationId, orgId),
          eq(quoteVersions.quoteId, quoteId),
          eq(quoteVersions.version, version),
        ),
      );
    if (!row) throw notFound('Quote version');
    return row;
  }

  async getItems(tx: DbOrTx, orgId: string, versionId: string) {
    return tx
      .select()
      .from(quoteItems)
      .where(and(eq(quoteItems.organizationId, orgId), eq(quoteItems.quoteVersionId, versionId)))
      .orderBy(asc(quoteItems.sortOrder));
  }

  private calc(
    org: OrgRow,
    items: Pick<QuoteItemDto, 'quantityX100' | 'unitPriceMinor' | 'taxable'>[],
    v: Pick<SaveQuoteDto, 'discountType' | 'discountValue' | 'depositType' | 'depositValue'>,
  ) {
    try {
      return calculateDocument({
        lines: items,
        discount:
          v.discountType === 'percent'
            ? { type: 'percent', bps: v.discountValue }
            : v.discountType === 'fixed'
              ? { type: 'fixed', amountMinor: v.discountValue }
              : { type: 'none' },
        deposit:
          v.depositType === 'percent'
            ? { type: 'percent', bps: v.depositValue }
            : v.depositType === 'fixed'
              ? { type: 'fixed', amountMinor: v.depositValue }
              : { type: 'none' },
        tax: { label: org.taxLabel, rateBps: org.taxRateBps, mode: org.taxMode },
        rounding: org.roundingMode,
      });
    } catch (err) {
      if (err instanceof CalculationError) throw unprocessable(err.code, err.message);
      throw err;
    }
  }

  private async writeItems(
    tx: DbOrTx,
    orgId: string,
    versionId: string,
    items: QuoteItemDto[],
    calc: ReturnType<QuotesService['calc']>,
  ): Promise<void> {
    await tx
      .delete(quoteItems)
      .where(and(eq(quoteItems.organizationId, orgId), eq(quoteItems.quoteVersionId, versionId)));
    if (!items.length) return;
    await tx.insert(quoteItems).values(
      items.map((item, i) => ({
        organizationId: orgId,
        quoteVersionId: versionId,
        serviceId: item.serviceId ?? null,
        description: item.description.trim(),
        details: item.details?.trim() || null,
        quantityX100: item.quantityX100,
        unitLabel: item.unitLabel,
        unitPriceMinor: item.unitPriceMinor,
        taxable: item.taxable,
        lineTotalMinor: calc.lines[i]!.lineTotalMinor,
        discountMinor: calc.lines[i]!.discountMinor,
        netMinor: calc.lines[i]!.netMinor,
        sortOrder: i,
      })),
    );
  }

  private totalsFrom(calc: ReturnType<QuotesService['calc']>) {
    return {
      subtotalMinor: calc.subtotalMinor,
      discountMinor: calc.discountMinor,
      netMinor: calc.netMinor,
      taxableBaseMinor: calc.taxableBaseMinor,
      taxMinor: calc.taxMinor,
      totalMinor: calc.totalMinor,
      depositMinor: calc.depositMinor,
      balanceMinor: calc.balanceMinor,
      rules: calc.rules as unknown as Record<string, unknown>,
    };
  }

  async createFromEnquiry(ctx: Ctx, enquiryId: string, dto: CreateQuoteDto): Promise<QuoteDetail> {
    const id = await this.db.transaction(async (tx) => {
      const enquiry = await this.enquiries.getRow(tx, ctx.orgId, enquiryId, true);
      if (enquiry.stage === 'completed' || enquiry.stage === 'lost') {
        throw unprocessable('ENQUIRY_CLOSED', 'Reopen this enquiry before creating a quote.');
      }
      const org = await this.org(tx, ctx.orgId);
      const chosen = dto.serviceIds?.length
        ? await tx
            .select()
            .from(services)
            .where(
              and(
                eq(services.organizationId, ctx.orgId),
                sql`${services.id} in (${sql.join(
                  dto.serviceIds.map((s) => sql`${s}`),
                  sql`, `,
                )})`,
              ),
            )
        : [];
      if (dto.serviceIds && chosen.length !== new Set(dto.serviceIds).size) throw notFound('Service');
      const items: QuoteItemDto[] = (dto.serviceIds ?? []).map((sid) => {
        const s = chosen.find((c) => c.id === sid)!;
        return {
          serviceId: s.id,
          description: s.name,
          details: s.inclusions.length ? s.inclusions.join('\n') : s.description,
          quantityX100: s.defaultQuantityX100,
          unitLabel: s.unitLabel,
          unitPriceMinor: s.unitPriceMinor,
          taxable: s.taxable,
        };
      });
      const deposit = {
        discountType: 'none' as const,
        discountValue: 0,
        depositType: 'percent' as const,
        depositValue: org.defaultDepositBps,
      };
      const calc = this.calc(org, items, deposit);
      const { number, reference } = await allocateNumber(tx, ctx.orgId, 'quote');
      const expiresAt = DateTime.fromJSDate(this.clock.now())
        .setZone(org.timezone)
        .plus({ days: org.quoteValidityDays })
        .endOf('day')
        .toJSDate();
      const [quote] = await tx
        .insert(quotes)
        .values({
          organizationId: ctx.orgId,
          enquiryId,
          clientId: enquiry.clientId,
          number,
          reference,
          title: dto.title?.trim() || enquiry.title,
          status: 'draft',
          currentVersion: 1,
          expiresAt,
          createdBy: ctx.userId,
          createdAt: this.clock.now(),
        })
        .returning();
      const [version] = await tx
        .insert(quoteVersions)
        .values({
          organizationId: ctx.orgId,
          quoteId: quote!.id,
          version: 1,
          currency: org.currency,
          ...deposit,
          depositDueDays: org.depositDueDays,
          expiresAt,
          terms: org.defaultTerms,
          ...this.totalsFrom(calc),
          createdBy: ctx.userId,
        })
        .returning();
      await this.writeItems(tx, ctx.orgId, version!.id, items, calc);
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'quote.created',
        entityType: 'quote',
        entityId: quote!.id,
        enquiryId,
        summary: `Started quote ${reference}`,
        requestId: ctx.requestId,
      });
      await tx.update(enquiries).set({ lastActivityAt: this.clock.now() }).where(eq(enquiries.id, enquiryId));
      return quote!.id;
    });
    return this.detail(ctx, id);
  }

  /**
   * Save the editable draft. Editing a sent (or expired) quote creates a new
   * version and takes the quote back to draft: the client's link then shows
   * "being revised" until the new version is sent. Accepted and declined
   * quotes are immutable.
   */
  async saveDraft(ctx: Ctx, quoteId: string, dto: SaveQuoteDto): Promise<QuoteDetail> {
    await this.db.transaction(async (tx) => {
      const quote = await this.getRow(tx, ctx.orgId, quoteId, true);
      if (quote.status === 'accepted' || quote.status === 'declined') {
        throw conflict(
          'QUOTE_LOCKED',
          `This quote is ${quote.status} and can no longer be edited. Create a new quote instead.`,
        );
      }
      if (dto.expectedVersion && dto.expectedVersion !== quote.currentVersion) {
        throw conflict(
          'VERSION_CHANGED',
          'This quote was changed in another window. Reload to see the latest version.',
          { currentVersion: quote.currentVersion },
        );
      }
      const org = await this.org(tx, ctx.orgId);
      const serviceIds = [
        ...new Set(dto.items.map((i) => i.serviceId).filter((s): s is string => Boolean(s))),
      ];
      if (serviceIds.length) {
        const found = await tx
          .select({ id: services.id })
          .from(services)
          .where(
            and(
              eq(services.organizationId, ctx.orgId),
              sql`${services.id} in (${sql.join(
                serviceIds.map((s) => sql`${s}`),
                sql`, `,
              )})`,
            ),
          );
        if (found.length !== serviceIds.length) throw notFound('Service');
      }
      const calc = this.calc(org, dto.items, dto);
      const expiresAt = dto.expiresOn ? this.endOfDay(dto.expiresOn, org.timezone) : null;
      const fields = {
        discountType: dto.discountType,
        discountValue: dto.discountType === 'none' ? 0 : dto.discountValue,
        depositType: dto.depositType,
        depositValue: dto.depositType === 'none' ? 0 : dto.depositValue,
        depositDueDays: dto.depositDueDays,
        expiresAt,
        notesToClient: dto.notesToClient?.trim() || null,
        terms: dto.terms?.trim() || null,
        ...this.totalsFrom(calc),
        updatedAt: new Date(),
      };

      let versionNumber = quote.currentVersion;
      if (quote.status === 'draft') {
        const current = await this.getVersion(tx, ctx.orgId, quoteId, quote.currentVersion);
        await tx.update(quoteVersions).set(fields).where(eq(quoteVersions.id, current.id));
        await this.writeItems(tx, ctx.orgId, current.id, dto.items, calc);
      } else {
        versionNumber = quote.currentVersion + 1;
        const [created] = await tx
          .insert(quoteVersions)
          .values({
            organizationId: ctx.orgId,
            quoteId,
            version: versionNumber,
            currency: org.currency,
            createdBy: ctx.userId,
            ...fields,
          })
          .returning();
        await this.writeItems(tx, ctx.orgId, created!.id, dto.items, calc);
        await this.reminders.cancelForTarget(tx, ctx.orgId, 'quote', quoteId, 'Quote revised');
        await this.audit.record(tx, {
          organizationId: ctx.orgId,
          actor: userActor(ctx),
          action: 'quote.revised',
          entityType: 'quote',
          entityId: quoteId,
          enquiryId: quote.enquiryId,
          summary: `Started version ${versionNumber} of ${quote.reference}; the client link shows “being revised” until it is sent`,
          requestId: ctx.requestId,
        });
      }
      await tx
        .update(quotes)
        .set({
          title: dto.title.trim(),
          status: 'draft',
          currentVersion: versionNumber,
          expiresAt,
          updatedAt: new Date(),
        })
        .where(eq(quotes.id, quoteId));
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'quote.saved',
        entityType: 'quote',
        entityId: quoteId,
        enquiryId: quote.enquiryId,
        summary: `Saved draft v${versionNumber} of ${quote.reference}: ${formatMoney(calc.totalMinor, org.currency, org.locale)}`,
        data: {
          totalMinor: calc.totalMinor,
          taxMinor: calc.taxMinor,
          depositMinor: calc.depositMinor,
          items: dto.items.length,
        },
        requestId: ctx.requestId,
      });
    });
    return this.detail(ctx, quoteId);
  }

  async send(ctx: Ctx, quoteId: string, expiresOn?: string): Promise<SendQuoteResult> {
    const result = await this.db.transaction(async (tx) => {
      const quote = await this.getRow(tx, ctx.orgId, quoteId, true);
      if (quote.status !== 'draft') {
        throw unprocessable(
          'INVALID_TRANSITION',
          quote.status === 'sent'
            ? 'This version has already been sent. Edit the quote to create a new version.'
            : `A ${quote.status} quote cannot be sent.`,
        );
      }
      const org = await this.org(tx, ctx.orgId);
      let version = await this.getVersion(tx, ctx.orgId, quoteId, quote.currentVersion);
      if (expiresOn) {
        const expiresAt = this.endOfDay(expiresOn, org.timezone);
        [version] = (await tx
          .update(quoteVersions)
          .set({ expiresAt })
          .where(eq(quoteVersions.id, version.id))
          .returning()) as [VersionRow];
      }
      const items = await this.getItems(tx, ctx.orgId, version.id);
      const now = this.clock.now();
      if (!items.length || version.totalMinor <= 0)
        throw unprocessable('EMPTY_QUOTE', 'Add at least one priced line before sending.');
      if (!version.expiresAt) throw unprocessable('EXPIRY_REQUIRED', 'Set an expiry date before sending.');
      if (version.expiresAt <= now)
        throw unprocessable('EXPIRY_IN_PAST', 'The expiry date has already passed. Choose a later date.');
      // Re-check totals against current tax settings so what is sent is exactly what the server computes.
      const recalculated = this.calc(org, items, version);
      if (recalculated.totalMinor !== version.totalMinor || recalculated.taxMinor !== version.taxMinor) {
        throw conflict(
          'TOTALS_CHANGED',
          'Tax settings changed since this draft was saved. Save the draft again to recalculate, then send.',
        );
      }

      const hash = contentHashFor(quote, version, items);
      await tx
        .update(quoteVersions)
        .set({ sentAt: now, contentHash: hash })
        .where(eq(quoteVersions.id, version.id));
      await tx
        .update(quotes)
        .set({
          status: 'sent',
          sentVersion: version.version,
          sentAt: now,
          expiresAt: version.expiresAt,
          updatedAt: new Date(),
        })
        .where(eq(quotes.id, quoteId));

      const [client] = await tx
        .select()
        .from(clients)
        .where(and(eq(clients.organizationId, ctx.orgId), eq(clients.id, quote.clientId)));
      const enquiry = await this.enquiries.getRow(tx, ctx.orgId, quote.enquiryId, true);
      const link = await this.portal.issue(tx, {
        organizationId: ctx.orgId,
        clientId: quote.clientId,
        enquiryId: quote.enquiryId,
        createdBy: ctx.userId,
        validDays: Math.max(30, Math.ceil((version.expiresAt.getTime() - now.getTime()) / 86_400_000) + 30),
      });
      let emailId = '';
      if (client?.email) {
        emailId = await this.email.queue(tx, {
          organizationId: ctx.orgId,
          templateKey: 'quote_sent',
          to: { email: client.email, name: client.name },
          values: {
            ...studioValues(org),
            ...quoteValues(org, quote, version, enquiry),
            client_name: client.name,
            portal_link: link.url,
          },
          related: { type: 'quote', id: quoteId },
        });
      }
      await this.jobs.enqueue(tx, {
        type: 'quote.expire',
        payload: { quoteId, version: version.version },
        organizationId: ctx.orgId,
        runAt: version.expiresAt,
        dedupeKey: `quote-expire:${quoteId}:${version.version}`,
      });
      await this.reminders.cancelForTarget(tx, ctx.orgId, 'quote', quoteId, 'Superseded by a newer version');
      await this.reminders.onTrigger(tx, {
        organizationId: ctx.orgId,
        trigger: 'quote_sent',
        targetId: quoteId,
        anchor: now,
        createdBy: ctx.userId,
      });
      if (enquiry.stage === 'new' || enquiry.stage === 'contacted') {
        await this.enquiries.applyStage(
          tx,
          ctx.orgId,
          enquiry,
          'quoted',
          { type: 'system', label: 'ClientFlow' },
          `Quote ${quote.reference} sent`,
        );
      }
      await tx
        .update(enquiries)
        .set({ lastActivityAt: now, nextStep: 'Wait for the client to review the proposal' })
        .where(eq(enquiries.id, quote.enquiryId));
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'quote.sent',
        entityType: 'quote',
        entityId: quoteId,
        enquiryId: quote.enquiryId,
        summary: `Sent ${quote.reference} v${version.version} (${formatMoney(version.totalMinor, version.currency, org.locale)})${client?.email ? ` to ${client.email}` : '. No client email on file, share the link manually'}`,
        data: { version: version.version, contentHash: hash, totalMinor: version.totalMinor },
        requestId: ctx.requestId,
      });
      return { portalUrl: link.url, emailId };
    });
    return { quote: await this.detail(ctx, quoteId), ...result };
  }

  /** Copy the last sent version into a new draft with a new expiry and send it. */
  async reissue(ctx: Ctx, quoteId: string, expiresOn: string): Promise<SendQuoteResult> {
    await this.db.transaction(async (tx) => {
      const quote = await this.getRow(tx, ctx.orgId, quoteId, true);
      const now = this.clock.now();
      const effective = effectiveQuoteStatus(quote.status, quote.expiresAt, now);
      if (effective !== 'expired')
        throw unprocessable('NOT_EXPIRED', 'Only an expired quote can be reissued. Edit it instead.');
      const source = await this.getVersion(tx, ctx.orgId, quoteId, quote.sentVersion ?? quote.currentVersion);
      const items = await this.getItems(tx, ctx.orgId, source.id);
      const org = await this.org(tx, ctx.orgId);
      const calc = this.calc(org, items, source);
      const versionNumber = quote.currentVersion + 1;
      const [created] = await tx
        .insert(quoteVersions)
        .values({
          organizationId: ctx.orgId,
          quoteId,
          version: versionNumber,
          currency: source.currency,
          discountType: source.discountType,
          discountValue: source.discountValue,
          depositType: source.depositType,
          depositValue: source.depositValue,
          depositDueDays: source.depositDueDays,
          expiresAt: this.endOfDay(expiresOn, org.timezone),
          notesToClient: source.notesToClient,
          terms: source.terms,
          ...this.totalsFrom(calc),
          createdBy: ctx.userId,
        })
        .returning();
      await this.writeItems(
        tx,
        ctx.orgId,
        created!.id,
        items.map((i) => ({
          serviceId: i.serviceId,
          description: i.description,
          details: i.details,
          quantityX100: i.quantityX100,
          unitLabel: i.unitLabel,
          unitPriceMinor: i.unitPriceMinor,
          taxable: i.taxable,
        })),
        calc,
      );
      await tx
        .update(quotes)
        .set({ status: 'draft', currentVersion: versionNumber, updatedAt: new Date() })
        .where(eq(quotes.id, quoteId));
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'quote.reissued',
        entityType: 'quote',
        entityId: quoteId,
        enquiryId: quote.enquiryId,
        summary: `Reissued expired ${quote.reference} as version ${versionNumber}`,
        requestId: ctx.requestId,
      });
    });
    return this.send(ctx, quoteId);
  }

  async decline(
    quoteId: string,
    orgId: string,
    reason: string | null,
    actor: Actor,
    requestId?: string,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const quote = await this.getRow(tx, orgId, quoteId, true);
      if (quote.status !== 'sent')
        throw unprocessable('INVALID_TRANSITION', `A ${quote.status} quote cannot be declined.`);
      await tx
        .update(quotes)
        .set({
          status: 'declined',
          declinedAt: this.clock.now(),
          declinedReason: reason,
          updatedAt: new Date(),
        })
        .where(eq(quotes.id, quoteId));
      await this.reminders.cancelForTarget(tx, orgId, 'quote', quoteId, 'Quote declined');
      await this.audit.record(tx, {
        organizationId: orgId,
        actor,
        action: 'quote.declined',
        entityType: 'quote',
        entityId: quoteId,
        enquiryId: quote.enquiryId,
        summary: `${quote.reference} was declined${reason ? `: ${reason}` : ''}`,
        requestId,
      });
    });
  }

  /**
   * Record a client's acceptance from the portal. Guards, in order: the quote
   * is still sent (not revised, declined or already accepted), not expired,
   * the version and content hash match what the client saw, and the explicit
   * confirmation was ticked. The unique index on quote_acceptances.quote_id
   * makes a concurrent second acceptance fail even if both pass the checks.
   */
  async accept(input: {
    orgId: string;
    enquiryId: string;
    quoteId: string;
    version: number;
    contentHash: string;
    signerName: string;
    portalTokenId: string;
    ip?: string;
    userAgent?: string;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const quote = await this.getRow(tx, input.orgId, input.quoteId, true);
      if (quote.enquiryId !== input.enquiryId) throw notFound('Quote');
      const [existing] = await tx
        .select({ id: quoteAcceptances.id })
        .from(quoteAcceptances)
        .where(eq(quoteAcceptances.quoteId, quote.id));
      if (existing || quote.status === 'accepted')
        throw conflict('ALREADY_ACCEPTED', 'This proposal has already been accepted. Thank you!');
      if (quote.status === 'declined')
        throw conflict(
          'QUOTE_DECLINED',
          'This proposal was declined. Contact the studio if you have changed your mind.',
        );
      if (quote.status === 'draft')
        throw conflict(
          'QUOTE_REVISING',
          'The studio is updating this proposal. You will receive the new version shortly.',
        );
      const now = this.clock.now();
      if (quote.status === 'expired' || (quote.expiresAt && quote.expiresAt <= now)) {
        throw gone('QUOTE_EXPIRED', 'This proposal has expired. Ask the studio to reissue it.');
      }
      if (input.version !== quote.sentVersion) {
        throw conflict(
          'VERSION_CHANGED',
          'This proposal has changed since you opened it. Reload to review the latest version.',
        );
      }
      const version = await this.getVersion(tx, input.orgId, quote.id, input.version);
      if (!version.contentHash || version.contentHash !== input.contentHash) {
        throw conflict(
          'VERSION_CHANGED',
          'This proposal has changed since you opened it. Reload to review the latest version.',
        );
      }
      const org = await this.org(tx, input.orgId);
      const text = confirmationText(quote.reference, version.version, org.portalDisplayName || org.name);
      await tx.insert(quoteAcceptances).values({
        organizationId: input.orgId,
        quoteId: quote.id,
        quoteVersionId: version.id,
        version: version.version,
        signerName: input.signerName.trim(),
        confirmationText: text,
        contentHash: version.contentHash,
        acceptedAt: now,
        ipHash: input.ip ? sha256(`${org.id}:${input.ip}`) : null,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
        portalTokenId: input.portalTokenId,
      });
      await tx
        .update(quotes)
        .set({ status: 'accepted', acceptedAt: now, updatedAt: new Date() })
        .where(eq(quotes.id, quote.id));
      await this.reminders.cancelForTarget(tx, input.orgId, 'quote', quote.id, 'Quote accepted');
      await tx
        .update(enquiries)
        .set({ lastActivityAt: now, nextStep: 'Convert the accepted quote to a booking' })
        .where(eq(enquiries.id, quote.enquiryId));
      await this.audit.record(tx, {
        organizationId: input.orgId,
        actor: { type: 'client', label: `${input.signerName.trim()} (client portal)` },
        action: 'quote.accepted',
        entityType: 'quote',
        entityId: quote.id,
        enquiryId: quote.enquiryId,
        summary: `${input.signerName.trim()} accepted ${quote.reference} v${version.version} (${formatMoney(version.totalMinor, version.currency, org.locale)})`,
        data: { version: version.version, contentHash: version.contentHash },
      });
    });
  }

  /**
   * One transaction: booking (with conflict checks), deposit and balance
   * invoices, enquiry → booked, confirmation email. Converting twice is
   * refused (and the partial unique index on invoices(quote_id, kind)
   * prevents duplicate invoices even under a race).
   */
  async convert(
    ctx: Ctx,
    quoteId: string,
    dto: ConvertQuoteDto,
  ): Promise<{ bookingId: string; invoiceIds: string[] }> {
    return this.db.transaction(async (tx) => {
      const quote = await this.getRow(tx, ctx.orgId, quoteId, true);
      if (quote.status !== 'accepted')
        throw unprocessable('NOT_ACCEPTED', 'Only an accepted quote can be converted to a booking.');
      const [already] = await tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(and(eq(bookings.organizationId, ctx.orgId), eq(bookings.quoteId, quoteId)));
      if (already)
        throw conflict('ALREADY_CONVERTED', 'This quote has already been converted to a booking.', {
          bookingId: already.id,
        });
      const org = await this.org(tx, ctx.orgId);
      const enquiry = await this.enquiries.getRow(tx, ctx.orgId, quote.enquiryId, true);
      const version = await this.getVersion(tx, ctx.orgId, quoteId, quote.sentVersion!);
      const [acceptance] = await tx
        .select()
        .from(quoteAcceptances)
        .where(eq(quoteAcceptances.quoteId, quoteId));
      const actor = userActor(ctx);
      const booking = await this.bookingsService.createInTx(
        tx,
        ctx.orgId,
        {
          enquiryId: quote.enquiryId,
          clientId: quote.clientId,
          resourceId: dto.resourceId,
          quoteId,
          title: dto.title?.trim() || enquiry.title,
          startsAt: new Date(dto.startsAt),
          endsAt: new Date(dto.endsAt),
          timezone: dto.timezone ?? org.timezone,
          venue: dto.venue ?? enquiry.venue,
          status: 'confirmed',
          internalNotes: dto.internalNotes ?? null,
          allowOutsideAvailability: dto.allowOutsideAvailability,
        },
        actor,
        ctx.requestId,
      );
      const created = await this.invoicesService.createFromAcceptedQuote(
        tx,
        org,
        {
          quote,
          version: { ...version, rules: version.rules },
          booking,
          acceptedAt: acceptance?.acceptedAt ?? this.clock.now(),
        },
        actor,
      );
      if (enquiry.stage !== 'booked') {
        await this.enquiries.applyStage(
          tx,
          ctx.orgId,
          enquiry,
          'booked',
          { type: 'user', ctx },
          `Converted ${quote.reference} to a booking`,
        );
      }
      await tx
        .update(enquiries)
        .set({
          nextStep: 'Collect the deposit',
          eventDate:
            enquiry.eventDate ?? DateTime.fromJSDate(booking.startsAt).setZone(booking.timezone).toISODate(),
        })
        .where(eq(enquiries.id, enquiry.id));
      const link = await this.portal.issue(tx, {
        organizationId: ctx.orgId,
        clientId: quote.clientId,
        enquiryId: quote.enquiryId,
        createdBy: ctx.userId,
      });
      await this.bookingsService.sendConfirmation(tx, ctx.orgId, booking, link.url);
      const [client] = await tx
        .select()
        .from(clients)
        .where(and(eq(clients.organizationId, ctx.orgId), eq(clients.id, quote.clientId)));
      const first = created[0];
      if (first && client)
        await this.invoicesService.sendInvoiceEmail(tx, org, first, client, 'invoice_issued');
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor,
        action: 'quote.converted',
        entityType: 'quote',
        entityId: quoteId,
        enquiryId: quote.enquiryId,
        summary: `Converted ${quote.reference} to a booking and ${created.length} invoice${created.length === 1 ? '' : 's'} (${created.map((i) => i.reference).join(', ')})`,
        requestId: ctx.requestId,
      });
      return { bookingId: booking.id, invoiceIds: created.map((i) => i.id) };
    });
  }

  private async expireJob(job: JobRecord): Promise<void> {
    const quoteId = String(job.payload.quoteId ?? '');
    const versionNumber = Number(job.payload.version ?? 0);
    if (!job.organizationId) return;
    const orgId = job.organizationId;
    await this.db.transaction(async (tx) => {
      const [quote] = await tx
        .select()
        .from(quotes)
        .where(and(eq(quotes.organizationId, orgId), eq(quotes.id, quoteId)))
        .for('update');
      if (!quote || quote.status !== 'sent' || quote.sentVersion !== versionNumber) return;
      if (!quote.expiresAt || quote.expiresAt > this.clock.now()) return; // re-sent with a later expiry
      await tx.update(quotes).set({ status: 'expired', updatedAt: new Date() }).where(eq(quotes.id, quoteId));
      await this.reminders.cancelForTarget(tx, orgId, 'quote', quoteId, 'Quote expired');
      await this.audit.record(tx, {
        organizationId: orgId,
        actor: { type: 'system', label: 'ClientFlow' },
        action: 'quote.expired',
        entityType: 'quote',
        entityId: quoteId,
        enquiryId: quote.enquiryId,
        summary: `${quote.reference} expired without a response`,
      });
    });
  }

  async list(ctx: Ctx, q: QuoteListQueryDto): Promise<Paginated<QuoteSummary>> {
    const now = await this.clock.refresh();
    const { limit, offset, page, pageSize } = pageArgs(q);
    const where: SQL[] = [];
    if (q.status === 'open') where.push(sql`${quotes.status} in ('draft','sent')`);
    else if (q.status === 'expired')
      where.push(
        sql`(${quotes.status} = 'expired' or (${quotes.status} = 'sent' and ${quotes.expiresAt} <= ${now.toISOString()}::timestamptz))`,
      );
    else if (q.status === 'sent')
      where.push(
        sql`${quotes.status} = 'sent' and (${quotes.expiresAt} is null or ${quotes.expiresAt} > ${now.toISOString()}::timestamptz)`,
      );
    else if (q.status) where.push(sql`${quotes.status} = ${q.status}`);
    if (q.q?.trim()) {
      const p = likePattern(q.q.trim());
      where.push(or(ilike(quotes.reference, p), ilike(quotes.title, p), ilike(clients.name, p))!);
    }
    const [data, [total]] = await Promise.all([
      quoteSummaries(this.db, ctx.orgId, now, where, limit, offset),
      this.db
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(quotes)
        .innerJoin(
          clients,
          and(eq(clients.organizationId, quotes.organizationId), eq(clients.id, quotes.clientId)),
        )
        .where(and(eq(quotes.organizationId, ctx.orgId), ...where)),
    ]);
    return { data, page, pageSize, total: total?.n ?? 0 };
  }

  toVersionDetail(v: VersionRow, items: (typeof quoteItems.$inferSelect)[]): QuoteVersionDetail {
    return {
      id: v.id,
      version: v.version,
      currency: v.currency,
      discountType: v.discountType,
      discountValue: v.discountValue,
      depositType: v.depositType,
      depositValue: v.depositValue,
      depositDueDays: v.depositDueDays,
      expiresAt: v.expiresAt,
      notesToClient: v.notesToClient,
      terms: v.terms,
      subtotalMinor: v.subtotalMinor,
      discountMinor: v.discountMinor,
      netMinor: v.netMinor,
      taxableBaseMinor: v.taxableBaseMinor,
      taxMinor: v.taxMinor,
      totalMinor: v.totalMinor,
      depositMinor: v.depositMinor,
      balanceMinor: v.balanceMinor,
      rules: v.rules as unknown as CalcRules,
      contentHash: v.contentHash,
      sentAt: v.sentAt,
      items: items.map((i) => ({
        id: i.id,
        serviceId: i.serviceId,
        description: i.description,
        details: i.details,
        quantityX100: i.quantityX100,
        unitLabel: i.unitLabel,
        unitPriceMinor: i.unitPriceMinor,
        taxable: i.taxable,
        lineTotalMinor: i.lineTotalMinor,
        discountMinor: i.discountMinor,
        netMinor: i.netMinor,
      })),
    };
  }

  async detail(ctx: Ctx, id: string): Promise<QuoteDetail> {
    const now = await this.clock.refresh();
    const [summary] = await quoteSummaries(this.db, ctx.orgId, now, [eq(quotes.id, id)], 1);
    if (!summary) throw notFound('Quote');
    const quote = await this.getRow(this.db, ctx.orgId, id);
    const version = await this.getVersion(this.db, ctx.orgId, id, quote.currentVersion);
    const [items, versions, [acceptance], [enquiry], [org], bookingRows, invoiceRows] = await Promise.all([
      this.getItems(this.db, ctx.orgId, version.id),
      this.db
        .select({
          version: quoteVersions.version,
          totalMinor: quoteVersions.totalMinor,
          sentAt: quoteVersions.sentAt,
          createdAt: quoteVersions.createdAt,
        })
        .from(quoteVersions)
        .where(and(eq(quoteVersions.organizationId, ctx.orgId), eq(quoteVersions.quoteId, id)))
        .orderBy(desc(quoteVersions.version)),
      this.db
        .select()
        .from(quoteAcceptances)
        .where(and(eq(quoteAcceptances.organizationId, ctx.orgId), eq(quoteAcceptances.quoteId, id))),
      this.db
        .select({
          id: enquiries.id,
          title: enquiries.title,
          eventDate: enquiries.eventDate,
          venue: enquiries.venue,
          stage: enquiries.stage,
        })
        .from(enquiries)
        .where(and(eq(enquiries.organizationId, ctx.orgId), eq(enquiries.id, quote.enquiryId))),
      this.db.select().from(organizations).where(eq(organizations.id, ctx.orgId)),
      bookingSummaries(this.db, ctx.orgId, [eq(bookings.quoteId, id)], 1),
      invoiceSummaries(this.db, ctx.orgId, now, [eq(invoices.quoteId, id)]),
    ]);
    return {
      ...summary,
      declinedAt: quote.declinedAt,
      declinedReason: quote.declinedReason,
      enquiry: enquiry!,
      version: this.toVersionDetail(version, items),
      versions,
      acceptance: acceptance
        ? {
            version: acceptance.version,
            signerName: acceptance.signerName,
            confirmationText: acceptance.confirmationText,
            acceptedAt: acceptance.acceptedAt,
            contentHash: acceptance.contentHash,
          }
        : null,
      booking: bookingRows[0] ?? null,
      invoices: invoiceRows,
      organization: {
        name: org!.portalDisplayName || org!.name,
        email: org!.email,
        phone: org!.phone,
        address: org!.address,
        taxRegistration: org!.taxRegistration,
        brandColor: org!.brandColor,
      },
    };
  }
}
