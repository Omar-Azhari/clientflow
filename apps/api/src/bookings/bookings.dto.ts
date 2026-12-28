import { IsBoolean, IsIn, IsISO8601, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';

export class CreateBookingDto {
  @IsOptional() @IsUUID() enquiryId?: string | null;
  @IsUUID() clientId: string;
  @IsUUID() resourceId: string;
  @IsString() @Length(1, 160) title: string;
  @IsISO8601({ strict: true }) startsAt: string;
  @IsISO8601({ strict: true }) endsAt: string;
  /** IANA zone the times are shown in (the venue's zone). Defaults to the organisation's. */
  @IsOptional() @IsString() @Length(3, 64) timezone?: string;
  @IsOptional() @IsString() @MaxLength(200) venue?: string | null;
  @IsOptional() @IsIn(['tentative', 'confirmed']) status?: 'tentative' | 'confirmed';
  @IsOptional() @IsString() @MaxLength(4000) internalNotes?: string | null;
  /** Book even if outside the resource's working hours or over blocked time (overlaps are never allowed). */
  @IsOptional() @IsBoolean() allowOutsideAvailability?: boolean;
}

export class UpdateBookingDto {
  @IsOptional() @IsString() @Length(1, 160) title?: string;
  @IsOptional() @IsString() @MaxLength(200) venue?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) internalNotes?: string | null;
  @IsOptional() @IsIn(['tentative', 'confirmed']) status?: 'tentative' | 'confirmed';
}

export class RescheduleDto {
  @IsISO8601({ strict: true }) startsAt: string;
  @IsISO8601({ strict: true }) endsAt: string;
  @IsOptional() @IsUUID() resourceId?: string;
  @IsOptional() @IsString() @Length(3, 64) timezone?: string;
  @IsString() @Length(1, 500) reason: string;
  @IsOptional() @IsBoolean() allowOutsideAvailability?: boolean;
}

export class CancelBookingDto {
  @IsString() @Length(1, 500) reason: string;
  /** Also mark the enquiry as lost (the client is not rebooking). */
  @IsOptional() @IsBoolean() markEnquiryLost?: boolean;
}

export class CalendarQueryDto {
  @IsISO8601({ strict: true }) from: string;
  @IsISO8601({ strict: true }) to: string;
  @IsOptional() @IsUUID() resourceId?: string;
}

export class ConflictQueryDto {
  @IsUUID() resourceId: string;
  @IsISO8601({ strict: true }) startsAt: string;
  @IsISO8601({ strict: true }) endsAt: string;
  @IsOptional() @IsUUID() excludeId?: string;
}
