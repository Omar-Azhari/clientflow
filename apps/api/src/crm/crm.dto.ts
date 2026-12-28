import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ENQUIRY_SOURCES, ENQUIRY_STAGES, EVENT_TYPES } from '@clientflow/shared';
import { PageQueryDto } from '../common/validation';

export class ClientInputDto {
  @IsString() @Length(1, 160) name: string;
  @IsOptional() @IsEmail() @MaxLength(254) email?: string | null;
  @IsOptional() @IsString() @MaxLength(40) phone?: string | null;
  @IsOptional() @IsString() @MaxLength(160) company?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) notes?: string | null;
}

export class UpdateClientDto {
  @IsOptional() @IsString() @Length(1, 160) name?: string;
  @IsOptional() @IsEmail() @MaxLength(254) email?: string | null;
  @IsOptional() @IsString() @MaxLength(40) phone?: string | null;
  @IsOptional() @IsString() @MaxLength(160) company?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) notes?: string | null;
  @IsOptional() @IsBoolean() archived?: boolean;
}

export class ContactDto {
  @IsString() @Length(1, 160) name: string;
  @IsOptional() @IsEmail() @MaxLength(254) email?: string | null;
  @IsOptional() @IsString() @MaxLength(40) phone?: string | null;
  @IsIn(['primary', 'partner', 'planner', 'assistant', 'billing', 'other']) role: string;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

export class ClientListQueryDto extends PageQueryDto {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsIn(['active', 'archived', 'all']) status?: 'active' | 'archived' | 'all';
}

export class CreateEnquiryDto {
  /** Use an existing client… */
  @ValidateIf((o: CreateEnquiryDto) => !o.client)
  @IsUUID()
  clientId?: string;

  /** …or create one. A matching email reuses the existing client. */
  @ValidateIf((o: CreateEnquiryDto) => !o.clientId)
  @ValidateNested()
  @Type(() => ClientInputDto)
  client?: ClientInputDto;

  @IsString() @Length(1, 160) title: string;
  @IsIn(EVENT_TYPES) eventType: string;
  @IsOptional() @IsDateString({ strict: true }) eventDate?: string | null;
  @IsOptional() @IsString() @MaxLength(200) venue?: string | null;
  @IsOptional() @IsInt() @Min(0) @Max(100_000) guestCount?: number | null;
  @IsIn(ENQUIRY_SOURCES) source: string;
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) estimatedValueMinor?: number | null;
  @IsOptional() @IsString() @MaxLength(8000) message?: string | null;
  @IsOptional() @IsUUID() ownerUserId?: string | null;
  @IsOptional() @IsString() @MaxLength(200) nextStep?: string | null;
  @IsOptional() @IsISO8601({ strict: true }) nextFollowUpAt?: string | null;
}

export class UpdateEnquiryDto {
  @IsOptional() @IsString() @Length(1, 160) title?: string;
  @IsOptional() @IsIn(EVENT_TYPES) eventType?: string;
  @IsOptional() @IsDateString({ strict: true }) eventDate?: string | null;
  @IsOptional() @IsString() @MaxLength(200) venue?: string | null;
  @IsOptional() @IsInt() @Min(0) @Max(100_000) guestCount?: number | null;
  @IsOptional() @IsIn(ENQUIRY_SOURCES) source?: string;
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) estimatedValueMinor?: number | null;
  @IsOptional() @IsString() @MaxLength(8000) message?: string | null;
  @IsOptional() @IsUUID() ownerUserId?: string | null;
  @IsOptional() @IsString() @MaxLength(200) nextStep?: string | null;
}

export class TransitionDto {
  @IsIn(ENQUIRY_STAGES) toStage: (typeof ENQUIRY_STAGES)[number];
  /** Optimistic concurrency: the stage the user saw. A mismatch returns 409. */
  @IsOptional() @IsIn(ENQUIRY_STAGES) expectedStage?: (typeof ENQUIRY_STAGES)[number];
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class NoteDto {
  @IsString() @Length(1, 4000) body: string;
}

export class FollowUpDto {
  @IsISO8601({ strict: true }) at: string;
  @IsOptional() @IsString() @MaxLength(200) nextStep?: string;
}

export class CompleteFollowUpDto {
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

export class ParseEmailDto {
  @IsString() @Length(10, 20_000) text: string;
}

export class CompleteProjectDto {
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

export class EnquiryListQueryDto extends PageQueryDto {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  /** Comma-separated stages. */
  @IsOptional() @IsString() @MaxLength(100) stage?: string;
  @IsOptional() @IsIn(ENQUIRY_SOURCES) source?: string;
  @IsOptional() @IsString() @MaxLength(40) owner?: string;
  @IsOptional() @IsDateString({ strict: true }) eventFrom?: string;
  @IsOptional() @IsDateString({ strict: true }) eventTo?: string;
  @IsOptional() @IsIn(['true', 'false']) followUpDue?: 'true' | 'false';
  @IsOptional()
  @IsIn(['created_desc', 'event_asc', 'value_desc', 'activity_desc', 'follow_up_asc'])
  sort?: string;
  @IsOptional() @IsIn(['table', 'board']) view?: 'table' | 'board';
}
