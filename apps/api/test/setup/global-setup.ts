import IORedis from 'ioredis';
import { Client } from 'pg';
import type { TestProject } from 'vitest/node';
import { enableLocalRoleLogins } from '../../src/platform/database/local-roles';
import { migrate, MIGRATIONS_DIR } from '../../src/platform/database/migrator';

declare module 'vitest' {
  export interface ProvidedContext {
    testDb: { name: string; host: string; port: string; adminUrl: string };
  }
}

/**
 * Creates a disposable database, applies all migrations as the migrator, and drops it afterwards.
 * Requires PostgreSQL reachable at TEST_DATABASE_ADMIN_URL (Docker Compose locally, a service container in CI).
 */
export default async function setup(project: TestProject) {
  const adminUrl =
    process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
  const url = new URL(adminUrl);
  const name = `hms_test_${Date.now()}_${process.pid}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  url.pathname = `/${name}`;
  await migrate(url.toString(), MIGRATIONS_DIR);
  await enableLocalRoleLogins(url.toString());
  // Tests start organizations on an unlimited trial; limit tests set per-organization overrides explicitly.
  const c = new Client({ connectionString: url.toString() });
  await c.connect();
  await c.query(
    `UPDATE platform.platform_settings SET value = '{"planCode": "enterprise", "days": 30}' WHERE key = 'trial'`,
  );
  await c.end();
  // Rate-limit counters from earlier runs would otherwise leak into this run (shared local Redis).
  const redis = new IORedis(process.env.REDIS_URL ?? 'redis://localhost:6379');
  const keys = await redis.keys('rl:*');
  if (keys.length) await redis.del(...keys);
  await redis.quit();
  project.provide('testDb', { name, host: url.hostname, port: url.port || '5432', adminUrl: url.toString() });

  return async () => {
    const c = new Client({ connectionString: adminUrl });
    await c.connect();
    await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await c.end();
  };
}
