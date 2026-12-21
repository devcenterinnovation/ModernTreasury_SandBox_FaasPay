/**
 * Sandbox smoke test straight against Modern Treasury (no DB, no HTTP server):
 * lists connections, creates a test individual, waits for KYC, opens a USD account.
 *
 *   npm run sandbox:smoke
 *
 * Refuses to run against live mode. Uses obviously fake identity data.
 */
import { randomUUID } from 'node:crypto';
import ModernTreasury from 'modern-treasury';

const mt = new ModernTreasury({
  organizationID: required('MT_ORGANIZATION_ID'),
  apiKey: required('MT_API_KEY'),
});

async function main(): Promise<void> {
  const connections = [];
  for await (const c of mt.connections.list()) connections.push(c);
  console.log('Connections:');
  for (const c of connections) console.log(`  ${c.id}  ${c.vendor_name}  live=${c.live_mode}`);
  if (connections.some((c) => c.live_mode))
    throw new Error('Live connection found — sandbox only.');

  const runId = randomUUID();
  const le = await mt.legalEntities.create(
    {
      legal_entity_type: 'individual',
      external_id: `smoke-${runId}`,
      first_name: 'Smoke',
      last_name: 'Test',
      date_of_birth: '1990-05-14',
      email: `smoke+${runId.slice(0, 8)}@example.com`,
      phone_numbers: [{ phone_number: '+12125550187' }],
      addresses: [
        {
          address_types: ['residential'],
          primary: true,
          line1: '123 Main St',
          locality: 'New York',
          region: 'NY',
          postal_code: '10001',
          country: 'US',
        },
      ],
      identifications: [{ id_type: 'us_ssn', id_number: '123456789', issuing_country: 'US' }],
      terms_of_use: { accepted_at: new Date().toISOString(), ip_address: '203.0.113.10' },
    },
    { idempotencyKey: `smoke-le-${runId}` },
  );
  console.log(`Legal entity ${le.id} created (${le.status})`);

  const active = await poll('legal entity', async () => {
    const cur = await mt.legalEntities.retrieve(le.id);
    return cur.status === 'active' ? cur : undefined;
  });
  console.log(`Legal entity ${active.id} is active`);

  const connectionId = process.env.MT_CONNECTION_ID || undefined;
  const ia = await mt.internalAccounts.create(
    {
      name: `Smoke USD ${runId.slice(0, 8)}`,
      currency: 'USD',
      legal_entity_id: le.id,
      ...(connectionId && { connection_id: connectionId }),
    },
    { idempotencyKey: `smoke-ia-${runId}` },
  );
  console.log(`Internal account ${ia.id} created (${ia.status})`);

  const ready = await poll('internal account', async () => {
    const cur = await mt.internalAccounts.retrieve(ia.id);
    return cur.status === 'active' ? cur : undefined;
  });
  console.log(
    `Internal account active: ${ready.account_details[0]?.account_number_safe ?? '(no number)'} / ` +
      `routing ${ready.routing_details[0]?.routing_number ?? '(none)'}`,
  );
}

async function poll<T>(label: string, fn: () => Promise<T | undefined>, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`Timed out waiting for ${label} to become active`);
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (copy .env.example to .env)`);
  return v;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
