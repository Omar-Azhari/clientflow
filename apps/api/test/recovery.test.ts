/**
 * Failure and recovery paths: job retries with backoff, dead jobs retried by
 * an owner, failed and mismatched payments, quote revisions while the client
 * has the link open, and booking reschedule/cancel with an audit trail.
 */
import type {
  AuditEventView,
  BookingDetail,
  InvoiceDetail,
  JobView,
  PortalView,
  QuoteDetail,
  ReportSummary,
  SendQuoteResult,
} from '@clientflow/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { jobs } from '../src/db/schema';
import { JobRegistry, JobsService } from '../src/jobs/jobs.service';
import {
  Client,
  dateIn,
  errorCode,
  melbourneSlot,
  ok,
  portalToken,
  signupStudio,
  startApp,
  uniqueEmail,
  type TestApp,
} from './helpers';

let t: TestApp;
let owner: Client;
const portal = () => new Client(t.base);

/** An enquiry with a sent quote (deposit 50%) and its portal token. */
async function sentQuote(name: string, priceMinor = 100000) {
  const enquiry = ok(
    await owner.post('/enquiries', {
      client: { name, email: uniqueEmail('client') },
      title: `${name} event`,
      eventType: 'event',
      source: 'referral',
    }),
    201,
  );
  const quote = ok<QuoteDetail>(await owner.post(`/enquiries/${enquiry.id}/quotes`, {}), 201);
  const draft = {
    title: 'Event coverage',
    items: [
      {
        description: 'Coverage',
        quantityX100: 100,
        unitLabel: 'event',
        unitPriceMinor: priceMinor,
        taxable: true,
      },
    ],
    discountType: 'none',
    discountValue: 0,
    depositType: 'percent',
    depositValue: 5000,
    depositDueDays: 7,
  };
  ok(await owner.put(`/quotes/${quote.id}/draft`, draft));
  const sent = ok<SendQuoteResult>(await owner.post(`/quotes/${quote.id}/send`, { expiresOn: dateIn(14) }));
  return { enquiry, quote: sent.quote, token: portalToken(sent.portalUrl), draft };
}

async function acceptAndConvert(name: string, slot: { startsAt: string; endsAt: string }) {
  const { enquiry, quote, token } = await sentQuote(name);
  const view = ok<PortalView>(await portal().get(`/portal/${token}`));
  const q = view.quotes.find((x) => x.id === quote.id)!;
  ok(
    await portal().post(`/portal/${token}/quotes/${quote.id}/accept`, {
      version: q.version,
      contentHash: q.contentHash,
      signerName: name,
      confirm: true,
    }),
  );
  const resources = ok<{ id: string }[]>(await owner.get('/settings/resources'));
  const converted = ok<{ bookingId: string; invoiceIds: string[] }>(
    await owner.post(`/quotes/${quote.id}/convert`, { resourceId: resources[0]!.id, ...slot }),
  );
  const invoices = await Promise.all(
    converted.invoiceIds.map(async (id) => ok<InvoiceDetail>(await owner.get(`/invoices/${id}`))),
  );
  return {
    enquiry,
    token,
    bookingId: converted.bookingId,
    resourceId: resources[0]!.id,
    deposit: invoices.find((i) => i.kind === 'deposit')!,
  };
}

beforeAll(async () => {
  t = await startApp();
  owner = await signupStudio(t, { name: 'Recovery Studio' });
});

afterAll(async () => {
  await t.close();
});

describe('background jobs', () => {
  it('retries a failing job with backoff, marks it dead, and lets an owner retry it', async () => {
    let calls = 0;
    let healthy = false;
    t.app.get(JobRegistry).register('test.flaky', async () => {
      calls += 1;
      if (!healthy) throw new Error('downstream unavailable');
    });
    const jobId = (await t.app.get(JobsService).enqueue(t.db, {
      type: 'test.flaky',
      payload: {},
      organizationId: owner.me!.organization!.id,
      maxAttempts: 2,
    }))!;

    await t.runJobs();
    let [row] = await t.db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(row!.status).toBe('pending');
    expect(row!.attempts).toBe(1);
    expect(row!.lastError).toContain('downstream unavailable');
    expect(row!.runAt.getTime()).toBeGreaterThan(Date.now());

    // Bring the retry forward instead of waiting out the backoff.
    await t.db
      .update(jobs)
      .set({ runAt: new Date(Date.now() - 1000) })
      .where(eq(jobs.id, jobId));
    await t.runJobs();
    [row] = await t.db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(row!.status).toBe('dead');
    expect(row!.attempts).toBe(2);

    const listed = ok<{ data: JobView[] }>(await owner.get('/ops/jobs?status=dead&pageSize=100'));
    expect(listed.data.some((j) => j.id === jobId)).toBe(true);

    healthy = true;
    ok(await owner.post(`/ops/jobs/${jobId}/retry`, {}));
    await t.runJobs();
    [row] = await t.db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(row!.status).toBe('done');
    expect(calls).toBe(3);
  });
});

describe('payments', () => {
  it('recovers from a declined payment: the invoice stays unpaid, and a new checkout succeeds', async () => {
    const { token, deposit } = await acceptAndConvert('Casey Fern', melbourneSlot(30, 9, 3));

    const first = ok<{ attemptId: string }>(
      await portal().post(`/portal/${token}/invoices/${deposit.id}/checkout`, {}),
    );
    ok(await portal().post(`/portal/${token}/payments/${first.attemptId}/simulate`, { scenario: 'fail' }));
    await t.runJobs();
    let invoice = ok<InvoiceDetail>(await owner.get(`/invoices/${deposit.id}`));
    expect(invoice.status).toBe('issued');
    expect(invoice.amountPaidMinor).toBe(0);
    expect(invoice.attempts.find((a) => a.id === first.attemptId)!.status).toBe('failed');

    // The same checkout cannot be replayed once it has finished.
    const again = await portal().post(`/portal/${token}/payments/${first.attemptId}/simulate`, {
      scenario: 'succeed',
    });
    expect(again.status).toBe(409);

    const second = ok<{ attemptId: string }>(
      await portal().post(`/portal/${token}/invoices/${deposit.id}/checkout`, {}),
    );
    ok(
      await portal().post(`/portal/${token}/payments/${second.attemptId}/simulate`, { scenario: 'succeed' }),
    );
    await t.runJobs();
    invoice = ok<InvoiceDetail>(await owner.get(`/invoices/${deposit.id}`));
    expect(invoice.status).toBe('paid');
    expect(invoice.payments).toHaveLength(1);

    // Paying a paid invoice is refused rather than taking money twice.
    const third = await portal().post(`/portal/${token}/invoices/${deposit.id}/checkout`, {});
    expect(third.status).toBeGreaterThanOrEqual(400);
    expect(third.status).toBeLessThan(500);
  });

  it('holds a payment whose amount does not match for review instead of marking the invoice paid', async () => {
    const { token, deposit } = await acceptAndConvert('Drew Hollis', melbourneSlot(32, 9, 3));
    const attempt = ok<{ attemptId: string }>(
      await portal().post(`/portal/${token}/invoices/${deposit.id}/checkout`, {}),
    );
    ok(
      await portal().post(`/portal/${token}/payments/${attempt.attemptId}/simulate`, {
        scenario: 'mismatch',
      }),
    );
    await t.runJobs();

    const invoice = ok<InvoiceDetail>(await owner.get(`/invoices/${deposit.id}`));
    expect(invoice.status).toBe('issued');
    expect(invoice.amountPaidMinor).toBe(0);
    const a = invoice.attempts.find((x) => x.id === attempt.attemptId)!;
    expect(a.needsReview).toBe(true);

    const report = ok<ReportSummary>(await owner.get('/reports/summary'));
    expect(report.reconciliation.attemptsNeedingReview.some((x) => x.id === attempt.attemptId)).toBe(true);
    expect(report.reconciliation.mismatchedInvoices).toEqual([]);
  });
});

describe('quote revisions', () => {
  it('refuses acceptance of a version the studio has since revised', async () => {
    const { quote, token, draft } = await sentQuote('Emery Stone');
    const view = ok<PortalView>(await portal().get(`/portal/${token}`));
    const seen = view.quotes.find((q) => q.id === quote.id)!;

    // The studio edits the sent quote: a new draft version is created.
    const revised = ok<QuoteDetail>(
      await owner.put(`/quotes/${quote.id}/draft`, {
        ...draft,
        items: [{ ...draft.items[0], unitPriceMinor: 120000 }],
      }),
    );
    expect(revised.currentVersion).toBe(seen.version! + 1);

    const accept = await portal().post(`/portal/${token}/quotes/${quote.id}/accept`, {
      version: seen.version,
      contentHash: seen.contentHash,
      signerName: 'Emery Stone',
      confirm: true,
    });
    expect(accept.status).toBe(409);

    const during = ok<PortalView>(await portal().get(`/portal/${token}`));
    expect(during.quotes.find((q) => q.id === quote.id)!.state).toBe('revising');

    // Once v2 is sent, the client can accept it, at the new price.
    ok(await owner.post(`/quotes/${quote.id}/send`, { expiresOn: dateIn(14) }));
    const fresh = ok<PortalView>(await portal().get(`/portal/${token}`));
    const v2 = fresh.quotes.find((q) => q.id === quote.id)!;
    expect(v2.totalMinor).toBe(120000);
    ok(
      await portal().post(`/portal/${token}/quotes/${quote.id}/accept`, {
        version: v2.version,
        contentHash: v2.contentHash,
        signerName: 'Emery Stone',
        confirm: true,
      }),
    );
    const final = ok<QuoteDetail>(await owner.get(`/quotes/${quote.id}`));
    expect(final.acceptance!.version).toBe(v2.version);
  });

  it('expires a sent quote when its date passes', async () => {
    const { quote } = await sentQuote('Finley Park');
    await t.db.execute(
      sql`update quotes set expires_at = now() - interval '1 minute' where id = ${quote.id}`,
    );
    await t.db.execute(
      sql`update jobs set run_at = now() - interval '1 second' where type = 'quote.expire' and status = 'pending' and payload->>'quoteId' = ${quote.id}`,
    );
    await t.runJobs();
    const detail = ok<QuoteDetail>(await owner.get(`/quotes/${quote.id}`));
    expect(detail.effectiveStatus).toBe('expired');
  });
});

describe('bookings', () => {
  it('reschedules and cancels with reasons recorded in the audit log, freeing the slot', async () => {
    const slot = melbourneSlot(45, 10, 2);
    const { bookingId, resourceId, enquiry } = await acceptAndConvert('Harper Quinn', slot);

    const moved = melbourneSlot(46, 14, 2);
    const reason = 'Client asked to move to the afternoon';
    ok(await owner.post(`/bookings/${bookingId}/reschedule`, { ...moved, reason }));
    let booking = ok<BookingDetail>(await owner.get(`/bookings/${bookingId}`));
    expect(new Date(booking.startsAt).toISOString()).toBe(moved.startsAt);

    // The old slot is free again; the new one is taken.
    const clientId = booking.client.id;
    const conflictsOld = ok<{ conflicts: unknown[] }>(
      await owner.get(
        `/bookings/conflicts?resourceId=${resourceId}&startsAt=${encodeURIComponent(slot.startsAt)}&endsAt=${encodeURIComponent(slot.endsAt)}`,
      ),
    );
    expect(conflictsOld.conflicts).toHaveLength(0);
    const clash = await owner.post('/bookings', { clientId, resourceId, title: 'Overlap', ...moved });
    expect(clash.status).toBe(409);
    expect(errorCode(clash)).toBe('BOOKING_CONFLICT');

    // A reason is required to cancel.
    expect((await owner.post(`/bookings/${bookingId}/cancel`, {})).status).toBe(400);
    ok(await owner.post(`/bookings/${bookingId}/cancel`, { reason: 'Venue closed for repairs' }));
    booking = ok<BookingDetail>(await owner.get(`/bookings/${bookingId}`));
    expect(booking.status).toBe('cancelled');
    expect(booking.cancelReason).toBe('Venue closed for repairs');
    expect(
      (await owner.post('/bookings', { clientId, resourceId, title: 'Takes the freed slot', ...moved }))
        .status,
    ).toBe(201);

    const audit = ok<{ data: AuditEventView[] }>(
      await owner.get(`/settings/audit?entityType=booking&entityId=${bookingId}&pageSize=100`),
    );
    const forBooking = audit.data.filter((e) => e.entityId === bookingId).map((e) => e.action);
    expect(forBooking).toEqual(
      expect.arrayContaining(['booking.created', 'booking.rescheduled', 'booking.cancelled']),
    );
    const rescheduled = audit.data.find(
      (e) => e.entityId === bookingId && e.action === 'booking.rescheduled',
    )!;
    expect(JSON.stringify(rescheduled)).toContain(reason);
    expect(enquiry.id).toBeTruthy();
  });
});
