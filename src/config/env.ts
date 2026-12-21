import { z } from 'zod';

const csv = z
  .string()
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.string().min(32, 'each INTERNAL_API_KEYS entry must be >= 32 chars')).min(1));

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    DATABASE_URL: z.url(),
    MT_ORGANIZATION_ID: z.uuid(),
    MT_API_KEY: z.string().min(1),
    MT_WEBHOOK_KEY: z.string().min(1),
    MT_CONNECTION_ID: z
      .string()
      .optional()
      .transform((v) => (v ? v : undefined))
      .pipe(z.uuid().optional()),
    MT_LIVE_MODE: bool.default(false),
    /** Override MT's API host — only for the local stub (npm run mt:stub). Unset in real environments. */
    MT_BASE_URL: z
      .string()
      .optional()
      .transform((v) => (v ? v : undefined))
      .pipe(z.url().optional()),
    INTERNAL_API_KEYS: csv,
  })
  .refine((e) => !(e.NODE_ENV === 'production' && e.MT_BASE_URL), {
    path: ['MT_BASE_URL'],
    message: 'must not be set in production (it exists only to point at the local stub)',
  });

export type Env = z.infer<typeof envSchema>;

/** Used by ConfigModule.forRoot({ validate }) — fails fast at boot with a readable message. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    // Only field paths and messages — never echo values, they may be secrets.
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${issues.join('\n')}`);
  }
  return parsed.data;
}
