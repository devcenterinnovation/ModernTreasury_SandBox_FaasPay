/**
 * Local Modern Treasury stub — for offline testing only (no MT account, no tunnel).
 *
 * Implements just the endpoints this service calls, and behaves like the sandbox:
 * legal entities and internal accounts start pending, then activate after a short delay
 * and a SIGNED webhook is POSTed back to the app (same HMAC scheme as MT).
 *
 *   npm run mt:stub                                  # terminal 1
 *   MT_BASE_URL=http://localhost:4010 npm run dev    # terminal 2
 *
 * Binds to 127.0.0.1 only. Never point a deployed environment at this.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

const PORT = Number(process.env.MT_STUB_PORT ?? 4010);
const APP_WEBHOOK_URL =
  process.env.MT_STUB_WEBHOOK_URL ??
  `http://localhost:${process.env.PORT ?? 3000}/webhooks/modern-treasury`;
const WEBHOOK_KEY = process.env.MT_WEBHOOK_KEY;
const ACTIVATE_AFTER_MS = Number(process.env.MT_STUB_ACTIVATE_MS ?? 1500);

if (!WEBHOOK_KEY)
  throw new Error('MT_WEBHOOK_KEY must be set (the app and the stub must share it)');

interface LegalEntity {
  id: string;
  external_id: string | null;
  status: 'pending' | 'active';
}
interface InternalAccount {
  id: string;
  external_id: string | null;
  status: 'pending_activation' | 'active';
}

const STUB_CURRENCIES = new Set(['USD', 'CAD', 'USDC', 'USDT', 'PYUSD', 'USDG']);

const legalEntities = new Map<string, LegalEntity>();
const internalAccounts = new Map<string, InternalAccount>();
const idNumbers = new Set<string>();
const idempotent = new Map<string, unknown>(); // Idempotency-Key -> response body

async function sendWebhook(topic: string, id: string): Promise<void> {
  const body = JSON.stringify({ event: 'activated', data: { id } });
  const signature = createHmac('sha256', WEBHOOK_KEY!).update(body).digest('hex');
  try {
    const res = await fetch(APP_WEBHOOK_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature': signature,
        'x-topic': topic,
        'x-webhook-id': randomUUID(),
        'x-live-mode': 'false',
      },
      body,
    });
    console.log(`webhook ${topic}.activated ${id} -> ${res.status}`);
  } catch (err) {
    console.error(`webhook ${topic} failed: ${(err as Error).message}`);
  }
}

const accountView = (ia: InternalAccount) => {
  const active = ia.status === 'active';
  const number = '29015' + ia.id.replace(/\D/g, '').slice(0, 5).padEnd(5, '0');
  return {
    ...ia,
    object: 'internal_account',
    live_mode: false,
    account_details: active
      ? [{ account_number_safe: number.slice(-4), account_number: number }]
      : [],
    routing_details: active ? [{ routing_number: '021000021' }] : [],
  };
};

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const chunk of req) raw += String(chunk);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://stub');
  const key = req.headers['idempotency-key'];
  if (req.method === 'POST' && typeof key === 'string' && idempotent.has(key)) {
    return json(res, 200, idempotent.get(key));
  }

  let m: RegExpMatchArray | null;
  if (req.method === 'POST' && url.pathname === '/api/legal_entities') {
    const body = await readBody(req);
    const ids = (body.identifications as { id_number?: string }[] | undefined) ?? [];
    const dupe = ids.find((i) => i.id_number && idNumbers.has(i.id_number));
    if (dupe) {
      return json(res, 422, {
        errors: {
          code: 'parameter_invalid',
          message: 'A legal entity with this us_ssn already exists',
        },
      });
    }
    ids.forEach((i) => i.id_number && idNumbers.add(i.id_number));
    const le: LegalEntity = {
      id: randomUUID(),
      external_id: (body.external_id as string) ?? null,
      status: 'pending',
    };
    legalEntities.set(le.id, le);
    setTimeout(() => {
      le.status = 'active';
      void sendWebhook('legal_entity', le.id);
    }, ACTIVATE_AFTER_MS);
    if (typeof key === 'string') idempotent.set(key, le);
    return json(res, 200, le);
  }

  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/legal_entities\/([\w-]+)$/))) {
    const le = legalEntities.get(m[1]!);
    return le ? json(res, 200, le) : json(res, 404, { errors: { message: 'Resource not found' } });
  }

  if (req.method === 'POST' && url.pathname === '/api/internal_accounts') {
    const body = await readBody(req);
    // Mirrors the SDK's currency union; real support depends on your MT connection.
    if (!STUB_CURRENCIES.has(body.currency as string)) {
      return json(res, 422, {
        errors: {
          message: `[stub] currency ${String(body.currency)} is not supported on this connection`,
        },
      });
    }
    if (!legalEntities.get(body.legal_entity_id as string)) {
      return json(res, 422, { errors: { message: 'legal_entity_id is invalid' } });
    }
    const ia: InternalAccount = {
      id: randomUUID(),
      external_id: (body.external_id as string) ?? null,
      status: 'pending_activation',
    };
    internalAccounts.set(ia.id, ia);
    setTimeout(() => {
      ia.status = 'active';
      void sendWebhook('internal_account', ia.id);
    }, ACTIVATE_AFTER_MS);
    const view = accountView(ia);
    if (typeof key === 'string') idempotent.set(key, view);
    return json(res, 200, view);
  }

  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/internal_accounts\/([\w-]+)$/))) {
    const ia = internalAccounts.get(m[1]!);
    return ia
      ? json(res, 200, accountView(ia))
      : json(res, 404, { errors: { message: 'Resource not found' } });
  }

  json(res, 404, { errors: { message: `stub does not implement ${req.method} ${url.pathname}` } });
}

createServer((req, res) => {
  handle(req, res).catch((err: unknown) => json(res, 500, { errors: { message: String(err) } }));
}).listen(PORT, '127.0.0.1', () => {
  console.log(`MT stub on http://localhost:${PORT} — webhooks -> ${APP_WEBHOOK_URL}`);
});
