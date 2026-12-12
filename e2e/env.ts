/**
 * Local E2E environment: API on :3000 (local database), web on :5173, admin on :5174, booking page on :5175,
 * Mailpit on :8025.
 */
export const API_ENV: Record<string, string> = {
  APP_ENV: 'local',
  PORT: '3000',
  DATABASE_URL: process.env.E2E_DATABASE_URL ?? 'postgres://app_user:app_user@localhost:5432/hms',
  PLATFORM_DATABASE_URL:
    process.env.E2E_PLATFORM_DATABASE_URL ?? 'postgres://platform_user:platform_user@localhost:5432/hms',
  MIGRATION_DATABASE_URL:
    process.env.E2E_MIGRATION_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/hms',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  JWT_SECRET: 'e2e-jwt-secret-0123456789abcdefghijklmn',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
  MAIL_TRANSPORT: 'smtp',
  SMTP_URL: 'smtp://localhost:1025',
  WEB_APP_URL: 'http://localhost:5173',
  ADMIN_APP_URL: 'http://localhost:5174',
  BOOKING_APP_URL: 'http://localhost:5175',
  CORS_ORIGINS: 'http://localhost:5173,http://localhost:5174',
  COOKIE_SECURE: 'false',
  AUTH_IP_LIMIT_FACTOR: '1000',
  LOG_LEVEL: 'warn',
  STORAGE_DIR: '/tmp/hms-e2e-files',
};

export const MAILPIT = 'http://localhost:8025';
