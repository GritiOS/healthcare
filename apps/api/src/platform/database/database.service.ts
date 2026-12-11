import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, PoolClient } from 'pg';
import { ENV, Env } from '../config/env';

export type Db = NodePgDatabase<Record<string, never>> & { $client: PoolClient };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Owns the connection pools and runs every unit of work in a transaction.
 * Tenant transactions set `app.tenant_id` transaction-locally so Row-Level Security applies (ADR-0005).
 */
@Injectable()
export class DatabaseService implements OnModuleDestroy {
  readonly appPool: Pool;
  readonly platformPool: Pool;

  constructor(@Inject(ENV) env: Env) {
    this.appPool = new Pool({
      connectionString: env.DATABASE_URL,
      max: env.DB_POOL_MAX,
      application_name: 'hms-api',
    });
    this.platformPool = new Pool({
      connectionString: env.PLATFORM_DATABASE_URL,
      max: Math.max(2, Math.floor(env.DB_POOL_MAX / 2)),
      application_name: 'hms-platform',
    });
  }

  /** Runs `fn` as `app_user` with the tenant context set for the duration of the transaction. */
  tenantTransaction<T>(tenantId: string, fn: (db: Db) => Promise<T>): Promise<T> {
    assertUuid(tenantId);
    return run(this.appPool, tenantId, fn);
  }

  /**
   * Runs `fn` as `platform_user`. When `tenantId` is given, the tenant context is set as well, so
   * tenant-table writes still pass RLS checks.
   */
  platformTransaction<T>(fn: (db: Db) => Promise<T>, tenantId?: string): Promise<T> {
    if (tenantId !== undefined) assertUuid(tenantId);
    return run(this.platformPool, tenantId, fn);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.appPool.end(), this.platformPool.end()]);
  }
}

function assertUuid(value: string): void {
  if (!UUID_RE.test(value)) throw new Error('Tenant id must be a UUID');
}

async function run<T>(pool: Pool, tenantId: string | undefined, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let released = false;
  try {
    await client.query('BEGIN');
    if (tenantId) await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const db = drizzle({ client }) as unknown as Db;
    const result = await fn(db);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      client.release(true);
      released = true;
    }
    throw err;
  } finally {
    if (!released) client.release();
  }
}
