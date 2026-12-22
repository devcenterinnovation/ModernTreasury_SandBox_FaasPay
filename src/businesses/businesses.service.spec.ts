import { BadRequestException } from '@nestjs/common';
import { toBusinessPayload, validateBusiness } from './businesses.service';
import type { BusinessPersonDto, CreateBusinessDto } from './dto/create-business.dto';

type Json = Record<string, unknown>;
const now = new Date('2026-12-21T12:00:00Z');

const person = (over: Partial<BusinessPersonDto> = {}): BusinessPersonDto => ({
  firstName: 'Maya',
  lastName: 'Okafor',
  dateOfBirth: '1986-09-14',
  email: 'maya@example.com',
  phone: '+14155550143',
  address: {
    line1: '88 Dolores St',
    city: 'San Francisco',
    region: 'CA',
    postalCode: '94103',
    country: 'US',
  },
  identifications: [{ type: 'us_ssn', number: '111223333', issuingCountry: 'US' }],
  ...over,
});

const business = (over: Partial<CreateBusinessDto> = {}): CreateBusinessDto => ({
  externalRef: 'biz_1',
  businessName: 'Larkspur Supply Co.',
  legalStructure: 'llc',
  dateFormed: '2019-04-12',
  businessDescription: 'Wholesale supplier of seeds and gardening tools',
  intendedUse: 'Collect payments from garden centers and pay seed growers',
  expectedActivityVolume: 250000,
  phone: '+14155550142',
  address: {
    line1: '410 Townsend St',
    city: 'San Francisco',
    region: 'CA',
    postalCode: '94107',
    country: 'US',
  },
  taxId: { type: 'us_ein', number: '123456789', issuingCountry: 'US' },
  associations: [
    {
      relationshipTypes: ['beneficial_owner', 'control_person'],
      ownershipPercentage: 60,
      title: 'CEO',
      person: person(),
    },
    {
      relationshipTypes: ['beneficial_owner'],
      ownershipPercentage: 40,
      person: person({ firstName: 'Femi' }),
    },
  ],
  termsOfUse: { acceptedAt: '2026-12-02T18:30:00Z', ipAddress: '203.0.113.24' },
  ...over,
});

describe('validateBusiness', () => {
  it('accepts a complete business', () => {
    expect(() => validateBusiness(business(), now)).not.toThrow();
  });

  it('requires a control person', () => {
    const dto = business({
      associations: [
        { relationshipTypes: ['beneficial_owner'], ownershipPercentage: 100, person: person() },
      ],
    });
    expect(() => validateBusiness(dto, now)).toThrow('At least one control_person is required');
  });

  it('requires a percentage from beneficial owners only', () => {
    const noPercent = business({
      associations: [
        { relationshipTypes: ['beneficial_owner', 'control_person'], person: person() },
      ],
    });
    expect(() => validateBusiness(noPercent, now)).toThrow(/ownershipPercentage is required/);

    const onController = business({
      associations: [
        { relationshipTypes: ['control_person'], ownershipPercentage: 10, person: person() },
      ],
    });
    expect(() => validateBusiness(onController, now)).toThrow(/beneficial owners only/);
  });

  it('rejects ownership above 100 percent in total', () => {
    const dto = business({
      associations: [
        {
          relationshipTypes: ['beneficial_owner', 'control_person'],
          ownershipPercentage: 70,
          person: person(),
        },
        { relationshipTypes: ['beneficial_owner'], ownershipPercentage: 40, person: person() },
      ],
    });
    expect(() => validateBusiness(dto, now)).toThrow(/more than 100/);
  });

  it('rejects a future formation date', () => {
    expect(() => validateBusiness(business({ dateFormed: '2027-01-01' }), now)).toThrow(
      BadRequestException,
    );
  });

  it('rejects an owner under 18 and names which one', () => {
    const dto = business({
      associations: [
        {
          relationshipTypes: ['beneficial_owner', 'control_person'],
          ownershipPercentage: 100,
          person: person({ dateOfBirth: '2015-01-01' }),
        },
      ],
    });
    expect(() => validateBusiness(dto, now)).toThrow(/associations\[0\]\.person/);
  });
});

describe('toBusinessPayload', () => {
  it('maps the business and its owners to an MT business legal entity', () => {
    const p = toBusinessPayload('cust-uuid', business());
    expect(p).toMatchObject({
      legal_entity_type: 'business',
      external_id: 'cust-uuid',
      business_name: 'Larkspur Supply Co.',
      legal_structure: 'llc',
      date_formed: '2019-04-12',
      expected_activity_volume: 250000,
      phone_numbers: [{ phone_number: '+14155550142' }],
      identifications: [{ id_type: 'us_ein', id_number: '123456789', issuing_country: 'US' }],
      terms_of_use: { accepted_at: '2026-12-02T18:30:00Z', ip_address: '203.0.113.24' },
    });
    expect(p.addresses).toEqual([
      expect.objectContaining({ address_types: ['business'], primary: true }),
    ]);

    const [first, second] = p.legal_entity_associations as Json[];
    expect(first).toMatchObject({
      relationship_types: ['beneficial_owner', 'control_person'],
      ownership_percentage: 60,
      title: 'CEO',
      child_legal_entity: {
        legal_entity_type: 'individual',
        first_name: 'Maya',
        addresses: [expect.objectContaining({ address_types: ['residential'], primary: true })],
        identifications: [{ id_type: 'us_ssn', id_number: '111223333', issuing_country: 'US' }],
      },
    });
    expect(second).toMatchObject({ ownership_percentage: 40 });
  });

  it('gives owners no external_id, so their webhooks match no customer row', () => {
    const [first] = toBusinessPayload('c', business()).legal_entity_associations as Json[];
    expect(first?.child_legal_entity).not.toHaveProperty('external_id');
  });

  it('leaves out the ownership percentage for a control person who owns nothing', () => {
    const dto = business({
      associations: [
        { relationshipTypes: ['control_person'], person: person() },
        { relationshipTypes: ['beneficial_owner'], ownershipPercentage: 100, person: person() },
      ],
    });
    const [first] = toBusinessPayload('c', dto).legal_entity_associations as Json[];
    expect(first).not.toHaveProperty('ownership_percentage');
  });

  it('adds a registered address only when one is given', () => {
    const registered = {
      line1: '251 Little Falls Dr',
      city: 'Wilmington',
      region: 'DE',
      postalCode: '19808',
      country: 'US',
    };
    const p = toBusinessPayload('c', business({ registeredAddress: registered }));
    expect(p.addresses).toEqual([
      expect.objectContaining({ address_types: ['business'] }),
      expect.objectContaining({ address_types: ['business_registered'], primary: false }),
    ]);
  });
});
