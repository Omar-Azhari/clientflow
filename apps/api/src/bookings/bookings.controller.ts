import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { DateTime } from 'luxon';
import { CurrentCtx, type Ctx } from '../common/context';
import { EnquiriesService } from '../crm/enquiries.service';
import { BookingsService } from './bookings.service';
import {
  CalendarQueryDto,
  CancelBookingDto,
  ConflictQueryDto,
  CreateBookingDto,
  RescheduleDto,
  UpdateBookingDto,
} from './bookings.dto';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('bookings')
@Controller()
export class BookingsController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly enquiries: EnquiriesService,
  ) {}

  @Get('calendar')
  async calendar(@CurrentCtx() ctx: Ctx, @Query() q: CalendarQueryDto) {
    const from = DateTime.fromISO(q.from).toISODate()!;
    const to = DateTime.fromISO(q.to).toISODate()!;
    const unbooked = await this.enquiries.unbookedEvents(ctx.orgId, from, to);
    return this.bookings.calendar(ctx, q.from, q.to, q.resourceId, unbooked);
  }

  /** Export upcoming bookings as an iCalendar file for Google/Apple/Outlook (one-way). */
  @Get('calendar.ics')
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="clientflow-bookings.ics"')
  ics(@CurrentCtx() ctx: Ctx) {
    return this.bookings.ics(ctx);
  }

  /** Live conflict and availability check used by the booking form before saving. */
  @Get('bookings/conflicts')
  conflicts(@CurrentCtx() ctx: Ctx, @Query() q: ConflictQueryDto) {
    return this.bookings.preview(ctx, q.resourceId, new Date(q.startsAt), new Date(q.endsAt), q.excludeId);
  }

  @Post('bookings')
  create(@CurrentCtx() ctx: Ctx, @Body() dto: CreateBookingDto) {
    return this.bookings.create(ctx, dto);
  }

  @Get('bookings/:id')
  detail(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string) {
    return this.bookings.detail(ctx, id);
  }

  @Patch('bookings/:id')
  update(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: UpdateBookingDto) {
    return this.bookings.update(ctx, id, dto);
  }

  @Post('bookings/:id/reschedule')
  @HttpCode(200)
  reschedule(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: RescheduleDto) {
    return this.bookings.reschedule(ctx, id, dto);
  }

  @Post('bookings/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentCtx() ctx: Ctx, @Param('id', uuid) id: string, @Body() dto: CancelBookingDto) {
    return this.bookings.cancel(ctx, id, dto.reason, dto.markEnquiryLost ?? false, async (tx, enquiryId) => {
      const enquiry = await this.enquiries.getRow(tx, ctx.orgId, enquiryId, true);
      if (enquiry.stage === 'booked') {
        await this.enquiries.applyStage(
          tx,
          ctx.orgId,
          enquiry,
          'lost',
          { type: 'user', ctx },
          `Booking cancelled: ${dto.reason}`,
        );
      }
    });
  }
}
