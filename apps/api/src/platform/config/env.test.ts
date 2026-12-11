import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

const base = {
  DATABASE_URL: 'postgres://a',
  PLATFORM_DATABASE_URL: 'postgres://b',
  REDIS_URL: 'redis://c',
  AUTH_MODE: 'bootstrap',
  BOOTSTRAP_TOKEN: 'x'.repeat(32),
};

describe('environment validation (BR-14)', () => {
  it.each(['staging', 'production'])('refuses bootstrap access in %s', (APP_ENV) => {
    expect(() => loadEnv({ ...base, APP_ENV })).toThrow(/Bootstrap access/);
  });
  it('allows bootstrap access in dev with a token', () => {
    expect(loadEnv({ ...base, APP_ENV: 'dev' }).AUTH_MODE).toBe('bootstrap');
  });
  it('requires a token of at least 32 characters', () => {
    expect(() => loadEnv({ ...base, APP_ENV: 'dev', BOOTSTRAP_TOKEN: 'short' })).toThrow();
  });
});
