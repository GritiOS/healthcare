import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.module';
import { AppError } from './app-error';

/** Fixed-window counters in Redis for abuse protection (SECURITY_COMPLIANCE.md §5). */
@Injectable()
export class RateLimitService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Counts one hit; throws 429 when the limit is exceeded. */
  async consume(bucket: string, limit: number, windowSeconds: number): Promise<void> {
    const key = `rl:${bucket}`;
    const [[, count], [, ttl]] = (await this.redis.multi().incr(key).ttl(key).exec()) as [
      [null, number],
      [null, number],
    ];
    if (ttl < 0) await this.redis.expire(key, windowSeconds);
    if (count > limit) {
      throw new AppError('rate-limited', 'Too many attempts. Try again later.', undefined, {
        retryAfter: ttl > 0 ? ttl : windowSeconds,
      });
    }
  }

  /** Returns true if the bucket is already over the limit, without counting. */
  async isBlocked(bucket: string, limit: number): Promise<boolean> {
    const value = await this.redis.get(`rl:${bucket}`);
    return value !== null && Number(value) >= limit;
  }

  async reset(bucket: string): Promise<void> {
    await this.redis.del(`rl:${bucket}`);
  }
}
