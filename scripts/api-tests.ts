/**
 * Runs the Postman collection with newman, taking credentials from .env.
 *
 *   npm run test:api                                   # whole collection
 *   npm run test:api -- --folder "2. Negative cases"
 *
 * newman is fetched on demand (pinned) instead of being a devDependency: its Postman runtime
 * pulls in packages with open advisories, and it has no business in this service's lockfile.
 * Keys are passed via a temp environment file (0600, deleted after) — not argv, which other
 * local processes can read.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const NEWMAN = 'newman@6.2.3';
const COLLECTION = 'postman/faaspay-mt-onboarding.postman_collection.json';
const ENVIRONMENT = 'postman/local.postman_environment.json';

const { values } = parseArgs({
  options: {
    folder: { type: 'string', multiple: true },
    'base-url': { type: 'string' },
  },
});

const apiKey = process.env.INTERNAL_API_KEYS?.split(',')[0]?.trim();
const webhookKey = process.env.MT_WEBHOOK_KEY;
if (!apiKey || !webhookKey) {
  console.error('INTERNAL_API_KEYS and MT_WEBHOOK_KEY must be set in .env');
  process.exit(1);
}

interface PostmanEnv {
  values: { key: string; value: string }[];
}
const env = JSON.parse(readFileSync(ENVIRONMENT, 'utf8')) as PostmanEnv;
const overrides: Record<string, string> = {
  apiKey,
  webhookKey,
  baseUrl: values['base-url'] ?? `http://localhost:${process.env.PORT ?? 3000}`,
};
for (const v of env.values) if (v.key in overrides) v.value = overrides[v.key]!;

const dir = mkdtempSync(join(tmpdir(), 'faaspay-api-tests-'));
const envFile = join(dir, 'env.json');
writeFileSync(envFile, JSON.stringify(env), { mode: 0o600 });

try {
  const args = ['--yes', NEWMAN, 'run', COLLECTION, '-e', envFile, '--delay-request', '300'];
  for (const f of values.folder ?? []) args.push('--folder', f);
  const result = spawnSync('npx', args, { stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
