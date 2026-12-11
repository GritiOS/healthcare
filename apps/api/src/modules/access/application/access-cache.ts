import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../../../platform/redis';

/**
 * Cache generation per tenant. Any change to roles, permissions, assignments or membership status bumps the
 * generation, so cached access snapshots of that tenant are no longer used.
 */
@Injectable()
export class AccessCache {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async generation(tenantId: string): Promise<string> {
    return (await this.redis.get(`access-gen:${tenantId}`)) ?? '0';
  }

  async bump(tenantId: string): Promise<void> {
    await this.redis.incr(`access-gen:${tenantId}`);
  }

  async get(key: string): Promise<string | null> {
    return this.redis.get(key);
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(key, value, 'EX', ttlSeconds);
  }

  async del(key: string): Promise<void> {
    await this.redis.del(key);
  }
}
