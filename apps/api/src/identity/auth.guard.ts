import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Role } from '@clientflow/shared';
import { config } from '../config';
import { IS_PUBLIC, ROLES_KEY, SKIP_CSRF, type AppRequest } from '../common/context';
import { AppError, forbidden, unauthorized } from '../common/errors';
import { safeEqual } from '../infra/crypto';
import { SESSION_COOKIE, SessionService } from './session.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const ROLE_DENIED: Record<Role, string> = {
  owner: 'Owners can do this.',
  staff: 'Your role (Staff) cannot change workspace settings. Ask an owner.',
  readonly: 'Your role is Read-only. Ask an owner for Staff access to make changes.',
};

/**
 * Global guard: session authentication, CSRF and role checks in one place,
 * so no controller can forget them.
 *
 * CSRF defence (authenticated routes): the session-bound token must be echoed
 * in `x-csrf-token` on every unsafe request, and the Origin header, when sent,
 * must be the app's own origin. Public unsafe routes (sign-in, portal actions)
 * require the `x-requested-with` header, which a cross-site form cannot set
 * without a CORS preflight that this API never approves.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<AppRequest>();
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets) ?? false;
    const skipCsrf = this.reflector.getAllAndOverride<boolean>(SKIP_CSRF, targets) ?? false;
    const unsafe = !SAFE_METHODS.has(req.method);

    if (unsafe && !skipCsrf) this.checkOrigin(req);

    if (isPublic) {
      if (unsafe && !skipCsrf && req.headers['x-requested-with'] !== 'clientflow') {
        throw new AppError(403, 'CSRF_FAILED', 'Missing request header. Reload the page and try again.');
      }
      return true;
    }

    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token) throw unauthorized();
    const session = await this.sessions.resolve(token);
    if (!session) throw unauthorized('Your session has expired. Sign in again.');

    if (unsafe && !skipCsrf) {
      const header = req.headers['x-csrf-token'];
      if (typeof header !== 'string' || !safeEqual(header, session.csrfToken)) {
        throw new AppError(
          403,
          'CSRF_FAILED',
          'Security token missing or invalid. Reload the page and try again.',
        );
      }
    }

    const allowAnyOrg = this.reflector.getAllAndOverride<boolean>('clientflow:no-org', targets) ?? false;
    if (!session.orgId || !session.role) {
      if (allowAnyOrg) {
        req.ctx = {
          userId: session.userId,
          userName: session.userName,
          orgId: '',
          role: 'readonly',
          sessionId: session.sessionId,
        };
        return true;
      }
      throw new AppError(403, 'NO_WORKSPACE', 'You are not a member of an active workspace.');
    }

    const roles =
      this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, targets) ??
      (unsafe ? (['owner', 'staff'] as Role[]) : (['owner', 'staff', 'readonly'] as Role[]));
    if (!roles.includes(session.role)) {
      throw forbidden(
        roles.length === 1 && roles[0] === 'owner'
          ? 'Only workspace owners can do this.'
          : ROLE_DENIED[session.role],
      );
    }

    req.ctx = {
      userId: session.userId,
      userName: session.userName,
      orgId: session.orgId,
      role: session.role,
      sessionId: session.sessionId,
    };
    return true;
  }

  private checkOrigin(req: AppRequest): void {
    const origin = req.headers.origin;
    if (!origin) return; // Non-browser clients (curl, tests) do not send Origin; CSRF token still applies.
    const allowed = new Set([new URL(config().appUrl).origin, new URL(config().apiInternalUrl).origin]);
    if (!allowed.has(origin)) {
      throw new AppError(403, 'CSRF_FAILED', 'Cross-origin request rejected.');
    }
  }
}

/** Route works for a signed-in user who has no active workspace (e.g. /auth/me, switching). */
export const AllowWithoutOrg = () => SetMetadata('clientflow:no-org', true);
