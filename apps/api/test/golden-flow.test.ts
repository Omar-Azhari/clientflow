/**
 * The golden demo, end to end against the real API and a real PostgreSQL
 * database: enquiry, quote, portal acceptance, booking, deposit payment via
 * the simulator (including duplicate and out-of-order events), a calendar
 * clash, a reminder, completion and reconciled reports.
 */
import type {
  EmailMessageView,
  InvoiceDetail,
  PortalView,
  QuoteDetail,
  ReminderView,
  ReportSummary,
  SendQuoteResult,
} from '@clientflow/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Client,
  dateIn,
  deliverWebhook,
  errorCode,
  melbourneSlot,
  ok,
  portalToken,
  resetClock,
  signupStudio,
  startApp,
  uniqueEmail,
  type TestApp,
} from './helpers';

let t: TestApp;
let owner: Client;
let portal: Client;

const state: {
  enquiryId?: string;
  quoteId?: string;
  token?: string;
  resourceId?: string;
  bookingId?: string;
  depositId?: string;
  balanceId?: string;
  slot?: { startsAt: string; endsAt: string };
} = {};

beforeAll(async () => {
  t = await startApp();
  owner = await signupStudio(t, { name: 'Golden Path Studio' });
  portal = new Client(t.base);
});

afterAll(async () => {
  await resetClock(t);
  await t.close();
});

describe('golden flow', () => {
  it('captures a wedding enquiry and moves it to Contacted', async () => {
    const enquiry = ok(
      await owner.post('/enquiries', {
        client: { name: 'Avery Lin', email: uniqueEmail('avery') },
        title: 'Avery & Sam wedding',
        eventType: 'wedding',
        eventDate: dateIn(120),
        venue: 'Harbour pavilion',
        source: 'website',
        estimatedValueMinor: 240000,
      }),
      201,
    );
    state.enquiryId = enquiry.id;
    expect(enquiry.stage).toBe('new');

    const moved = ok(
      await owner.post(`/enquiries/${enquiry.id}/stage`, { toStage: 'contacted', expectedStage: 'new' }),
    );
    expect(moved.stage).toBe('contacted');

    // Someone else's stale view of the card cannot overwrite the move.
    const stale = await owner.post(`/enquiries/${enquiry.id}/stage`, {
      toStage: 'lost',
      expectedStage: 'new',
    });
    expect(stale.status).toBe(409);

    // Booked is only reachable by converting an accepted quote.
    const shortcut = await owner.post(`/enquiries/${enquiry.id}/stage`, { toStage: 'booked' });
    expect(shortcut.status).toBeGreaterThanOrEqual(400);
    expect(shortcut.status).toBeLessThan(500);
  });

  it('prices a $2,400 quote on the server with inclusive GST and a 30% deposit', async () => {
    const created = ok<QuoteDetail>(
      await owner.post(`/enquiries/${state.enquiryId}/quotes`, { title: 'Wedding coverage' }),
      201,
    );
    state.quoteId = created.id;

    const draft = {
      title: 'Wedding coverage',
      items: [
        {
          description: 'Ceremony and reception, six hours',
          quantityX100: 100,
          unitLabel: 'package',
          unitPriceMinor: 240000,
          taxable: true,
        },
      ],
      discountType: 'none',
      discountValue: 0,
      depositType: 'percent',
      depositValue: 3000,
      depositDueDays: 7,
      expectedVersion: created.currentVersion,
    };
    const saved = ok<QuoteDetail>(await owner.put(`/quotes/${created.id}/draft`, draft));
    expect(saved.version.totalMinor).toBe(240000);
    // 10% GST included in $2,400.00 is $218.18 (rounded half-up on the tax amount).
    expect(saved.version.taxMinor).toBe(21818);
    expect(saved.version.depositMinor).toBe(72000);
    expect(saved.version.balanceMinor).toBe(168000);
    expect(saved.version.rules).toMatchObject({ taxRateBps: 1000, taxMode: 'inclusive' });

    // Totals are never taken from the client.
    const forged = await owner.put(`/quotes/${created.id}/draft`, { ...draft, totalMinor: 100 });
    expect(forged.status).toBe(400);
    expect(errorCode(forged)).toBe('VALIDATION_FAILED');

    // Saving against an old version is refused instead of silently overwriting.
    const old = await owner.put(`/quotes/${created.id}/draft`, {
      ...draft,
      expectedVersion: created.currentVersion + 5,
    });
    expect(old.status).toBe(409);
  });

  it('sends the quote through the email outbox with a portal link', async () => {
    const sent = ok<SendQuoteResult>(
      await owner.post(`/quotes/${state.quoteId}/send`, { expiresOn: dateIn(14) }),
    );
    expect(sent.quote.status).toBe('sent');
    state.token = portalToken(sent.portalUrl);

    await t.runJobs();
    const outbox = ok<{ data: EmailMessageView[] }>(await owner.get('/outbox'));
    const message = outbox.data.find((m) => m.id === sent.emailId);
    expect(message).toBeDefined();
    expect(message!.status).toBe('previewed');
    const detail = ok<EmailMessageView>(await owner.get(`/outbox/${sent.emailId}`));
    // The link in the email works, and the raw token is not what the database stores.
    expect(detail.bodyHtml).toContain(`/portal/${state.token}`);
  });

  it('lets the client accept exactly once, against the version they saw', async () => {
    const view = ok<PortalView>(await portal.get(`/portal/${state.token}`));
    const quote = view.quotes.find((q) => q.id === state.quoteId)!;
    expect(quote.state).toBe('open');
    expect(quote.totalMinor).toBe(240000);
    expect(quote.contentHash).toMatch(/^[0-9a-f]{64}$/);

    const body = {
      version: quote.version,
      contentHash: quote.contentHash,
      signerName: 'Avery Lin',
      confirm: true,
    };

    const tampered = await portal.post(`/portal/${state.token}/quotes/${state.quoteId}/accept`, {
      ...body,
      contentHash: 'f'.repeat(64),
    });
    expect(tampered.status).toBe(409);

    const unconfirmed = await portal.post(`/portal/${state.token}/quotes/${state.quoteId}/accept`, {
      ...body,
      confirm: false,
    });
    expect(unconfirmed.status).toBeGreaterThanOrEqual(400);
    expect(unconfirmed.status).toBeLessThan(500);

    // Two submissions at once (a double click, two devices): one acceptance is recorded.
    const results = await Promise.all([
      portal.post(`/portal/${state.token}/quotes/${state.quoteId}/accept`, body),
      portal.post(`/portal/${state.token}/quotes/${state.quoteId}/accept`, body),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    expect(statuses[1]).toBe(409);

    const again = await portal.post(`/portal/${state.token}/quotes/${state.quoteId}/accept`, body);
    expect(again.status).toBe(409);

    const detail = ok<QuoteDetail>(await owner.get(`/quotes/${state.quoteId}`));
    expect(detail.status).toBe('accepted');
    expect(detail.acceptance).toMatchObject({
      signerName: 'Avery Lin',
      version: quote.version,
      contentHash: quote.contentHash,
    });
  });

  it('converts the accepted quote to a booking with deposit and balance invoices', async () => {
    const resources = ok<{ id: string }[]>(await owner.get('/settings/resources'));
    state.resourceId = resources[0]!.id;
    state.slot = melbourneSlot(60, 13, 6);

    const converted = ok<{ bookingId: string; invoiceIds: string[] }>(
      await owner.post(`/quotes/${state.quoteId}/convert`, {
        resourceId: state.resourceId,
        ...state.slot,
        venue: 'Harbour pavilion',
      }),
    );
    state.bookingId = converted.bookingId;
    expect(converted.invoiceIds).toHaveLength(2);

    const invoices = await Promise.all(
      converted.invoiceIds.map(async (id) => ok<InvoiceDetail>(await owner.get(`/invoices/${id}`))),
    );
    const deposit = invoices.find((i) => i.kind === 'deposit')!;
    const balance = invoices.find((i) => i.kind === 'balance')!;
    state.depositId = deposit.id;
    state.balanceId = balance.id;
    expect(deposit.totalMinor).toBe(72000);
    expect(balance.totalMinor).toBe(168000);
    expect(deposit.totalMinor + balance.totalMinor).toBe(240000);
    expect(deposit.reference).not.toBe(balance.reference);

    // Converting twice does not create a second booking.
    const twice = await owner.post(`/quotes/${state.quoteId}/convert`, {
      resourceId: state.resourceId,
      ...state.slot,
    });
    expect(twice.status).toBe(409);

    const enquiry = ok(await owner.get(`/enquiries/${state.enquiryId}`));
    expect(enquiry.stage).toBe('booked');
  });

  it('marks the deposit paid from a signed simulator event', async () => {
    const checkout = ok<{ attemptId: string; provider: string }>(
      await portal.post(`/portal/${state.token}/invoices/${state.depositId}/checkout`, {}),
    );
    expect(checkout.provider).toBe('simulator');

    ok(
      await portal.post(`/portal/${state.token}/payments/${checkout.attemptId}/simulate`, {
        scenario: 'succeed',
      }),
    );
    await t.runJobs();

    const deposit = ok<InvoiceDetail>(await owner.get(`/invoices/${state.depositId}`));
    expect(deposit.status).toBe('paid');
    expect(deposit.amountPaidMinor).toBe(72000);
    expect(deposit.payments).toHaveLength(1);
    expect(deposit.payments[0]!.isSynthetic).toBe(true);
    expect(deposit.attempts[0]!.status).toBe('succeeded');
  });

  it('ignores duplicate and out-of-order events for the same checkout', async () => {
    const deposit = ok<InvoiceDetail>(await owner.get(`/invoices/${state.depositId}`));
    const attempt = deposit.attempts[0]!;
    const now = Math.floor(Date.now() / 1000);
    const data = {
      checkoutRef: attempt.providerRef,
      amountMinor: attempt.amountMinor,
      currency: attempt.currency,
    };

    const success = {
      id: `sim_evt_dup_${now}`,
      type: 'payment.succeeded',
      created: now,
      data: { ...data, paymentId: 'sim_pi_retry' },
    };
    const first = await deliverWebhook(t, success);
    const replay = await deliverWebhook(t, success);
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ duplicate: true });

    // An older "failed" event arriving late must not undo the payment.
    const late = await deliverWebhook(t, {
      id: `sim_evt_late_${now}`,
      type: 'payment.failed',
      created: now - 600,
      data: { ...data, failureReason: 'stale' },
    });
    expect(late.status).toBe(200);
    await t.runJobs();

    const after = ok<InvoiceDetail>(await owner.get(`/invoices/${state.depositId}`));
    expect(after.status).toBe('paid');
    expect(after.amountPaidMinor).toBe(72000);
    expect(after.payments).toHaveLength(1);
    expect(after.attempts[0]!.status).toBe('succeeded');
  });

  it('refuses a second booking that clashes with the first, even when requested at the same moment', async () => {
    const other = ok(
      await owner.post('/enquiries', {
        client: { name: 'Jordan Hale', email: uniqueEmail('jordan') },
        title: 'Hale engagement',
        eventType: 'portrait',
        source: 'referral',
      }),
      201,
    );
    const clash = {
      clientId: other.client.id,
      enquiryId: other.id,
      resourceId: state.resourceId,
      title: 'Hale engagement',
      startsAt: state.slot!.startsAt,
      endsAt: state.slot!.endsAt,
    };
    const refused = await owner.post('/bookings', clash);
    expect(refused.status).toBe(409);
    expect(errorCode(refused)).toBe('BOOKING_CONFLICT');

    // Two requests racing for the same free slot: exactly one wins.
    const free = melbourneSlot(75, 10, 2);
    const race = await Promise.all([
      owner.post('/bookings', { ...clash, ...free }),
      owner.post('/bookings', { ...clash, ...free }),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);

    const preview = ok<{ conflicts: unknown[] }>(
      await owner.get(
        `/bookings/conflicts?resourceId=${state.resourceId}&startsAt=${encodeURIComponent(free.startsAt)}&endsAt=${encodeURIComponent(free.endsAt)}`,
      ),
    );
    expect(preview.conflicts).toHaveLength(1);
  });

  it('fires a scheduled reminder when the studio clock reaches it', async () => {
    const reminders = ok<{ data: ReminderView[] }>(
      await owner.get('/reminders?status=scheduled&pageSize=100'),
    );
    const balanceReminder = reminders.data.find((r) => r.targetId === state.balanceId);
    expect(balanceReminder).toBeDefined();

    const hours = Math.ceil((new Date(balanceReminder!.dueAt).getTime() - Date.now()) / 3_600_000) + 1;
    ok(await owner.post('/demo/clock/advance', { hours }));
    await t.runJobs();

    const after = ok<{ data: ReminderView[] }>(await owner.get('/reminders?status=sent&pageSize=100'));
    expect(after.data.some((r) => r.id === balanceReminder!.id)).toBe(true);
    await resetClock(t);
  });

  it('takes the balance, completes the project, and the reports reconcile', async () => {
    // Only booked projects can be completed.
    const unbooked = ok(
      await owner.post('/enquiries', {
        client: { name: 'Riley Shaw' },
        title: 'Riley portraits',
        eventType: 'portrait',
        source: 'email',
      }),
      201,
    );
    const early = await owner.post(`/enquiries/${unbooked.id}/complete`, {});
    expect(early.status).toBe(422);
    expect(errorCode(early)).toBe('NOT_BOOKED');

    ok(
      await owner.post(`/invoices/${state.balanceId}/payments`, {
        amountMinor: 168000,
        receivedAt: new Date().toISOString(),
        method: 'bank_transfer',
        reference: 'EFT 4471',
      }),
      201,
    );
    const balance = ok<InvoiceDetail>(await owner.get(`/invoices/${state.balanceId}`));
    expect(balance.status).toBe('paid');

    const done = ok(await owner.post(`/enquiries/${state.enquiryId}/complete`, {}));
    expect(done.stage).toBe('completed');

    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 86_400_000).toISOString();
    const report = ok<ReportSummary>(
      await owner.get(`/reports/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    );
    expect(report.metrics.bookedValueMinor).toBe(240000);
    expect(report.metrics.collectedMinor).toBe(240000);
    expect(report.metrics.collectedSyntheticMinor).toBe(72000);
    expect(report.metrics.outstandingMinor).toBe(0);
    expect(report.monthly.reduce((sum, m) => sum + m.collectedMinor, 0)).toBe(report.metrics.collectedMinor);
    expect(report.reconciliation.mismatchedInvoices).toEqual([]);
    expect(report.reconciliation.overpaidInvoices).toEqual([]);
    expect(report.reconciliation.invoicesChecked).toBe(2);
  });
});
