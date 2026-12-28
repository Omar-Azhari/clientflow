/**
 * Tenant isolation, roles, CSRF, portal link lifecycle, webhook signatures,
 * CSV export safety and log redaction, against the real API and database.
 */
import { createHash } from 'node:crypto';
import type { InvoiceDetail, QuoteDetail, SendQuoteResult, TeamMember } from '@clientflow/shared';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOG_REDACT_PATHS, maskTokenPath } from '../src/app.module';
import { SimulatorProvider } from '../src/payments/providers';
import {
  addMember,
  Client,
  dateIn,
  deliverWebhook,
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
let ownerA: Client;
let ownerB: Client;
let staffA: Client;
let viewerA: Client;

/** Studio A's records, created once and probed from every angle below. */
const a: { clientId?: string; enquiryId?: string; quoteId?: string; invoiceId?: string; token?: string } = {};
let tokenB = '';

async function quotedProject(owner: Client, clientName: string) {
  const enquiry = ok(
    await owner.post('/enquiries', {
      client: { name: clientName, email: uniqueEmail('client') },
      title: `${clientName} portraits`,
      eventType: 'portrait',
      source: 'website',
    }),
    201,
  );
  const quote = ok<QuoteDetail>(await owner.post(`/enquiries/${enquiry.id}/quotes`, {}), 201);
  ok(
    await owner.put(`/quotes/${quote.id}/draft`, {
      title: 'Portrait session',
      items: [
        {
          description: 'Studio session',
          quantityX100: 100,
          unitLabel: 'session',
          unitPriceMinor: 45000,
          taxable: true,
        },
      ],
      discountType: 'none',
      discountValue: 0,
      depositType: 'none',
      depositValue: 0,
      depositDueDays: 7,
    }),
  );
  const sent = ok<SendQuoteResult>(await owner.post(`/quotes/${quote.id}/send`, { expiresOn: dateIn(14) }));
  return { enquiry, quote: sent.quote, token: portalToken(sent.portalUrl) };
}

beforeAll(async () => {
  t = await startApp();
  ownerA = await signupStudio(t, { name: 'Studio A' });
  ownerB = await signupStudio(t, {
    name: 'Studio B',
    currency: 'NZD',
    timezone: 'Pacific/Auckland',
    taxRateBps: 1500,
    taxMode: 'exclusive',
  });
  staffA = await addMember(t, ownerA, 'staff');
  viewerA = await addMember(t, ownerA, 'readonly');

  const project = await quotedProject(ownerA, 'Morgan Ellis');
  a.clientId = project.enquiry.client.id;
  a.enquiryId = project.enquiry.id;
  a.quoteId = project.quote.id;
  a.token = project.token;
  const invoice = ok<InvoiceDetail>(
    await ownerA.post('/invoices', {
      clientId: a.clientId,
      enquiryId: a.enquiryId,
      title: 'Print order',
      items: [{ description: 'Framed print', quantityX100: 100, unitPriceMinor: 22000, taxable: true }],
      dueOn: dateIn(10),
      issue: true,
    }),
    201,
  );
  a.invoiceId = invoice.id;

  tokenB = (await quotedProject(ownerB, 'Kiri Walker')).token;
});

afterAll(async () => {
  await t.close();
});

describe('authentication', () => {
  it('rejects requests without a session', async () => {
    const anonymous = new Client(t.base);
    for (const path of [
      '/enquiries',
      '/clients',
      '/invoices',
      '/reports/summary',
      '/settings/organization',
    ]) {
      expect((await anonymous.get(path)).status, path).toBe(401);
    }
  });

  it('refuses a wrong password without saying whether the account exists', async () => {
    const c = new Client(t.base);
    const wrong = await c.post('/auth/login', {
      email: ownerA.me!.user.email,
      password: 'not the password at all',
    });
    const missing = await c.post('/auth/login', {
      email: uniqueEmail('nobody'),
      password: 'not the password at all',
    });
    expect(wrong.status).toBe(401);
    expect(missing.status).toBe(401);
    expect(wrong.body.error.message).toBe(missing.body.error.message);
  });
});

describe('tenant isolation', () => {
  it('answers 404 for another studio’s records, by id', async () => {
    const probes = [
      `/clients/${a.clientId}`,
      `/enquiries/${a.enquiryId}`,
      `/quotes/${a.quoteId}`,
      `/invoices/${a.invoiceId}`,
    ];
    for (const path of probes) {
      expect((await ownerA.get(path)).status, `owner A ${path}`).toBe(200);
      expect((await ownerB.get(path)).status, `owner B ${path}`).toBe(404);
    }
  });

  it('refuses writes to another studio’s records', async () => {
    expect((await ownerB.patch(`/clients/${a.clientId}`, { name: 'Taken over' })).status).toBe(404);
    expect((await ownerB.post(`/enquiries/${a.enquiryId}/stage`, { toStage: 'lost' })).status).toBe(404);
    expect((await ownerB.post(`/quotes/${a.quoteId}/decline`, {})).status).toBe(404);
    expect(
      (
        await ownerB.post(`/invoices/${a.invoiceId}/payments`, {
          amountMinor: 100,
          receivedAt: new Date().toISOString(),
          method: 'cash',
        })
      ).status,
    ).toBe(404);
    expect((await ownerB.post(`/enquiries/${a.enquiryId}/portal-links`, {})).status).toBe(404);
    // Booking against another studio's client.
    const resourcesB = ok<{ id: string }[]>(await ownerB.get('/settings/resources'));
    const cross = await ownerB.post('/bookings', {
      clientId: a.clientId,
      resourceId: resourcesB[0]!.id,
      title: 'Cross-tenant',
      ...melbourneSlot(40, 10),
    });
    expect(cross.status).toBe(404);

    const still = ok(await ownerA.get(`/clients/${a.clientId}`));
    expect(still.name).toBe('Morgan Ellis');
  });

  it('keeps lists, reports, exports and the audit log to the signed-in studio', async () => {
    const clientsB = ok<{ data: { id: string }[] }>(await ownerB.get('/clients?status=all&pageSize=100'));
    expect(clientsB.data.some((c) => c.id === a.clientId)).toBe(false);
    const invoicesB = ok<{ data: { id: string }[] }>(await ownerB.get('/invoices?pageSize=100'));
    expect(invoicesB.data.some((i) => i.id === a.invoiceId)).toBe(false);
    const csv = await ownerB.get('/exports/clients.csv');
    expect(csv.status).toBe(200);
    expect(csv.text).not.toContain('Morgan Ellis');
    const audit = ok<{ data: { entityId: string | null }[] }>(
      await ownerB.get('/settings/audit?pageSize=100'),
    );
    expect(audit.data.some((e) => e.entityId === a.enquiryId)).toBe(false);
  });

  it('does not let one studio’s portal link open another studio’s invoice', async () => {
    const checkout = await new Client(t.base).post(`/portal/${tokenB}/invoices/${a.invoiceId}/checkout`, {});
    expect(checkout.status).toBe(404);
    const accept = await new Client(t.base).post(`/portal/${tokenB}/quotes/${a.quoteId}/accept`, {
      version: 1,
      contentHash: '0'.repeat(64),
      signerName: 'Intruder',
      confirm: true,
    });
    expect(accept.status).toBe(404);
  });
});

describe('roles', () => {
  it('lets read-only members look but not change anything', async () => {
    expect((await viewerA.get('/enquiries')).status).toBe(200);
    expect((await viewerA.get(`/invoices/${a.invoiceId}`)).status).toBe(200);
    const write = await viewerA.post('/enquiries', {
      client: { name: 'Nope' },
      title: 'Nope',
      eventType: 'portrait',
      source: 'email',
    });
    expect(write.status).toBe(403);
    expect((await viewerA.patch(`/clients/${a.clientId}`, { name: 'Changed' })).status).toBe(403);
    expect(
      (
        await viewerA.post(`/invoices/${a.invoiceId}/payments`, {
          amountMinor: 100,
          receivedAt: new Date().toISOString(),
          method: 'cash',
        })
      ).status,
    ).toBe(403);
  });

  it('lets staff run projects but keeps settings, team and the demo clock to owners', async () => {
    const created = await staffA.post('/enquiries', {
      client: { name: 'Staff lead' },
      title: 'Staff lead',
      eventType: 'event',
      source: 'email',
    });
    expect(created.status).toBe(201);
    expect((await staffA.patch('/settings/organization', { name: 'Renamed by staff' })).status).toBe(403);
    expect(
      (await staffA.post('/settings/team/invites', { email: uniqueEmail('x'), role: 'owner' })).status,
    ).toBe(403);
    expect(
      (
        await staffA.post('/settings/services', {
          name: 'Free',
          kind: 'service',
          unitLabel: 'hour',
          unitPriceMinor: 0,
          defaultQuantityX100: 100,
          taxable: true,
        })
      ).status,
    ).toBe(403);
    expect((await staffA.post('/demo/clock/advance', { hours: 24 })).status).toBe(403);
  });

  it('cuts off a removed member on their very next request', async () => {
    const temp = await addMember(t, ownerA, 'staff');
    expect((await temp.get('/enquiries')).status).toBe(200);
    const team = ok<{ members: TeamMember[] }>(await ownerA.get('/settings/team'));
    const member = team.members.find((m) => m.email === temp.me!.user.email)!;
    const removed = await ownerA.del(`/settings/team/members/${member.membershipId}`);
    expect(removed.status).toBe(204);
    const after = await temp.get('/enquiries');
    expect([401, 403]).toContain(after.status);
  });
});

describe('CSRF protection', () => {
  it('requires the session’s CSRF token on unsafe requests', async () => {
    const res = await ownerA.post(
      '/enquiries',
      { client: { name: 'No token' }, title: 'No token', eventType: 'portrait', source: 'email' },
      { 'x-csrf-token': '' },
    );
    expect(res.status).toBe(403);
    const wrong = await ownerA.post(
      '/enquiries',
      { client: { name: 'Wrong token' }, title: 'Wrong token', eventType: 'portrait', source: 'email' },
      { 'x-csrf-token': 'x'.repeat(32) },
    );
    expect(wrong.status).toBe(403);
  });

  it('rejects unsafe requests from a foreign origin', async () => {
    const res = await ownerA.post(
      '/enquiries',
      { client: { name: 'Evil' }, title: 'Evil', eventType: 'portrait', source: 'email' },
      { origin: 'https://evil.example' },
    );
    expect(res.status).toBe(403);
    expect(errorCode(res)).toBe('CSRF_FAILED');
  });

  it('requires the custom header on public form endpoints', async () => {
    const res = await new Client(t.base).post(
      '/auth/login',
      { email: ownerA.me!.user.email, password: 'whatever-whatever' },
      { 'x-requested-with': '' },
    );
    expect(res.status).toBe(403);
    const portal = await new Client(t.base).post(
      `/portal/${a.token}/quotes/${a.quoteId}/decline`,
      {},
      { 'x-requested-with': '' },
    );
    expect(portal.status).toBe(403);
  });
});

describe('portal links', () => {
  it('stores only a hash of the token', async () => {
    const hash = createHash('sha256').update(a.token!).digest('hex');
    const rows = await t.db.execute<{ n: string }>(
      sql`select count(*)::text as n from portal_tokens where token_hash = ${hash}`,
    );
    expect(rows.rows[0]!.n).toBe('1');
    const raw = await t.db.execute<{ n: string }>(
      sql`select count(*)::text as n from portal_tokens where token_hash = ${a.token!}`,
    );
    expect(raw.rows[0]!.n).toBe('0');
  });

  it('answers 404 for unknown tokens, 410 for expired and revoked ones', async () => {
    const anon = new Client(t.base);
    expect((await anon.get('/portal/not-a-real-token-at-all-000000')).status).toBe(404);

    const fresh = ok<{ url: string }>(await ownerA.post(`/enquiries/${a.enquiryId}/portal-links`, {}), 201);
    const expiring = portalToken(fresh.url);
    expect((await anon.get(`/portal/${expiring}`)).status).toBe(200);
    const hash = createHash('sha256').update(expiring).digest('hex');
    await t.db.execute(
      sql`update portal_tokens set expires_at = now() - interval '1 minute' where token_hash = ${hash}`,
    );
    const expired = await anon.get(`/portal/${expiring}`);
    expect(expired.status).toBe(410);
    expect(errorCode(expired)).toBe('LINK_EXPIRED');

    ok(await ownerA.post(`/enquiries/${a.enquiryId}/portal-links/revoke`, {}));
    const revoked = await anon.get(`/portal/${a.token}`);
    expect(revoked.status).toBe(410);
    expect(errorCode(revoked)).toBe('LINK_REVOKED');
    // Revoked links cannot act either.
    expect((await anon.post(`/portal/${a.token}/invoices/${a.invoiceId}/checkout`, {})).status).toBe(410);
  });
});

describe('payment webhooks', () => {
  const event = () => ({
    id: `sim_evt_${Math.random().toString(36).slice(2)}`,
    type: 'payment.succeeded',
    created: Math.floor(Date.now() / 1000),
    data: { checkoutRef: 'sim_cs_unknown', amountMinor: 100, currency: 'AUD', paymentId: 'sim_pi_x' },
  });

  it('rejects unsigned, tampered and replayed events', async () => {
    const body = event();
    const bad = await deliverWebhook(t, body, {
      signature: `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`,
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_SIGNATURE');

    // Signed for a different body.
    const other = SimulatorProvider.sign(JSON.stringify({ ...body, id: 'something-else' }));
    expect((await deliverWebhook(t, body, { signature: other })).status).toBe(400);

    // A correctly signed event captured an hour ago is outside the replay window.
    const old = await deliverWebhook(t, body, { timestamp: Math.floor(Date.now() / 1000) - 3600 });
    expect(old.status).toBe(400);

    const unsigned = await fetch(`${t.base}/api/webhooks/simulator`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(unsigned.status).toBe(400);
  });

  it('never accepts a paid status from the client', async () => {
    const forged = await ownerA.post('/invoices', {
      clientId: a.clientId,
      title: 'Forged',
      items: [{ description: 'Anything', quantityX100: 100, unitPriceMinor: 1000, taxable: true }],
      dueOn: dateIn(5),
      status: 'paid',
      amountPaidMinor: 1000,
    });
    expect(forged.status).toBe(400);
    expect(errorCode(forged)).toBe('VALIDATION_FAILED');
    // The only way an invoice becomes paid is a recorded payment or a verified provider event.
    const portalPaid = await new Client(t.base).post(`/portal/${tokenB}/invoices/${a.invoiceId}/checkout`, {
      paid: true,
    });
    expect(portalPaid.status).toBe(404);
    const invoice = ok<InvoiceDetail>(await ownerA.get(`/invoices/${a.invoiceId}`));
    expect(invoice.status).toBe('issued');
    expect(invoice.amountPaidMinor).toBe(0);
  });
});

describe('exports and logs', () => {
  it('neutralises spreadsheet formulas in CSV exports', async () => {
    ok(
      await ownerA.post('/clients', {
        name: '=HYPERLINK("https://evil.example","Click")',
        email: uniqueEmail('csv'),
      }),
      201,
    );
    const csv = await ownerA.get('/exports/clients.csv');
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    expect(csv.text).toContain(`"'=HYPERLINK(""https://evil.example"",""Click"")"`);
    expect(csv.text).not.toMatch(/(^|,)=HYPERLINK/m);
  });

  it('redacts credentials and masks bearer tokens in request logs', () => {
    expect(LOG_REDACT_PATHS).toEqual(
      expect.arrayContaining([
        'req.headers.cookie',
        'req.headers["x-csrf-token"]',
        'res.headers["set-cookie"]',
        '*.password',
      ]),
    );
    expect(maskTokenPath(`/api/portal/${a.token}/quotes/1/accept`)).toBe(
      '/api/portal/[token]/quotes/1/accept',
    );
    expect(maskTokenPath('/api/auth/invites/abcdefghijklmnop/accept')).toBe(
      '/api/auth/invites/[token]/accept',
    );
  });
});
