import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.module';

/**
 * Revoked session ids, checked on every request so logout, suspension and reuse detection take effect before the
 * access token expires (AR-05). The database remains the source of truth for refresh.
 */
@Injectable()
export class SessionRevocations {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async revoke(sessionIds: string[], ttlSeconds = 13 * 3600): Promise<void> {
    if (!sessionIds.length) return;
    const multi = this.redis.multi();
    for (const id of sessionIds) multi.set(`session-revoked:${id}`, '1', 'EX', ttlSeconds);
    await multi.exec();
  }

  async isRevoked(sessionId: string): Promise<boolean> {
    return (await this.redis.exists(`session-revoked:${sessionId}`)) === 1;
  }
}
