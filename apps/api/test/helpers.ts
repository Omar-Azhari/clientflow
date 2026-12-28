import 'reflect-metadata';
import type { MeResponse, Role } from '@clientflow/shared';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { DB, type Db } from '../src/db/db.module';
import { ClockService } from '../src/infra/clock.service';
import { JobRunner } from '../src/jobs/jobs.service';
import { SimulatorProvider } from '../src/payments/providers';
import { TEST_PORT } from './env';

export interface TestApp {
  app: NestExpressApplication;
  base: string;
  db: Db;
  /** Run every job that is due now (by the studio clock), repeatedly, until none are left. */
  runJobs(): Promise<number>;
  close(): Promise<void>;
}

/** Boots the real AppModule (guards, pipes, filters, throttling config) on a local port. */
export async function startApp(): Promise<TestApp> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true, logger: false });
  configureApp(app, { logger: false });
  await app.listen(TEST_PORT, '127.0.0.1');
  const runner = app.get(JobRunner);
  const db = app.get<Db>(DB);
  return {
    app,
    base: `http://127.0.0.1:${TEST_PORT}`,
    db,
    async runJobs() {
      let total = 0;
      for (let i = 0; i < 20; i += 1) {
        const { processed } = await runner.runDue(50);
        total += processed;
        if (processed === 0) break;
      }
      return total;
    },
    async close() {
      await app.close();
    },
  };
}

export interface ApiResult<T = any> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
}

/** A browser-like client: keeps the session cookie and sends the CSRF token on unsafe requests. */
export class Client {
  cookie = '';
  csrf = '';
  me: MeResponse | null = null;

  constructor(private readonly base: string) {}

  async request<T = any>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<ApiResult<T>> {
    const h: Record<string, string> = { 'x-requested-with': 'clientflow', ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (this.cookie) h.cookie = this.cookie;
    if (this.csrf && method !== 'GET' && method !== 'HEAD' && !('x-csrf-token' in headers))
      h['x-csrf-token'] = this.csrf;
    for (const [k, v] of Object.entries(h)) if (v === '') delete h[k];
    const res = await fetch(`${this.base}/api${path}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    for (const c of res.headers.getSetCookie()) {
      const m = /^cf_session=([^;]*)/.exec(c);
      if (m) this.cookie = m[1] ? `cf_session=${m[1]}` : '';
    }
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // CSV, iCalendar and other non-JSON bodies stay as text.
    }
    return { status: res.status, body: parsed as T, text, headers: res.headers };
  }

  get<T = any>(path: string, headers?: Record<string, string>) {
    return this.request<T>('GET', path, undefined, headers);
  }
  post<T = any>(path: string, body: unknown = {}, headers?: Record<string, string>) {
    return this.request<T>('POST', path, body, headers);
  }
  put<T = any>(path: string, body: unknown = {}, headers?: Record<string, string>) {
    return this.request<T>('PUT', path, body, headers);
  }
  patch<T = any>(path: string, body: unknown = {}, headers?: Record<string, string>) {
    return this.request<T>('PATCH', path, body, headers);
  }
  del<T = any>(path: string, headers?: Record<string, string>) {
    return this.request<T>('DELETE', path, undefined, headers);
  }

  /** Load the session's user and CSRF token, as the web app does after sign-in. */
  async refresh(): Promise<MeResponse> {
    const res = await this.get<MeResponse>('/auth/me');
    if (res.status !== 200) throw new Error(`GET /auth/me answered ${res.status}: ${res.text}`);
    this.me = res.body;
    this.csrf = res.body.csrfToken;
    return res.body;
  }
}

let seq = 0;
export function uniqueEmail(prefix: string): string {
  seq += 1;
  return `${prefix}.${Date.now().toString(36)}${seq}@test.example`;
}

export const PASSWORD = 'correct horse battery staple';

export interface StudioOptions {
  name?: string;
  timezone?: string;
  currency?: string;
  taxRateBps?: number;
  taxMode?: 'inclusive' | 'exclusive';
}

/** Sign up a fresh studio and return its signed-in owner. */
export async function signupStudio(t: TestApp, opts: StudioOptions = {}): Promise<Client> {
  const owner = new Client(t.base);
  const res = await owner.post('/auth/signup', {
    name: 'Test Owner',
    email: uniqueEmail('owner'),
    password: PASSWORD,
    organizationName: opts.name ?? `Studio ${Math.random().toString(36).slice(2, 8)}`,
    timezone: opts.timezone ?? 'Australia/Melbourne',
    currency: opts.currency ?? 'AUD',
    taxLabel: 'GST',
    taxRateBps: opts.taxRateBps ?? 1000,
    taxMode: opts.taxMode ?? 'inclusive',
  });
  if (res.status !== 201) throw new Error(`Signup failed: ${res.status} ${res.text}`);
  await owner.refresh();
  return owner;
}

/** Invite a member with the given role and accept the invite in a new client. */
export async function addMember(t: TestApp, owner: Client, role: Role): Promise<Client> {
  const email = uniqueEmail(role);
  const invite = await owner.post<{ link: string }>('/settings/team/invites', { email, role });
  if (invite.status !== 201) throw new Error(`Invite failed: ${invite.status} ${invite.text}`);
  const token = invite.body.link.split('/').pop()!;
  const member = new Client(t.base);
  const accepted = await member.post(`/auth/invites/${token}/accept`, {
    name: `Test ${role}`,
    password: PASSWORD,
  });
  if (accepted.status !== 201) throw new Error(`Accept invite failed: ${accepted.status} ${accepted.text}`);
  await member.refresh();
  return member;
}

/** The token at the end of a portal URL. */
export function portalToken(url: string): string {
  return new URL(url).pathname.split('/').filter(Boolean).pop()!;
}

/** Deliver a simulator webhook signed with the test secret, as the simulator job would. */
export async function deliverWebhook(
  t: TestApp,
  event: Record<string, unknown>,
  opts: { timestamp?: number; signature?: string } = {},
) {
  const body = JSON.stringify(event);
  const res = await fetch(`${t.base}/api/webhooks/simulator`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-simulator-signature': opts.signature ?? SimulatorProvider.sign(body, opts.timestamp),
    },
    body,
  });
  const json: any = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

/** Reset the installation-wide demo clock so one file's time travel never leaks into the next. */
export async function resetClock(t: TestApp): Promise<void> {
  await t.app.get(ClockService).setOffset(0);
}

/** Next weekday (Mon–Fri) at the given local hour in Melbourne, `daysAhead` or more days from now, as ISO. */
export function melbourneSlot(
  daysAhead: number,
  hour: number,
  durationHours = 2,
): { startsAt: string; endsAt: string } {
  const start = new Date();
  start.setUTCDate(start.getUTCDate() + daysAhead);
  // Melbourne is UTC+10 or +11; using UTC hour - 10 keeps the slot inside 07:00–23:00 either way.
  start.setUTCHours(hour - 10, 0, 0, 0);
  const end = new Date(start.getTime() + durationHours * 3_600_000);
  return { startsAt: start.toISOString(), endsAt: end.toISOString() };
}

/** Assert a status and return the body; on mismatch, fail with the response text for a useful message. */
export function ok<T = any>(res: ApiResult<T>, status = 200): T {
  if (res.status !== status)
    throw new Error(`Expected HTTP ${status}, got ${res.status}: ${res.text.slice(0, 600)}`);
  return res.body;
}

/** The API's error code, for asserting why a request was refused. */
export function errorCode(res: ApiResult): string | undefined {
  return (res.body as { error?: { code?: string } } | null)?.error?.code;
}

/** A calendar date `days` from today, as YYYY-MM-DD. */
export function dateIn(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}
