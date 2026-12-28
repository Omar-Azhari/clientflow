import { Controller, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public, SkipCsrf, type AppRequest } from '../common/context';
import { notFound } from '../common/errors';
import { PaymentsService } from './payments.service';

/**
 * Provider webhooks. Authenticated by signature over the raw request body
 * (not by session or CSRF token). Always answers fast: processing happens in
 * a job so a slow database never makes the provider retry needlessly.
 */
@ApiExcludeController()
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly payments: PaymentsService) {}

  @Post(':provider')
  @Public()
  @SkipCsrf()
  @HttpCode(200)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  receive(@Param('provider') provider: string, @Req() req: AppRequest) {
    if (provider !== 'simulator' && provider !== 'stripe') throw notFound('Webhook endpoint');
    return this.payments.ingest(provider, req.rawBody, req.headers);
  }
}
