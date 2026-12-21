import { BadRequestException } from '@nestjs/common';
import { assertAdult, toLegalEntityPayload } from './customers.service';
import type { CreateIndividualCustomerDto } from './dto/create-individual-customer.dto';

describe('assertAdult', () => {
  const now = new Date('2026-12-13T12:00:00Z');

  it('accepts someone who turned 18 today', () => {
    expect(() => assertAdult('2008-12-13', now)).not.toThrow();
  });

  it('rejects someone who turns 18 tomorrow', () => {
    expect(() => assertAdult('2008-12-14', now)).toThrow(BadRequestException);
  });

  it.each(['2005-02-30', '2005-13-01', 'abcd-ef-gh'])('rejects invalid date %s', (d) => {
    expect(() => assertAdult(d, now)).toThrow(BadRequestException);
  });
});

describe('toLegalEntityPayload', () => {
  const dto: CreateIndividualCustomerDto = {
    externalRef: 'usr_1',
    firstName: 'Ada',
    lastName: 'Testuser',
    dateOfBirth: '1990-05-14',
    email: 'ada@example.com',
    phone: '+12125550187',
    employmentStatus: 'employed',
    address: {
      line1: '123 Main St',
      city: 'New York',
      region: 'NY',
      postalCode: '10001',
      country: 'US',
    },
    identification: { type: 'us_ssn', number: '123456789', issuingCountry: 'US' },
    termsOfUse: { acceptedAt: '2026-12-13T05:00:00Z', ipAddress: '203.0.113.10' },
  };

  it('maps to an individual MT legal entity linked by external_id', () => {
    const p = toLegalEntityPayload('cust-uuid', dto);
    expect(p).toMatchObject({
      legal_entity_type: 'individual',
      external_id: 'cust-uuid',
      phone_numbers: [{ phone_number: '+12125550187' }],
      addresses: [
        expect.objectContaining({
          address_types: ['residential'],
          primary: true,
          locality: 'New York',
        }),
      ],
      identifications: [{ id_type: 'us_ssn', id_number: '123456789', issuing_country: 'US' }],
      terms_of_use: { accepted_at: '2026-12-13T05:00:00Z', ip_address: '203.0.113.10' },
      wealth_and_employment_details: { employment_status: 'employed' },
    });
  });

  it('omits employment details when not provided', () => {
    const { employmentStatus: _omit, ...rest } = dto;
    expect(toLegalEntityPayload('c', rest)).not.toHaveProperty('wealth_and_employment_details');
  });
});
