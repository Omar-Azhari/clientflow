import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { userActor } from '../audit/audit.service';
import { CurrentCtx, type Ctx } from '../common/context';
import { badRequest } from '../common/errors';
import {
  ConvertQuoteDto,
  CreateQuoteDto,
  DeclineQuoteDto,
  QuoteListQueryDto,
  SaveQuoteDto,
  SendQuoteDto,
} from './quotes.dto';
import { QuotesService } from './quotes.service';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('quotes')
@Controller()
export class QuotesController {
  constructor(private readonly quotes: QuotesService) {}

  @Post('enquiries/:enquiryId/quotes')
  create(@CurrentCtx() ctx: Ctx, @Param('enquiryId', uuid) enquiryId: string, @Body() dto: CreateQuoteDto) {
    return this.quotes.createFromEnquiry(ctx, enquiryId, dto);
  }

  @Get('quotes')
  list(@CurrentCtx() ctx: Ctx, @Query() q: QuoteListQueryDto) {
    return this.quotes.list(ctx, q);
  }

  @Get('quotes/:id')
  detail(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.quotes.detail(ctx, id);
  }

  /** Save the draft. Totals are always computed here, never taken from the client. */
  @Put('quotes/:id/draft')
  save(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: SaveQuoteDto) {
    return this.quotes.saveDraft(ctx, id, dto);
  }

  @Post('quotes/:id/send')
  @HttpCode(200)
  send(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: SendQuoteDto) {
    return this.quotes.send(ctx, id, dto.expiresOn);
  }

  @Post('quotes/:id/reissue')
  @HttpCode(200)
  reissue(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: SendQuoteDto) {
    if (!dto.expiresOn) throw badRequest('EXPIRY_REQUIRED', 'Choose a new expiry date');
    return this.quotes.reissue(ctx, id, dto.expiresOn);
  }

  /** Record a decline the client gave by phone or email. */
  @Post('quotes/:id/decline')
  @HttpCode(200)
  async decline(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: DeclineQuoteDto) {
    await this.quotes.decline(id, ctx.orgId, dto.reason ?? null, userActor(ctx), ctx.requestId);
    return this.quotes.detail(ctx, id);
  }

  @Post('quotes/:id/convert')
  @HttpCode(200)
  convert(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: ConvertQuoteDto) {
    return this.quotes.convert(ctx, id, dto);
  }
}
