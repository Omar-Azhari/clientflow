import { Inject, Injectable } from '@nestjs/common';
import type { PortalLinkSummary } from '@clientflow/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { AuditService, userActor } from '../audit/audit.service';
import { config } from '../config';
import type { Ctx } from '../common/context';
import { gone, notFound } from '../common/errors';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import { portalTokens, users } from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { hashToken, randomToken } from '../infra/crypto';

export type PortalTokenRow = typeof portalTokens.$inferSelect;

/**
 * Client portal links. A link is an opaque 256-bit token scoped to one client
 * and one enquiry (the "project"). Only the SHA-256 hash is stored. Links
 * expire, can be revoked, and are re-issued per outgoing email rather than
 * stored in recoverable form.
 */
@Injectable()
export class PortalTokenService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
  ) {}

  async issue(
    tx: DbOrTx,
    input: {
      organizationId: string;
      clientId: string;
      enquiryId: string;
      createdBy?: string | null;
      validDays?: number;
    },
  ): Promise<{ id: string; token: string; url: string; expiresAt: Date }> {
    const token = randomToken();
    const expiresAt = new Date(
      this.clock.now().getTime() + (input.validDays ?? config().portalTokenDays) * 86_400_000,
    );
    const [row] = await tx
      .insert(portalTokens)
      .values({
        organizationId: input.organizationId,
        clientId: input.clientId,
        enquiryId: input.enquiryId,
        tokenHash: hashToken(token),
        expiresAt,
        createdBy: input.createdBy ?? null,
      })
      .returning({ id: portalTokens.id });
    return { id: row!.id, token, url: `${config().appUrl}/portal/${token}`, expiresAt };
  }

  /** Resolve a token from a URL. Distinguishes unknown (404) from expired or revoked (410). */
  async resolve(token: string): Promise<PortalTokenRow> {
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw notFound('Link');
    const [row] = await this.db
      .select()
      .from(portalTokens)
      .where(eq(portalTokens.tokenHash, hashToken(token)));
    if (!row) throw notFound('Link');
    if (row.revokedAt)
      throw gone('LINK_REVOKED', 'This link has been switched off by the studio. Ask them for a new one.');
    const now = await this.clock.refresh();
    if (row.expiresAt.getTime() <= now.getTime()) {
      throw gone('LINK_EXPIRED', 'This link has expired. Ask the studio to send a new one.');
    }
    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000) {
      await this.db.update(portalTokens).set({ lastUsedAt: now }).where(eq(portalTokens.id, row.id));
    }
    return row;
  }

  async listForEnquiry(tx: DbOrTx, orgId: string, enquiryId: string): Promise<PortalLinkSummary[]> {
    const now = this.clock.now();
    const rows = await tx
      .select({ token: portalTokens, createdByName: users.name })
      .from(portalTokens)
      .leftJoin(users, eq(users.id, portalTokens.createdBy))
      .where(and(eq(portalTokens.organizationId, orgId), eq(portalTokens.enquiryId, enquiryId)))
      .orderBy(desc(portalTokens.createdAt));
    return rows.map(({ token, createdByName }) => ({
      id: token.id,
      status: token.revokedAt ? 'revoked' : token.expiresAt <= now ? 'expired' : 'active',
      createdAt: token.createdAt,
      expiresAt: token.expiresAt,
      revokedAt: token.revokedAt,
      lastUsedAt: token.lastUsedAt,
      createdBy: createdByName ?? null,
    }));
  }

  async revokeAll(ctx: Ctx, enquiryId: string): Promise<number> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .update(portalTokens)
        .set({ revokedAt: new Date(), revokedBy: ctx.userId })
        .where(
          and(
            eq(portalTokens.organizationId, ctx.orgId),
            eq(portalTokens.enquiryId, enquiryId),
            isNull(portalTokens.revokedAt),
          ),
        )
        .returning({ id: portalTokens.id });
      if (rows.length) {
        await this.audit.record(tx, {
          organizationId: ctx.orgId,
          actor: userActor(ctx),
          action: 'portal.links_revoked',
          entityType: 'enquiry',
          entityId: enquiryId,
          enquiryId,
          summary: `Switched off ${rows.length} client portal link${rows.length === 1 ? '' : 's'}`,
          requestId: ctx.requestId,
        });
      }
      return rows.length;
    });
  }
}
