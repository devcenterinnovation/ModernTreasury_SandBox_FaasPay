import { BadRequestException, ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import ModernTreasury from 'modern-treasury';
import type { LegalEntityCreateParams } from 'modern-treasury/resources/legal-entities';
import { assertAdult } from '../customers/customers.service';
import type { AddressDto } from '../customers/dto/create-individual-customer.dto';
import { DB, type Database } from '../database/database.tokens';
import { customers, type Customer } from '../database/schema';
import { MODERN_TREASURY } from '../modern-treasury/modern-treasury.module';
import { isClientError, mapLegalEntityStatus } from '../modern-treasury/status-mapping';
import type { BusinessPersonDto, CreateBusinessDto } from './dto/create-business.dto';

type Json = Record<string, unknown>;

@Injectable()
export class BusinessesService {
  private readonly logger = new Logger(BusinessesService.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(MODERN_TREASURY) private readonly mt: ModernTreasury,
  ) {}

  /**
   * Creates (or returns) the business customer and its MT legal entity, with its owners and
   * control person, in one request. Idempotent on externalRef; the MT call carries an
   * Idempotency-Key derived from our row id, so a retry can't create a second legal entity.
   */
  async create(dto: CreateBusinessDto): Promise<Customer> {
    validateBusiness(dto);

    const customer = await this.findOrInsert(dto.externalRef);
    if (customer.mtLegalEntityId) return customer;

    try {
      const le = await this.mt.legalEntities.create(
        // The SDK's types can lag the API; the payload shape follows MT's business onboarding guide.
        toBusinessPayload(customer.id, dto) as unknown as LegalEntityCreateParams,
        { idempotencyKey: `faaspay-le-${customer.id}` },
      );
      const [updated] = await this.db
        .update(customers)
        .set({ mtLegalEntityId: le.id, kycStatus: mapLegalEntityStatus(le.status) })
        .where(eq(customers.id, customer.id))
        .returning();
      this.logger.log(
        { customerId: customer.id, legalEntityId: le.id },
        'business legal entity created',
      );
      return updated!;
    } catch (err) {
      if (isClientError(err)) {
        // MT rejected the data, so nothing exists there. Drop the placeholder so the caller can fix it and resubmit.
        await this.db
          .delete(customers)
          .where(and(eq(customers.id, customer.id), isNull(customers.mtLegalEntityId)));
      }
      throw err;
    }
  }

  private async findOrInsert(externalRef: string): Promise<Customer> {
    const [inserted] = await this.db
      .insert(customers)
      .values({ externalRef, customerType: 'business' })
      .onConflictDoNothing({ target: customers.externalRef })
      .returning();
    if (inserted) return inserted;
    const existing = await this.db.query.customers.findFirst({
      where: eq(customers.externalRef, externalRef),
    });
    if (!existing) throw new Error('customer upsert race: row vanished');
    if (existing.customerType !== 'business') {
      throw new ConflictException('externalRef already belongs to an individual customer');
    }
    return existing;
  }
}

const isRealDate = (d: string): boolean => {
  const parsed = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === d;
};

/** Rules MT's schema can't express for us: control person, ownership shares, adult owners. */
export function validateBusiness(dto: CreateBusinessDto, now = new Date()): void {
  if (!isRealDate(dto.dateFormed) || dto.dateFormed > now.toISOString().slice(0, 10)) {
    throw new BadRequestException('dateFormed must be a real date that is not in the future');
  }
  if (!dto.associations.some((a) => a.relationshipTypes.includes('control_person'))) {
    throw new BadRequestException('At least one control_person is required');
  }
  let total = 0;
  for (const [i, a] of dto.associations.entries()) {
    const owner = a.relationshipTypes.includes('beneficial_owner');
    if (owner && a.ownershipPercentage === undefined) {
      throw new BadRequestException(
        `associations[${i}]: ownershipPercentage is required for a beneficial_owner`,
      );
    }
    if (!owner && a.ownershipPercentage !== undefined) {
      throw new BadRequestException(
        `associations[${i}]: ownershipPercentage applies to beneficial owners only`,
      );
    }
    total += a.ownershipPercentage ?? 0;
    try {
      assertAdult(a.person.dateOfBirth, now);
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw new BadRequestException(`associations[${i}].person: ${err.message}`);
      }
      throw err;
    }
  }
  if (total > 100) throw new BadRequestException('Ownership percentages add up to more than 100');
}

const address = (a: AddressDto, types: string[], primary: boolean): Json => ({
  address_types: types,
  primary,
  line1: a.line1,
  ...(a.line2 && { line2: a.line2 }),
  locality: a.city,
  region: a.region,
  postal_code: a.postalCode,
  country: a.country,
});

const identification = (i: { type: string; number: string; issuingCountry: string }): Json => ({
  id_type: i.type,
  id_number: i.number,
  issuing_country: i.issuingCountry,
});

const individual = (p: BusinessPersonDto): Json => ({
  legal_entity_type: 'individual',
  first_name: p.firstName,
  ...(p.middleName && { middle_name: p.middleName }),
  last_name: p.lastName,
  date_of_birth: p.dateOfBirth,
  email: p.email,
  phone_numbers: [{ phone_number: p.phone }],
  ...(p.citizenshipCountry && { citizenship_country: p.citizenshipCountry }),
  addresses: [address(p.address, ['residential'], true)],
  identifications: p.identifications.map((i) => identification(i)),
});

/**
 * MT business legal entity with its owners embedded as child individuals. Children carry no
 * external_id: webhooks for them must not match any of our customer rows.
 */
export function toBusinessPayload(customerId: string, dto: CreateBusinessDto): Json {
  return {
    legal_entity_type: 'business',
    external_id: customerId,
    metadata: { faaspay_customer_id: customerId },
    business_name: dto.businessName,
    ...((dto.doingBusinessAs?.length ?? 0) > 0 && { doing_business_as_names: dto.doingBusinessAs }),
    legal_structure: dto.legalStructure,
    date_formed: dto.dateFormed,
    business_description: dto.businessDescription,
    intended_use: dto.intendedUse,
    expected_activity_volume: dto.expectedActivityVolume,
    ...(dto.website && { website: dto.website }),
    ...(dto.email && { email: dto.email }),
    phone_numbers: [{ phone_number: dto.phone }],
    addresses: [
      address(dto.address, ['business'], true),
      ...(dto.registeredAddress
        ? [address(dto.registeredAddress, ['business_registered'], false)]
        : []),
    ],
    identifications: [identification(dto.taxId)],
    terms_of_use: { accepted_at: dto.termsOfUse.acceptedAt, ip_address: dto.termsOfUse.ipAddress },
    legal_entity_associations: dto.associations.map((a) => ({
      relationship_types: a.relationshipTypes,
      ...(a.ownershipPercentage !== undefined && { ownership_percentage: a.ownershipPercentage }),
      ...(a.title && { title: a.title }),
      child_legal_entity: individual(a.person),
    })),
  };
}
