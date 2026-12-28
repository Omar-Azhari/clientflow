import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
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
  ValidateNested,
} from 'class-validator';
import { QUOTE_STATUSES } from '@clientflow/shared';
import { PageQueryDto } from '../common/validation';

export class QuoteItemDto {
  @IsOptional() @IsUUID() serviceId?: string | null;
  @IsString() @Length(1, 300) description: string;
  @IsOptional() @IsString() @MaxLength(2000) details?: string | null;
  /** Hundredths: 1.5 hours = 150. */
  @IsInt() @Min(1) @Max(1_000_000) quantityX100: number;
  @IsString() @Length(1, 20) unitLabel: string;
  @IsInt() @Min(0) @Max(1_000_000_000) unitPriceMinor: number;
  @IsBoolean() taxable: boolean;
}

export class CreateQuoteDto {
  @IsOptional() @IsString() @Length(1, 160) title?: string;
  /** Services or packages to start the draft with. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('4', { each: true }) serviceIds?: string[];
}

export class SaveQuoteDto {
  @IsString() @Length(1, 160) title: string;
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => QuoteItemDto)
  items: QuoteItemDto[];
  @IsIn(['none', 'percent', 'fixed']) discountType: 'none' | 'percent' | 'fixed';
  /** Basis points for percent, minor units for fixed. */
  @IsInt() @Min(0) @Max(1_000_000_000) discountValue: number;
  @IsIn(['none', 'percent', 'fixed']) depositType: 'none' | 'percent' | 'fixed';
  @IsInt() @Min(0) @Max(1_000_000_000) depositValue: number;
  @IsInt() @Min(0) @Max(90) depositDueDays: number;
  /** Calendar date in the organisation's timezone. The proposal can be accepted until the end of that day. */
  @IsOptional() @IsDateString({ strict: true }) expiresOn?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) notesToClient?: string | null;
  @IsOptional() @IsString() @MaxLength(8000) terms?: string | null;
  /** Optimistic concurrency: the version the editor loaded. */
  @IsOptional() @IsInt() @Min(1) expectedVersion?: number;
}

export class SendQuoteDto {
  @IsOptional() @IsDateString({ strict: true }) expiresOn?: string;
}

export class DeclineQuoteDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class ConvertQuoteDto {
  @IsUUID() resourceId: string;
  @IsISO8601({ strict: true }) startsAt: string;
  @IsISO8601({ strict: true }) endsAt: string;
  @IsOptional() @IsString() @Length(3, 64) timezone?: string;
  @IsOptional() @IsString() @MaxLength(200) venue?: string | null;
  @IsOptional() @IsString() @MaxLength(160) title?: string;
  @IsOptional() @IsString() @MaxLength(4000) internalNotes?: string | null;
  @IsOptional() @IsBoolean() allowOutsideAvailability?: boolean;
}

export class QuoteListQueryDto extends PageQueryDto {
  @IsOptional() @IsIn([...QUOTE_STATUSES, 'open']) status?: string;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class AcceptQuoteDto {
  @IsInt() @Min(1) version: number;
  /** Hash of the content the client was shown; acceptance is refused if it no longer matches. */
  @IsString() @Length(64, 64) contentHash: string;
  @IsString() @Length(2, 120) signerName: string;
  @IsBoolean() confirm: boolean;
}

export class PortalDeclineDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
