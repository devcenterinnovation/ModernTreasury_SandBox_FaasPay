import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsISO31661Alpha2,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  AddressDto,
  IdentificationDto,
  TermsOfUseDto,
} from '../../customers/dto/create-individual-customer.dto';

/** MT's legal_structure values. A wrong one comes back as MT's 422, passed through. */
export const LEGAL_STRUCTURES = [
  'corporation',
  'llc',
  'non_profit',
  'partnership',
  'sole_proprietorship',
  'trust',
] as const;
export type LegalStructure = (typeof LEGAL_STRUCTURES)[number];

export const RELATIONSHIP_TYPES = ['beneficial_owner', 'control_person'] as const;
export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number];

const E164 = /^\+[1-9]\d{7,14}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class BusinessIdentificationDto {
  /** MT's id_type for the business, such as us_ein. Each country's value is in MT's Identifications reference. */
  @Matches(/^[a-z][a-z0-9_]{1,31}$/, { message: 'type must be an MT id_type such as us_ein' })
  type!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  number!: string;

  @IsISO31661Alpha2()
  issuingCountry!: string;
}

export class BusinessPersonDto {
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

  @Matches(ISO_DATE, { message: 'dateOfBirth must be YYYY-MM-DD' })
  dateOfBirth!: string;

  @IsEmail()
  email!: string;

  @Matches(E164, { message: 'phone must be E.164, e.g. +12125550187' })
  phone!: string;

  @IsOptional()
  @IsISO31661Alpha2()
  citizenshipCountry?: string;

  @ValidateNested()
  @Type(() => AddressDto)
  address!: AddressDto;

  /** An SSN or tax ID, plus a government ID where MT requires one (images can't be uploaded yet). */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => IdentificationDto)
  identifications!: IdentificationDto[];
}

export class BusinessAssociationDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(RELATIONSHIP_TYPES, { each: true })
  relationshipTypes!: RelationshipType[];

  /** Whole percent, 1 to 100. Required for beneficial owners, not allowed otherwise. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  ownershipPercentage?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;

  @ValidateNested()
  @Type(() => BusinessPersonDto)
  person!: BusinessPersonDto;
}

export class CreateBusinessDto {
  /** FaaSPay's id for this business. Sending the same value again returns the existing customer. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  externalRef!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  businessName!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(200, { each: true })
  doingBusinessAs?: string[];

  @IsIn(LEGAL_STRUCTURES)
  legalStructure!: LegalStructure;

  @Matches(ISO_DATE, { message: 'dateFormed must be YYYY-MM-DD' })
  dateFormed!: string;

  /** The products or services the business offers, and who its customers are. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  businessDescription!: string;

  /** Who the business will receive money from, who it will pay, and why, in the business's own words. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  intendedUse!: string;

  /** Expected activity volume as MT defines it (MT's example uses 250000). */
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  expectedActivityVolume!: number;

  @IsOptional()
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true })
  website?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @Matches(E164, { message: 'phone must be E.164, e.g. +12125550187' })
  phone!: string;

  /** The business address. MT rejects P.O. boxes. */
  @ValidateNested()
  @Type(() => AddressDto)
  address!: AddressDto;

  /** Only when the registered address differs from the business address. */
  @IsOptional()
  @ValidateNested()
  @Type(() => AddressDto)
  registeredAddress?: AddressDto;

  @ValidateNested()
  @Type(() => BusinessIdentificationDto)
  taxId!: BusinessIdentificationDto;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => BusinessAssociationDto)
  associations!: BusinessAssociationDto[];

  @ValidateNested()
  @Type(() => TermsOfUseDto)
  termsOfUse!: TermsOfUseDto;
}
