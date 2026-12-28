/**
 * The golden demo through the browser: a wedding enquiry dragged to
 * Contacted, a $2,400 quote with GST and a deposit, acceptance in the client
 * portal, conversion to a booking (after a calendar clash), a deposit paid
 * through the simulator with duplicate events, a reminder firing on the demo
 * clock, completion, and reconciled reports.
 */
import { expect, test } from '@playwright/test';
import { apiGet, DEMO, melbourneDate, melbourneParts, signIn } from './helpers';

const TITLE = 'Quinn & Rowan wedding';
const CLIENT = 'Quinn Ashby';

test.afterAll(async ({ browser }) => {
  // Leave the shared demo clock at real time for the other specs.
  const page = await browser.newPage();
  await signIn(page, DEMO.owner.email);
  const me = await apiGet(page.request, '/auth/me');
  await page.request.post('/api/demo/clock/reset', {
    headers: { 'x-csrf-token': me.csrfToken, 'x-requested-with': 'clientflow' },
  });
  await page.close();
});

test('golden flow: enquiry to reconciled reports', async ({ page, browser }) => {
  await signIn(page, DEMO.owner.email);

  // 1. A wedding enquiry, dragged from New to Contacted on the board.
  await page.goto('/enquiries');
  await expect(page.getByRole('heading', { name: 'Enquiries', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'New enquiry' }).click();
  const drawer = page.getByRole('dialog', { name: 'New enquiry' });
  await drawer.getByLabel('Name').fill(CLIENT);
  await drawer.getByLabel('Email').fill('quinn.ashby@example.com');
  await drawer.getByLabel('Title').fill(TITLE);
  await drawer.getByLabel('Type').selectOption('wedding');
  await drawer.getByLabel('Event date').fill(melbourneDate(9));
  await drawer.getByLabel('Source').selectOption('website');
  await drawer.getByRole('button', { name: 'Add enquiry' }).click();
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible();
  const enquiryUrl = page.url();

  await page.goto('/enquiries?view=board');
  const column = (stage: string) =>
    page.getByRole('region', { name: new RegExp(`^${stage}, \\d+ enquiries$`) });
  const card = column('New').locator('article.card', { has: page.getByRole('link', { name: TITLE }) });
  const contacted = column('Contacted');
  await expect(card).toBeVisible();
  // The title is a link and does not start a drag, so pick the card up by its meta row.
  const from = (await card.locator('.card-meta').boundingBox())!;
  const to = (await contacted.boundingBox())!;
  await page.mouse.move(from.x + 10, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 30, { steps: 4 });
  await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 12 });
  await page.mouse.up();
  await expect(contacted.getByRole('link', { name: TITLE })).toBeVisible();
  await expect(column('New').getByRole('link', { name: TITLE })).toHaveCount(0);

  // 2. A $2,400 quote with GST (10%, included) and a 30% deposit.
  await page.goto(enquiryUrl);
  await page.getByRole('button', { name: 'Create quote' }).first().click();
  await page
    .getByRole('dialog', { name: 'New quote' })
    .getByRole('button', { name: /Create|Start/ })
    .click();
  await expect(page).toHaveURL(/\/quotes\//);
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByRole('menuitem', { name: 'Custom line' }).click();
  await page.getByLabel('Line 1 description').fill('Wedding coverage, ceremony to first dance');
  await page.getByLabel(/Line 1 unit price/).fill('2400');
  await page.getByLabel('Deposit type').selectOption('percent');
  await page.getByLabel('Deposit percent').fill('30');
  const totals = page.getByLabel('Totals');
  await expect(totals).toContainText('$2,400.00');
  await expect(totals).toContainText('$720.00');
  await expect(totals).toContainText('$218.18');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Unsaved changes')).toHaveCount(0);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const send = page.getByRole('dialog', { name: /^Send / });
  await send.getByRole('button', { name: 'Send quote' }).click();
  const portalUrl = await page.getByLabel('Client portal link').inputValue();
  expect(portalUrl).toContain('/portal/');
  await page.getByRole('button', { name: 'Done' }).click();

  // 3. The client accepts in the portal (a separate, signed-out browser context).
  const clientContext = await browser.newContext({ timezoneId: 'Australia/Melbourne' });
  const client = await clientContext.newPage();
  await client.goto(portalUrl);
  await expect(client.getByText('$2,400.00').filter({ visible: true }).first()).toBeVisible();
  await client.getByLabel('Your full name').fill(CLIENT);
  await client.getByRole('checkbox').check();
  await client.getByRole('button', { name: 'Accept proposal' }).click();
  await expect(client.getByText(/Accepted by Quinn Ashby/i).first()).toBeVisible();

  // 4. Convert to a booking. A clashing slot is refused before booking is allowed.
  await page.reload();
  await page.getByRole('button', { name: 'Convert to booking' }).click();
  const convert = page.getByRole('dialog', { name: 'Convert to booking' });
  const today = await apiGet(page.request, '/today');
  const haddad = today.schedule.find((b: { title: string }) => b.title === 'Haddad family portraits');
  expect(haddad, 'the seed books a studio session in the next few days').toBeTruthy();
  const clashStart = melbourneParts(new Date(haddad.startsAt));
  await convert.getByLabel('Who is shooting').selectOption({ label: 'Collingwood studio' });
  await convert.getByLabel('Starts').fill(`${clashStart.date}T${clashStart.time}`);
  await convert.getByLabel('Ends').fill(`${clashStart.date}T23:00`);
  await expect(convert.getByText(/Clashes with/)).toBeVisible();
  await expect(convert.getByRole('button', { name: 'Book and issue invoices' })).toBeDisabled();

  await convert.getByLabel('Who is shooting').selectOption({ label: 'Mara Ellison' });
  await convert.getByLabel('Starts').fill(`${melbourneDate(9)}T11:00`);
  await convert.getByLabel('Ends').fill(`${melbourneDate(9)}T17:00`);
  await expect(convert.getByText(/Clashes with/)).toHaveCount(0);
  await convert.getByRole('button', { name: 'Book and issue invoices' }).click();
  await expect(page).toHaveURL(enquiryUrl);
  await expect(page.getByText('Booked').first()).toBeVisible();

  // 5. The client pays the deposit; the simulator delivers the success event three times.
  await client.reload();
  await client.getByRole('button', { name: 'Pay $720.00' }).click();
  await expect(client.getByText('Payment simulator', { exact: true })).toBeVisible();
  await client.getByRole('button', { name: /Deliver the success event three times/ }).click();
  await expect(client.getByRole('button', { name: 'Return to the portal' })).toBeVisible({ timeout: 20_000 });
  await client.getByRole('button', { name: 'Return to the portal' }).click();
  await expect(client.getByText('Thank you. Your payment is recorded below.')).toBeVisible({
    timeout: 20_000,
  });

  // Exactly one payment was recorded, despite three deliveries.
  await expect
    .poll(
      async () => {
        const list = await apiGet(page.request, `/invoices?q=${encodeURIComponent(CLIENT)}&status=paid`);
        return list.data.length;
      },
      { timeout: 20_000 },
    )
    .toBe(1);
  const paid = (await apiGet(page.request, `/invoices?q=${encodeURIComponent(CLIENT)}&status=paid`)).data[0];
  const deposit = await apiGet(page.request, `/invoices/${paid.id}`);
  expect(deposit.kind).toBe('deposit');
  expect(deposit.payments).toHaveLength(1);
  expect(deposit.amountPaidMinor).toBe(72000);
  await clientContext.close();

  // 6. Move the demo clock three days: the week-before booking reminder fires.
  await page.goto('/settings/system');
  await page.getByRole('button', { name: '3 days' }).click();
  await expect(page.locator('.toast-title').filter({ hasText: 'Clock moved' })).toBeVisible();
  await page.goto('/automations?tab=reminders&rstatus=sent');
  await expect(page.getByRole('row', { name: new RegExp(TITLE) }).first()).toBeVisible({ timeout: 20_000 });

  // 7. Mark the project complete; the reports reconcile.
  await page.goto(enquiryUrl);
  await page.getByRole('button', { name: 'Mark project complete' }).click();
  await page
    .getByRole('dialog', { name: 'Mark project complete' })
    .getByRole('button', { name: 'Mark complete' })
    .click();
  await expect(page.locator('.toast-title').filter({ hasText: /complete/i })).toBeVisible();

  await page.goto('/reports');
  await expect(page.getByText(/invoices reconcile/)).toBeVisible();
});
