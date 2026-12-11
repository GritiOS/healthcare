import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Redis } from 'ioredis';
import { from, mergeMap, Observable, of, tap } from 'rxjs';
import { RequestContextStore } from '../context/request-context';
import { REDIS } from '../redis/redis.module';
import { AppError, Errors } from './app-error';

const TTL_SECONDS = 24 * 60 * 60;
const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface StoredResponse {
  state: 'processing' | 'done';
  hash: string;
  status?: number;
  body?: unknown;
}

/**
 * Replays the stored response for a repeated `Idempotency-Key` on POST requests (API_DOCUMENTATION.md §8).
 * Keys are scoped by tenant (or platform) and route and retained for 24 hours.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly reflector: Reflector,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const key = req.header('idempotency-key');
    if (req.method !== 'POST' || !key) return next.handle();
    if (!KEY_RE.test(key)) throw Errors.badRequest('Idempotency-Key must be a UUID.');

    const context = RequestContextStore.get();
    const scope = context?.tenantId ?? 'platform';
    const redisKey = `idem:${scope}:${req.method}:${req.route?.path ?? req.path}:${key}`;
    const hash = createHash('sha256')
      .update(JSON.stringify({ path: req.path, body: req.body ?? null }))
      .digest('hex');
    const successStatus = this.reflector.get<number | undefined>(HTTP_CODE_METADATA, ctx.getHandler()) ?? 201;

    return from(
      this.redis.set(
        redisKey,
        JSON.stringify({ state: 'processing', hash } satisfies StoredResponse),
        'EX',
        TTL_SECONDS,
        'NX',
      ),
    ).pipe(
      mergeMap((acquired) => {
        if (acquired) {
          return next.handle().pipe(
            tap({
              next: (body) => {
                const stored: StoredResponse = { state: 'done', hash, status: successStatus, body };
                void this.redis.set(redisKey, JSON.stringify(stored), 'EX', TTL_SECONDS);
              },
              error: () => void this.redis.del(redisKey),
            }),
          );
        }
        return from(this.redis.get(redisKey)).pipe(
          mergeMap((raw) => {
            const stored = raw ? (JSON.parse(raw) as StoredResponse) : undefined;
            if (!stored)
              throw Errors.conflict('Idempotency key expired during processing; retry the request.');
            if (stored.hash !== hash)
              throw new AppError(
                'conflict',
                'This Idempotency-Key was already used for a different request.',
              );
            if (stored.state === 'processing')
              throw new AppError('conflict', 'A request with this Idempotency-Key is still being processed.');
            res.status(stored.status ?? successStatus);
            res.setHeader('Idempotent-Replayed', 'true');
            return of(stored.body);
          }),
        );
      }),
    );
  }
}
