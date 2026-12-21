import { validateEnv } from './env';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  MT_ORGANIZATION_ID: '01a2574e-1238-7e98-98f9-9074129b9947',
  MT_API_KEY: 'test-key',
  MT_WEBHOOK_KEY: 'whk',
  INTERNAL_API_KEYS: 'k'.repeat(32),
};

describe('validateEnv', () => {
  it('parses a minimal valid env with defaults', () => {
    const env = validateEnv(base);
    expect(env).toMatchObject({ PORT: 3000, MT_LIVE_MODE: false });
    expect(env.MT_CONNECTION_ID).toBeUndefined();
    expect(env.INTERNAL_API_KEYS).toEqual(['k'.repeat(32)]);
  });

  it('treats an empty MT_CONNECTION_ID as unset', () => {
    expect(validateEnv({ ...base, MT_CONNECTION_ID: '' }).MT_CONNECTION_ID).toBeUndefined();
  });

  it('rejects short internal API keys without echoing secret values', () => {
    expect(() => validateEnv({ ...base, INTERNAL_API_KEYS: 'short-secret' })).toThrow(
      /INTERNAL_API_KEYS/,
    );
    try {
      validateEnv({ ...base, INTERNAL_API_KEYS: 'short-secret' });
    } catch (e) {
      expect((e as Error).message).not.toContain('short-secret');
    }
  });

  it('refuses MT_BASE_URL in production', () => {
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'production', MT_BASE_URL: 'http://localhost:4010' }),
    ).toThrow(/MT_BASE_URL/);
    expect(validateEnv({ ...base, MT_BASE_URL: 'http://localhost:4010' }).MT_BASE_URL).toBe(
      'http://localhost:4010',
    );
  });
});
