import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  canTransitionAttempt,
  formatMoney,
  type PaymentAttemptStatus,
  type PortalCheckout,
  type SimulatorCheckoutView,
} from '@clientflow/shared';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { Actor } from '../audit/audit.service';
import { AuditService } from '../audit/audit.service';
import { config } from '../config';
import { AppError, badRequest, conflict, notFound, unprocessable } from '../common/errors';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import { clients, invoices, organizations, paymentAttempts, payments, webhookEvents } from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { randomToken } from '../infra/crypto';
import { InvoicesService } from '../invoicing/invoices.service';
import { JobRegistry, JobsService, PermanentJobError, type JobRecord } from '../jobs/jobs.service';
import type { PortalTokenRow } from '../portal/portal-token.service';
import {
  activeProvider,
  providerFor,
  SignatureError,
  SimulatorProvider,
  type NormalizedPaymentEvent,
  type NormalizedType,
} from './providers';

type AttemptRow = typeof paymentAttempts.$inferSelect;

export type SimulatorScenario = 'succeed' | 'fail' | 'expire' | 'duplicate' | 'reordered' | 'mismatch';

const TARGET: Record<Exclude<NormalizedType, 'ignored'>, PaymentAttemptStatus> = {
  'payment.succeeded': 'succeeded',
  'payment.failed': 'failed',
  'payment.processing': 'processing',
  'checkout.expired': 'expired',
};

const WEBHOOK_ACTOR: Actor = { type: 'webhook', label: 'Payment provider' };

/**
 * Payments: hosted checkout, webhook ingestion and idempotent processing.
 *
 * Money only moves on a verified provider event. The flow is:
 *   1. ingest(): verify signature over the raw body, insert into webhook_events
 *      (unique per provider + event id) and enqueue processing in the same
 *      transaction. A re-delivered event only bumps the delivery counter.
 *   2. processEvent(): lock invoice and attempt, apply the attempt state
 *      machine (late or out-of-order events cannot undo a success), check the
 *      amount and currency, insert a payment (unique per attempt and per
 *      provider payment id) and recompute the invoice's paid amount from the
 *      ledger.
 */
@Injectable()
export class PaymentsService implements OnModuleInit {
  private readonly logger = new Logger('Payments');

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly invoicesService: InvoicesService,
    private readonly jobs: JobsService,
    private readonly registry: JobRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register('webhook.process', (job) => this.processJob(job));
    this.registry.register('simulator.deliver', (job, signal) => this.deliverSimulatorEvent(job, signal));
  }

  // ------------------------------------------------------------------ checkout

  /**
   * Start (or resume) a checkout for the outstanding amount of a portal invoice.
   * `portalUrl` is the client's own portal address, used as the return URL.
   * The simulator's checkout URL is never stored with the portal token in it.
   */
  async startCheckout(link: PortalTokenRow, invoiceId: string, portalUrl: string): Promise<PortalCheckout> {
    const provider = activeProvider();
    const redirectFor = (a: { id: string; provider: 'simulator' | 'stripe'; checkoutUrl: string | null }) =>
      a.provider === 'simulator' ? `${portalUrl}/pay/${a.id}` : a.checkoutUrl!;
    const prepared = await this.db.transaction(async (tx) => {
      const invoice = await this.invoicesService.getRow(tx, link.organizationId, invoiceId, true);
      if (invoice.enquiryId !== link.enquiryId || invoice.clientId !== link.clientId)
        throw notFound('Invoice');
      if (invoice.status !== 'issued') {
        throw unprocessable(
          'NOT_PAYABLE',
          invoice.status === 'paid'
            ? 'This invoice is already paid. Thank you!'
            : 'This invoice cannot be paid online.',
        );
      }
      const outstanding = invoice.totalMinor - invoice.amountPaidMinor;
      if (outstanding <= 0) throw unprocessable('NOT_PAYABLE', 'Nothing is outstanding on this invoice.');
      const now = this.clock.now();
      const open = await tx
        .select()
        .from(paymentAttempts)
        .where(
          and(
            eq(paymentAttempts.organizationId, link.organizationId),
            eq(paymentAttempts.invoiceId, invoiceId),
            sql`${paymentAttempts.status} in ('pending','processing')`,
          ),
        )
        .for('update');
      for (const attempt of open) {
        if (attempt.status === 'processing') {
          throw conflict(
            'PAYMENT_PROCESSING',
            'A payment for this invoice is already being processed. You will get a receipt when it completes.',
          );
        }
        const reusable =
          attempt.provider === provider.name &&
          attempt.amountMinor === outstanding &&
          attempt.checkoutUrl &&
          attempt.expiresAt &&
          attempt.expiresAt > now;
        if (reusable) return { reuse: attempt };
        await tx
          .update(paymentAttempts)
          .set({ status: 'expired', failureReason: 'Superseded by a new checkout', updatedAt: new Date() })
          .where(eq(paymentAttempts.id, attempt.id));
      }
      const [attempt] = await tx
        .insert(paymentAttempts)
        .values({
          organizationId: link.organizationId,
          invoiceId,
          provider: provider.name,
          amountMinor: outstanding,
          currency: invoice.currency,
          status: 'pending',
        })
        .returning();
      const [client] = await tx
        .select({ email: clients.email })
        .from(clients)
        .where(and(eq(clients.organizationId, link.organizationId), eq(clients.id, invoice.clientId)));
      return { attempt: attempt!, invoice, customerEmail: client?.email ?? null };
    });
    if (prepared.reuse) {
      return {
        attemptId: prepared.reuse.id,
        provider: prepared.reuse.provider,
        redirectUrl: redirectFor(prepared.reuse),
      };
    }

    const { attempt, invoice, customerEmail } = prepared as Required<
      Pick<typeof prepared, 'attempt' | 'invoice'>
    > & { customerEmail: string | null };
    try {
      // The provider call happens outside the transaction: no network I/O while rows are locked.
      const result = await provider.createCheckout({
        attemptId: attempt.id,
        invoiceId: invoice.id,
        organizationId: invoice.organizationId,
        invoiceReference: invoice.reference,
        description: invoice.title,
        amountMinor: attempt.amountMinor,
        currency: attempt.currency,
        customerEmail,
        portalUrl,
      });
      const checkoutUrl = provider.name === 'simulator' ? `simulator:${attempt.id}` : result.checkoutUrl;
      await this.db
        .update(paymentAttempts)
        .set({
          providerRef: result.providerRef,
          checkoutUrl,
          expiresAt: result.expiresAt,
          updatedAt: new Date(),
        })
        .where(eq(paymentAttempts.id, attempt.id));
      await this.audit.record(this.db, {
        organizationId: invoice.organizationId,
        actor: { type: 'client', label: 'Client portal' },
        action: 'payment.checkout_started',
        entityType: 'invoice',
        entityId: invoice.id,
        enquiryId: invoice.enquiryId,
        summary: `Client opened ${provider.name === 'simulator' ? 'simulated' : 'Stripe test'} checkout for ${formatMoney(attempt.amountMinor, attempt.currency)} on ${invoice.reference}`,
        data: { attemptId: attempt.id, provider: provider.name },
      });
      return {
        attemptId: attempt.id,
        provider: provider.name,
        redirectUrl: redirectFor({ id: attempt.id, provider: provider.name, checkoutUrl }),
      };
    } catch (err) {
      await this.db
        .update(paymentAttempts)
        .set({
          status: 'failed',
          failureReason: 'Could not start checkout with the provider',
          updatedAt: new Date(),
        })
        .where(eq(paymentAttempts.id, attempt.id));
      this.logger.error({ err, attemptId: attempt.id }, 'checkout creation failed');
      throw new AppError(
        502,
        'PROVIDER_UNAVAILABLE',
        'The payment provider could not be reached. Please try again in a minute.',
      );
    }
  }

  /** Loads an attempt only if it belongs to the portal link's project. */
  private async attemptForLink(
    link: PortalTokenRow,
    attemptId: string,
  ): Promise<{ attempt: AttemptRow; invoice: typeof invoices.$inferSelect }> {
    const [row] = await this.db
      .select({ attempt: paymentAttempts, invoice: invoices })
      .from(paymentAttempts)
      .innerJoin(
        invoices,
        and(
          eq(invoices.organizationId, paymentAttempts.organizationId),
          eq(invoices.id, paymentAttempts.invoiceId),
        ),
      )
      .where(and(eq(paymentAttempts.organizationId, link.organizationId), eq(paymentAttempts.id, attemptId)));
    if (!row || row.invoice.enquiryId !== link.enquiryId || row.invoice.clientId !== link.clientId)
      throw notFound('Payment');
    return row;
  }

  async simulatorView(link: PortalTokenRow, attemptId: string): Promise<SimulatorCheckoutView> {
    const { attempt, invoice } = await this.attemptForLink(link, attemptId);
    if (attempt.provider !== 'simulator') throw notFound('Payment');
    const [org] = await this.db
      .select({ name: organizations.name, display: organizations.portalDisplayName })
      .from(organizations)
      .where(eq(organizations.id, link.organizationId));
    const deliveries = await this.db
      .select()
      .from(webhookEvents)
      .where(
        and(
          eq(webhookEvents.provider, 'simulator'),
          sql`${webhookEvents.payload} -> 'normalized' ->> 'attemptRef' = ${attempt.providerRef ?? ''}`,
        ),
      )
      .orderBy(asc(webhookEvents.receivedAt));
    return {
      attemptId: attempt.id,
      status: attempt.status,
      amountMinor: attempt.amountMinor,
      currency: attempt.currency,
      invoiceReference: invoice.reference,
      organizationName: org?.display || org?.name || '',
      failureReason: attempt.failureReason,
      deliveries: deliveries.map((d) => ({
        eventId: d.eventId,
        type: d.type,
        status: d.statusReason ? `${d.status}: ${d.statusReason}` : d.status,
        deliveries: d.deliveries,
        receivedAt: d.receivedAt,
      })),
    };
  }

  /**
   * Simulator controls. Each scenario schedules signed webhook deliveries
   * through the job queue, exactly as an external provider would call us.
   *  - succeed:   one payment.succeeded
   *  - fail:      one payment.failed (declined card)
   *  - expire:    checkout.expired
   *  - duplicate: the same payment.succeeded event delivered twice, plus a
   *               second event id for the same provider payment
   *  - reordered: payment.succeeded is delivered before an older
   *               payment.processing event and a stale payment.failed
   *  - mismatch:  payment.succeeded for a different amount than the checkout
   */
  async simulate(
    link: PortalTokenRow,
    attemptId: string,
    scenario: SimulatorScenario,
  ): Promise<SimulatorCheckoutView> {
    const { attempt } = await this.attemptForLink(link, attemptId);
    if (attempt.provider !== 'simulator' || !attempt.providerRef) throw notFound('Payment');
    if (attempt.status !== 'pending')
      throw conflict('ALREADY_COMPLETED', `This checkout is already ${attempt.status}.`);
    if (
      !config().demoMode &&
      (scenario === 'duplicate' || scenario === 'reordered' || scenario === 'mismatch')
    ) {
      throw badRequest('DEMO_ONLY', 'Fault-injection scenarios are only available in demo mode.');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const paymentId = `sim_pi_${randomToken(10)}`;
    const event = (
      type: string,
      createdOffset: number,
      extra: Record<string, unknown> = {},
      id = `sim_evt_${randomToken(10)}`,
    ) =>
      JSON.stringify({
        id,
        type,
        created: nowSec + createdOffset,
        data: {
          checkoutRef: attempt.providerRef,
          amountMinor: attempt.amountMinor,
          currency: attempt.currency,
          paymentId,
          ...extra,
        },
      });

    const deliveries: { body: string; delayMs: number }[] = [];
    switch (scenario) {
      case 'succeed':
        deliveries.push({ body: event('payment.succeeded', 0), delayMs: 0 });
        break;
      case 'fail':
        deliveries.push({
          body: event('payment.failed', 0, {
            paymentId: undefined,
            failureReason: 'Card declined (simulated: insufficient funds)',
          }),
          delayMs: 0,
        });
        break;
      case 'expire':
        deliveries.push({ body: event('checkout.expired', 0, { paymentId: undefined }), delayMs: 0 });
        break;
      case 'duplicate': {
        const same = event('payment.succeeded', 0);
        deliveries.push(
          { body: same, delayMs: 0 },
          { body: same, delayMs: 1500 },
          { body: event('payment.succeeded', 1), delayMs: 3000 },
        );
        break;
      }
      case 'reordered':
        deliveries.push(
          { body: event('payment.succeeded', 0), delayMs: 0 },
          { body: event('payment.processing', -5), delayMs: 1500 },
          {
            body: event('payment.failed', -3, {
              paymentId: undefined,
              failureReason: 'Stale decline from an earlier try',
            }),
            delayMs: 3000,
          },
        );
        break;
      case 'mismatch':
        deliveries.push({
          body: event('payment.succeeded', 0, { amountMinor: Math.max(1, attempt.amountMinor - 1000) }),
          delayMs: 0,
        });
        break;
    }
    const now = Date.now();
    await this.db.transaction(async (tx) => {
      for (const [i, d] of deliveries.entries()) {
        // Real time, not the demo clock: delivery spacing is about wall-clock ordering.
        await this.jobs.enqueue(tx, {
          type: 'simulator.deliver',
          payload: { body: d.body, seq: i, scenario },
          organizationId: link.organizationId,
          runAt: new Date(Math.max(now, this.clock.now().getTime()) + d.delayMs),
          maxAttempts: 8,
          timeoutMs: 10_000,
        });
      }
      await this.audit.record(tx, {
        organizationId: link.organizationId,
        actor: { type: 'client', label: 'Payment simulator' },
        action: 'payment.simulated',
        entityType: 'invoice',
        entityId: attempt.invoiceId,
        summary: `Simulator scenario “${scenario}” scheduled ${deliveries.length} signed webhook deliver${deliveries.length === 1 ? 'y' : 'ies'}`,
        data: { attemptId, scenario },
      });
    });
    return this.simulatorView(link, attemptId);
  }

  private async deliverSimulatorEvent(job: JobRecord, signal: AbortSignal): Promise<void> {
    const body = String(job.payload.body ?? '');
    if (!body) throw new PermanentJobError('Empty simulator payload');
    const res = await fetch(`${config().apiInternalUrl}/api/webhooks/simulator`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-simulator-signature': SimulatorProvider.sign(body) },
      body,
      signal,
    });
    if (res.status >= 500 || res.status === 429) throw new Error(`Webhook endpoint answered ${res.status}`);
    if (!res.ok)
      throw new PermanentJobError(`Webhook endpoint rejected the event: ${res.status} ${await res.text()}`);
  }

  // ------------------------------------------------------------------ webhooks

  /** Verify, store once, enqueue processing. Returns quickly so providers do not time out. */
  async ingest(
    providerName: 'simulator' | 'stripe',
    rawBody: Buffer | undefined,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<{ received: true; duplicate: boolean }> {
    if (!rawBody?.length) throw badRequest('EMPTY_BODY', 'Webhook body is empty');
    let provider;
    try {
      provider = providerFor(providerName);
    } catch {
      throw notFound('Webhook endpoint');
    }
    let event: NormalizedPaymentEvent;
    try {
      event = provider.parseWebhook(rawBody, headers);
    } catch (err) {
      if (err instanceof SignatureError || err instanceof SyntaxError) {
        this.logger.warn({ provider: providerName, reason: err.message }, 'rejected webhook');
        throw badRequest('INVALID_SIGNATURE', 'Webhook signature verification failed');
      }
      throw err;
    }
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(webhookEvents)
        .values({
          provider: event.provider,
          eventId: event.eventId,
          type: event.rawType,
          payload: {
            normalized: { ...event, payload: undefined, createdAt: event.createdAt.toISOString() },
            raw: event.payload,
          },
          eventCreatedAt: event.createdAt,
        })
        .onConflictDoUpdate({
          target: [webhookEvents.provider, webhookEvents.eventId],
          set: { deliveries: sql`${webhookEvents.deliveries} + 1` },
        })
        .returning({ id: webhookEvents.id, deliveries: webhookEvents.deliveries });
      const duplicate = (row?.deliveries ?? 1) > 1;
      if (!duplicate) {
        await this.jobs.enqueue(tx, {
          type: 'webhook.process',
          payload: { webhookEventId: row!.id },
          dedupeKey: `webhook:${row!.id}`,
          maxAttempts: 10,
        });
      }
      return { received: true as const, duplicate };
    });
  }

  private async processJob(job: JobRecord): Promise<void> {
    const id = String(job.payload.webhookEventId ?? '');
    if (!id) throw new PermanentJobError('Missing webhookEventId');
    await this.processEvent(id);
  }

  async processEvent(webhookEventId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [stored] = await tx
        .select()
        .from(webhookEvents)
        .where(eq(webhookEvents.id, webhookEventId))
        .for('update');
      if (!stored || stored.status === 'processed' || stored.status === 'ignored') return;
      const n = (
        stored.payload as {
          normalized: Omit<NormalizedPaymentEvent, 'createdAt' | 'payload'> & { createdAt: string };
        }
      ).normalized;
      const finish = async (
        status: 'processed' | 'ignored',
        reason: string | null,
        organizationId?: string,
      ) => {
        await tx
          .update(webhookEvents)
          .set({
            status,
            statusReason: reason,
            processedAt: new Date(),
            organizationId: organizationId ?? stored.organizationId,
          })
          .where(eq(webhookEvents.id, stored.id));
      };
      if (n.type === 'ignored' || !n.attemptRef)
        return finish('ignored', n.failureReason ?? `Event type ${n.rawType} is not used`);

      const [found] = await tx
        .select({
          id: paymentAttempts.id,
          invoiceId: paymentAttempts.invoiceId,
          organizationId: paymentAttempts.organizationId,
        })
        .from(paymentAttempts)
        .where(and(eq(paymentAttempts.provider, n.provider), eq(paymentAttempts.providerRef, n.attemptRef)));
      if (!found) return finish('ignored', 'No checkout with this reference');
      const orgId = found.organizationId;
      // Lock order: invoice, then attempt (same order as checkout creation).
      const invoice = await this.invoicesService.getRow(tx, orgId, found.invoiceId, true);
      const [attempt] = await tx
        .select()
        .from(paymentAttempts)
        .where(eq(paymentAttempts.id, found.id))
        .for('update');
      const target = TARGET[n.type];
      const eventAt = new Date(n.createdAt);

      if (!canTransitionAttempt(attempt!.status, target)) {
        await this.audit.record(tx, {
          organizationId: orgId,
          actor: WEBHOOK_ACTOR,
          action: 'payment.event_ignored',
          entityType: 'invoice',
          entityId: invoice.id,
          enquiryId: invoice.enquiryId,
          summary: `Ignored a late ${n.rawType} event: the checkout is already ${attempt!.status}`,
          data: { eventId: n.eventId, attemptId: attempt!.id },
        });
        return finish('ignored', `Out of order: attempt already ${attempt!.status}`, orgId);
      }
      if (target !== 'succeeded' && attempt!.lastEventAt && eventAt < attempt!.lastEventAt) {
        return finish('ignored', 'Older than the last event applied to this checkout', orgId);
      }

      if (target !== 'succeeded') {
        await tx
          .update(paymentAttempts)
          .set({
            status: target,
            failureReason: n.failureReason ?? attempt!.failureReason,
            lastEventAt: eventAt,
            updatedAt: new Date(),
          })
          .where(eq(paymentAttempts.id, attempt!.id));
        if (target === 'failed') {
          await this.audit.record(tx, {
            organizationId: orgId,
            actor: WEBHOOK_ACTOR,
            action: 'payment.failed',
            entityType: 'invoice',
            entityId: invoice.id,
            enquiryId: invoice.enquiryId,
            summary: `Payment of ${formatMoney(attempt!.amountMinor, attempt!.currency)} on ${invoice.reference} failed: ${n.failureReason ?? 'declined'}`,
            data: { eventId: n.eventId, attemptId: attempt!.id },
          });
        }
        return finish('processed', null, orgId);
      }

      // Success: amount and currency must match what we asked the provider to collect.
      if (n.amountMinor !== attempt!.amountMinor || (n.currency ?? '').toUpperCase() !== attempt!.currency) {
        const reason = `Provider reported ${n.amountMinor === null ? 'no amount' : formatMoney(n.amountMinor, n.currency ?? attempt!.currency)}, expected ${formatMoney(attempt!.amountMinor, attempt!.currency)}`;
        await tx
          .update(paymentAttempts)
          .set({
            status: 'succeeded',
            needsReview: true,
            reviewReason: reason,
            lastEventAt: eventAt,
            updatedAt: new Date(),
          })
          .where(eq(paymentAttempts.id, attempt!.id));
        await this.audit.record(tx, {
          organizationId: orgId,
          actor: WEBHOOK_ACTOR,
          action: 'payment.needs_review',
          entityType: 'invoice',
          entityId: invoice.id,
          enquiryId: invoice.enquiryId,
          summary: `Held a payment on ${invoice.reference} for review: ${reason}. The invoice was not marked paid.`,
          data: {
            eventId: n.eventId,
            attemptId: attempt!.id,
            reportedMinor: n.amountMinor,
            expectedMinor: attempt!.amountMinor,
          },
        });
        return finish('processed', 'Amount mismatch: held for review', orgId);
      }

      const inserted = await tx
        .insert(payments)
        .values({
          organizationId: orgId,
          invoiceId: invoice.id,
          paymentAttemptId: attempt!.id,
          provider: n.provider,
          providerPaymentId: n.providerPaymentId ?? `${n.provider}:${attempt!.id}`,
          amountMinor: n.amountMinor,
          currency: attempt!.currency,
          method: 'card',
          reference: n.providerPaymentId,
          receivedAt: eventAt,
          isSynthetic: n.provider === 'simulator',
        })
        .onConflictDoNothing()
        .returning({ id: payments.id });
      await tx
        .update(paymentAttempts)
        .set({ status: 'succeeded', failureReason: null, lastEventAt: eventAt, updatedAt: new Date() })
        .where(eq(paymentAttempts.id, attempt!.id));
      if (!inserted.length) return finish('processed', 'Payment already recorded', orgId);

      const { invoice: after, becamePaid } = await this.invoicesService.reconcilePaid(tx, orgId, invoice.id);
      let reviewNote = '';
      if (after.amountPaidMinor > after.totalMinor) {
        reviewNote = `Overpaid by ${formatMoney(after.amountPaidMinor - after.totalMinor, after.currency)}`;
      } else if (after.status === 'void') {
        reviewNote = 'Payment received for a void invoice';
      }
      if (reviewNote) {
        await tx
          .update(paymentAttempts)
          .set({ needsReview: true, reviewReason: reviewNote })
          .where(eq(paymentAttempts.id, attempt!.id));
      }
      await this.audit.record(tx, {
        organizationId: orgId,
        actor: WEBHOOK_ACTOR,
        action: 'payment.received',
        entityType: 'invoice',
        entityId: invoice.id,
        enquiryId: invoice.enquiryId,
        summary: `Received ${formatMoney(n.amountMinor, attempt!.currency)}${n.provider === 'simulator' ? ' (simulated)' : ' (Stripe test mode)'} on ${invoice.reference}${becamePaid ? ', paid in full' : ''}${reviewNote ? `. ${reviewNote}` : ''}`,
        data: { eventId: n.eventId, attemptId: attempt!.id, amountMinor: n.amountMinor },
      });
      await this.invoicesService.sendReceipt(tx, orgId, after, n.amountMinor);
      return finish('processed', null, orgId);
    });
  }

  // ------------------------------------------------------------------ admin views

  async attemptsNeedingReview(tx: DbOrTx, orgId: string) {
    return tx
      .select({
        id: paymentAttempts.id,
        invoiceReference: invoices.reference,
        reason: paymentAttempts.reviewReason,
      })
      .from(paymentAttempts)
      .innerJoin(
        invoices,
        and(
          eq(invoices.organizationId, paymentAttempts.organizationId),
          eq(invoices.id, paymentAttempts.invoiceId),
        ),
      )
      .where(and(eq(paymentAttempts.organizationId, orgId), eq(paymentAttempts.needsReview, true)))
      .orderBy(desc(paymentAttempts.updatedAt));
  }
}
