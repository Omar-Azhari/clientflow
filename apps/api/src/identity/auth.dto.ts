import {
  IsEmail,
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class LoginDto {
  @IsEmail()
  @MaxLength(254)
  email: string;

  @IsString()
  @Length(1, 200)
  password: string;
}

export class SignupDto {
  @IsString()
  @Length(1, 120)
  name: string;

  @IsEmail()
  @MaxLength(254)
  email: string;

  @IsString()
  @Length(10, 200)
  password: string;

  @IsString()
  @Length(2, 120)
  organizationName: string;

  /** IANA timezone, e.g. Australia/Melbourne. */
  @IsString()
  @Length(3, 64)
  timezone: string;

  /** ISO 4217 code. */
  @Matches(/^[A-Z]{3}$/)
  currency: string;

  @IsString()
  @Length(1, 20)
  taxLabel: string;

  /** Tax rate in basis points: 1000 = 10%. */
  @IsInt()
  @Min(0)
  @Max(10000)
  taxRateBps: number;

  @IsIn(['exclusive', 'inclusive'])
  taxMode: 'exclusive' | 'inclusive';
}

export class SwitchOrgDto {
  @IsUUID()
  organizationId: string;
}

export class AcceptInviteDto {
  @IsString()
  @Length(1, 120)
  name: string;

  @IsString()
  @Length(10, 200)
  password: string;
}
