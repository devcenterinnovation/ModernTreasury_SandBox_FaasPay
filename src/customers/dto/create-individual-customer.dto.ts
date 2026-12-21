import { Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsIP,
  IsISO31661Alpha2,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/** ID types we accept today. Extend deliberately — each one changes the KYC path at MT. */
export const ID_TYPES = ['us_ssn', 'ca_sin', 'passport', 'drivers_license'] as const;
export type IdType = (typeof ID_TYPES)[number];

export const EMPLOYMENT_STATUSES = [
  'employed',
  'self_employed',
  'unemployed',
  'student',
  'retired',
] as const;

export class AddressDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  line1!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  line2?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  city!: string;

  /** State / province code, e.g. NY, ON */
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  region!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  postalCode!: string;

  @IsISO31661Alpha2()
  country!: string;
}

export class IdentificationDto {
  @IsIn(ID_TYPES)
  type!: IdType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  number!: string;

  @IsISO31661Alpha2()
  issuingCountry!: string;
}

export class TermsOfUseDto {
  /** When the end user accepted MT's terms in the FaaSPay UI. */
  @IsISO8601({ strict: true })
  acceptedAt!: string;

  /** The END USER's IP at acceptance (forwarded by FaaSPay), not this server's IP. */
  @IsIP()
  ipAddress!: string;
}

export class CreateIndividualCustomerDto {
  /** FaaSPay's user id. Re-sending the same value returns the existing customer. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  externalRef!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  middleName?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lastName!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dateOfBirth must be YYYY-MM-DD' })
  dateOfBirth!: string;

  @IsEmail()
  email!: string;

  /** E.164, e.g. +12125550187 — MT validates this strictly. */
  @Matches(/^\+[1-9]\d{7,14}$/, { message: 'phone must be E.164, e.g. +12125550187' })
  phone!: string;

  @IsOptional()
  @IsISO31661Alpha2()
  citizenshipCountry?: string;

  @IsOptional()
  @IsIn(EMPLOYMENT_STATUSES)
  employmentStatus?: (typeof EMPLOYMENT_STATUSES)[number];

  @ValidateNested()
  @Type(() => AddressDto)
  address!: AddressDto;

  @ValidateNested()
  @Type(() => IdentificationDto)
  identification!: IdentificationDto;

  @ValidateNested()
  @Type(() => TermsOfUseDto)
  termsOfUse!: TermsOfUseDto;
}
