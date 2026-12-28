import { randomBytes } from 'node:crypto';
import type { DbOrTx } from '../db/db.module';
import {
  automationRules,
  availabilityRules,
  emailTemplates,
  memberships,
  organizations,
  resources,
} from '../db/schema';
import {
  DEFAULT_AUTOMATIONS,
  DEFAULT_CANCELLATION_POLICY,
  DEFAULT_TEMPLATES,
  DEFAULT_TERMS,
} from './defaults';

export interface ProvisionInput {
  name: string;
  timezone: string;
  currency: string;
  taxLabel: string;
  taxRateBps: number;
  taxMode: 'exclusive' | 'inclusive';
  ownerUserId: string;
  ownerName: string;
  email?: string | null;
}

export function isValidTimezone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return `${base || 'studio'}-${randomBytes(3).toString('hex')}`;
}

/**
 * Creates a workspace with sensible defaults: owner membership, email
 * templates, automation rules, and the owner as a bookable photographer
 * (available 07:00–23:00 every day until they change it).
 */
export async function provisionOrganization(
  tx: DbOrTx,
  input: ProvisionInput,
): Promise<{ organizationId: string; resourceId: string }> {
  const [org] = await tx
    .insert(organizations)
    .values({
      name: input.name,
      slug: slugify(input.name),
      timezone: input.timezone,
      currency: input.currency,
      taxLabel: input.taxLabel,
      taxRateBps: input.taxRateBps,
      taxMode: input.taxMode,
      email: input.email ?? null,
      defaultTerms: DEFAULT_TERMS,
      cancellationPolicy: DEFAULT_CANCELLATION_POLICY,
    })
    .returning({ id: organizations.id });
  const organizationId = org!.id;

  await tx.insert(memberships).values({ organizationId, userId: input.ownerUserId, role: 'owner' });
  await tx.insert(emailTemplates).values(
    Object.entries(DEFAULT_TEMPLATES).map(([key, t]) => ({
      organizationId,
      key,
      subject: t.subject,
      body: t.body,
    })),
  );
  await tx.insert(automationRules).values(DEFAULT_AUTOMATIONS.map((rule) => ({ organizationId, ...rule })));

  const [resource] = await tx
    .insert(resources)
    .values({ organizationId, name: input.ownerName, kind: 'photographer', userId: input.ownerUserId })
    .returning({ id: resources.id });
  await tx.insert(availabilityRules).values(
    [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      organizationId,
      resourceId: resource!.id,
      weekday,
      startMinute: 7 * 60,
      endMinute: 23 * 60,
    })),
  );
  return { organizationId, resourceId: resource!.id };
}
