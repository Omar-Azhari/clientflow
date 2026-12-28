import { Controller, Get, Header, Param, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';
import type { Response } from 'express';
import { CurrentCtx, type Ctx } from '../common/context';
import { ReportsService } from './reports.service';

export class ReportRangeDto {
  /** First local date included (YYYY-MM-DD, studio timezone). */
  @IsOptional() @IsDateString({ strict: true }) from?: string;
  /** Last local date included. */
  @IsOptional() @IsDateString({ strict: true }) to?: string;
}

@ApiTags('reports')
@Controller()
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('today')
  today(@CurrentCtx() ctx: Ctx) {
    return this.reports.today(ctx);
  }

  @Get('reports/summary')
  summary(@CurrentCtx() ctx: Ctx, @Query() q: ReportRangeDto) {
    return this.reports.summary(ctx, q.from?.slice(0, 10), q.to?.slice(0, 10));
  }

  /** CSV export. Cells that could be read as spreadsheet formulas are neutralised. */
  @Get('exports/:kind.csv')
  @Header('Cache-Control', 'no-store')
  async export(
    @CurrentCtx() ctx: Ctx,
    @Param('kind') kind: string,
    @Query() q: ReportRangeDto,
    @Res() res: Response,
  ) {
    const { filename, body } = await this.reports.exportCsv(
      ctx,
      kind,
      q.from?.slice(0, 10),
      q.to?.slice(0, 10),
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(body);
  }
}
