import { z } from 'zod';

const LOCAL_ENVS = ['local', 'test', 'dev'] as const;
const csv = z
  .string()
  .default('')
  .transform((s) =>
    s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  );
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

export const envSchema = z
  .object({
    APP_ENV: z.enum(['local', 'test', 'dev', 'staging', 'production']),
    PORT: z.coerce.number().int().positive().default(3000),
    /** Connection as `app_user` (tenant APIs, RLS enforced). */
    DATABASE_URL: z.string().min(1),
    /** Connection as `platform_user` (platform APIs, authentication, outbox relay, maintenance jobs). */
    PLATFORM_DATABASE_URL: z.string().min(1),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
    REDIS_URL: z.string().min(1),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    OUTBOX_POLL_MS: z.coerce.number().int().min(100).default(1000),
    /** HMAC key for access tokens (≥ 32 characters). */
    JWT_SECRET: z.string().min(32),
    /** Base64-encoded 32-byte key for field encryption (MFA secrets). */
    DATA_ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'Must be 32 bytes, base64-encoded.'),
    WEB_APP_URL: z.url().default('http://localhost:5173'),
    ADMIN_APP_URL: z.url().default('http://localhost:5174'),
    BOOKING_APP_URL: z.url().default('http://localhost:5175'),
    /** Browser origins allowed to call the API with credentials. */
    CORS_ORIGINS: csv,
    COOKIE_SECURE: bool.default(true),
    COOKIE_SAMESITE: z.enum(['strict', 'lax', 'none']).default('strict'),
    MAIL_TRANSPORT: z.enum(['smtp', 'log', 'memory']).default('smtp'),
    SMTP_URL: z.string().optional(),
    MAIL_FROM: z.string().default('Hospital Platform <no-reply@localhost>'),
    /** Multiplier for per-IP limits on authentication endpoints (1 in production; raised for automated tests). */
    AUTH_IP_LIMIT_FACTOR: z.coerce.number().int().min(1).max(100000).default(1),
    /** General request budgets per minute (R16-61): a signed-in user, a public address, a provider address. */
    RATE_LIMIT_USER_PER_MINUTE: z.coerce.number().int().min(1).default(600),
    RATE_LIMIT_PUBLIC_PER_MINUTE: z.coerce.number().int().min(1).default(120),
    RATE_LIMIT_PROVIDER_PER_MINUTE: z.coerce.number().int().min(1).default(600),
    /** Separates the request budgets of environments that share one Redis (for example staging and a test run). */
    RATE_LIMIT_NAMESPACE: z
      .string()
      .regex(/^[A-Za-z0-9_-]{0,40}$/)
      .default(''),
    /** Bearer token for `/metrics` (R16-64); without it the endpoint is not served. */
    METRICS_TOKEN: z.string().min(24).optional(),
    /** File the backup job writes after each successful backup (R16-63), reported as the backup's age. */
    BACKUP_STATUS_FILE: z.string().optional(),
    /** Patient documents (ADR-0017, P7-1): encrypted files on the VM disk, or an S3-compatible bucket (e.g. R2). */
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    STORAGE_DIR: z.string().default('./data/files'),
    S3_ENDPOINT: z.url().optional(),
    S3_REGION: z.string().default('auto'),
    S3_BUCKET: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_FORCE_PATH_STYLE: bool.default(false),
    /** The API's public address, for provider callbacks (payments, delivery receipts). */
    API_PUBLIC_URL: z.url().default('http://localhost:3000'),
    /** Provider endpoints (Phase 16C); changed only to point tests at local stand-ins. */
    INTEGRATION_RAZORPAY_URL: z.url().default('https://api.razorpay.com'),
    INTEGRATION_MSG91_URL: z.url().default('https://control.msg91.com'),
    INTEGRATION_WHATSAPP_URL: z.url().default('https://graph.facebook.com'),
    /** Phase 16D: ABDM gateway (HIE-CM) and ABHA services; the sandbox until the facility is certified (P16-3). */
    INTEGRATION_ABDM_URL: z.url().default('https://dev.abdm.gov.in'),
    INTEGRATION_ABHA_URL: z.url().default('https://abhasbx.abdm.gov.in/abha/api'),
    /** Phase 16D: National Health Claims Exchange; unset until the organization is onboarded (P16-4). */
    INTEGRATION_NHCX_URL: z.url().optional(),
    /** Allow webhooks to http and private addresses (local, test and dev only). */
    WEBHOOKS_ALLOW_PRIVATE: bool.default(false),
  })
  .superRefine((env, ctx) => {
    const local = (LOCAL_ENVS as readonly string[]).includes(env.APP_ENV);
    if (env.MAIL_TRANSPORT === 'smtp' && !env.SMTP_URL) {
      ctx.addIssue({ code: 'custom', path: ['SMTP_URL'], message: 'Required when MAIL_TRANSPORT=smtp.' });
    }
    if (!local && env.MAIL_TRANSPORT !== 'smtp') {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_TRANSPORT'],
        message: 'Only smtp is allowed outside local/test/dev.',
      });
    }
    if (!local && !env.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'Cookies must be Secure outside local/test/dev.',
      });
    }
    if (!local && env.WEBHOOKS_ALLOW_PRIVATE) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEBHOOKS_ALLOW_PRIVATE'],
        message: 'Webhooks to private addresses are allowed only in local/test/dev.',
      });
    }
    if (env.STORAGE_DRIVER === 's3') {
      for (const key of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const)
        if (!env[key])
          ctx.addIssue({ code: 'custom', path: [key], message: 'Required when STORAGE_DRIVER=s3.' });
    }
    if (env.COOKIE_SAMESITE === 'none' && !env.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SAMESITE'],
        message: 'SameSite=None requires COOKIE_SECURE=true.',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export const ENV = Symbol('ENV');

export function loadEnv(source: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
