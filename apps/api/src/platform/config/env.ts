import { z } from 'zod';

const BOOTSTRAP_ALLOWED = ['local', 'test', 'dev'] as const;

export const envSchema = z
  .object({
    APP_ENV: z.enum(['local', 'test', 'dev', 'staging', 'production']),
    PORT: z.coerce.number().int().positive().default(3000),
    /** Connection as `app_user` (tenant APIs, RLS enforced). */
    DATABASE_URL: z.string().min(1),
    /** Connection as `platform_user` (platform APIs, outbox relay, maintenance jobs). */
    PLATFORM_DATABASE_URL: z.string().min(1),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
    REDIS_URL: z.string().min(1),
    AUTH_MODE: z.enum(['bootstrap', 'token']).default('token'),
    BOOTSTRAP_TOKEN: z.string().min(32).optional(),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    OUTBOX_POLL_MS: z.coerce.number().int().min(100).default(1000),
  })
  .superRefine((env, ctx) => {
    if (env.AUTH_MODE === 'bootstrap') {
      if (!(BOOTSTRAP_ALLOWED as readonly string[]).includes(env.APP_ENV)) {
        ctx.addIssue({
          code: 'custom',
          path: ['AUTH_MODE'],
          message: `Bootstrap access is only allowed in ${BOOTSTRAP_ALLOWED.join(', ')} environments.`,
        });
      }
      if (!env.BOOTSTRAP_TOKEN) {
        ctx.addIssue({ code: 'custom', path: ['BOOTSTRAP_TOKEN'], message: 'Required in bootstrap mode.' });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export const ENV = Symbol('ENV');

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
