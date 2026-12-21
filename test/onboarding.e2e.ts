/**
 * End-to-end: real HTTP pipeline + real Postgres, Modern Treasury replaced by an in-memory fake.
 * Needs TEST_DATABASE_URL pointing at a migrated, disposable database.
 */
import { createHmac, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { UnprocessableEntityError } from 'modern-treasury';
import postgres from 'postgres';
import request from 'supertest';
import type { App } from 'supertest/types';

const DB_URL = process.env.TEST_DATABASE_URL;
const API_KEY = 'e2e-internal-key-0123456789abcdefghijkl';
const WEBHOOK_KEY = 'e2e-webhook-key';

Object.assign(process.env, {
  NODE_ENV: 'test',
  LOG_LEVEL: 'fatal',
  DATABASE_URL: DB_URL,
  MT_ORGANIZATION_ID: '01a2574e-1238-7e98-98f9-9074129b9947',
  MT_API_KEY: 'fake',
  MT_WEBHOOK_KEY: WEBHOOK_KEY,
  MT_LIVE_MODE: 'false',
  INTERNAL_API_KEYS: API_KEY,
});

/** Minimal stateful stand-in for the SDK surface this service uses. */
class FakeModernTreasury {
  legalEntityStatus: 'pending' | 'active' = 'pending';
  accountStatus: 'pending_activation' | 'active' = 'pending_activation';
  rejectNextLegalEntity = false;
  calls = { leCreate: 0, iaCreate: 0, idempotencyKeys: [] as string[] };
  private le?: { id: string; external_id: string };
  private ia?: { id: string; external_id: string };

  legalEntities = {
    create: async (body: { external_id: string }, opts: { idempotencyKey: string }) => {
      this.calls.leCreate++;
      this.calls.idempotencyKeys.push(opts.idempotencyKey);
      if (this.rejectNextLegalEntity) {
        this.rejectNextLegalEntity = false;
        throw new UnprocessableEntityError(
          422,
          { errors: { message: 'date_of_birth is invalid' } },
          undefined,
          new Headers(),
        );
      }
      this.le = { id: randomUUID(), external_id: body.external_id };
      return Promise.resolve({ ...this.le, status: this.legalEntityStatus });
    },
    retrieve: async (id: string) =>
      Promise.resolve({ id, external_id: this.le?.external_id, status: this.legalEntityStatus }),
  };

  internalAccounts = {
    create: async (body: { external_id: string }, opts: { idempotencyKey: string }) => {
      this.calls.iaCreate++;
      this.calls.idempotencyKeys.push(opts.idempotencyKey);
      this.ia = { id: randomUUID(), external_id: body.external_id };
      return Promise.resolve(this.iaView());
    },
    retrieve: async () => Promise.resolve(this.iaView()),
  };

  private iaView() {
    const active = this.accountStatus === 'active';
    return {
      ...this.ia!,
      status: this.accountStatus,
      account_details: active
        ? [{ account_number_safe: '******4321', account_number: '9876544321' }]
        : [],
      routing_details: active ? [{ routing_number: '021000021' }] : [],
    };
  }
}

const describeIfDb = DB_URL ? describe : describe.skip;

describeIfDb('onboarding flow (e2e)', () => {
  let app: NestExpressApplication;
  let mt: FakeModernTreasury;
  let http: App;

  const customerBody = (externalRef: string) => ({
    externalRef,
    firstName: 'Ada',
    lastName: 'Testuser',
    dateOfBirth: '1990-05-14',
    email: 'ada@example.com',
    phone: '+12125550187',
    address: {
      line1: '123 Main St',
      city: 'New York',
      region: 'NY',
      postalCode: '10001',
      country: 'US',
    },
    identification: { type: 'us_ssn', number: '123456789', issuingCountry: 'US' },
    termsOfUse: { acceptedAt: '2026-12-13T05:00:00Z', ipAddress: '203.0.113.10' },
  });

  const webhook = (
    topic: string,
    id: string,
    opts: { webhookId?: string; live?: boolean; key?: string } = {},
  ) => {
    const raw = JSON.stringify({ event: 'activated', data: { id } });
    const sig = createHmac('sha256', opts.key ?? WEBHOOK_KEY)
      .update(raw)
      .digest('hex');
    return request(http)
      .post('/webhooks/modern-treasury')
      .set('content-type', 'application/json')
      .set('x-signature', sig)
      .set('x-topic', topic)
      .set('x-webhook-id', opts.webhookId ?? randomUUID())
      .set('x-live-mode', String(opts.live ?? false))
      .send(raw);
  };

  beforeAll(async () => {
    const sql = postgres(DB_URL!);
    await sql`TRUNCATE accounts, customers, webhook_events CASCADE`;
    await sql.end();

    // Import after env is set: ConfigModule validates at import/compile time.
    const { AppModule } = await import('../src/app.module');
    const { configureApp } = await import('../src/app.setup');
    const { MODERN_TREASURY } = await import('../src/modern-treasury/modern-treasury.module');

    mt = new FakeModernTreasury();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MODERN_TREASURY)
      .useValue(mt)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true, logger: false });
    configureApp(app);
    await app.init();
    http = app.getHttpServer();
  });

  afterAll(async () => {
    await app?.close();
  });

  const api = () => ({
    post: (url: string) => request(http).post(url).set('x-api-key', API_KEY),
    get: (url: string) => request(http).get(url).set('x-api-key', API_KEY),
  });

  it('rejects calls without a valid internal API key', async () => {
    await request(http).post('/v1/customers').send({}).expect(401);
    await request(http).post('/v1/customers').set('x-api-key', 'wrong').send({}).expect(401);
  });

  it('health is public', async () => {
    await request(http).get('/health').expect(200, { status: 'ok' });
  });

  it('validates input and strips nothing silently', async () => {
    const res = await api()
      .post('/v1/customers')
      .send({ ...customerBody('usr_bad'), phone: '212-555-0187', isAdmin: true })
      .expect(400);
    expect(JSON.stringify(res.body)).toMatch(/E\.164/);
    expect(JSON.stringify(res.body)).toMatch(/isAdmin should not exist/);
  });

  it('surfaces MT validation errors as 422 and allows resubmission', async () => {
    mt.rejectNextLegalEntity = true;
    const res = await api().post('/v1/customers').send(customerBody('usr_retry')).expect(422);
    expect(res.body.message).toBe('date_of_birth is invalid');

    const ok = await api().post('/v1/customers').send(customerBody('usr_retry')).expect(201);
    expect(ok.body.kycStatus).toBe('pending');
    // The second attempt must use a fresh idempotency key (the first row was discarded).
    const keys = mt.calls.idempotencyKeys.slice(-2);
    expect(new Set(keys).size).toBe(2);
  });

  let customerId: string;

  it('creates a customer idempotently by externalRef', async () => {
    const before = mt.calls.leCreate;
    const a = await api().post('/v1/customers').send(customerBody('usr_ada')).expect(201);
    const b = await api().post('/v1/customers').send(customerBody('usr_ada')).expect(201);
    expect(b.body.id).toBe(a.body.id);
    expect(mt.calls.leCreate - before).toBe(1);
    expect(a.body).not.toHaveProperty('firstName'); // PII is not stored or echoed
    customerId = a.body.id as string;
  });

  it('refuses to open an account before KYC is active', async () => {
    await api().post(`/v1/customers/${customerId}/accounts`).send({ currency: 'USD' }).expect(409);
  });

  it('rejects webhooks with a bad signature', async () => {
    await webhook('legal_entity', 'x', { key: 'not-the-key' }).expect(401);
  });

  it('ignores webhooks from the other environment', async () => {
    const res = await webhook('legal_entity', 'x', { live: true }).expect(200);
    expect(res.body.outcome).toBe('ignored');
  });

  it('activates the customer from a legal_entity webhook and dedupes replays', async () => {
    const customer = await api().get(`/v1/customers/${customerId}`).expect(200);
    mt.legalEntityStatus = 'active';

    const webhookId = randomUUID();
    const first = await webhook('legal_entity', customer.body.mtLegalEntityId, {
      webhookId,
    }).expect(200);
    expect(first.body.outcome).toBe('processed');
    const replay = await webhook('legal_entity', customer.body.mtLegalEntityId, {
      webhookId,
    }).expect(200);
    expect(replay.body.outcome).toBe('duplicate');

    const after = await api().get(`/v1/customers/${customerId}`).expect(200);
    expect(after.body.kycStatus).toBe('active');
  });

  let accountId: string;

  it('opens one USD account per customer, idempotently', async () => {
    const a = await api()
      .post(`/v1/customers/${customerId}/accounts`)
      .send({ currency: 'USD' })
      .expect(201);
    const b = await api()
      .post(`/v1/customers/${customerId}/accounts`)
      .send({ currency: 'USD' })
      .expect(201);
    expect(b.body.id).toBe(a.body.id);
    expect(mt.calls.iaCreate).toBe(1);
    expect(a.body.status).toBe('pending_activation');
    accountId = a.body.id as string;

    await api().get(`/v1/accounts/${accountId}/bank-details`).expect(409);
  });

  it('activates the account from an internal_account webhook', async () => {
    const acct = await api().get(`/v1/accounts/${accountId}`).expect(200);
    mt.accountStatus = 'active';
    await webhook('internal_account', acct.body.mtInternalAccountId).expect(200);

    const after = await api().get(`/v1/accounts/${accountId}`).expect(200);
    expect(after.body).toMatchObject({
      status: 'active',
      accountNumberLast4: '4321',
      routingNumber: '021000021',
    });

    const details = await api().get(`/v1/accounts/${accountId}/bank-details`).expect(200);
    expect(details.headers['cache-control']).toBe('no-store');
    expect(details.body).toEqual({ accountNumber: '9876544321', routingNumber: '021000021' });

    const list = await api().get(`/v1/customers/${customerId}/accounts`).expect(200);
    expect(list.body).toHaveLength(1);
  });
});
