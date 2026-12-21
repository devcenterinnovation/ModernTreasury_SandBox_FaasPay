import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, eq, isNull, or } from 'drizzle-orm';
import ModernTreasury from 'modern-treasury';
import type { LegalEntityCreateParams } from 'modern-treasury/resources/legal-entities';
import { DB, type Database } from '../database/database.tokens';
import { customers, type Customer } from '../database/schema';
import { MODERN_TREASURY } from '../modern-treasury/modern-treasury.module';
import { isClientError, mapLegalEntityStatus } from '../modern-treasury/status-mapping';
import type { CreateIndividualCustomerDto } from './dto/create-individual-customer.dto';

const MIN_AGE = 18;

@Injectable()
export class CustomersService {
  private readonly logger = new Logger(CustomersService.name);

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(MODERN_TREASURY) private readonly mt: ModernTreasury,
  ) {}

  /**
   * Creates (or returns) the customer and its MT legal entity.
   * Idempotent on externalRef; MT calls carry an Idempotency-Key derived from our row id,
   * so a retry after a timeout can't create a second legal entity.
   */
  async createIndividual(dto: CreateIndividualCustomerDto): Promise<Customer> {
    assertAdult(dto.dateOfBirth);

    const customer = await this.findOrInsertByExternalRef(dto.externalRef);
    if (customer.mtLegalEntityId) return customer;

    try {
      const le = await this.mt.legalEntities.create(toLegalEntityPayload(customer.id, dto), {
        idempotencyKey: `faaspay-le-${customer.id}`,
      });
      const [updated] = await this.db
        .update(customers)
        .set({ mtLegalEntityId: le.id, kycStatus: mapLegalEntityStatus(le.status) })
        .where(eq(customers.id, customer.id))
        .returning();
      this.logger.log({ customerId: customer.id, legalEntityId: le.id }, 'legal entity created');
      return updated!;
    } catch (err) {
      if (isClientError(err)) {
        // Rejected input: nothing exists at MT. Drop the placeholder so corrected data can be resubmitted
        // under a fresh idempotency key. Network/5xx errors keep the row so a retry reuses the same key.
        await this.db
          .delete(customers)
          .where(and(eq(customers.id, customer.id), isNull(customers.mtLegalEntityId)));
      }
      throw err;
    }
  }

  async get(id: string): Promise<Customer> {
    const customer = await this.db.query.customers.findFirst({ where: eq(customers.id, id) });
    if (!customer) throw new NotFoundException('Customer not found');
    return customer;
  }

  /** Pulls the current legal entity state from MT. Used by webhooks and on-demand sync. */
  async syncLegalEntity(legalEntityId: string): Promise<Customer | undefined> {
    const le = await this.mt.legalEntities.retrieve(legalEntityId);
    // Match on external_id too: the webhook can beat our own post-create UPDATE.
    const match = le.external_id
      ? or(eq(customers.mtLegalEntityId, le.id), eq(customers.id, le.external_id))
      : eq(customers.mtLegalEntityId, le.id);

    const [updated] = await this.db
      .update(customers)
      .set({ mtLegalEntityId: le.id, kycStatus: mapLegalEntityStatus(le.status) })
      .where(match)
      .returning();
    if (!updated) {
      this.logger.warn({ legalEntityId }, 'legal entity not owned by this service; ignored');
    }
    return updated;
  }

  async sync(id: string): Promise<Customer> {
    const customer = await this.get(id);
    if (!customer.mtLegalEntityId) return customer;
    return (await this.syncLegalEntity(customer.mtLegalEntityId)) ?? customer;
  }

  private async findOrInsertByExternalRef(externalRef: string): Promise<Customer> {
    const [inserted] = await this.db
      .insert(customers)
      .values({ externalRef })
      .onConflictDoNothing({ target: customers.externalRef })
      .returning();
    if (inserted) return inserted;
    const existing = await this.db.query.customers.findFirst({
      where: eq(customers.externalRef, externalRef),
    });
    if (!existing) throw new Error('customer upsert race: row vanished'); // deleted between statements
    return existing;
  }
}

export function assertAdult(dateOfBirth: string, now = new Date()): void {
  const dob = new Date(`${dateOfBirth}T00:00:00Z`);
  if (Number.isNaN(dob.getTime()) || dob.toISOString().slice(0, 10) !== dateOfBirth) {
    throw new BadRequestException('dateOfBirth is not a valid date');
  }
  const cutoff = new Date(
    Date.UTC(now.getUTCFullYear() - MIN_AGE, now.getUTCMonth(), now.getUTCDate()),
  );
  if (dob > cutoff) throw new BadRequestException(`Customer must be at least ${MIN_AGE}`);
}

export function toLegalEntityPayload(
  customerId: string,
  dto: CreateIndividualCustomerDto,
): LegalEntityCreateParams {
  const { address: a, identification: id } = dto;
  return {
    legal_entity_type: 'individual',
    external_id: customerId,
    metadata: { faaspay_customer_id: customerId },
    first_name: dto.firstName,
    middle_name: dto.middleName ?? null,
    last_name: dto.lastName,
    date_of_birth: dto.dateOfBirth,
    email: dto.email,
    phone_numbers: [{ phone_number: dto.phone }],
    citizenship_country: dto.citizenshipCountry ?? null,
    addresses: [
      {
        address_types: ['residential'],
        primary: true,
        line1: a.line1,
        line2: a.line2 ?? null,
        locality: a.city,
        region: a.region,
        postal_code: a.postalCode,
        country: a.country,
      },
    ],
    identifications: [
      { id_type: id.type, id_number: id.number, issuing_country: id.issuingCountry },
    ],
    terms_of_use: { accepted_at: dto.termsOfUse.acceptedAt, ip_address: dto.termsOfUse.ipAddress },
    ...(dto.employmentStatus && {
      // The SDK types this with response-only fields (id, created_at…); the API takes a partial.
      wealth_and_employment_details: {
        employment_status: dto.employmentStatus,
      } as unknown as LegalEntityCreateParams['wealth_and_employment_details'],
    }),
  };
}
