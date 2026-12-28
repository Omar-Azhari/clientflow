import { Inject, Injectable } from '@nestjs/common';
import type { OrganizationSettings } from '@clientflow/shared';
import { eq, sql } from 'drizzle-orm';
import { AuditService, userActor } from '../audit/audit.service';
import type { Ctx } from '../common/context';
import { badRequest, conflict, notFound } from '../common/errors';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import { organizations } from '../db/schema';
import type { UpdateOrganizationDto } from './tenants.dto';
import { isValidTimezone } from './provision';

export type OrganizationRow = typeof organizations.$inferSelect;

export function toOrganizationSettings(row: OrganizationRow, currencyLocked: boolean): OrganizationSettings {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    timezone: row.timezone,
    currency: row.currency,
    locale: row.locale,
    email: row.email,
    phone: row.phone,
    address: row.address,
    website: row.website,
    taxLabel: row.taxLabel,
    taxRateBps: row.taxRateBps,
    taxMode: row.taxMode,
    taxRegistration: row.taxRegistration,
    roundingMode: row.roundingMode,
    quotePrefix: row.quotePrefix,
    invoicePrefix: row.invoicePrefix,
    defaultDepositBps: row.defaultDepositBps,
    depositDueDays: row.depositDueDays,
    balanceDueDaysBeforeEvent: row.balanceDueDaysBeforeEvent,
    quoteValidityDays: row.quoteValidityDays,
    paymentTermsDays: row.paymentTermsDays,
    brandColor: row.brandColor,
    portalDisplayName: row.portalDisplayName,
    portalIntro: row.portalIntro,
    cancellationPolicy: row.cancellationPolicy,
    defaultTerms: row.defaultTerms,
    currencyLocked,
  };
}

/**
 * Brand colours are restricted to a palette that keeps white button text at
 * WCAG AA contrast (≥ 4.5:1), so a studio cannot make its own portal unreadable.
 */
const NULLABLE_TEXT = [
  'phone',
  'address',
  'website',
  'taxRegistration',
  'portalDisplayName',
  'portalIntro',
  'cancellationPolicy',
  'defaultTerms',
] as const;

export const BRAND_PALETTE = [
  '#7A2E3A',
  '#5B3A6B',
  '#2F4F6F',
  '#2E5D4B',
  '#5A4A1F',
  '#6B3B24',
  '#3A3A3A',
] as const;

@Injectable()
export class OrganizationService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async getRow(tx: DbOrTx, orgId: string): Promise<OrganizationRow> {
    const [row] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
    if (!row) throw notFound('Workspace');
    return row;
  }

  async isCurrencyLocked(tx: DbOrTx, orgId: string): Promise<boolean> {
    const result = await tx.execute<{ locked: boolean }>(sql`
      select exists(select 1 from quotes where organization_id = ${orgId})
          or exists(select 1 from invoices where organization_id = ${orgId}) as locked`);
    return Boolean(result.rows[0]?.locked);
  }

  async getSettings(orgId: string): Promise<OrganizationSettings> {
    const row = await this.getRow(this.db, orgId);
    return toOrganizationSettings(row, await this.isCurrencyLocked(this.db, orgId));
  }

  async update(ctx: Ctx, dto: UpdateOrganizationDto): Promise<OrganizationSettings> {
    if (dto.timezone && !isValidTimezone(dto.timezone))
      throw badRequest('INVALID_TIMEZONE', 'Unknown timezone');
    if (dto.brandColor && !(BRAND_PALETTE as readonly string[]).includes(dto.brandColor)) {
      throw badRequest('INVALID_BRAND_COLOR', 'Choose one of the accessible brand colours');
    }
    return this.db.transaction(async (tx) => {
      const before = await this.getRow(tx, ctx.orgId);
      if (dto.currency && dto.currency !== before.currency && (await this.isCurrencyLocked(tx, ctx.orgId))) {
        throw conflict(
          'CURRENCY_LOCKED',
          'Currency cannot change after quotes or invoices exist, because their amounts are stored in the original currency.',
        );
      }
      // Optional text settings: a blank value clears the field rather than storing ''.
      const values: Record<string, unknown> = { ...dto };
      for (const key of NULLABLE_TEXT) {
        if (typeof values[key] === 'string') values[key] = (values[key] as string).trim() || null;
      }
      const [row] = await tx
        .update(organizations)
        .set({ ...(values as UpdateOrganizationDto), updatedAt: new Date() })
        .where(eq(organizations.id, ctx.orgId))
        .returning();
      const changed = Object.keys(values).filter(
        (k) => (before as Record<string, unknown>)[k] !== (row as Record<string, unknown>)[k],
      );
      if (changed.length) {
        await this.audit.record(tx, {
          organizationId: ctx.orgId,
          actor: userActor(ctx),
          action: 'settings.updated',
          entityType: 'organization',
          entityId: ctx.orgId,
          summary: `Updated workspace settings: ${changed.join(', ')}`,
          data: Object.fromEntries(
            changed.map((k) => [
              k,
              { from: (before as Record<string, unknown>)[k], to: (row as Record<string, unknown>)[k] },
            ]),
          ),
          requestId: ctx.requestId,
        });
      }
      return toOrganizationSettings(row!, await this.isCurrencyLocked(tx, ctx.orgId));
    });
  }
}
