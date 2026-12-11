import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { ENV, Env } from '../config/env';
import { RequestContextStore } from '../context/request-context';
import { Errors } from '../http/app-error';
import { IS_PUBLIC } from '../http/decorators';

/**
 * Phase 03: only the bootstrap mode exists (ADJ-02). It authenticates a single platform administrator with a
 * shared token and is refused at start-up outside local/test/dev. Phase 04 replaces this with token
 * authentication that produces the same request context.
 */
@Injectable()
export class AuthenticationGuard implements CanActivate {
  private readonly bootstrapToken?: Buffer;

  constructor(
    private readonly reflector: Reflector,
    @Inject(ENV) private readonly env: Env,
  ) {
    if (env.AUTH_MODE === 'bootstrap' && env.BOOTSTRAP_TOKEN)
      this.bootstrapToken = Buffer.from(env.BOOTSTRAP_TOKEN);
  }

  canActivate(ctx: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const header = req.header('authorization') ?? '';
    const context = RequestContextStore.require();

    if (this.env.AUTH_MODE === 'bootstrap' && this.bootstrapToken) {
      const [scheme, token] = header.split(' ');
      const given = Buffer.from(token ?? '');
      if (
        scheme !== 'Bootstrap' ||
        given.length !== this.bootstrapToken.length ||
        !timingSafeEqual(given, this.bootstrapToken)
      ) {
        throw Errors.unauthenticated();
      }
      context.actor = { type: 'platform_user', id: null, label: 'bootstrap-admin' };
      context.permissions = 'all';
      return true;
    }
    // Token authentication arrives in Phase 04.
    throw Errors.unauthenticated();
  }
}
