/**
 * Failure and recovery: the client's card is declined, the invoice stays
 * unpaid and says so, and a second attempt succeeds and is recorded once.
 */
import { expect, test } from '@playwright/test';
import { apiGet, DEMO, signIn } from './helpers';

test('a declined card leaves the invoice unpaid, and paying again succeeds', async ({ page, browser }) => {
  await signIn(page, DEMO.owner.email);

  // Harlow & Finch have an issued, unpaid deposit in the seed. Get a fresh portal link for the project.
  const invoices = await apiGet(page.request, '/invoices?q=Harlow&status=unpaid&kind=deposit');
  const invoice = invoices.data[0];
  expect(invoice, 'seeded unpaid deposit').toBeTruthy();
  const me = await apiGet(page.request, '/auth/me');
  const link = await page.request.post(`/api/enquiries/${invoice.enquiryId}/portal-links`, {
    headers: { 'x-csrf-token': me.csrfToken, 'x-requested-with': 'clientflow' },
  });
  expect(link.status()).toBe(201);
  const { url } = await link.json();

  const context = await browser.newContext({ timezoneId: 'Australia/Melbourne' });
  const client = await context.newPage();
  await client.goto(url);
  const amount = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(
    invoice.outstandingMinor / 100,
  );

  // First try: declined.
  await client
    .getByRole('button', { name: `Pay ${amount}` })
    .first()
    .click();
  await client.getByRole('button', { name: /Card declined/ }).click();
  await expect(client.getByText(/declined/i).first()).toBeVisible({ timeout: 20_000 });
  await client.getByRole('button', { name: 'Return to the portal' }).click();
  await expect(client.getByRole('button', { name: `Pay ${amount}` }).first()).toBeVisible();
  const afterDecline = await apiGet(page.request, `/invoices/${invoice.id}`);
  expect(afterDecline.amountPaidMinor).toBe(0);
  expect(afterDecline.attempts.some((a: { status: string }) => a.status === 'failed')).toBe(true);

  // Second try: paid.
  await client
    .getByRole('button', { name: `Pay ${amount}` })
    .first()
    .click();
  await client.getByRole('button', { name: 'Pay successfully' }).click();
  await client.getByRole('button', { name: 'Return to the portal' }).click();
  await expect(client.getByText('Thank you. Your payment is recorded below.')).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(async () => (await apiGet(page.request, `/invoices/${invoice.id}`)).status, { timeout: 20_000 })
    .toBe('paid');
  const paid = await apiGet(page.request, `/invoices/${invoice.id}`);
  expect(paid.payments).toHaveLength(1);
  await context.close();
});
