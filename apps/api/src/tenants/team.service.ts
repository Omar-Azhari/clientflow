import { Inject, Injectable } from '@nestjs/common';
import { ROLE_LABELS, type PendingInvite, type Role, type TeamMember } from '@clientflow/shared';
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import { AuditService, userActor } from '../audit/audit.service';
import { config } from '../config';
import type { Ctx } from '../common/context';
import { conflict, notFound, unprocessable } from '../common/errors';
import { DB, type Db, type DbOrTx } from '../db/db.module';
import { invites, memberships, organizations, users } from '../db/schema';
import { hashToken, randomToken } from '../infra/crypto';
import { SessionService } from '../identity/session.service';
import { EmailService } from '../notifications/email.service';
import { studioValues } from '../notifications/message-values';

@Injectable()
export class TeamService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly email: EmailService,
    private readonly sessions: SessionService,
  ) {}

  async list(ctx: Ctx): Promise<{ members: TeamMember[]; invites: PendingInvite[] }> {
    const [members, pending] = await Promise.all([
      this.db
        .select({ m: memberships, name: users.name, email: users.email })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.organizationId, ctx.orgId))
        .orderBy(asc(memberships.createdAt)),
      this.db
        .select()
        .from(invites)
        .where(
          and(
            eq(invites.organizationId, ctx.orgId),
            isNull(invites.acceptedAt),
            isNull(invites.revokedAt),
            gt(invites.expiresAt, new Date()),
          ),
        )
        .orderBy(asc(invites.createdAt)),
    ]);
    return {
      members: members.map(({ m, name, email }) => ({
        membershipId: m.id,
        userId: m.userId,
        name,
        email,
        role: m.role,
        joinedAt: m.createdAt,
        isYou: m.userId === ctx.userId,
      })),
      invites: pending.map((i) => ({
        id: i.id,
        email: i.email,
        role: i.role,
        expiresAt: i.expiresAt,
        createdAt: i.createdAt,
      })),
    };
  }

  /** Returns the invite link too, because in preview-email mode nobody receives it otherwise. */
  async invite(ctx: Ctx, email: string, role: Role): Promise<{ inviteId: string; link: string }> {
    const normalized = email.trim().toLowerCase();
    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: memberships.id })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.organizationId, ctx.orgId), sql`lower(${users.email}) = ${normalized}`));
      if (existing) throw conflict('ALREADY_MEMBER', 'That person is already a member of this workspace.');
      // One open invite per email: revoke older ones.
      await tx
        .update(invites)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(invites.organizationId, ctx.orgId),
            sql`lower(${invites.email}) = ${normalized}`,
            isNull(invites.acceptedAt),
            isNull(invites.revokedAt),
          ),
        );
      const token = randomToken();
      const [row] = await tx
        .insert(invites)
        .values({
          organizationId: ctx.orgId,
          email: normalized,
          role,
          tokenHash: hashToken(token),
          invitedBy: ctx.userId,
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
        })
        .returning({ id: invites.id });
      const link = `${config().appUrl}/invite/${token}`;
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, ctx.orgId));
      await this.email.queue(tx, {
        organizationId: ctx.orgId,
        templateKey: 'team_invite',
        to: { email: normalized },
        values: { ...studioValues(org!), invite_link: link, role: ROLE_LABELS[role] },
        related: { type: 'invite', id: row!.id },
      });
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'team.invited',
        entityType: 'invite',
        entityId: row!.id,
        summary: `Invited ${normalized} as ${ROLE_LABELS[role]}`,
        requestId: ctx.requestId,
      });
      return { inviteId: row!.id, link };
    });
  }

  async revokeInvite(ctx: Ctx, id: string): Promise<void> {
    const rows = await this.db
      .update(invites)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(invites.organizationId, ctx.orgId),
          eq(invites.id, id),
          isNull(invites.acceptedAt),
          isNull(invites.revokedAt),
        ),
      )
      .returning({ email: invites.email });
    if (!rows.length) throw notFound('Invitation');
    await this.audit.record(this.db, {
      organizationId: ctx.orgId,
      actor: userActor(ctx),
      action: 'team.invite_revoked',
      entityType: 'invite',
      entityId: id,
      summary: `Revoked the invitation for ${rows[0]!.email}`,
      requestId: ctx.requestId,
    });
  }

  private async ownerCount(tx: DbOrTx, orgId: string): Promise<number> {
    const [row] = await tx
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(memberships)
      .where(and(eq(memberships.organizationId, orgId), eq(memberships.role, 'owner')));
    return row?.n ?? 0;
  }

  async changeRole(ctx: Ctx, membershipId: string, role: Role): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Lock the org's owner memberships so two owners cannot demote each other at the same moment.
      await tx.execute(
        sql`select id from memberships where organization_id = ${ctx.orgId} and role = 'owner' for update`,
      );
      const [m] = await tx
        .select({ m: memberships, name: users.name })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.organizationId, ctx.orgId), eq(memberships.id, membershipId)));
      if (!m) throw notFound('Member');
      if (m.m.role === 'owner' && role !== 'owner' && (await this.ownerCount(tx, ctx.orgId)) <= 1) {
        throw unprocessable(
          'LAST_OWNER',
          'A workspace needs at least one owner. Make someone else an owner first.',
        );
      }
      await tx.update(memberships).set({ role }).where(eq(memberships.id, membershipId));
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'team.role_changed',
        entityType: 'membership',
        entityId: membershipId,
        summary: `Changed ${m.name} from ${ROLE_LABELS[m.m.role]} to ${ROLE_LABELS[role]}`,
        requestId: ctx.requestId,
      });
    });
  }

  async remove(ctx: Ctx, membershipId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select id from memberships where organization_id = ${ctx.orgId} and role = 'owner' for update`,
      );
      const [m] = await tx
        .select({ m: memberships, name: users.name })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.organizationId, ctx.orgId), eq(memberships.id, membershipId)));
      if (!m) throw notFound('Member');
      if (m.m.role === 'owner' && (await this.ownerCount(tx, ctx.orgId)) <= 1) {
        throw unprocessable('LAST_OWNER', 'The last owner cannot be removed.');
      }
      await tx.delete(memberships).where(eq(memberships.id, membershipId));
      // Their open sessions lose access to this workspace immediately.
      await this.sessions.revokeAllForUserInOrg(tx, m.m.userId, ctx.orgId);
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'team.removed',
        entityType: 'membership',
        entityId: membershipId,
        summary: `Removed ${m.name} from the workspace`,
        requestId: ctx.requestId,
      });
    });
  }
}
