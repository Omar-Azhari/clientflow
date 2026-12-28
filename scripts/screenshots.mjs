// Captures screenshots of the running app at the four review viewports.
//
//   node scripts/screenshots.mjs [baseUrl] [--only=name,name] [--sizes=1440x900,390x844]
//
// Signs in as the seeded Northline owner (demo data only) and writes PNGs to
// docs/screenshots/<width>x<height>/<name>.png. Uses Microsoft Edge when no
// Playwright browser is installed (set PW_CHANNEL to override).
import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const args = process.argv.slice(2);
const base = args.find((a) => !a.startsWith('--')) ?? 'http://localhost:3217';
const only = args
  .find((a) => a.startsWith('--only='))
  ?.slice(7)
  .split(',');
const sizeArg = args.find((a) => a.startsWith('--sizes='))?.slice(8);
const sizes = (sizeArg ? sizeArg.split(',') : ['1440x900', '1280x800', '1024x768', '390x844']).map((s) => {
  const [width, height] = s.split('x').map(Number);
  return { width, height };
});

/** name, path, optional setup step run before the capture */
const PAGES = [
  ['today', '/today'],
  ['enquiries-table', '/enquiries'],
  ['enquiries-board', '/enquiries?view=board'],
  ['calendar-week', '/calendar'],
  ['calendar-month', '/calendar?view=month'],
  ['clients', '/clients'],
  ['quotes', '/quotes'],
  ['invoices', '/invoices'],
  ['automations', '/automations'],
  ['outbox', '/automations?tab=outbox'],
  ['reports', '/reports'],
  ['settings-studio', '/settings'],
  ['settings-services', '/settings/services'],
  ['settings-resources', '/settings/resources'],
  ['settings-templates', '/settings/templates'],
  ['settings-system', '/settings/system'],
  ['settings-audit', '/settings/audit'],
];

/**
 * Pages whose URL depends on the data: the quote builder for the first draft
 * (or sent) quote, and the client portal for a project with a sent quote.
 */
async function dynamicPages(page) {
  const get = async (p) => (await page.request.get(`${base}/api${p}`)).json();
  const quotes = (await get('/quotes?pageSize=100')).data;
  const pages = [];
  const draft = quotes.find((q) => q.status === 'draft') ?? quotes.find((q) => q.status === 'sent');
  if (draft) pages.push(['quote-builder', `/quotes/${draft.id}`]);
  const sent = quotes.find((q) => q.status === 'sent');
  if (sent) {
    const me = await get('/auth/me');
    const res = await page.request.post(`${base}/api/enquiries/${sent.enquiryId}/portal-links`, {
      headers: { 'x-csrf-token': me.csrfToken, 'x-requested-with': 'clientflow' },
    });
    if (res.ok()) pages.push(['portal', new URL((await res.json()).url).pathname]);
  }
  return pages;
}

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge' });
try {
  for (const size of sizes) {
    const context = await browser.newContext({
      viewport: size,
      deviceScaleFactor: 1,
      isMobile: size.width < 768,
      hasTouch: size.width < 768,
    });
    const page = await context.newPage();
    await page.goto(`${base}/login`);
    await page.getByLabel('Email', { exact: true }).fill('owner@northline.example');
    await page.getByLabel('Password', { exact: true }).fill('clientflow-demo');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(/\/today/, { timeout: 60_000 });
    const dir = path.join('docs', 'screenshots', `${size.width}x${size.height}`);
    await mkdir(dir, { recursive: true });
    for (const [name, url] of [...PAGES, ...(await dynamicPages(page))]) {
      if (only && !only.includes(name)) continue;
      await page.goto(`${base}${url}`);
      await page.waitForLoadState('networkidle');
      // Let skeletons resolve and fonts settle.
      await page
        .waitForFunction(() => !document.querySelector('.skeleton'), null, { timeout: 10_000 })
        .catch(() => {});
      await page.waitForTimeout(300);
      const file = path.join(dir, `${name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      console.log(file);
    }
    await context.close();
  }
} finally {
  await browser.close();
}
