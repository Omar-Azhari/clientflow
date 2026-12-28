import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import { AuditService, userActor } from '../audit/audit.service';
import { config } from '../config';
import { CurrentCtx, Roles, type Ctx } from '../common/context';
import { badRequest } from '../common/errors';
import { PageQueryDto } from '../common/validation';
import { DB, type Db } from '../db/db.module';
import { ClockService } from '../infra/clock.service';
import { EmailService } from '../notifications/email.service';
import { RemindersService } from '../notifications/reminders.service';
import { PortalTokenService } from '../portal/portal-token.service';
import { EnquiriesService } from '../crm/enquiries.service';
import { OpsService } from './ops.service';
import { Inject } from '@nestjs/common';

const uuid = new ParseUUIDPipe({ version: '4' });

export class JobListQueryDto extends PageQueryDto {
  @IsOptional() @IsIn(['pending', 'running', 'done', 'dead']) status?: string;
}

export class OutboxQueryDto extends PageQueryDto {
  @IsOptional() @IsIn(['queued', 'previewed', 'sent', 'failed']) status?: string;
  @IsOptional() @IsString() relatedType?: string;
  @IsOptional() @IsUUID('4') relatedId?: string;
}

export class ReminderQueryDto extends PageQueryDto {
  @IsOptional() @IsIn(['scheduled', 'sent', 'skipped', 'cancelled']) status?: string;
}

export class AdvanceClockDto {
  /** Hours to move the demo clock forward (up to 90 days). */
  @Type(() => Number) @IsInt() @Min(1) @Max(24 * 90) hours: number;
}

@ApiTags('operations')
@Controller()
export class SystemController {
  constructor(
    private readonly ops: OpsService,
    private readonly email: EmailService,
    private readonly reminders: RemindersService,
  ) {}

  @Get('ops/jobs')
  jobs(@CurrentCtx() ctx: Ctx, @Query() q: JobListQueryDto) {
    return this.ops.jobs(ctx, q);
  }

  @Post('ops/jobs/:id/retry')
  @HttpCode(200)
  @Roles('owner')
  retry(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.ops.retryJob(ctx, id);
  }

  @Get('ops/webhooks')
  webhooks(@CurrentCtx() ctx: Ctx, @Query() q: PageQueryDto) {
    return this.ops.webhooks(ctx, q);
  }

  /** Email outbox: every message the studio's workspace has generated, with delivery status. */
  @Get('outbox')
  outbox(@CurrentCtx() ctx: Ctx, @Query() q: OutboxQueryDto) {
    return this.email.list(ctx, q);
  }

  @Get('outbox/:id')
  message(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.email.get(ctx, id);
  }

  @Get('reminders')
  listReminders(@CurrentCtx() ctx: Ctx, @Query() q: ReminderQueryDto) {
    return this.reminders.list(ctx, q);
  }

  @Delete('reminders/:id')
  @HttpCode(204)
  async cancelReminder(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    await this.reminders.cancel(ctx, id);
  }
}

/** Portal link management for staff (copy a fresh link, or switch all links off). */
@ApiTags('portal')
@Controller('enquiries/:id/portal-links')
export class PortalLinksController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tokens: PortalTokenService,
    private readonly enquiries: EnquiriesService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  async issue(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.db.transaction(async (tx) => {
      const enquiry = await this.enquiries.getRow(tx, ctx.orgId, id);
      const link = await this.tokens.issue(tx, {
        organizationId: ctx.orgId,
        clientId: enquiry.clientId,
        enquiryId: id,
        createdBy: ctx.userId,
      });
      await this.audit.record(tx, {
        organizationId: ctx.orgId,
        actor: userActor(ctx),
        action: 'portal.link_created',
        entityType: 'enquiry',
        entityId: id,
        enquiryId: id,
        summary: 'Created a client portal link to share manually',
        requestId: ctx.requestId,
      });
      return { url: link.url, expiresAt: link.expiresAt };
    });
  }

  @Post('revoke')
  @HttpCode(200)
  async revoke(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    await this.enquiries.getRow(this.db, ctx.orgId, id);
    return { revoked: await this.tokens.revokeAll(ctx, id) };
  }
}

/**
 * Demo controls (DEMO_MODE only): move the business clock forward so due
 * dates and reminders arrive during a presentation, and run due jobs on
 * demand. The offset applies to the whole installation, so it is restricted
 * to owners and disabled outside demo mode.
 */
@ApiTags('demo')
@Controller('demo')
export class DemoController {
  constructor(
    private readonly clock: ClockService,
    private readonly ops: OpsService,
    private readonly audit: AuditService,
    @Inject(DB) private readonly db: Db,
  ) {}

  private assertDemo(): void {
    if (!config().demoMode)
      throw badRequest('DEMO_DISABLED', 'Demo controls are disabled on this installation.');
  }

  @Get('clock')
  async getClock() {
    const now = await this.clock.refresh(true);
    return {
      demoMode: config().demoMode,
      now,
      offsetMs: this.clock.offset,
      paymentProvider: config().paymentProvider,
      emailProvider: config().emailProvider,
    };
  }

  @Post('clock/advance')
  @HttpCode(200)
  @Roles('owner')
  async advance(@CurrentCtx() ctx: Ctx, @Body() dto: AdvanceClockDto) {
    this.assertDemo();
    await this.clock.refresh(true);
    const offset = this.clock.offset + dto.hours * 3_600_000;
    if (offset > 365 * 86_400_000)
      throw badRequest('CLOCK_LIMIT', 'The demo clock can run at most a year ahead. Reset it first.');
    await this.clock.setOffset(offset);
    await this.audit.record(this.db, {
      organizationId: ctx.orgId,
      actor: userActor(ctx),
      action: 'demo.clock_advanced',
      entityType: 'system',
      summary: `Moved the demo clock forward ${dto.hours} hour${dto.hours === 1 ? '' : 's'}`,
      requestId: ctx.requestId,
    });
    const ran = await this.ops.runDue();
    return { now: this.clock.now(), offsetMs: offset, jobsRun: ran.processed };
  }

  @Post('clock/reset')
  @HttpCode(200)
  @Roles('owner')
  async reset(@CurrentCtx() ctx: Ctx) {
    this.assertDemo();
    await this.clock.setOffset(0);
    await this.audit.record(this.db, {
      organizationId: ctx.orgId,
      actor: userActor(ctx),
      action: 'demo.clock_reset',
      entityType: 'system',
      summary: 'Reset the demo clock to real time',
      requestId: ctx.requestId,
    });
    return { now: this.clock.now(), offsetMs: 0 };
  }

  @Post('jobs/run')
  @HttpCode(200)
  async runJobs() {
    this.assertDemo();
    return this.ops.runDue();
  }
}
