import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentCtx, type Ctx } from '../common/context';
import { CreateInvoiceDto, InvoiceListQueryDto, ManualPaymentDto, VoidInvoiceDto } from './invoices.dto';
import { InvoicesService } from './invoices.service';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('invoices')
@Controller('invoices')
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  list(@CurrentCtx() ctx: Ctx, @Query() q: InvoiceListQueryDto) {
    return this.invoices.list(ctx, q);
  }

  @Post()
  create(@CurrentCtx() ctx: Ctx, @Body() dto: CreateInvoiceDto) {
    return this.invoices.create(ctx, dto);
  }

  @Get(':id')
  detail(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.invoices.detail(ctx, id);
  }

  @Post(':id/issue')
  @HttpCode(200)
  issue(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.invoices.issue(ctx, id);
  }

  @Post(':id/void')
  @HttpCode(200)
  void(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: VoidInvoiceDto) {
    return this.invoices.void(ctx, id, dto.reason);
  }

  /** Record money received outside ClientFlow (bank transfer, cash). */
  @Post(':id/payments')
  recordPayment(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: ManualPaymentDto) {
    return this.invoices.recordManualPayment(ctx, id, dto);
  }

  @Post(':id/remind')
  @HttpCode(200)
  remind(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.invoices.remind(ctx, id);
  }
}
