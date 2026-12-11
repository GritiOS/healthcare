import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { DatabaseService } from '../database/database.service';
import { REDIS } from '../redis/redis.module';

const TTL_SECONDS = 15;

/** Subscription status per tenant with a short cache; the subscriptions module invalidates it on every change. */
@Injectable()
export class SubscriptionStatusCache {
  constructor(
    private readonly db: DatabaseService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async status(tenantId: string): Promise<string | null> {
    const key = `subscription-status:${tenantId}`;
    const cached = await this.redis.get(key);
    if (cached !== null) return cached === '' ? null : cached;
    const status = await this.db.tenantTransaction(tenantId, async (db) => {
      const r = await db.execute<{ status: string | null }>(
        sql`SELECT platform.subscription_status(${tenantId}::uuid) AS status`,
      );
      return r.rows[0]?.status ?? null;
    });
    await this.redis.set(key, status ?? '', 'EX', TTL_SECONDS);
    return status;
  }

  async invalidate(tenantId: string): Promise<void> {
    await this.redis.del(`subscription-status:${tenantId}`);
  }
}
