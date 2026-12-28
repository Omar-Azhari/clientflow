import Stripe from 'stripe';
import { config } from '../config';
import { hmacSha256, randomToken, safeEqual } from '../infra/crypto';

export type NormalizedType =
  'payment.succeeded' | 'payment.failed' | 'payment.processing' | 'checkout.expired' | 'ignored';

export interface NormalizedPaymentEvent {
  provider: 'simulator' | 'stripe';
  eventId: string;
  type: NormalizedType;
  rawType: string;
  attemptRef: string | null;
  amountMinor: number | null;
  currency: string | null;
  providerPaymentId: string | null;
  failureReason: string | null;
  createdAt: Date;
  payload: Record<string, unknown>;
}

export interface CheckoutInput {
  attemptId: string;
  invoiceId: string;
  organizationId: string;
  invoiceReference: string;
  description: string;
  amountMinor: number;
  currency: string;
  customerEmail: string | null;
  /** Where the client returns after a hosted checkout; also the simulator page base. */
  portalUrl: string;
}

export interface CheckoutResult {
  providerRef: string;
  checkoutUrl: string;
  expiresAt: Date;
}

export class SignatureError extends Error {}

export interface PaymentProvider {
  readonly name: 'simulator' | 'stripe';
  createCheckout(input: CheckoutInput): Promise<CheckoutResult>;
  /** Verify the signature over the exact raw bytes, then normalise. Throws SignatureError. */
  parseWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): NormalizedPaymentEvent;
}

const TOLERANCE_SECONDS = 300;

/**
 * Local deterministic payment simulator. Nothing is charged and no card data
 * exists. Webhooks are signed like Stripe's (`t=…,v1=HMAC-SHA256(secret, "t.body")`)
 * and delivered through the job queue, so the real ingestion path is exercised:
 * signature check, replay window, deduplication and idempotent processing.
 */
export class SimulatorProvider implements PaymentProvider {
  readonly name = 'simulator' as const;

  async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
    return {
      providerRef: `sim_cs_${randomToken(12)}`,
      checkoutUrl: `${input.portalUrl}/pay/${input.attemptId}`,
      expiresAt: new Date(Date.now() + 60 * 60_000),
    };
  }

  static sign(
    body: string,
    timestamp = Math.floor(Date.now() / 1000),
    secret = config().simulatorWebhookSecret,
  ): string {
    return `t=${timestamp},v1=${hmacSha256(secret, `${timestamp}.${body}`)}`;
  }

  parseWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): NormalizedPaymentEvent {
    const header = headers['x-simulator-signature'];
    if (typeof header !== 'string') throw new SignatureError('Missing x-simulator-signature header');
    const parts = Object.fromEntries(header.split(',').map((p) => p.split('=', 2) as [string, string]));
    const timestamp = Number(parts.t);
    if (!Number.isInteger(timestamp) || !parts.v1) throw new SignatureError('Malformed signature header');
    if (Math.abs(Date.now() / 1000 - timestamp) > TOLERANCE_SECONDS)
      throw new SignatureError('Signature timestamp outside the replay window');
    const expected = hmacSha256(config().simulatorWebhookSecret, `${timestamp}.${rawBody.toString('utf8')}`);
    if (!safeEqual(expected, parts.v1)) throw new SignatureError('Signature does not match');

    const event = JSON.parse(rawBody.toString('utf8')) as {
      id: string;
      type: string;
      created: number;
      data: {
        checkoutRef: string;
        amountMinor: number;
        currency: string;
        paymentId?: string;
        failureReason?: string;
      };
    };
    const known: NormalizedType[] = [
      'payment.succeeded',
      'payment.failed',
      'payment.processing',
      'checkout.expired',
    ];
    return {
      provider: 'simulator',
      eventId: String(event.id),
      type: known.includes(event.type as NormalizedType) ? (event.type as NormalizedType) : 'ignored',
      rawType: event.type,
      attemptRef: event.data?.checkoutRef ?? null,
      amountMinor: Number.isInteger(event.data?.amountMinor) ? event.data.amountMinor : null,
      currency: event.data?.currency ?? null,
      providerPaymentId: event.data?.paymentId ?? null,
      failureReason: event.data?.failureReason ?? null,
      createdAt: new Date(event.created * 1000),
      payload: event as unknown as Record<string, unknown>,
    };
  }
}

/**
 * Stripe test-mode adapter. Uses hosted Checkout, so card details never touch
 * ClientFlow. Only test keys are accepted (enforced in config). Webhook
 * signatures are verified with the official library against the raw body.
 */
export class StripeProvider implements PaymentProvider {
  readonly name = 'stripe' as const;
  private readonly stripe: Stripe;

  constructor(
    secretKey: string,
    private readonly webhookSecret: string,
  ) {
    this.stripe = new Stripe(secretKey, { maxNetworkRetries: 2, timeout: 15_000 });
  }

  async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
    const session = await this.stripe.checkout.sessions.create(
      {
        mode: 'payment',
        client_reference_id: input.attemptId,
        customer_email: input.customerEmail ?? undefined,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: input.currency.toLowerCase(),
              unit_amount: input.amountMinor,
              product_data: { name: `${input.invoiceReference} · ${input.description}`.slice(0, 250) },
            },
          },
        ],
        metadata: {
          attemptId: input.attemptId,
          invoiceId: input.invoiceId,
          organizationId: input.organizationId,
        },
        payment_intent_data: { metadata: { attemptId: input.attemptId, invoiceId: input.invoiceId } },
        success_url: `${input.portalUrl}?payment=${input.attemptId}&result=success`,
        cancel_url: `${input.portalUrl}?payment=${input.attemptId}&result=cancelled`,
        expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
      },
      { idempotencyKey: `checkout:${input.attemptId}` },
    );
    if (!session.url) throw new Error('Stripe did not return a checkout URL');
    return {
      providerRef: session.id,
      checkoutUrl: session.url,
      expiresAt: new Date(session.expires_at * 1000),
    };
  }

  parseWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): NormalizedPaymentEvent {
    const signature = headers['stripe-signature'];
    if (typeof signature !== 'string') throw new SignatureError('Missing stripe-signature header');
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret, TOLERANCE_SECONDS);
    } catch (err) {
      throw new SignatureError(err instanceof Error ? err.message : 'Invalid signature');
    }
    return normalizeStripeEvent(event);
  }

  /** Exposed for tests: produce a valid signature header for a payload. */
  testHeader(payload: string): string {
    return this.stripe.webhooks.generateTestHeaderString({ payload, secret: this.webhookSecret });
  }
}

export function normalizeStripeEvent(event: Stripe.Event): NormalizedPaymentEvent {
  const base = {
    provider: 'stripe' as const,
    eventId: event.id,
    rawType: event.type,
    createdAt: new Date(event.created * 1000),
    payload: { id: event.id, type: event.type, created: event.created, livemode: event.livemode } as Record<
      string,
      unknown
    >,
  };
  const session = event.data.object as Stripe.Checkout.Session;
  const fromSession = {
    attemptRef: session.id ?? null,
    amountMinor: typeof session.amount_total === 'number' ? session.amount_total : null,
    currency: session.currency ? session.currency.toUpperCase() : null,
    providerPaymentId:
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : (session.payment_intent?.id ?? null),
  };
  if (event.livemode) {
    return {
      ...base,
      ...fromSession,
      type: 'ignored',
      failureReason: 'Live-mode events are not accepted by this build',
    };
  }
  switch (event.type) {
    case 'checkout.session.completed':
      return {
        ...base,
        ...fromSession,
        type: session.payment_status === 'paid' ? 'payment.succeeded' : 'payment.processing',
        failureReason: null,
      };
    case 'checkout.session.async_payment_succeeded':
      return { ...base, ...fromSession, type: 'payment.succeeded', failureReason: null };
    case 'checkout.session.async_payment_failed':
      return { ...base, ...fromSession, type: 'payment.failed', failureReason: 'Payment failed at the bank' };
    case 'checkout.session.expired':
      return { ...base, ...fromSession, type: 'checkout.expired', failureReason: 'Checkout expired' };
    default:
      return {
        ...base,
        attemptRef: null,
        amountMinor: null,
        currency: null,
        providerPaymentId: null,
        type: 'ignored',
        failureReason: null,
      };
  }
}

let simulator: SimulatorProvider | null = null;
let stripe: StripeProvider | null = null;

export function providerFor(name: 'simulator' | 'stripe'): PaymentProvider {
  if (name === 'stripe') {
    if (!config().stripeSecretKey || !config().stripeWebhookSecret)
      throw new Error('Stripe is not configured');
    stripe ??= new StripeProvider(config().stripeSecretKey!, config().stripeWebhookSecret!);
    return stripe;
  }
  simulator ??= new SimulatorProvider();
  return simulator;
}

export function activeProvider(): PaymentProvider {
  return providerFor(config().paymentProvider);
}
