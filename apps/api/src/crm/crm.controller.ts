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
import { CurrentCtx, type Ctx } from '../common/context';
import { ClientsService } from './clients.service';
import {
  ClientInputDto,
  ClientListQueryDto,
  CompleteFollowUpDto,
  CompleteProjectDto,
  ContactDto,
  CreateEnquiryDto,
  EnquiryListQueryDto,
  FollowUpDto,
  NoteDto,
  ParseEmailDto,
  TransitionDto,
  UpdateClientDto,
  UpdateEnquiryDto,
} from './crm.dto';
import { EnquiriesService } from './enquiries.service';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('clients')
@Controller('clients')
export class ClientsController {
  constructor(
    private readonly clients: ClientsService,
    private readonly enquiries: EnquiriesService,
  ) {}

  @Get()
  list(@CurrentCtx() ctx: Ctx, @Query() q: ClientListQueryDto) {
    return this.clients.list(ctx, q);
  }

  @Post()
  async create(@CurrentCtx() ctx: Ctx, @Body() dto: ClientInputDto) {
    const row = await this.clients.create(ctx, dto);
    return this.detail(ctx, row.id);
  }

  @Get(':id')
  detail(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.clients.detail(ctx, id, async (where) => (await this.enquiries.query(ctx.orgId, where)).rows);
  }

  @Patch(':id')
  async update(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: UpdateClientDto) {
    await this.clients.update(ctx, id, dto);
    return this.detail(ctx, id);
  }

  @Post(':id/contacts')
  addContact(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: ContactDto) {
    return this.clients.addContact(ctx, id, dto);
  }

  @Put(':id/contacts/:contactId')
  @HttpCode(204)
  updateContact(
    @CurrentCtx() ctx: Ctx,
    @Param('id', uuid) id: string,
    @Param('contactId', uuid) contactId: string,
    @Body() dto: ContactDto,
  ) {
    return this.clients.updateContact(ctx, id, contactId, dto);
  }

  @Delete(':id/contacts/:contactId')
  @HttpCode(204)
  removeContact(
    @CurrentCtx() ctx: Ctx,
    @Param('id', uuid) id: string,
    @Param('contactId', uuid) contactId: string,
  ) {
    return this.clients.removeContact(ctx, id, contactId);
  }
}

@ApiTags('enquiries')
@Controller('enquiries')
export class EnquiriesController {
  constructor(private readonly enquiries: EnquiriesService) {}

  @Get()
  list(@CurrentCtx() ctx: Ctx, @Query() q: EnquiryListQueryDto) {
    return this.enquiries.list(ctx, q);
  }

  @Post()
  create(@CurrentCtx() ctx: Ctx, @Body() dto: CreateEnquiryDto) {
    return this.enquiries.create(ctx, dto);
  }

  /** Suggest enquiry fields from a pasted email. Nothing is saved. */
  @Post('parse-email')
  @HttpCode(200)
  parseEmail(@CurrentCtx() ctx: Ctx, @Body() dto: ParseEmailDto) {
    return this.enquiries.parseEmail(ctx, dto.text);
  }

  @Get(':id')
  detail(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.enquiries.detail(ctx, id);
  }

  @Patch(':id')
  update(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: UpdateEnquiryDto) {
    return this.enquiries.update(ctx, id, dto);
  }

  @Post(':id/stage')
  @HttpCode(200)
  transition(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: TransitionDto) {
    return this.enquiries.transition(ctx, id, dto);
  }

  @Post(':id/notes')
  addNote(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: NoteDto) {
    return this.enquiries.addNote(ctx, id, dto.body);
  }

  @Post(':id/follow-up')
  @HttpCode(200)
  followUp(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: FollowUpDto) {
    return this.enquiries.scheduleFollowUp(ctx, id, dto);
  }

  @Post(':id/follow-up/complete')
  @HttpCode(200)
  completeFollowUp(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: CompleteFollowUpDto) {
    return this.enquiries.completeFollowUp(ctx, id, dto.note);
  }

  @Post(':id/follow-up/email')
  @HttpCode(200)
  emailFollowUp(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.enquiries.emailFollowUp(ctx, id);
  }

  @Post(':id/complete')
  @HttpCode(200)
  complete(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: CompleteProjectDto) {
    return this.enquiries.complete(ctx, id, dto.note);
  }
}
