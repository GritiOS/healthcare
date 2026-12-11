import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { DatabaseService } from '../database/database.service';
import { REDIS } from '../redis/redis.module';

const TTL_SECONDS = 15;

/** Tenant status with a short cache (PHASE_03_REVIEW O-04). Status changes invalidate it immediately. */
@Injectable()
export class TenantStatusCache {
  constructor(
    private readonly db: DatabaseService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async status(tenantId: string): Promise<string | null> {
    const key = `tenant-status:${tenantId}`;
    const cached = await this.redis.get(key);
    if (cached !== null) return cached === '' ? null : cached;
    const status = await this.db.tenantTransaction(tenantId, async (db) => {
      const r = await db.execute<{ status: string | null }>(
        sql`SELECT platform.tenant_status(${tenantId}::uuid) AS status`,
      );
      return r.rows[0]?.status ?? null;
    });
    await this.redis.set(key, status ?? '', 'EX', TTL_SECONDS);
    return status;
  }

  async invalidate(tenantId: string): Promise<void> {
    await this.redis.del(`tenant-status:${tenantId}`);
  }
}
