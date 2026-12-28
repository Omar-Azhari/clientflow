import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { MeResponse } from '@clientflow/shared';
import type { Response } from 'express';
import { Public, type AppRequest } from '../common/context';
import { unauthorized } from '../common/errors';
import { AcceptInviteDto, LoginDto, SignupDto, SwitchOrgDto } from './auth.dto';
import { AllowWithoutOrg } from './auth.guard';
import { AuthService } from './auth.service';
import { SESSION_COOKIE, SessionService } from './session.service';

const AUTH_LIMIT = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
  ) {}

  @Public()
  @Throttle(AUTH_LIMIT)
  @Post('signup')
  async signup(@Body() dto: SignupDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const grant = await this.auth.signup(dto, req.headers['user-agent']);
    this.sessions.setCookie(res, grant.token, grant.expiresAt);
    return { ok: true };
  }

  @Public()
  @Throttle(AUTH_LIMIT)
  @HttpCode(200)
  @Post('login')
  async login(@Body() dto: LoginDto, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const grant = await this.auth.login(dto, req.headers['user-agent']);
    this.sessions.setCookie(res, grant.token, grant.expiresAt);
    return { ok: true };
  }

  @AllowWithoutOrg()
  @HttpCode(200)
  @Post('logout')
  async logout(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    if (req.ctx) await this.sessions.revoke(req.ctx.sessionId);
    this.sessions.clearCookie(res);
    return { ok: true };
  }

  @AllowWithoutOrg()
  @Get('me')
  async me(@Req() req: AppRequest): Promise<MeResponse> {
    const session = await this.sessions.resolve(String(req.cookies?.[SESSION_COOKIE] ?? ''));
    if (!session) throw unauthorized();
    return this.auth.me(session);
  }

  @AllowWithoutOrg()
  @HttpCode(200)
  @Post('switch-organization')
  async switch(@Body() dto: SwitchOrgDto, @Req() req: AppRequest) {
    const session = await this.sessions.resolve(String(req.cookies?.[SESSION_COOKIE] ?? ''));
    if (!session) throw unauthorized();
    await this.auth.switchOrganization(session, dto.organizationId);
    return { ok: true };
  }

  @Public()
  @Get('invites/:token')
  describeInvite(@Param('token') token: string) {
    return this.auth.describeInvite(token);
  }

  @Public()
  @Throttle(AUTH_LIMIT)
  @Post('invites/:token/accept')
  async acceptInvite(
    @Param('token') token: string,
    @Body() dto: AcceptInviteDto,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const grant = await this.auth.acceptInvite(token, dto, req.headers['user-agent']);
    this.sessions.setCookie(res, grant.token, grant.expiresAt);
    return { ok: true };
  }
}
