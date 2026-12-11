import { inject } from 'vitest';
import { Env, loadEnv } from '../../src/platform/config';

export const BOOTSTRAP_TOKEN = 'test-bootstrap-token-0123456789abcdef';

export function testEnv(overrides: Record<string, string> = {}): Env {
  const db = inject('testDb');
  const url = (role: string) => `postgres://${role}:${role}@${db.host}:${db.port}/${db.name}`;
  return loadEnv({
    APP_ENV: 'test',
    DATABASE_URL: url('app_user'),
    PLATFORM_DATABASE_URL: url('platform_user'),
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
    AUTH_MODE: 'bootstrap',
    BOOTSTRAP_TOKEN,
    LOG_LEVEL: 'silent',
    ...overrides,
  });
}

export const adminUrl = () => inject('testDb').adminUrl;
