import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class UpdateOrganizationDto {
  @IsOptional() @IsString() @Length(2, 120) name?: string;
  @IsOptional() @IsString() @Length(3, 64) timezone?: string;
  @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
  @IsOptional() @IsEmail() @MaxLength(254) email?: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsString() @MaxLength(200) website?: string;
  @IsOptional() @IsString() @Length(1, 20) taxLabel?: string;
  /** Basis points: 1000 = 10%. */
  @IsOptional() @IsInt() @Min(0) @Max(10000) taxRateBps?: number;
  @IsOptional() @IsIn(['exclusive', 'inclusive']) taxMode?: 'exclusive' | 'inclusive';
  @IsOptional() @IsString() @MaxLength(60) taxRegistration?: string;
  @IsOptional() @IsIn(['half_up', 'half_even']) roundingMode?: 'half_up' | 'half_even';
  @IsOptional() @Matches(/^[A-Z0-9-]{1,8}$/) quotePrefix?: string;
  @IsOptional() @Matches(/^[A-Z0-9-]{1,8}$/) invoicePrefix?: string;
  @IsOptional() @IsInt() @Min(0) @Max(10000) defaultDepositBps?: number;
  @IsOptional() @IsInt() @Min(0) @Max(90) depositDueDays?: number;
  @IsOptional() @IsInt() @Min(0) @Max(180) balanceDueDaysBeforeEvent?: number;
  @IsOptional() @IsInt() @Min(1) @Max(180) quoteValidityDays?: number;
  @IsOptional() @IsInt() @Min(0) @Max(120) paymentTermsDays?: number;
  @IsOptional() @Matches(/^#[0-9A-F]{6}$/) brandColor?: string;
  @IsOptional() @IsString() @MaxLength(120) portalDisplayName?: string;
  @IsOptional() @IsString() @MaxLength(600) portalIntro?: string;
  @IsOptional() @IsString() @MaxLength(2000) cancellationPolicy?: string;
  @IsOptional() @IsString() @MaxLength(4000) defaultTerms?: string;
}

export class InviteDto {
  @IsEmail() @MaxLength(254) email: string;
  @IsIn(['owner', 'staff', 'readonly']) role: 'owner' | 'staff' | 'readonly';
}

export class ChangeRoleDto {
  @IsIn(['owner', 'staff', 'readonly']) role: 'owner' | 'staff' | 'readonly';
}

export class ServiceDto {
  @IsString() @Length(1, 120) name: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsIn(['service', 'package']) kind: 'service' | 'package';
  @IsString() @Length(1, 20) unitLabel: string;
  @IsInt() @Min(0) @Max(1_000_000_000) unitPriceMinor: number;
  @IsInt() @Min(1) @Max(100_000) defaultQuantityX100: number;
  @IsBoolean() taxable: boolean;
  @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(200, { each: true }) inclusions: string[];
  @IsOptional() @IsInt() @Min(15) @Max(24 * 60) durationMinutes?: number | null;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(1000) sortOrder?: number;
}

export class AvailabilityRuleDto {
  @IsInt() @Min(1) @Max(7) weekday: number;
  @IsInt() @Min(0) @Max(1439) startMinute: number;
  @IsInt() @Min(1) @Max(1440) endMinute: number;
}

export class ResourceDto {
  @IsString() @Length(1, 120) name: string;
  @IsIn(['photographer', 'studio', 'equipment']) kind: 'photographer' | 'studio' | 'equipment';
  @IsOptional() @IsUUID() userId?: string | null;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(21)
  @ValidateNested({ each: true })
  @Type(() => AvailabilityRuleDto)
  availability?: AvailabilityRuleDto[];
}

export class AvailabilityBlockDto {
  @IsUUID() resourceId: string;
  @IsISO8601({ strict: true }) startsAt: string;
  @IsISO8601({ strict: true }) endsAt: string;
  @IsString() @Length(1, 200) reason: string;
}

export class TemplateDto {
  @IsString() @Length(1, 200) subject: string;
  @IsString() @Length(1, 8000) body: string;
}

export class AutomationRuleDto {
  @IsString() @Length(1, 120) name: string;
  @IsIn(['quote_sent', 'invoice_due', 'booking_start']) trigger:
    'quote_sent' | 'invoice_due' | 'booking_start';
  /** Minutes relative to the trigger time; negative means before. */
  @IsInt() @Min(-60 * 24 * 90) @Max(60 * 24 * 90) offsetMinutes: number;
  @IsString() @Length(1, 60) templateKey: string;
  @IsBoolean() active: boolean;
}
