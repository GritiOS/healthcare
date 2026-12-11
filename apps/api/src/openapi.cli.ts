/* eslint-disable no-console */
import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildOpenApi, createHttpApp } from './bootstrap';
import { loadEnv } from './platform/config';

/** Writes docs/openapi/openapi.json. Needs no running database (pools connect lazily). */
async function main(): Promise<void> {
  const env = loadEnv({
    APP_ENV: 'test',
    DATABASE_URL: 'postgres://unused@localhost/unused',
    PLATFORM_DATABASE_URL: 'postgres://unused@localhost/unused',
    REDIS_URL: 'redis://localhost:6379',
    JWT_SECRET: 'x'.repeat(32),
    DATA_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
    MAIL_TRANSPORT: 'memory',
  });
  const app = await createHttpApp(env, { logger: false });
  await app.init();
  const doc = buildOpenApi(app);
  const out = join(__dirname, '..', '..', '..', '..', 'docs', 'openapi', 'openapi.json');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
  await app.close();
  console.log(`OpenAPI written to ${out}`);
}

void main();
