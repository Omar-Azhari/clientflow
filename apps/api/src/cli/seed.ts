/**
 * Demo seed. Every person, business, email address and phone number here is
 * fictional: emails use reserved example domains (RFC 2606) and phone numbers
 * use ranges reserved for fiction. Payments marked as simulated never touched
 * a real payment network.
 *
 * Historical records are inserted directly with explicit timestamps (so the
 * reports have six months of history); future reminders and quote expiries
 * are scheduled through the real services so they behave like live data.
 */
import 'reflect-metadata';
process.env.RUN_WORKER_INLINE = 'false';
process.env.LOG_LEVEL ??= 'warn';

import { NestFactory } from '@nestjs/core';
import { calculateDocument, splitInstalments, type EnquiryStage } from '@clientflow/shared';
import { eq, sql } from 'drizzle-orm';
import { DateTime } from 'luxon';
import { AppModule } from '../app.module';
import { DB, type Db, type Tx } from '../db/db.module';
import {
  auditEvents,
  availabilityBlocks,
  availabilityRules,
  bookings,
  clients,
  contacts,
  enquiries,
  enquiryNotes,
  enquiryStageHistory,
  invoiceItems,
  invoices,
  memberships,
  organizations,
  paymentAttempts,
  payments,
  quoteAcceptances,
  quoteItems,
  quotes,
  quoteVersions,
  resources,
  services,
  users,
  webhookEvents,
} from '../db/schema';
import { hashPassword } from '../identity/password';
import { randomToken } from '../infra/crypto';
import { allocateNumber } from '../infra/numbering';
import { JobsService } from '../jobs/jobs.service';
import { RemindersService } from '../notifications/reminders.service';
import { confirmationText, contentHashFor } from '../quoting/quotes.service';
import { provisionOrganization } from '../tenants/provision';

export const DEMO_PASSWORD = 'clientflow-demo';
export const DEMO_USERS = {
  owner: 'owner@northline.example',
  staff: 'staff@northline.example',
  viewer: 'viewer@northline.example',
  otherOwner: 'owner@harbourpine.example',
} as const;

type OrgRow = typeof organizations.$inferSelect;
interface Line {
  service?: string;
  description?: string;
  qty?: number;
  price?: number;
  unit?: string;
}

const NOW = new Date();

class Seeder {
  private serviceIds = new Map<string, typeof services.$inferSelect>();
  constructor(
    private readonly tx: Tx,
    private readonly org: OrgRow,
    private readonly owner: { id: string; name: string },
    private readonly reminders: RemindersService,
    private readonly jobs: JobsService,
  ) {}

  /** Local wall-clock time in the studio's timezone, `days` from today. */
  at(days: number, hour = 10, minute = 0): Date {
    return DateTime.fromJSDate(NOW)
      .setZone(this.org.timezone)
      .plus({ days })
      .set({ hour, minute, second: 0, millisecond: 0 })
      .toJSDate();
  }
  /**
   * A moment that has already happened: like `at`, but never later than the seed's
   * "now". Today's events keep their relative order and are squeezed into the part
   * of today that has already elapsed, so the history never shows future timestamps.
   */
  past(days: number, hour = 10, minute = 0): Date {
    const target = this.at(days, hour, minute);
    if (target.getTime() <= NOW.getTime()) return target;
    const dayStart = DateTime.fromJSDate(target).setZone(this.org.timezone).startOf('day').toMillis();
    const fraction = (hour * 60 + minute) / (24 * 60);
    return new Date(dayStart + Math.max(0, NOW.getTime() - 60_000 - dayStart) * fraction);
  }
  date(days: number): string {
    return DateTime.fromJSDate(NOW).setZone(this.org.timezone).plus({ days }).toISODate()!;
  }

  async audit(
    at: Date,
    action: string,
    entityType: string,
    entityId: string | null,
    enquiryId: string | null,
    summary: string,
    actor: 'user' | 'client' | 'system' | 'webhook' = 'user',
    data: Record<string, unknown> = {},
  ) {
    await this.tx.insert(auditEvents).values({
      organizationId: this.org.id,
      actorType: actor,
      actorUserId: actor === 'user' ? this.owner.id : null,
      actorLabel:
        actor === 'user'
          ? this.owner.name
          : actor === 'client'
            ? 'Client (portal)'
            : actor === 'webhook'
              ? 'Payment provider'
              : 'ClientFlow',
      action,
      entityType,
      entityId,
      enquiryId,
      summary,
      data,
      createdAt: at,
    });
  }

  async addServices(
    list: {
      key: string;
      name: string;
      description: string;
      kind?: 'service' | 'package';
      unit: string;
      price: number;
      qty?: number;
      taxable?: boolean;
      inclusions?: string[];
      minutes?: number;
    }[],
  ) {
    for (const [i, s] of list.entries()) {
      const [row] = await this.tx
        .insert(services)
        .values({
          organizationId: this.org.id,
          name: s.name,
          description: s.description,
          kind: s.kind ?? 'service',
          unitLabel: s.unit,
          unitPriceMinor: s.price,
          defaultQuantityX100: (s.qty ?? 1) * 100,
          taxable: s.taxable ?? true,
          inclusions: s.inclusions ?? [],
          durationMinutes: s.minutes ?? null,
          sortOrder: i,
        })
        .returning();
      this.serviceIds.set(s.key, row!);
    }
  }

  async resource(
    name: string,
    kind: 'photographer' | 'studio' | 'equipment',
    hours: [number, number, number, number][],
    userId?: string,
  ) {
    const [row] = await this.tx
      .insert(resources)
      .values({ organizationId: this.org.id, name, kind, userId: userId ?? null })
      .returning();
    if (hours.length) {
      await this.tx.insert(availabilityRules).values(
        hours.map(([weekday, sh, eh, em]) => ({
          organizationId: this.org.id,
          resourceId: row!.id,
          weekday,
          startMinute: sh * 60,
          endMinute: eh * 60 + em,
        })),
      );
    }
    return row!.id;
  }

  async client(
    name: string,
    email: string | null,
    phone: string | null,
    company?: string,
    createdDays = -30,
  ) {
    const [row] = await this.tx
      .insert(clients)
      .values({
        organizationId: this.org.id,
        name,
        email,
        phone,
        company: company ?? null,
        createdAt: this.past(createdDays, 9),
        updatedAt: this.past(createdDays, 9),
      })
      .returning();
    await this.tx.insert(contacts).values({
      organizationId: this.org.id,
      clientId: row!.id,
      name,
      email,
      phone,
      role: 'primary',
      isPrimary: true,
      createdAt: this.past(createdDays, 9),
    });
    return row!;
  }

  /** Create an enquiry and walk it through `path` (stage, days from now). */
  async enquiry(
    client: typeof clients.$inferSelect,
    e: {
      title: string;
      eventType: string;
      eventDays?: number | null;
      venue?: string;
      guests?: number;
      source: string;
      message?: string;
      estimate?: number;
      path: [EnquiryStage, number][];
      followUpDays?: number;
      nextStep?: string;
      lostReason?: string;
      notes?: [number, string][];
    },
  ) {
    const [first] = e.path;
    const last = e.path[e.path.length - 1]!;
    const createdAt = this.past(first![1], 9, 20);
    const [row] = await this.tx
      .insert(enquiries)
      .values({
        organizationId: this.org.id,
        clientId: client.id,
        title: e.title,
        eventType: e.eventType,
        eventDate: e.eventDays === undefined || e.eventDays === null ? null : this.date(e.eventDays),
        venue: e.venue ?? null,
        guestCount: e.guests ?? null,
        source: e.source,
        stage: last[0],
        estimatedValueMinor: e.estimate ?? null,
        message: e.message ?? null,
        ownerUserId: this.owner.id,
        nextStep: e.nextStep ?? null,
        nextFollowUpAt: e.followUpDays === undefined ? null : this.at(e.followUpDays, 10),
        lastActivityAt: this.past(last[1], 11),
        lostReason: e.lostReason ?? null,
        completedAt: last[0] === 'completed' ? this.past(last[1], 17) : null,
        createdAt,
        updatedAt: this.past(last[1], 11),
      })
      .returning();
    const id = row!.id;
    await this.audit(
      createdAt,
      'enquiry.created',
      'enquiry',
      id,
      id,
      `Enquiry received via ${e.source.replace('_', ' ')}: ${e.title}`,
    );
    let prev: EnquiryStage | null = null;
    for (const [stage, days] of e.path) {
      const system = stage === 'booked' || stage === 'completed' || (stage === 'quoted' && prev !== null);
      await this.tx.insert(enquiryStageHistory).values({
        organizationId: this.org.id,
        enquiryId: id,
        fromStage: prev,
        toStage: stage,
        actorType: system && stage !== 'completed' ? 'system' : 'user',
        changedBy: system && stage !== 'completed' ? null : this.owner.id,
        reason: stage === 'lost' ? (e.lostReason ?? null) : null,
        changedAt: this.past(days, prev === null ? 9 : 11, prev === null ? 20 : 0),
      });
      if (prev !== null) {
        await this.audit(
          this.past(days, 11),
          'enquiry.stage_changed',
          'enquiry',
          id,
          id,
          `Moved from ${prev} to ${stage}${stage === 'lost' && e.lostReason ? `: ${e.lostReason}` : ''}`,
          system && stage !== 'completed' ? 'system' : 'user',
        );
      }
      prev = stage;
    }
    for (const [days, body] of e.notes ?? []) {
      await this.tx.insert(enquiryNotes).values({
        organizationId: this.org.id,
        enquiryId: id,
        authorUserId: this.owner.id,
        body,
        createdAt: this.past(days, 14),
      });
    }
    return row!;
  }

  /**
   * Quote with one sent version. status: sent | accepted | expired | declined.
   * Totals are computed by the same calculation engine the API uses.
   */
  async quote(
    enquiry: typeof enquiries.$inferSelect,
    q: {
      lines: Line[];
      depositBps?: number;
      discountBps?: number;
      sentDays: number;
      validDays?: number;
      status: 'sent' | 'accepted' | 'expired' | 'declined';
      acceptedDays?: number;
      signer?: string;
      notes?: string;
    },
  ) {
    const items = q.lines.map((l) => {
      const s = l.service ? this.serviceIds.get(l.service) : undefined;
      if (l.service && !s) throw new Error(`Unknown service ${l.service}`);
      return {
        serviceId: s?.id ?? null,
        description: l.description ?? s!.name,
        details: s?.inclusions.length ? s.inclusions.join('\n') : (s?.description ?? null),
        quantityX100: Math.round((l.qty ?? 1) * 100),
        unitLabel: l.unit ?? s?.unitLabel ?? 'item',
        unitPriceMinor: l.price ?? s!.unitPriceMinor,
        taxable: s?.taxable ?? true,
      };
    });
    const depositBps = q.depositBps ?? this.org.defaultDepositBps;
    const calc = calculateDocument({
      lines: items,
      discount: q.discountBps ? { type: 'percent', bps: q.discountBps } : { type: 'none' },
      deposit: depositBps ? { type: 'percent', bps: depositBps } : { type: 'none' },
      tax: { label: this.org.taxLabel, rateBps: this.org.taxRateBps, mode: this.org.taxMode },
      rounding: this.org.roundingMode,
    });
    const { number, reference } = await allocateNumber(this.tx, this.org.id, 'quote');
    const sentAt = this.past(q.sentDays, 15, 30);
    const expiresAt = DateTime.fromJSDate(sentAt)
      .setZone(this.org.timezone)
      .plus({ days: q.validDays ?? this.org.quoteValidityDays })
      .endOf('day')
      .toJSDate();
    const acceptedAt = q.status === 'accepted' ? this.past(q.acceptedDays ?? q.sentDays + 2, 20, 15) : null;
    const [quote] = await this.tx
      .insert(quotes)
      .values({
        organizationId: this.org.id,
        enquiryId: enquiry.id,
        clientId: enquiry.clientId,
        number,
        reference,
        title: enquiry.title,
        status: q.status,
        currentVersion: 1,
        sentVersion: 1,
        expiresAt,
        sentAt,
        acceptedAt,
        declinedAt: q.status === 'declined' ? this.past(q.sentDays + 3) : null,
        createdBy: this.owner.id,
        createdAt: this.past(q.sentDays, 14),
        updatedAt: acceptedAt ?? sentAt,
      })
      .returning();
    const [version] = await this.tx
      .insert(quoteVersions)
      .values({
        organizationId: this.org.id,
        quoteId: quote!.id,
        version: 1,
        currency: this.org.currency,
        discountType: q.discountBps ? 'percent' : 'none',
        discountValue: q.discountBps ?? 0,
        depositType: depositBps ? 'percent' : 'none',
        depositValue: depositBps,
        depositDueDays: this.org.depositDueDays,
        expiresAt,
        notesToClient: q.notes ?? null,
        terms: this.org.defaultTerms,
        subtotalMinor: calc.subtotalMinor,
        discountMinor: calc.discountMinor,
        netMinor: calc.netMinor,
        taxableBaseMinor: calc.taxableBaseMinor,
        taxMinor: calc.taxMinor,
        totalMinor: calc.totalMinor,
        depositMinor: calc.depositMinor,
        balanceMinor: calc.balanceMinor,
        rules: calc.rules as unknown as Record<string, unknown>,
        sentAt,
        createdBy: this.owner.id,
        createdAt: this.past(q.sentDays, 14),
      })
      .returning();
    const itemRows = await this.tx
      .insert(quoteItems)
      .values(
        items.map((it, i) => ({
          organizationId: this.org.id,
          quoteVersionId: version!.id,
          ...it,
          lineTotalMinor: calc.lines[i]!.lineTotalMinor,
          discountMinor: calc.lines[i]!.discountMinor,
          netMinor: calc.lines[i]!.netMinor,
          sortOrder: i,
        })),
      )
      .returning();
    const hash = contentHashFor(quote!, version!, itemRows);
    await this.tx.update(quoteVersions).set({ contentHash: hash }).where(eq(quoteVersions.id, version!.id));
    const money = (n: number) =>
      new Intl.NumberFormat('en-AU', {
        style: 'currency',
        currency: this.org.currency,
        currencyDisplay: 'narrowSymbol',
      }).format(n / 100);
    await this.audit(
      this.past(q.sentDays, 14),
      'quote.created',
      'quote',
      quote!.id,
      enquiry.id,
      `Started quote ${reference}`,
    );
    await this.audit(
      sentAt,
      'quote.sent',
      'quote',
      quote!.id,
      enquiry.id,
      `Sent ${reference} v1 (${money(calc.totalMinor)}) to ${(await this.clientEmail(enquiry.clientId)) ?? 'the client'}`,
    );
    if (acceptedAt) {
      const signer = q.signer ?? 'Client';
      await this.tx.insert(quoteAcceptances).values({
        organizationId: this.org.id,
        quoteId: quote!.id,
        quoteVersionId: version!.id,
        version: 1,
        signerName: signer,
        confirmationText: confirmationText(reference, 1, this.org.portalDisplayName || this.org.name),
        contentHash: hash,
        acceptedAt,
        userAgent: 'Seed data',
      });
      await this.audit(
        acceptedAt,
        'quote.accepted',
        'quote',
        quote!.id,
        enquiry.id,
        `${signer} accepted ${reference} v1 (${money(calc.totalMinor)})`,
        'client',
      );
    }
    if (q.status === 'expired')
      await this.audit(
        expiresAt,
        'quote.expired',
        'quote',
        quote!.id,
        enquiry.id,
        `${reference} expired without a response`,
        'system',
      );
    if (q.status === 'sent') {
      await this.jobs.enqueue(this.tx, {
        type: 'quote.expire',
        payload: { quoteId: quote!.id, version: 1 },
        organizationId: this.org.id,
        runAt: expiresAt,
        dedupeKey: `quote-expire:${quote!.id}:1`,
      });
      await this.reminders.onTrigger(this.tx, {
        organizationId: this.org.id,
        trigger: 'quote_sent',
        targetId: quote!.id,
        anchor: sentAt,
      });
    }
    return { quote: quote!, version: version!, calc, acceptedAt };
  }

  private async clientEmail(id: string) {
    const [c] = await this.tx.select({ email: clients.email }).from(clients).where(eq(clients.id, id));
    return c?.email ?? null;
  }

  async booking(
    enquiry: typeof enquiries.$inferSelect,
    resourceId: string,
    startDays: number,
    startHour: number,
    hours: number,
    quoteId: string | null,
    status: 'confirmed' | 'completed' | 'tentative' = 'confirmed',
    createdDays = startDays - 30,
  ) {
    const startsAt = this.at(startDays, startHour);
    const endsAt = new Date(startsAt.getTime() + hours * 3_600_000);
    const [row] = await this.tx
      .insert(bookings)
      .values({
        organizationId: this.org.id,
        enquiryId: enquiry.id,
        clientId: enquiry.clientId,
        resourceId,
        quoteId,
        title: enquiry.title,
        startsAt,
        endsAt,
        timezone: this.org.timezone,
        venue: enquiry.venue,
        status,
        completedAt: status === 'completed' ? new Date(endsAt.getTime() + 86_400_000) : null,
        createdBy: this.owner.id,
        createdAt: this.past(createdDays, 12),
      })
      .returning();
    await this.audit(
      this.past(createdDays, 12),
      'booking.created',
      'booking',
      row!.id,
      enquiry.id,
      `Booked ${DateTime.fromJSDate(startsAt).setZone(this.org.timezone).toFormat('ccc d LLL yyyy, h:mm a')}`,
    );
    if (status === 'confirmed' && startsAt > NOW) {
      await this.reminders.onTrigger(this.tx, {
        organizationId: this.org.id,
        trigger: 'booking_start',
        targetId: row!.id,
        anchor: startsAt,
      });
    }
    return row!;
  }

  /** Deposit and balance invoices the same way conversion creates them. */
  async invoicesFor(
    quoteResult: Awaited<ReturnType<Seeder['quote']>>,
    booking: typeof bookings.$inferSelect,
  ) {
    const { quote, calc, acceptedAt } = quoteResult;
    const issuedAt = new Date(acceptedAt!.getTime() + 3 * 3_600_000);
    const depositDue = new Date(issuedAt.getTime() + this.org.depositDueDays * 86_400_000);
    let balanceDue = DateTime.fromJSDate(booking.startsAt)
      .setZone(this.org.timezone)
      .minus({ days: this.org.balanceDueDaysBeforeEvent })
      .endOf('day')
      .toJSDate();
    if (balanceDue < depositDue) balanceDue = depositDue;
    const parts =
      calc.depositMinor > 0 && calc.depositMinor < calc.totalMinor
        ? [
            {
              kind: 'deposit' as const,
              amount: calc.depositMinor,
              title: `Deposit for ${quote.title}`,
              due: depositDue,
              desc: `Deposit to secure the date (${quote.reference})`,
            },
            {
              kind: 'balance' as const,
              amount: calc.totalMinor - calc.depositMinor,
              title: `Balance for ${quote.title}`,
              due: balanceDue,
              desc: `Balance for ${quote.title} (${quote.reference})`,
            },
          ]
        : [
            {
              kind: 'standard' as const,
              amount: calc.totalMinor,
              title: quote.title,
              due: depositDue,
              desc: `${quote.title} (${quote.reference})`,
            },
          ];
    const split = splitInstalments(
      calc.totalMinor,
      calc.taxMinor,
      parts.map((p) => p.amount),
    );
    const inclusive = this.org.taxMode === 'inclusive';
    const out: (typeof invoices.$inferSelect)[] = [];
    for (const [i, p] of parts.entries()) {
      const tax = split[i]!.taxMinor;
      const { number, reference } = await allocateNumber(this.tx, this.org.id, 'invoice');
      const [row] = await this.tx
        .insert(invoices)
        .values({
          organizationId: this.org.id,
          number,
          reference,
          clientId: quote.clientId,
          enquiryId: quote.enquiryId,
          quoteId: quote.id,
          bookingId: booking.id,
          kind: p.kind,
          status: 'issued',
          title: p.title,
          currency: this.org.currency,
          subtotalMinor: inclusive ? p.amount : p.amount - tax,
          taxMinor: tax,
          totalMinor: p.amount,
          rules: {
            ...(calc.rules as unknown as Record<string, unknown>),
            source: 'accepted_quote',
            quoteReference: quote.reference,
            quoteVersion: 1,
            split: 'proportional_largest_remainder',
          },
          notes: `Per accepted proposal ${quote.reference} (version 1).`,
          issuedAt,
          dueAt: p.due,
          createdBy: this.owner.id,
          createdAt: issuedAt,
        })
        .returning();
      await this.tx.insert(invoiceItems).values({
        organizationId: this.org.id,
        invoiceId: row!.id,
        description: p.desc,
        quantityX100: 100,
        unitPriceMinor: inclusive ? p.amount : p.amount - tax,
        taxable: tax > 0,
        lineTotalMinor: inclusive ? p.amount : p.amount - tax,
      });
      await this.audit(
        issuedAt,
        'invoice.issued',
        'invoice',
        row!.id,
        quote.enquiryId,
        `Issued ${reference} (${p.kind})`,
        'user',
      );
      if (p.due > NOW)
        await this.reminders.onTrigger(this.tx, {
          organizationId: this.org.id,
          trigger: 'invoice_due',
          targetId: row!.id,
          anchor: p.due,
        });
      out.push(row!);
    }
    return out;
  }

  /** Record a payment and recompute the invoice from the ledger. */
  async pay(
    invoice: typeof invoices.$inferSelect,
    receivedDays: number,
    method: 'card' | 'bank_transfer',
    amount = invoice.totalMinor - invoice.amountPaidMinor,
  ) {
    const receivedAt = this.past(receivedDays, 13, 5);
    let attemptId: string | null = null;
    if (method === 'card') {
      const providerRef = `sim_cs_${randomToken(12)}`;
      const [attempt] = await this.tx
        .insert(paymentAttempts)
        .values({
          organizationId: this.org.id,
          invoiceId: invoice.id,
          provider: 'simulator',
          providerRef,
          checkoutUrl: 'simulator:seed',
          amountMinor: amount,
          currency: invoice.currency,
          status: 'succeeded',
          lastEventAt: receivedAt,
          expiresAt: new Date(receivedAt.getTime() + 3_600_000),
          createdAt: new Date(receivedAt.getTime() - 120_000),
          updatedAt: receivedAt,
        })
        .returning();
      attemptId = attempt!.id;
      await this.tx.insert(webhookEvents).values({
        provider: 'simulator',
        eventId: `sim_evt_${randomToken(10)}`,
        type: 'payment.succeeded',
        organizationId: this.org.id,
        payload: {
          normalized: { attemptRef: providerRef, amountMinor: amount, currency: invoice.currency },
          raw: { seeded: true },
        },
        status: 'processed',
        eventCreatedAt: receivedAt,
        receivedAt,
        processedAt: receivedAt,
      });
    }
    await this.tx.insert(payments).values({
      organizationId: this.org.id,
      invoiceId: invoice.id,
      paymentAttemptId: attemptId,
      provider: method === 'card' ? 'simulator' : 'manual',
      providerPaymentId: method === 'card' ? `sim_pi_${randomToken(10)}` : null,
      amountMinor: amount,
      currency: invoice.currency,
      method,
      reference: method === 'bank_transfer' ? `EFT ${invoice.reference}` : null,
      receivedAt,
      isSynthetic: method === 'card',
      recordedBy: method === 'card' ? null : this.owner.id,
      createdAt: receivedAt,
    });
    const paid = invoice.amountPaidMinor + amount;
    const [updated] = await this.tx
      .update(invoices)
      .set({
        amountPaidMinor: paid,
        status: paid >= invoice.totalMinor ? 'paid' : 'issued',
        paidAt: paid >= invoice.totalMinor ? receivedAt : null,
      })
      .where(eq(invoices.id, invoice.id))
      .returning();
    if (paid >= invoice.totalMinor)
      await this.tx.execute(
        sql`update reminders set status = 'cancelled', skip_reason = 'Invoice paid' where target_id = ${invoice.id} and status = 'scheduled'`,
      );
    await this.audit(
      receivedAt,
      method === 'card' ? 'payment.received' : 'payment.recorded',
      'invoice',
      invoice.id,
      invoice.enquiryId,
      `${method === 'card' ? 'Received (simulated card)' : 'Recorded bank transfer of'} ${(amount / 100).toFixed(2)} ${invoice.currency} on ${invoice.reference}${paid >= invoice.totalMinor ? ', paid in full' : ''}`,
      method === 'card' ? 'webhook' : 'user',
    );
    return updated!;
  }
}

async function makeUser(tx: Tx, email: string, name: string, passwordHash: string) {
  const [row] = await tx.insert(users).values({ email, name, passwordHash }).returning();
  return row!;
}

export async function runSeed(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const db = app.get<Db>(DB);
    const reminders = app.get(RemindersService);
    const jobs = app.get(JobsService);
    const [{ n }] = (await db.execute<{ n: string }>(sql`select count(*) as n from organizations`)).rows as [
      { n: string },
    ];
    if (Number(n) > 0) {
      console.log('Database already has organisations; seed skipped. Use `npm run db:reset` to start over.');
      return;
    }
    const passwordHash = await hashPassword(DEMO_PASSWORD);

    await db.transaction(async (tx) => {
      // ------------------------------------------------------------ Northline Studio (AU)
      const mara = await makeUser(tx, DEMO_USERS.owner, 'Mara Ellison', passwordHash);
      const theo = await makeUser(tx, DEMO_USERS.staff, 'Theo Park', passwordHash);
      const ivy = await makeUser(tx, DEMO_USERS.viewer, 'Ivy Chen', passwordHash);
      const { organizationId, resourceId: maraResource } = await provisionOrganization(tx, {
        name: 'Northline Studio',
        timezone: 'Australia/Melbourne',
        currency: 'AUD',
        taxLabel: 'GST',
        taxRateBps: 1000,
        taxMode: 'inclusive',
        ownerUserId: mara.id,
        ownerName: 'Mara Ellison',
        email: 'hello@northline.example',
      });
      await tx
        .update(organizations)
        .set({
          phone: '+61 3 5550 0142',
          address: 'Level 2, 18 Example Lane\nCollingwood VIC 3066',
          website: 'https://northline.example',
          taxRegistration: 'ABN 00 000 000 000 (demo)',
          quotePrefix: 'NS-Q',
          invoicePrefix: 'NS-',
          portalDisplayName: 'Northline Studio',
          portalIntro:
            'Thanks for considering us. Everything for your booking lives on this page: the proposal, your booking details and invoices. Questions? Reply to any of our emails.',
          createdAt: DateTime.fromJSDate(NOW).minus({ days: 200 }).toJSDate(),
        })
        .where(eq(organizations.id, organizationId));
      await tx.insert(memberships).values([
        { organizationId, userId: theo.id, role: 'staff' },
        { organizationId, userId: ivy.id, role: 'readonly' },
      ]);
      // The owner's default availability (07:00–23:00) suits weddings; narrow weekdays a little.
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, organizationId));
      const s = new Seeder(tx, org!, { id: mara.id, name: 'Mara Ellison' }, reminders, jobs);

      const theoResource = await s.resource(
        'Theo Park',
        'photographer',
        [
          [1, 9, 17, 30],
          [2, 9, 17, 30],
          [3, 9, 17, 30],
          [4, 9, 17, 30],
          [5, 9, 17, 30],
          [6, 8, 22, 0],
        ],
        theo.id,
      );
      const studioRoom = await s.resource('Collingwood studio', 'studio', [
        [1, 8, 20, 0],
        [2, 8, 20, 0],
        [3, 8, 20, 0],
        [4, 8, 20, 0],
        [5, 8, 20, 0],
        [6, 9, 17, 0],
      ]);
      await tx.insert(availabilityBlocks).values({
        organizationId,
        resourceId: maraResource,
        startsAt: s.at(45, 0),
        endsAt: s.at(53, 0),
        reason: 'Annual leave',
        createdBy: mara.id,
      });

      await s.addServices([
        {
          key: 'full',
          name: 'Wedding: Full day',
          kind: 'package',
          unit: 'package',
          price: 480000,
          minutes: 600,
          description: 'Ten hours from preparations to first dance.',
          inclusions: [
            'Up to 10 hours of coverage',
            'Online gallery with 600+ edited images',
            'Print release',
          ],
        },
        {
          key: 'essentials',
          name: 'Wedding: Essentials',
          kind: 'package',
          unit: 'package',
          price: 320000,
          minutes: 360,
          description: 'Six hours: ceremony, portraits and reception.',
          inclusions: ['Up to 6 hours of coverage', 'Online gallery with 400+ edited images'],
        },
        {
          key: 'ceremony',
          name: 'Wedding: Ceremony & portraits',
          kind: 'package',
          unit: 'package',
          price: 240000,
          minutes: 240,
          description: 'Four hours for the ceremony, family groups and couple portraits.',
          inclusions: ['Up to 4 hours of coverage', 'Online gallery with 250+ edited images'],
        },
        {
          key: 'elopement',
          name: 'Elopement',
          kind: 'package',
          unit: 'package',
          price: 140000,
          minutes: 120,
          description: 'Two hours, one location, unhurried.',
          inclusions: ['Up to 2 hours of coverage', 'Online gallery with 150+ edited images'],
        },
        {
          key: 'engagement',
          name: 'Engagement session',
          unit: 'session',
          price: 45000,
          minutes: 90,
          description: 'Ninety minutes at a location of your choice.',
        },
        {
          key: 'portrait',
          name: 'Portrait session',
          unit: 'session',
          price: 35000,
          minutes: 60,
          description: 'One hour in the studio or outdoors, 15 edited images.',
        },
        {
          key: 'headshot',
          name: 'Corporate headshots',
          unit: 'person',
          price: 9500,
          minutes: 15,
          description: 'On-site setup, two retouched images per person.',
        },
        {
          key: 'event',
          name: 'Event coverage',
          unit: 'hour',
          price: 28000,
          description: 'Conferences, launches and parties.',
        },
        {
          key: 'second',
          name: 'Second photographer',
          unit: 'hour',
          price: 12000,
          description: 'A second angle for ceremonies and big rooms.',
        },
        {
          key: 'album',
          name: 'Fine art album (30 pages)',
          unit: 'album',
          price: 89000,
          description: 'Lay-flat, linen cover, designed with you.',
        },
        {
          key: 'travel',
          name: 'Travel beyond 50 km',
          unit: 'km',
          price: 120,
          description: 'Charged per kilometre each way.',
        },
      ]);

      const c = {
        charlotte: await s.client(
          'Charlotte Reyes',
          'charlotte.reyes@example.com',
          '0491 570 101',
          undefined,
          -190,
        ),
        laneway: await s.client(
          'Laneway Books',
          'events@laneway-books.example',
          '+61 3 5550 0177',
          'Laneway Books',
          -140,
        ),
        amelia: await s.client('Amelia Hart', 'amelia.hart@example.com', '0491 570 102', undefined, -160),
        okafor: await s.client('Ngozi Okafor', 'ngozi.okafor@example.org', '0491 570 103', undefined, -70),
        kestrel: await s.client(
          'Kestrel Analytics',
          'people@kestrel-analytics.example',
          '+61 3 5550 0190',
          'Kestrel Analytics',
          -60,
        ),
        priya: await s.client('Priya Raman', 'priya.raman@example.com', '0491 570 104', undefined, -95),
        lucia: await s.client('Lucía Moreno', 'lucia.moreno@example.net', '0491 570 105', undefined, -75),
        harlow: await s.client(
          'Harlow & Finch',
          'studio@harlowfinch.example',
          '+61 3 5550 0155',
          'Harlow & Finch',
          -20,
        ),
        grace: await s.client(
          'Grace Whitfield',
          'grace.whitfield@example.com',
          '0491 570 106',
          undefined,
          -60,
        ),
        noor: await s.client('Noor Haddad', 'noor.haddad@example.org', '0491 570 115', undefined, -12),
        chloe: await s.client('Chloe Bennett', 'chloe.bennett@example.com', '0491 570 107', undefined, -12),
        nguyen: await s.client('Linh Nguyen', 'linh.nguyen@example.org', '0491 570 108', undefined, -18),
        rivera: await s.client('Carmen Rivera', 'carmen.rivera@example.com', '0491 570 109', undefined, -30),
        sophie: await s.client('Sophie Laurent', 'sophie.laurent@example.com', '0491 570 110', undefined, -6),
        bellbird: await s.client(
          'Bellbird Café',
          'hello@bellbird-cafe.example',
          '+61 3 5550 0163',
          'Bellbird Café',
          -9,
        ),
        ava: await s.client('Ava Thompson', 'ava.thompson@example.net', '0491 570 111', undefined, -3),
        olivia: await s.client('Olivia Grant', 'olivia.grant@example.com', '0491 570 112', undefined, -1),
        matteo: await s.client('Matteo Rossi', 'matteo.rossi@example.com', null, undefined, 0),
        northbank: await s.client(
          'Northbank Legal',
          'office@northbank-legal.example',
          '+61 3 5550 0188',
          'Northbank Legal',
          -2,
        ),
        emily: await s.client('Emily Carter', 'emily.carter@example.com', '0491 570 113', undefined, -55),
        zara: await s.client('Zara Ahmed', 'zara.ahmed@example.org', '0491 570 114', undefined, -35),
      };

      // Completed, paid in full (history for the reports)
      {
        const e = await s.enquiry(c.charlotte, {
          title: 'Charlotte & Ethan wedding',
          eventType: 'wedding',
          eventDays: -130,
          venue: 'Stonegate Estate, Yarra Valley',
          guests: 120,
          source: 'referral',
          path: [
            ['new', -185],
            ['contacted', -184],
            ['quoted', -182],
            ['booked', -178],
            ['completed', -125],
          ],
        });
        const q = await s.quote(e, {
          lines: [{ service: 'full' }, { service: 'engagement' }],
          sentDays: -182,
          status: 'accepted',
          acceptedDays: -179,
          signer: 'Charlotte Reyes',
        });
        const b = await s.booking(e, maraResource, -130, 11, 10, q.quote.id, 'completed', -178);
        const [dep, bal] = await s.invoicesFor(q, b);
        await s.pay(dep!, -176, 'card');
        await s.pay(bal!, -146, 'bank_transfer');
      }
      {
        const e = await s.enquiry(c.laneway, {
          title: 'Laneway Books author night',
          eventType: 'corporate',
          eventDays: -95,
          venue: 'Laneway Books, Fitzroy',
          source: 'email',
          path: [
            ['new', -120],
            ['contacted', -119],
            ['quoted', -118],
            ['booked', -115],
            ['completed', -93],
          ],
        });
        const q = await s.quote(e, {
          lines: [{ service: 'event', qty: 5 }],
          depositBps: 5000,
          sentDays: -118,
          status: 'accepted',
          acceptedDays: -116,
          signer: 'Dana Ng',
        });
        const b = await s.booking(e, theoResource, -95, 18, 5, q.quote.id, 'completed', -115);
        const [dep, bal] = await s.invoicesFor(q, b);
        await s.pay(dep!, -114, 'bank_transfer');
        await s.pay(bal!, -100, 'bank_transfer');
      }
      {
        const e = await s.enquiry(c.amelia, {
          title: 'Amelia & Jonah wedding',
          eventType: 'wedding',
          eventDays: -68,
          venue: 'Riverbend Barn, Warrandyte',
          guests: 90,
          source: 'instagram',
          path: [
            ['new', -155],
            ['contacted', -154],
            ['quoted', -150],
            ['booked', -146],
            ['completed', -60],
          ],
          notes: [[-154, 'Wants a relaxed, documentary feel. Golden hour portraits by the river.']],
        });
        const q = await s.quote(e, {
          lines: [{ service: 'full' }, { service: 'album' }],
          sentDays: -150,
          status: 'accepted',
          acceptedDays: -147,
          signer: 'Amelia Hart',
        });
        const b = await s.booking(e, maraResource, -68, 11, 10, q.quote.id, 'completed', -146);
        const [dep, bal] = await s.invoicesFor(q, b);
        await s.pay(dep!, -145, 'card');
        await s.pay(bal!, -83, 'bank_transfer');
      }
      {
        const e = await s.enquiry(c.okafor, {
          title: 'Okafor family portraits',
          eventType: 'portrait',
          eventDays: -40,
          venue: 'Collingwood studio',
          source: 'website',
          path: [
            ['new', -60],
            ['contacted', -59],
            ['quoted', -58],
            ['booked', -55],
            ['completed', -39],
          ],
        });
        const q = await s.quote(e, {
          lines: [
            { service: 'portrait' },
            { description: 'Extra edited images (pack of 10)', qty: 1, price: 15000, unit: 'pack' },
          ],
          depositBps: 0,
          sentDays: -58,
          status: 'accepted',
          acceptedDays: -56,
          signer: 'Ngozi Okafor',
        });
        const b = await s.booking(e, studioRoom, -40, 10, 1.5, q.quote.id, 'completed', -55);
        const [inv] = await s.invoicesFor(q, b);
        await s.pay(inv!, -50, 'card');
      }
      {
        const e = await s.enquiry(c.kestrel, {
          title: 'Kestrel Analytics team headshots',
          eventType: 'corporate',
          eventDays: -25,
          venue: 'Kestrel Analytics, Docklands',
          source: 'referral',
          path: [
            ['new', -52],
            ['contacted', -51],
            ['quoted', -50],
            ['booked', -47],
            ['completed', -24],
          ],
        });
        const q = await s.quote(e, {
          lines: [{ service: 'headshot', qty: 18 }],
          depositBps: 0,
          sentDays: -50,
          status: 'accepted',
          acceptedDays: -48,
          signer: 'Rohan Mehta',
        });
        const b = await s.booking(e, theoResource, -25, 9, 4, q.quote.id, 'completed', -47);
        const [inv] = await s.invoicesFor(q, b);
        await s.pay(inv!, -20, 'bank_transfer');
      }

      // Booked, upcoming
      {
        const e = await s.enquiry(c.priya, {
          title: 'Priya & Sam wedding',
          eventType: 'wedding',
          eventDays: 34,
          venue: 'The Conservatory, Fitzroy Gardens',
          guests: 140,
          source: 'website',
          path: [
            ['new', -90],
            ['contacted', -89],
            ['quoted', -86],
            ['booked', -80],
          ],
          nextStep: 'Run-of-show call two weeks out',
          notes: [[-89, 'Ceremony 2pm. Family groups list to come from Sam.']],
        });
        const q = await s.quote(e, {
          lines: [{ service: 'essentials' }, { service: 'second', qty: 6 }],
          sentDays: -86,
          status: 'accepted',
          acceptedDays: -82,
          signer: 'Priya Raman',
        });
        const b = await s.booking(e, maraResource, 34, 13, 8, q.quote.id, 'confirmed', -80);
        const [dep] = await s.invoicesFor(q, b);
        await s.pay(dep!, -79, 'card');
      }
      {
        const e = await s.enquiry(c.lucia, {
          title: 'Lucía & Ben elopement',
          eventType: 'wedding',
          eventDays: 12,
          venue: 'Point Lonsdale lighthouse',
          source: 'instagram',
          path: [
            ['new', -70],
            ['contacted', -69],
            ['quoted', -66],
            ['booked', -40],
          ],
          nextStep: 'Chase the overdue balance',
          notes: [[-30, 'Balance reminder sent; Ben said they would pay after payday.']],
        });
        const q = await s.quote(e, {
          lines: [{ service: 'elopement' }, { service: 'engagement' }, { service: 'travel', qty: 210 }],
          sentDays: -66,
          status: 'accepted',
          acceptedDays: -42,
          signer: 'Lucía Moreno',
          validDays: 30,
        });
        const b = await s.booking(e, maraResource, 12, 16, 2.5, q.quote.id, 'confirmed', -40);
        const [dep] = await s.invoicesFor(q, b);
        await s.pay(dep!, -38, 'card');
      }
      {
        const e = await s.enquiry(c.harlow, {
          title: 'Harlow & Finch spring collection launch',
          eventType: 'corporate',
          eventDays: 9,
          venue: 'Harlow & Finch, Gertrude St',
          source: 'referral',
          path: [
            ['new', -14],
            ['contacted', -13],
            ['quoted', -11],
            ['booked', -4],
          ],
          nextStep: 'Deposit due this week',
        });
        const q = await s.quote(e, {
          lines: [
            { service: 'event', qty: 4 },
            { service: 'second', qty: 4 },
          ],
          depositBps: 5000,
          sentDays: -11,
          status: 'accepted',
          acceptedDays: -4,
          signer: 'Isla Finch',
        });
        const b = await s.booking(e, theoResource, 9, 17, 4, q.quote.id, 'confirmed', -4);
        await s.invoicesFor(q, b);
      }
      {
        // A studio session in the next few days (on a weekday, inside studio hours), so Today
        // and the calendar have something close at hand whenever the seed runs.
        const soon = [1, 2, 3, 4, 5].find(
          (d) => DateTime.fromJSDate(s.at(d)).setZone('Australia/Melbourne').weekday <= 5,
        )!;
        const e = await s.enquiry(c.noor, {
          title: 'Haddad family portraits',
          eventType: 'portrait',
          eventDays: soon,
          venue: 'Collingwood studio',
          source: 'website',
          path: [
            ['new', -12],
            ['contacted', -11],
            ['quoted', -10],
            ['booked', -7],
          ],
          nextStep: 'Send the what-to-wear guide',
        });
        const q = await s.quote(e, {
          lines: [{ service: 'portrait' }],
          depositBps: 0,
          sentDays: -10,
          status: 'accepted',
          acceptedDays: -7,
          signer: 'Noor Haddad',
        });
        const b = await s.booking(e, studioRoom, soon, 10, 1, q.quote.id, 'confirmed', -7);
        const [inv] = await s.invoicesFor(q, b);
        await s.pay(inv!, -6, 'card');
      }
      {
        const e = await s.enquiry(c.grace, {
          title: 'Grace & Tom wedding',
          eventType: 'wedding',
          eventDays: 96,
          venue: 'Stonegate Estate, Yarra Valley',
          guests: 160,
          source: 'directory',
          path: [
            ['new', -58],
            ['contacted', -57],
            ['quoted', -54],
            ['booked', -50],
          ],
        });
        const q = await s.quote(e, {
          lines: [{ service: 'full' }, { service: 'second', qty: 8 }, { service: 'album' }],
          sentDays: -54,
          status: 'accepted',
          acceptedDays: -51,
          signer: 'Grace Whitfield',
        });
        const b = await s.booking(e, maraResource, 96, 10, 10, q.quote.id, 'confirmed', -50);
        const [dep] = await s.invoicesFor(q, b);
        await s.pay(dep!, -47, 'bank_transfer');
      }

      // Quoted, waiting on the client
      {
        const e = await s.enquiry(c.chloe, {
          title: 'Chloe & Marcus wedding',
          eventType: 'wedding',
          eventDays: 180,
          venue: 'Seaside pavilion, Sorrento',
          guests: 110,
          source: 'website',
          path: [
            ['new', -10],
            ['contacted', -9],
            ['quoted', -5],
          ],
          nextStep: 'Check they received the proposal',
          followUpDays: 2,
        });
        await s.quote(e, {
          lines: [{ service: 'essentials' }, { service: 'travel', qty: 90 }],
          sentDays: -5,
          status: 'sent',
          notes: 'Happy to swap the travel line for a second photographer hour if you prefer.',
        });
      }
      {
        const e = await s.enquiry(c.nguyen, {
          title: 'Linh & Kai engagement session',
          eventType: 'portrait',
          eventDays: 20,
          venue: 'Royal Botanic Gardens',
          source: 'instagram',
          path: [
            ['new', -16],
            ['contacted', -15],
            ['quoted', -12],
          ],
          nextStep: 'Proposal expires soon, send a nudge',
          followUpDays: 0,
        });
        await s.quote(e, {
          lines: [{ service: 'engagement' }],
          depositBps: 0,
          sentDays: -12,
          validDays: 14,
          status: 'sent',
        });
      }
      {
        const e = await s.enquiry(c.rivera, {
          title: 'Rivera family portraits',
          eventType: 'portrait',
          eventDays: 5,
          source: 'website',
          path: [
            ['new', -28],
            ['contacted', -27],
            ['quoted', -25],
          ],
          nextStep: 'Proposal expired, offer to reissue',
          followUpDays: -1,
        });
        await s.quote(e, {
          lines: [{ service: 'portrait' }],
          depositBps: 0,
          sentDays: -25,
          validDays: 14,
          status: 'expired',
        });
      }

      // Contacted
      await s.enquiry(c.sophie, {
        title: 'Sophie & Daniel wedding',
        eventType: 'wedding',
        eventDays: 260,
        venue: 'Mount Macedon gardens',
        guests: 80,
        source: 'directory',
        estimate: 320000,
        path: [
          ['new', -6],
          ['contacted', -4],
        ],
        nextStep: 'Send availability and the Essentials guide',
        followUpDays: 0,
        message:
          'Hi! We are getting married next spring and love your documentary style. Are you available, and roughly what would six hours cost?',
      });
      await s.enquiry(c.bellbird, {
        title: 'Bellbird Café menu and brand shoot',
        eventType: 'corporate',
        eventDays: 30,
        venue: 'Bellbird Café, Brunswick',
        source: 'referral',
        estimate: 120000,
        path: [
          ['new', -9],
          ['contacted', -8],
        ],
        nextStep: 'Call to agree the shot list',
        followUpDays: -1,
      });
      await s.enquiry(c.ava, {
        title: "Ava's 30th birthday",
        eventType: 'event',
        eventDays: 41,
        venue: 'Rooftop bar, CBD',
        guests: 60,
        source: 'instagram',
        estimate: 84000,
        path: [
          ['new', -3],
          ['contacted', -2],
        ],
        nextStep: 'Waiting on venue timings',
        followUpDays: 3,
      });

      // New
      await s.enquiry(c.olivia, {
        title: 'Olivia & James wedding',
        eventType: 'wedding',
        eventDays: 300,
        venue: 'Daylesford',
        guests: 100,
        source: 'website',
        path: [['new', -1]],
        followUpDays: 0,
        message:
          'Hello, we are planning a winter wedding in Daylesford next year and would love to know your packages. Ceremony around 1pm, roughly 100 guests.',
      });
      await s.enquiry(c.matteo, {
        title: 'Matteo Rossi LinkedIn headshot',
        eventType: 'portrait',
        source: 'instagram',
        path: [['new', 0]],
        message: 'Do you do quick headshots on weekdays? Just one person.',
      });
      await s.enquiry(c.northbank, {
        title: 'Northbank Legal staff portraits',
        eventType: 'corporate',
        eventDays: 22,
        venue: 'Northbank Legal, Southbank',
        source: 'referral',
        estimate: 190000,
        path: [['new', -2]],
        followUpDays: 1,
        message: 'We need consistent portraits for about 20 staff for our new website.',
      });

      // Lost
      await s.enquiry(c.emily, {
        title: 'Emily & Noah wedding',
        eventType: 'wedding',
        eventDays: 75,
        source: 'directory',
        path: [
          ['new', -50],
          ['contacted', -49],
          ['lost', -40],
        ],
        lostReason: 'Went with another photographer (budget)',
      });
      await s.enquiry(c.zara, {
        title: 'Zara maternity session',
        eventType: 'portrait',
        eventDays: -5,
        source: 'instagram',
        path: [
          ['new', -33],
          ['contacted', -32],
          ['lost', -30],
        ],
        lostReason: 'Date unavailable',
      });

      // ------------------------------------------------------------ Harbour & Pine Events (NZ)
      const harper = await makeUser(tx, DEMO_USERS.otherOwner, 'Harper Lowe', passwordHash);
      const hp = await provisionOrganization(tx, {
        name: 'Harbour & Pine Events',
        timezone: 'Pacific/Auckland',
        currency: 'NZD',
        taxLabel: 'GST',
        taxRateBps: 1500,
        taxMode: 'exclusive',
        ownerUserId: harper.id,
        ownerName: 'Harper Lowe',
        email: 'kia-ora@harbourpine.example',
      });
      await tx
        .update(organizations)
        .set({
          phone: '+64 9 555 0123',
          quotePrefix: 'HP-Q',
          invoicePrefix: 'HP-',
          brandColor: '#2E5D4B',
          portalDisplayName: 'Harbour & Pine',
        })
        .where(eq(organizations.id, hp.organizationId));
      const [hpOrg] = await tx.select().from(organizations).where(eq(organizations.id, hp.organizationId));
      const h = new Seeder(tx, hpOrg!, { id: harper.id, name: 'Harper Lowe' }, reminders, jobs);
      await h.addServices([
        {
          key: 'wedding',
          name: 'Wedding day',
          kind: 'package',
          unit: 'package',
          price: 450000,
          description: 'Eight hours of coverage.',
        },
        { key: 'event', name: 'Event coverage', unit: 'hour', price: 25000, description: 'Per hour.' },
      ]);
      const hc1 = await h.client('Mere Walker', 'mere.walker@example.com', '021 555 0101', undefined, -40);
      const hc2 = await h.client(
        'Tidewater Co-op',
        'events@tidewater.example',
        '09 555 0144',
        'Tidewater Co-op',
        -10,
      );
      const hc3 = await h.client('Sione Fale', 'sione.fale@example.net', null, undefined, -1);
      {
        const e = await h.enquiry(hc1, {
          title: 'Mere & Tama wedding',
          eventType: 'wedding',
          eventDays: 60,
          venue: 'Piha beach',
          source: 'website',
          path: [
            ['new', -38],
            ['contacted', -37],
            ['quoted', -35],
            ['booked', -30],
          ],
        });
        const q = await h.quote(e, {
          lines: [{ service: 'wedding' }],
          sentDays: -35,
          status: 'accepted',
          acceptedDays: -31,
          signer: 'Mere Walker',
        });
        const b = await h.booking(e, hp.resourceId, 60, 11, 8, q.quote.id, 'confirmed', -30);
        const [dep] = await h.invoicesFor(q, b);
        await h.pay(dep!, -29, 'bank_transfer');
      }
      {
        const e = await h.enquiry(hc2, {
          title: 'Tidewater Co-op members evening',
          eventType: 'corporate',
          eventDays: 25,
          source: 'referral',
          path: [
            ['new', -9],
            ['contacted', -8],
            ['quoted', -6],
          ],
        });
        await h.quote(e, {
          lines: [{ service: 'event', qty: 3 }],
          depositBps: 0,
          sentDays: -6,
          status: 'sent',
        });
      }
      await h.enquiry(hc3, {
        title: 'Sione graduation portraits',
        eventType: 'portrait',
        source: 'instagram',
        path: [['new', -1]],
        followUpDays: 1,
      });
    });

    console.log('Seeded Northline Studio and Harbour & Pine Events.');
    console.log(`Demo sign-ins (password "${DEMO_PASSWORD}"): ${Object.values(DEMO_USERS).join(', ')}`);
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  runSeed()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}
