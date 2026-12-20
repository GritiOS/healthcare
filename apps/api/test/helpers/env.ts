import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inject } from 'vitest';
import { Env, loadEnv } from '../../src/platform/config';

export const WEB_ORIGIN = 'http://localhost:5173';

export function testEnv(overrides: Record<string, string> = {}): Env {
  const db = inject('testDb');
  const url = (role: string) => `postgres://${role}:${role}@${db.host}:${db.port}/${db.name}`;
  return loadEnv({
    APP_ENV: 'test',
    DATABASE_URL: url('app_user'),
    PLATFORM_DATABASE_URL: url('platform_user'),
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
    LOG_LEVEL: 'silent',
    JWT_SECRET: 'test-jwt-secret-0123456789abcdefghijkl',
    DATA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
    MAIL_TRANSPORT: 'memory',
    COOKIE_SECURE: 'false',
    CORS_ORIGINS: WEB_ORIGIN,
    WEB_APP_URL: WEB_ORIGIN,
    ADMIN_APP_URL: 'http://localhost:5174',
    AUTH_IP_LIMIT_FACTOR: '10000',
    RATE_LIMIT_USER_PER_MINUTE: '100000',
    RATE_LIMIT_PUBLIC_PER_MINUTE: '100000',
    RATE_LIMIT_PROVIDER_PER_MINUTE: '100000',
    STORAGE_DIR: join(tmpdir(), 'hms-test-files'),
    ...overrides,
  });
}

export const adminUrl = () => inject('testDb').adminUrl;
