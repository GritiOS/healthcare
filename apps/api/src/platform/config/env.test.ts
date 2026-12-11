import { describe, expect, it } from 'vitest';
import { loadEnv } from './env';

const base = {
  DATABASE_URL: 'postgres://a',
  PLATFORM_DATABASE_URL: 'postgres://b',
  REDIS_URL: 'redis://c',
  JWT_SECRET: 'x'.repeat(32),
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  MAIL_TRANSPORT: 'smtp',
  SMTP_URL: 'smtp://localhost:1025',
};

describe('environment validation', () => {
  it('accepts a production configuration', () => {
    expect(loadEnv({ ...base, APP_ENV: 'production' }).COOKIE_SECURE).toBe(true);
  });
  it.each(['staging', 'production'])('refuses log/memory mail transports in %s', (APP_ENV) => {
    expect(() => loadEnv({ ...base, APP_ENV, MAIL_TRANSPORT: 'log' })).toThrow(/MAIL_TRANSPORT/);
  });
  it('refuses insecure cookies outside local environments', () => {
    expect(() => loadEnv({ ...base, APP_ENV: 'production', COOKIE_SECURE: 'false' })).toThrow(
      /COOKIE_SECURE/,
    );
  });
  it('requires a 32-byte encryption key and a long JWT secret', () => {
    expect(() => loadEnv({ ...base, APP_ENV: 'dev', DATA_ENCRYPTION_KEY: 'abc' })).toThrow(
      /DATA_ENCRYPTION_KEY/,
    );
    expect(() => loadEnv({ ...base, APP_ENV: 'dev', JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });
  it('parses CORS origins', () => {
    expect(
      loadEnv({ ...base, APP_ENV: 'dev', CORS_ORIGINS: 'https://a.test, https://b.test' }).CORS_ORIGINS,
    ).toEqual(['https://a.test', 'https://b.test']);
  });
});
