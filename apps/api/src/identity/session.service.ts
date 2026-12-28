import { Inject, Injectable } from '@nestjs/common';
import type { Role } from '@clientflow/shared';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { Response } from 'express';
import { config } from '../config';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import { memberships, sessions, users } from '../db/schema';
import { hashToken, randomToken } from '../infra/crypto';

export const SESSION_COOKIE = 'cf_session';

export interface ResolvedSession {
  sessionId: string;
  userId: string;
  userName: string;
  userEmail: string;
  orgId: string | null;
  role: Role | null;
  csrfToken: string;
}

/**
 * Server-side sessions. The cookie holds a 256-bit random token; only its
 * SHA-256 hash is stored, so the sessions table cannot be replayed if leaked.
 * Sessions use the real clock (never the demo clock).
 */
@Injectable()
export class SessionService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async create(
    tx: DbOrTx,
    userId: string,
    organizationId: string | null,
    userAgent?: string,
  ): Promise<{ token: string; csrfToken: string; expiresAt: Date }> {
    const token = randomToken();
    const csrfToken = randomToken(24);
    const expiresAt = new Date(Date.now() + config().sessionTtlDays * 86_400_000);
    await tx.insert(sessions).values({
      tokenHash: hashToken(token),
      userId,
      activeOrganizationId: organizationId,
      csrfToken,
      expiresAt,
      userAgent: userAgent?.slice(0, 300) ?? null,
    });
    return { token, csrfToken, expiresAt };
  }

  async resolve(token: string): Promise<ResolvedSession | null> {
    const [row] = await this.db
      .select({
        sessionId: sessions.id,
        userId: users.id,
        userName: users.name,
        userEmail: users.email,
        orgId: sessions.activeOrganizationId,
        csrfToken: sessions.csrfToken,
        lastSeenAt: sessions.lastSeenAt,
        role: memberships.role,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .leftJoin(
        memberships,
        and(
          eq(memberships.userId, sessions.userId),
          eq(memberships.organizationId, sessions.activeOrganizationId),
        ),
      )
      .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())));
    if (!row) return null;

    // Sliding expiry, written at most once per hour per session.
    if (Date.now() - row.lastSeenAt.getTime() > 3_600_000) {
      await this.db
        .update(sessions)
        .set({
          lastSeenAt: new Date(),
          expiresAt: new Date(Date.now() + config().sessionTtlDays * 86_400_000),
        })
        .where(eq(sessions.id, row.sessionId));
    }
    return {
      sessionId: row.sessionId,
      userId: row.userId,
      userName: row.userName,
      userEmail: row.userEmail,
      // A membership that was removed means the session no longer grants access to that org.
      orgId: row.role ? row.orgId : null,
      role: row.role ?? null,
      csrfToken: row.csrfToken,
    };
  }

  async revoke(sessionId: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.id, sessionId));
  }

  async revokeAllForUserInOrg(tx: DbOrTx, userId: string, organizationId: string): Promise<void> {
    await tx
      .update(sessions)
      .set({ activeOrganizationId: null })
      .where(and(eq(sessions.userId, userId), eq(sessions.activeOrganizationId, organizationId)));
  }

  async switchOrganization(sessionId: string, organizationId: string): Promise<void> {
    await this.db
      .update(sessions)
      .set({ activeOrganizationId: organizationId })
      .where(eq(sessions.id, sessionId));
  }

  async purgeExpired(): Promise<number> {
    const result = await this.db.execute(sql`delete from sessions where expires_at < now()`);
    return result.rowCount ?? 0;
  }

  setCookie(res: Response, token: string, expiresAt: Date): void {
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config().cookieSecure,
      path: '/',
      expires: expiresAt,
    });
  }

  clearCookie(res: Response): void {
    res.clearCookie(SESSION_COOKIE, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config().cookieSecure,
      path: '/',
    });
  }
}
