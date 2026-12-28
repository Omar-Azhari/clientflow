import { Inject, Injectable } from '@nestjs/common';
import type { MeResponse, Role } from '@clientflow/shared';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { config } from '../config';
import { AppError, badRequest, conflict, gone, notFound, unauthorized } from '../common/errors';
import { DB, type Db } from '../db/db.module';
import { invites, memberships, organizations, users } from '../db/schema';
import { ClockService } from '../infra/clock.service';
import { hashToken } from '../infra/crypto';
import { OrganizationService, toOrganizationSettings } from '../tenants/organization.service';
import { isValidTimezone, provisionOrganization } from '../tenants/provision';
import type { AcceptInviteDto, LoginDto, SignupDto } from './auth.dto';
import { getDummyHash, hashPassword, passwordProblem, verifyPassword } from './password';
import { SessionService, type ResolvedSession } from './session.service';

export interface SessionGrant {
  token: string;
  csrfToken: string;
  expiresAt: Date;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly sessions: SessionService,
    private readonly organizations: OrganizationService,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
  ) {}

  async signup(dto: SignupDto, userAgent?: string): Promise<SessionGrant> {
    const problem = passwordProblem(dto.password);
    if (problem) throw badRequest('WEAK_PASSWORD', problem);
    if (!isValidTimezone(dto.timezone)) throw badRequest('INVALID_TIMEZONE', 'Unknown timezone');
    const email = dto.email.trim().toLowerCase();
    const passwordHash = await hashPassword(dto.password);

    return this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`);
      if (existing)
        throw conflict('EMAIL_TAKEN', 'An account with this email already exists. Sign in instead.');
      const [user] = await tx
        .insert(users)
        .values({ email, name: dto.name.trim(), passwordHash })
        .returning();
      const { organizationId } = await provisionOrganization(tx, {
        name: dto.organizationName.trim(),
        timezone: dto.timezone,
        currency: dto.currency,
        taxLabel: dto.taxLabel,
        taxRateBps: dto.taxRateBps,
        taxMode: dto.taxMode,
        ownerUserId: user!.id,
        ownerName: user!.name,
        email,
      });
      await this.audit.record(tx, {
        organizationId,
        actor: { type: 'user', userId: user!.id, label: user!.name },
        action: 'workspace.created',
        entityType: 'organization',
        entityId: organizationId,
        summary: `Created workspace ${dto.organizationName.trim()}`,
      });
      return this.sessions.create(tx, user!.id, organizationId, userAgent);
    });
  }

  async login(dto: LoginDto, userAgent?: string): Promise<SessionGrant> {
    const email = dto.email.trim().toLowerCase();
    const [user] = await this.db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`);
    if (!user) {
      await verifyPassword(await getDummyHash(), dto.password); // equalise timing
      throw unauthorized('Email or password is incorrect.');
    }
    if (!(await verifyPassword(user.passwordHash, dto.password))) {
      throw unauthorized('Email or password is incorrect.');
    }
    const [first] = await this.db
      .select({ organizationId: memberships.organizationId })
      .from(memberships)
      .where(eq(memberships.userId, user.id))
      .orderBy(memberships.createdAt)
      .limit(1);
    await this.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    return this.sessions.create(this.db, user.id, first?.organizationId ?? null, userAgent);
  }

  async me(session: ResolvedSession): Promise<MeResponse> {
    const list = await this.db
      .select({
        organizationId: organizations.id,
        organizationName: organizations.name,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
      .where(eq(memberships.userId, session.userId))
      .orderBy(organizations.name);
    let organization: MeResponse['organization'] = null;
    if (session.orgId) {
      const row = await this.organizations.getRow(this.db, session.orgId);
      organization = toOrganizationSettings(
        row,
        await this.organizations.isCurrencyLocked(this.db, session.orgId),
      );
    }
    const now = await this.clock.refresh();
    return {
      user: { id: session.userId, name: session.userName, email: session.userEmail },
      organization,
      role: session.role,
      memberships: list,
      csrfToken: session.csrfToken,
      environment: {
        demoMode: config().demoMode,
        serverNow: now.toISOString(),
        clockOffsetMs: this.clock.offset,
        paymentProvider: config().paymentProvider,
        emailProvider: config().emailProvider,
      },
    };
  }

  async switchOrganization(session: ResolvedSession, organizationId: string): Promise<void> {
    const [membership] = await this.db
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.userId, session.userId), eq(memberships.organizationId, organizationId)));
    if (!membership) throw notFound('Workspace');
    await this.sessions.switchOrganization(session.sessionId, organizationId);
  }

  async describeInvite(
    token: string,
  ): Promise<{ organizationName: string; email: string; role: Role; existingAccount: boolean }> {
    const invite = await this.findOpenInvite(token);
    const [org] = await this.db
      .select({ name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, invite.organizationId));
    const [user] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${invite.email.toLowerCase()}`);
    return {
      organizationName: org?.name ?? 'Workspace',
      email: invite.email,
      role: invite.role,
      existingAccount: Boolean(user),
    };
  }

  async acceptInvite(token: string, dto: AcceptInviteDto, userAgent?: string): Promise<SessionGrant> {
    const invite = await this.findOpenInvite(token);
    const email = invite.email.toLowerCase();
    return this.db.transaction(async (tx) => {
      // Lock the invite so two tabs cannot accept it twice.
      const [locked] = await tx.select().from(invites).where(eq(invites.id, invite.id)).for('update');
      if (!locked || locked.acceptedAt || locked.revokedAt)
        throw gone('INVITE_USED', 'This invitation has already been used.');

      let [user] = await tx
        .select()
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`);
      if (user) {
        if (!(await verifyPassword(user.passwordHash, dto.password))) {
          throw new AppError(
            401,
            'UNAUTHENTICATED',
            'This email already has an account. Enter that account’s password to join.',
          );
        }
      } else {
        const problem = passwordProblem(dto.password);
        if (problem) throw badRequest('WEAK_PASSWORD', problem);
        [user] = await tx
          .insert(users)
          .values({ email, name: dto.name.trim(), passwordHash: await hashPassword(dto.password) })
          .returning();
      }
      await tx
        .insert(memberships)
        .values({ organizationId: invite.organizationId, userId: user!.id, role: invite.role })
        .onConflictDoNothing();
      await tx.update(invites).set({ acceptedAt: new Date() }).where(eq(invites.id, invite.id));
      await this.audit.record(tx, {
        organizationId: invite.organizationId,
        actor: { type: 'user', userId: user!.id, label: user!.name },
        action: 'team.invite_accepted',
        entityType: 'membership',
        entityId: user!.id,
        summary: `${user!.name} joined as ${invite.role}`,
      });
      return this.sessions.create(tx, user!.id, invite.organizationId, userAgent);
    });
  }

  private async findOpenInvite(token: string) {
    const [invite] = await this.db
      .select()
      .from(invites)
      .where(
        and(
          eq(invites.tokenHash, hashToken(token)),
          isNull(invites.acceptedAt),
          isNull(invites.revokedAt),
          gt(invites.expiresAt, new Date()),
        ),
      );
    if (!invite) throw gone('INVITE_INVALID', 'This invitation link is invalid, expired or already used.');
    return invite;
  }
}
