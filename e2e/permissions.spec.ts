/**
 * Permission denial: a read-only member can see the studio but every
 * change is refused, in the interface and at the API.
 */
import { expect, test } from '@playwright/test';
import { apiGet, DEMO, signIn } from './helpers';

test('a read-only member cannot change anything', async ({ page }) => {
  await signIn(page, DEMO.viewer.email);

  await page.goto('/enquiries');
  await expect(page.getByRole('heading', { name: 'Enquiries' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New enquiry' })).toHaveCount(0);

  // Studio settings are visible but locked.
  await page.goto('/settings');
  await expect(page.getByText('Only owners can change these')).toBeVisible();
  await expect(page.getByLabel('Studio name')).toBeDisabled();

  // The API refuses the write even when the interface is bypassed.
  const me = await apiGet(page.request, '/auth/me');
  expect(me.role).toBe('readonly');
  const res = await page.request.post('/api/enquiries', {
    headers: { 'x-csrf-token': me.csrfToken, 'x-requested-with': 'clientflow' },
    data: {
      client: { name: 'Should not exist' },
      title: 'Should not exist',
      eventType: 'portrait',
      source: 'email',
    },
  });
  expect(res.status()).toBe(403);
  const list = await apiGet(page.request, '/enquiries?q=Should%20not%20exist');
  expect(list.data).toHaveLength(0);
});

test('staff cannot open owner-only settings actions', async ({ page }) => {
  await signIn(page, DEMO.staff.email);
  await page.goto('/settings/team');
  await expect(page.getByRole('button', { name: /Invite/ })).toHaveCount(0);
  const me = await apiGet(page.request, '/auth/me');
  const res = await page.request.post('/api/settings/team/invites', {
    headers: { 'x-csrf-token': me.csrfToken, 'x-requested-with': 'clientflow' },
    data: { email: 'someone@example.com', role: 'owner' },
  });
  expect(res.status()).toBe(403);
});
