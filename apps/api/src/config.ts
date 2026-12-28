/**
 * Environment configuration, validated once at startup. Every option is
 * documented in .env.example. Unsafe combinations fail fast rather than
 * silently degrading (for example a live Stripe key).
 */

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new Error(`Expected an integer, got "${value}"`);
  return parsed;
}

export interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  databaseUrl: string;
  appUrl: string;
  apiInternalUrl: string;
  demoMode: boolean;
  sessionTtlDays: number;
  cookieSecure: boolean;
  trustProxy: boolean;
  logLevel: string;
  emailProvider: 'preview' | 'smtp';
  smtpUrl: string | null;
  emailFrom: string;
  emailAllowedDomains: string[];
  paymentProvider: 'simulator' | 'stripe';
  simulatorWebhookSecret: string;
  stripeSecretKey: string | null;
  stripeWebhookSecret: string | null;
  workerPollMs: number;
  runWorkerInline: boolean;
  portalTokenDays: number;
}

let cached: AppConfig | null = null;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const isProduction = nodeEnv === 'production';
  const demoMode = bool(env.DEMO_MODE, !isProduction);

  const stripeSecretKey = env.STRIPE_SECRET_KEY?.trim() || null;
  if (stripeSecretKey && !stripeSecretKey.startsWith('sk_test_') && !stripeSecretKey.startsWith('rk_test_')) {
    throw new Error(
      'STRIPE_SECRET_KEY must be a Stripe *test* key (sk_test_… or rk_test_…). Live payments are not supported by this build.',
    );
  }
  const paymentProvider = (env.PAYMENT_PROVIDER ?? 'simulator') as AppConfig['paymentProvider'];
  if (!['simulator', 'stripe'].includes(paymentProvider))
    throw new Error('PAYMENT_PROVIDER must be simulator or stripe');
  if (paymentProvider === 'stripe' && (!stripeSecretKey || !env.STRIPE_WEBHOOK_SECRET)) {
    throw new Error('PAYMENT_PROVIDER=stripe requires STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET');
  }

  const emailProvider = (env.EMAIL_PROVIDER ?? 'preview') as AppConfig['emailProvider'];
  if (!['preview', 'smtp'].includes(emailProvider)) throw new Error('EMAIL_PROVIDER must be preview or smtp');
  if (emailProvider === 'smtp' && !env.SMTP_URL) throw new Error('EMAIL_PROVIDER=smtp requires SMTP_URL');

  const simulatorWebhookSecret =
    env.SIMULATOR_WEBHOOK_SECRET ?? (isProduction ? '' : 'whsec_local_simulator_dev_only');
  if (!simulatorWebhookSecret) throw new Error('SIMULATOR_WEBHOOK_SECRET is required in production');

  if (isProduction && demoMode) {
    // Allowed (a hosted pilot demo), but make it loud.
    console.warn(
      '[config] DEMO_MODE is enabled in production: demo clock and simulator controls are exposed.',
    );
  }

  return {
    nodeEnv,
    isProduction,
    port: int(env.PORT, 4000),
    databaseUrl: env.DATABASE_URL ?? 'postgres://clientflow:clientflow@localhost:54320/clientflow',
    appUrl: (env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
    apiInternalUrl: (env.API_INTERNAL_URL ?? `http://localhost:${int(env.PORT, 4000)}`).replace(/\/$/, ''),
    demoMode,
    sessionTtlDays: int(env.SESSION_TTL_DAYS, 14),
    cookieSecure: bool(env.COOKIE_SECURE, isProduction),
    trustProxy: bool(env.TRUST_PROXY, false),
    logLevel: env.LOG_LEVEL ?? (nodeEnv === 'test' ? 'silent' : 'info'),
    emailProvider,
    smtpUrl: env.SMTP_URL ?? null,
    emailFrom: env.EMAIL_FROM ?? 'ClientFlow <no-reply@clientflow.example>',
    emailAllowedDomains: (env.EMAIL_ALLOWED_DOMAINS ?? 'example.com,example.org,example.net,example.test')
      .split(',')
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean),
    paymentProvider,
    simulatorWebhookSecret,
    stripeSecretKey,
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET ?? null,
    workerPollMs: int(env.WORKER_POLL_MS, 1000),
    runWorkerInline: bool(env.RUN_WORKER_INLINE, false),
    portalTokenDays: int(env.PORTAL_TOKEN_DAYS, 30),
  };
}

export function config(): AppConfig {
  if (!cached) cached = loadConfig();
  return cached;
}

/** Test hook: rebuild config after changing process.env. */
export function resetConfigForTests(): void {
  cached = null;
}
