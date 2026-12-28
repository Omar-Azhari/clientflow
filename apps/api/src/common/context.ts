import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Role } from '@clientflow/shared';
import type { Request } from 'express';
import { unauthorized } from './errors';

/** Authenticated request context. Every tenant query is filtered by `orgId`. */
export interface Ctx {
  userId: string;
  userName: string;
  orgId: string;
  role: Role;
  sessionId: string;
  requestId?: string;
}

/** `id` (the request id) is added to the request by pino-http. */
export interface AppRequest extends Request {
  ctx?: Ctx;
  rawBody?: Buffer;
}

export const IS_PUBLIC = 'clientflow:public';
export const ROLES_KEY = 'clientflow:roles';
export const SKIP_CSRF = 'clientflow:skip-csrf';

/** Route needs no session (sign-in, portal, webhooks, health). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * Roles allowed to call the route. Without this decorator, safe methods (GET)
 * are open to every member and unsafe methods require owner or staff.
 */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

/** Only for machine-to-machine routes authenticated another way (webhook signatures). */
export const SkipCsrf = () => SetMetadata(SKIP_CSRF, true);

export const CurrentCtx = createParamDecorator((_data: unknown, context: ExecutionContext): Ctx => {
  const req = context.switchToHttp().getRequest<AppRequest>();
  if (!req.ctx) throw unauthorized();
  return { ...req.ctx, requestId: req.id === undefined ? undefined : String(req.id) };
});
