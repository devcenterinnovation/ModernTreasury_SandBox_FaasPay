# faaspay-mt-onboarding

FaaSPay's onboarding service on Modern Treasury (MT). It does two things: it creates an MT
**legal entity** for each user (the KYC record), and it opens an **internal account** for that
user once KYC is approved. MT webhooks keep the local status in step with MT.

The service sits behind FaaSPay's main backend and is never exposed to browsers.

```
FaaSPay backend ──x-api-key──▶  POST /v1/customers                 → MT legal entity (pending)
                                                                     ⇣ webhook legal_entity.activated
                                POST /v1/customers/:id/accounts    → MT internal account (pending_activation)
                                                                     ⇣ webhook internal_account.activated
                                GET  /v1/accounts/:id/bank-details ← full numbers, fetched live from MT
```

**Stack:** NestJS 11, TypeScript (strict), Drizzle ORM with Postgres, the official `modern-treasury`
SDK, pino, and Jest.

## Running locally

### One-time setup

```bash
npm ci
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"   # → INTERNAL_API_KEYS
colima start                      # or any Docker runtime
docker compose up -d db           # Postgres on 127.0.0.1:5433
npm run db:migrate
```

There are two ways to test. **Mode A** is the default: it runs against the real MT sandbox. **Mode B**
uses a local stub instead, for when you're offline or have no MT keys.

### Mode A: MT sandbox

`.env` needs your sandbox `MT_ORGANIZATION_ID` and `MT_API_KEY`, and `MT_BASE_URL` must be empty.

| Terminal | Command                             |
| -------- | ----------------------------------- |
| 1        | `npm run dev`                       |
| 2        | `ngrok http 3000`                   |
| 3        | `npm run test:api` (or use Postman) |

The first time, create the webhook endpoint in MT (**Developers → Webhook Endpoints**):

- URL: `https://<ngrok-domain>/webhooks/modern-treasury`
- Topics: `legal_entity` and `internal_account`

Copy the endpoint's webhook key into `MT_WEBHOOK_KEY` and restart terminal 1. Your free ngrok domain
stays the same across restarts, so you only do this once. To check the MT credentials on their own,
run `npm run sandbox:smoke`.

### Mode B: offline stub

The stub plays MT: it activates entities and accounts after about 1.5 s and sends signed webhooks to
the app, so you don't need ngrok. `MT_WEBHOOK_KEY` can be any value, as long as the app and the stub
share it (they both read it from `.env`).

| Terminal | Command                                         |
| -------- | ----------------------------------------------- |
| 1        | `npm run mt:stub`                               |
| 2        | `MT_BASE_URL=http://localhost:4010 npm run dev` |
| 3        | `npm run test:api`                              |

The stub listens on 127.0.0.1 only, and the service refuses to boot with `MT_BASE_URL` set when
`NODE_ENV=production`.

### Postman

Import `postman/faaspay-mt-onboarding.postman_collection.json` and
`postman/local.postman_environment.json`. In the environment, set `apiKey` (from `INTERNAL_API_KEYS`)
and `webhookKey` (`MT_WEBHOOK_KEY`), then run the folders in order.

`npm run test:api` runs the same collection headless with newman and reads both keys from `.env`.
newman is fetched on demand through `npx`, pinned to 6.2.3, rather than installed as a devDependency.
Its Postman runtime pulls in packages with open security advisories, so keeping it out of the lockfile
keeps `npm audit` clean for this service.
To run a single folder: `npm run test:api -- --folder "2. Negative cases"`.

| Folder                  | Covers                                                                                          |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| 0. Health               | DB connectivity                                                                                 |
| 1. Onboarding flow      | KYC → webhook activation → account → webhook activation → bank details, with idempotency checks |
| 2. Negative cases       | auth, validation, age gate, MT 422 pass-through, 404s (runs on its own)                         |
| 3. Webhooks (simulated) | signature rejection, processing, replay dedupe, live-mode isolation (needs folder 1 first)      |

Each run of folder 1 creates a new customer with a random fake SSN.

## API

Every `/v1` route needs the header `x-api-key: <one of INTERNAL_API_KEYS>`.

| Method | Path                            | Notes                                                                                                                                                                |
| ------ | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/v1/customers`                 | Individual KYC. Idempotent on `externalRef` (the FaaSPay user id).                                                                                                   |
| GET    | `/v1/customers/:id`             | Returns `kycStatus` as `creating`, `pending`, `active`, `denied` or `suspended`.                                                                                     |
| POST   | `/v1/customers/:id/sync`        | Pulls the current status from MT. Use it if a webhook was missed.                                                                                                    |
| POST   | `/v1/customers/:id/accounts`    | `{ "currency": "USD" }`. One account per currency. Returns 409 until KYC is active. MT decides which currencies your connection supports; others come back as a 422. |
| GET    | `/v1/customers/:id/accounts`    |                                                                                                                                                                      |
| GET    | `/v1/accounts/:id`              | Shows only the last 4 digits of the account number, plus the routing number.                                                                                         |
| GET    | `/v1/accounts/:id/bank-details` | Full account and routing numbers from MT, sent with `Cache-Control: no-store`.                                                                                       |
| POST   | `/webhooks/modern-treasury`     | Public route, authenticated by HMAC signature.                                                                                                                       |
| GET    | `/health`                       | Public. Checks the database.                                                                                                                                         |

Example request body for `POST /v1/customers`:

```json
{
  "externalRef": "usr_123",
  "firstName": "Ada",
  "lastName": "Testuser",
  "dateOfBirth": "1990-05-14",
  "email": "ada@example.com",
  "phone": "+12125550187",
  "employmentStatus": "employed",
  "address": {
    "line1": "123 Main St",
    "city": "New York",
    "region": "NY",
    "postalCode": "10001",
    "country": "US"
  },
  "identification": { "type": "us_ssn", "number": "123456789", "issuingCountry": "US" },
  "termsOfUse": { "acceptedAt": "2026-12-13T05:00:00Z", "ipAddress": "203.0.113.10" }
}
```

`termsOfUse.ipAddress` must be the **end user's** IP address at the moment they accepted MT's terms,
passed through from FaaSPay. Don't send this server's IP.

## Errors

- **400:** our own validation failed. Unknown fields are rejected, not silently dropped.
- **422 `ProviderValidationError`:** MT rejected the KYC data, and its message is passed through so
  FaaSPay can show it to the user. Nothing was created upstream, so the user can fix the data and
  resubmit.
- **409:** the request is in the wrong state, for example opening an account before KYC is active.
- **502 `ProviderError`:** MT was unreachable or failed. It's safe to retry the same request.

## Design decisions

- **Minimal PII at rest.** The database holds MT ids, statuses, the last 4 digits of the account
  number and the routing number. Names, dates of birth, addresses and ID numbers are sent to MT and
  never stored or logged here. Request bodies are never logged, and credential headers are redacted.
- **Idempotency at every layer.** `externalRef` is unique, and so is the pair (customer, currency).
  Every MT create call sends an `Idempotency-Key` derived from our row id, so a retry after a timeout
  returns the original object instead of creating a duplicate. If MT returns a 4xx, the placeholder
  row is deleted so the user can resubmit with a fresh key.
- **Webhooks are signals, not data.** The signature is verified in constant time over the raw body.
  Deliveries are deduplicated on `X-Webhook-ID`, and the handler then **fetches the current object
  back from MT** instead of trusting the payload. That way, out-of-order and replayed events still end
  in the correct state. Objects are matched by MT id or by `external_id`, which covers a webhook that
  arrives before our own post-create update has been saved.
- **Environment isolation.** A webhook whose `X-Live-Mode` doesn't match `MT_LIVE_MODE` is
  acknowledged and ignored.
- **Fail-fast config.** The environment is validated with zod at boot, and error messages never echo
  secret values.
- **Defaults:** helmet, a 100 kb body limit, rate limiting (which runs before auth), constant-time
  API-key comparison, and graceful shutdown.

## Tests

| Command                                           | What                                                      |
| ------------------------------------------------- | --------------------------------------------------------- |
| `npm test`                                        | Unit tests                                                |
| `TEST_DATABASE_URL=postgres://… npm run test:e2e` | Full HTTP flow in-process: real Postgres, faked MT client |
| `npm run test:api`                                | Postman collection against a running server (Mode A or B) |
| `npm run sandbox:smoke`                           | Checks MT sandbox credentials directly (no app, no DB)    |

The e2e suite **truncates** its database, so point it at a disposable database that has already
been migrated.

## Open questions for the FaaSPay team

1. **Which currencies?** The service accepts any well-formed currency code, and MT decides what your
   connection supports. The SDK only types USD, CAD and stablecoins for creating internal accounts.
   MT's docs treat EUR and GBP as foreign-currency accounts held at a connected bank, which your MT
   account manager sets up.
2. **KYC for Canadian users.** Non-US users need a national ID or tax ID plus an ID document with an
   uploaded image. Document upload isn't implemented yet; MT's Documents API is the next piece to
   build.
3. **Required fields.** MT may require `intended_use`, expected activity volume, source of wealth and
   annual income, depending on what your MT account team decides. MT's 422 responses will name any
   that are missing.
4. **Businesses (KYB).** Only individuals are implemented so far.

## Notes

- Nest 12 is ESM-only. This project stays on Nest 11 with CommonJS for a simple Jest setup, and is
  ready to migrate later.
- `postgres` is pinned to v3 because v4 is ESM-only.
- Run the app with `nest start` or `tsc`, never with `tsx`, ts-node's transpile-only mode or any other esbuild-based runner. Those don't emit decorator metadata, so Nest's dependency injection resolves constructor parameters to `undefined`. `tsx` is only used for the plain script in `scripts/`.
- `npm audit` reports zero vulnerabilities in production dependencies. The remaining moderate
  findings are in Jest's dev-only coverage tooling.
