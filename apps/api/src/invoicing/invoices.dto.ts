import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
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
import { PageQueryDto } from '../common/validation';

export class InvoiceItemDto {
  @IsString() @Length(1, 300) description: string;
  @IsInt() @Min(1) @Max(1_000_000) quantityX100: number;
  @IsInt() @Min(0) @Max(1_000_000_000) unitPriceMinor: number;
  @IsBoolean() taxable: boolean;
}

export class CreateInvoiceDto {
  @IsUUID() clientId: string;
  @IsOptional() @IsUUID() enquiryId?: string | null;
  @IsString() @Length(1, 160) title: string;
  @ValidateNested({ each: true })
  @Type(() => InvoiceItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  items: InvoiceItemDto[];
  /** Calendar date in the organisation's timezone; the invoice is due by the end of that day. */
  @IsDateString({ strict: true }) dueOn: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
  @IsOptional() @IsBoolean() issue?: boolean;
}

export class VoidInvoiceDto {
  @IsString() @Length(3, 500) reason: string;
}

export class ManualPaymentDto {
  @IsInt() @Min(1) @Max(1_000_000_000) amountMinor: number;
  @IsISO8601({ strict: true }) receivedAt: string;
  @IsIn(['bank_transfer', 'cash', 'card_terminal', 'other']) method: string;
  @IsOptional() @IsString() @MaxLength(120) reference?: string | null;
  @IsOptional() @IsBoolean() sendReceipt?: boolean;
}

export class InvoiceListQueryDto extends PageQueryDto {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsIn(['draft', 'issued', 'paid', 'void', 'unpaid', 'overdue', 'part_paid']) status?: string;
  @IsOptional() @IsIn(['deposit', 'balance', 'standard']) kind?: string;
  @IsOptional() @IsUUID() clientId?: string;
  @IsOptional() @IsDateString({ strict: true }) dueFrom?: string;
  @IsOptional() @IsDateString({ strict: true }) dueTo?: string;
  @IsOptional() @IsIn(['due_asc', 'number_desc', 'total_desc', 'outstanding_desc']) sort?: string;
}
