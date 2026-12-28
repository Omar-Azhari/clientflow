import { expect, type APIRequestContext, type Page } from '@playwright/test';

export const DEMO = {
  owner: { email: 'owner@northline.example', name: 'Mara Ellison' },
  staff: { email: 'staff@northline.example', name: 'Theo Park' },
  viewer: { email: 'viewer@northline.example', name: 'Ivy Chen' },
};
export const DEMO_PASSWORD = 'clientflow-demo';

export async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/today/);
}

/** Calls the API with the page's session (for set-up and assertions only; the flows themselves go through the UI). */
export async function apiGet<T = any>(request: APIRequestContext, path: string): Promise<T> {
  const res = await request.get(`/api${path}`);
  expect(res.ok(), `GET ${path} answered ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

/** YYYY-MM-DD and HH:mm in Melbourne for an instant. */
export function melbourneParts(date: Date): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Melbourne',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

/** The Melbourne calendar date `days` from now. */
export function melbourneDate(days: number): string {
  return melbourneParts(new Date(Date.now() + days * 86_400_000)).date;
}
