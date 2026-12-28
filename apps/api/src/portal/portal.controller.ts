import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsIn } from 'class-validator';
import { config } from '../config';
import { Public, type AppRequest } from '../common/context';
import { PaymentsService, type SimulatorScenario } from '../payments/payments.service';
import { AcceptQuoteDto, PortalDeclineDto } from '../quoting/quotes.dto';
import { PortalService } from './portal.service';

const uuid = new ParseUUIDPipe({ version: '4' });

export class SimulateDto {
  @IsIn(['succeed', 'fail', 'expire', 'duplicate', 'reordered', 'mismatch'])
  scenario: SimulatorScenario;
}

/**
 * Public client portal, authorised only by the opaque link token in the path.
 * Unknown tokens answer 404; expired or revoked ones answer 410 so the page
 * can explain what happened.
 */
@ApiTags('portal')
@Controller('portal/:token')
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000 } })
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    private readonly payments: PaymentsService,
  ) {}

  @Get()
  async view(@Param('token') token: string) {
    return this.portal.view(await this.portal.resolve(token));
  }

  @Post('quotes/:quoteId/accept')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async accept(
    @Param('token') token: string,
    @Param('quoteId', uuid) quoteId: string,
    @Body() dto: AcceptQuoteDto,
    @Req() req: AppRequest,
  ) {
    const link = await this.portal.resolve(token);
    return this.portal.accept(link, quoteId, dto, { ip: req.ip, userAgent: req.headers['user-agent'] });
  }

  @Post('quotes/:quoteId/decline')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async decline(
    @Param('token') token: string,
    @Param('quoteId', uuid) quoteId: string,
    @Body() dto: PortalDeclineDto,
  ) {
    return this.portal.decline(await this.portal.resolve(token), quoteId, dto.reason);
  }

  @Post('invoices/:invoiceId/checkout')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async checkout(@Param('token') token: string, @Param('invoiceId', uuid) invoiceId: string) {
    const link = await this.portal.resolve(token);
    return this.payments.startCheckout(link, invoiceId, `${config().appUrl}/portal/${token}`);
  }

  /** Simulated checkout page data. Only exists for simulator attempts on this link's project. */
  @Get('payments/:attemptId')
  async attempt(@Param('token') token: string, @Param('attemptId', uuid) attemptId: string) {
    return this.payments.simulatorView(await this.portal.resolve(token), attemptId);
  }

  @Post('payments/:attemptId/simulate')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async simulate(
    @Param('token') token: string,
    @Param('attemptId', uuid) attemptId: string,
    @Body() dto: SimulateDto,
  ) {
    return this.payments.simulate(await this.portal.resolve(token), attemptId, dto.scenario);
  }
}
