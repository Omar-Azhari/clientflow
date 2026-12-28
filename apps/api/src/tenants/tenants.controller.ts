import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { CurrentCtx, Roles, type Ctx } from '../common/context';
import { PageQueryDto } from '../common/validation';
import { EmailService } from '../notifications/email.service';
import { RemindersService } from '../notifications/reminders.service';
import { CatalogService } from './catalog.service';
import { BRAND_PALETTE, OrganizationService } from './organization.service';
import { TeamService } from './team.service';
import {
  AutomationRuleDto,
  AvailabilityBlockDto,
  ChangeRoleDto,
  InviteDto,
  ResourceDto,
  ServiceDto,
  TemplateDto,
  UpdateOrganizationDto,
} from './tenants.dto';

const uuid = new ParseUUIDPipe({ version: '4' });

class ServiceListQuery {
  @IsOptional() @IsIn(['true', 'false']) includeInactive?: 'true' | 'false';
}

class AuditQueryDto extends PageQueryDto {
  @IsOptional() @IsString() @MaxLength(40) entityType?: string;
  @IsOptional() @IsString() @MaxLength(40) entityId?: string;
  @IsOptional() @IsString() @MaxLength(60) action?: string;
}

@ApiTags('settings')
@Controller('settings')
export class SettingsController {
  constructor(
    private readonly organizations: OrganizationService,
    private readonly team: TeamService,
    private readonly catalog: CatalogService,
    private readonly email: EmailService,
    private readonly reminders: RemindersService,
    private readonly audit: AuditService,
  ) {}

  @Get('organization')
  organization(@CurrentCtx() ctx: Ctx) {
    return this.organizations.getSettings(ctx.orgId);
  }

  @Get('brand-palette')
  palette() {
    return BRAND_PALETTE;
  }

  @Roles('owner')
  @Patch('organization')
  updateOrganization(@CurrentCtx() ctx: Ctx, @Body() dto: UpdateOrganizationDto) {
    return this.organizations.update(ctx, dto);
  }

  // Team
  @Get('team')
  teamList(@CurrentCtx() ctx: Ctx) {
    return this.team.list(ctx);
  }

  @Roles('owner')
  @Post('team/invites')
  invite(@CurrentCtx() ctx: Ctx, @Body() dto: InviteDto) {
    return this.team.invite(ctx, dto.email, dto.role);
  }

  @Roles('owner')
  @Delete('team/invites/:id')
  @HttpCode(204)
  revokeInvite(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.team.revokeInvite(ctx, id);
  }

  @Roles('owner')
  @Patch('team/members/:id')
  @HttpCode(204)
  changeRole(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: ChangeRoleDto) {
    return this.team.changeRole(ctx, id, dto.role);
  }

  @Roles('owner')
  @Delete('team/members/:id')
  @HttpCode(204)
  removeMember(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.team.remove(ctx, id);
  }

  // Services and packages
  @Get('services')
  services(@CurrentCtx() ctx: Ctx, @Query() q: ServiceListQuery) {
    return this.catalog.listServices(ctx, q.includeInactive === 'true');
  }

  @Roles('owner')
  @Post('services')
  createService(@CurrentCtx() ctx: Ctx, @Body() dto: ServiceDto) {
    return this.catalog.saveService(ctx, dto);
  }

  @Roles('owner')
  @Put('services/:id')
  updateService(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: ServiceDto) {
    return this.catalog.saveService(ctx, dto, id);
  }

  // Resources and availability
  @Get('resources')
  resources(@CurrentCtx() ctx: Ctx) {
    return this.catalog.listResources(ctx.orgId);
  }

  @Roles('owner')
  @Post('resources')
  createResource(@CurrentCtx() ctx: Ctx, @Body() dto: ResourceDto) {
    return this.catalog.saveResource(ctx, dto);
  }

  @Roles('owner')
  @Put('resources/:id')
  updateResource(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: ResourceDto) {
    return this.catalog.saveResource(ctx, dto, id);
  }

  @Get('availability-blocks')
  blocks(@CurrentCtx() ctx: Ctx) {
    return this.catalog.upcomingBlocks(ctx);
  }

  @Post('availability-blocks')
  addBlock(@CurrentCtx() ctx: Ctx, @Body() dto: AvailabilityBlockDto) {
    return this.catalog.addBlock(ctx, dto);
  }

  @Delete('availability-blocks/:id')
  @HttpCode(204)
  removeBlock(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.catalog.removeBlock(ctx, id);
  }

  // Email templates
  @Get('templates')
  templates(@CurrentCtx() ctx: Ctx) {
    return this.email.listTemplates(ctx);
  }

  @Roles('owner')
  @Put('templates/:key')
  updateTemplate(@CurrentCtx() ctx: Ctx, @Param('key') key: string, @Body() dto: TemplateDto) {
    return this.email.updateTemplate(ctx, key, dto.subject, dto.body);
  }

  @Post('templates/preview')
  @HttpCode(200)
  async previewTemplate(@CurrentCtx() ctx: Ctx, @Body() dto: TemplateDto) {
    const org = await this.organizations.getSettings(ctx.orgId);
    return this.email.preview(dto.subject, dto.body, org.portalDisplayName || org.name);
  }

  // Automation rules
  @Get('automations')
  automations(@CurrentCtx() ctx: Ctx) {
    return this.reminders.listRules(ctx);
  }

  @Roles('owner')
  @Post('automations')
  createAutomation(@CurrentCtx() ctx: Ctx, @Body() dto: AutomationRuleDto) {
    return this.reminders.saveRule(ctx, dto);
  }

  @Roles('owner')
  @Put('automations/:id')
  updateAutomation(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: AutomationRuleDto) {
    return this.reminders.saveRule(ctx, dto, id);
  }

  // Audit log
  @Get('audit')
  auditLog(@CurrentCtx() ctx: Ctx, @Query() q: AuditQueryDto) {
    return this.audit.list(ctx, q);
  }
}
