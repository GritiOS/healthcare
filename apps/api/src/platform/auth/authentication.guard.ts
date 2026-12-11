import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { RequestContextStore } from '../context/request-context';
import { Errors } from '../http/app-error';
import { IS_PUBLIC } from '../http/decorators';
import { AccessTokenService } from './access-token.service';
import { SessionRevocations } from './session-revocations';

/** Verifies the bearer access token and fills the request context (Phase 04 replaces the bootstrap mode). */
@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: AccessTokenService,
    private readonly revocations: SessionRevocations,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const header = ctx.switchToHttp().getRequest<Request>().header('authorization') ?? '';
    const match = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(header);
    const claims = match ? this.tokens.verify(match[1]!) : null;
    if (!claims || (await this.revocations.isRevoked(claims.sessionId))) throw Errors.unauthenticated();

    const context = RequestContextStore.require();
    context.userId = claims.userId;
    context.sessionId = claims.sessionId;
    context.realm = claims.realm;
    context.tenantId = claims.tenantId;
    context.membershipId = claims.membershipId;
    context.supportGrantId = claims.supportGrantId;
    context.readOnly = Boolean(claims.supportGrantId);
    if (claims.realm === 'tenant' && claims.membershipId) {
      context.actor = { type: 'user', id: claims.membershipId, label: claims.name };
    } else if (claims.realm === 'identity') {
      context.actor = { type: 'user', id: claims.userId, label: claims.name };
    } else {
      const support = claims.supportGrantId ? ' (support access)' : '';
      context.actor = { type: 'platform_user', id: claims.userId, label: `${claims.name}${support}` };
    }
    return true;
  }
}
