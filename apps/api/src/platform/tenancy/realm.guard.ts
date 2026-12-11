import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { API_REALM, ApiRealm } from '../auth/realm';
import { RequestContextStore } from '../context/request-context';
import { Errors } from '../http/app-error';
import { IS_PUBLIC } from '../http/decorators';
import { TenantStatusCache } from './tenant-status.cache';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Checks that the token's realm matches the endpoint (platform, tenant or own account), refuses inactive tenants
 * (BR-04) and enforces read-only support sessions (AR-10).
 */
@Injectable()
export class RealmGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tenantStatus: TenantStatusCache,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const realm = this.reflector.getAllAndOverride<ApiRealm | undefined>(API_REALM, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!realm) throw new Error(`Controller ${ctx.getClass().name} declares no API realm`);
    const context = RequestContextStore.require();

    if (realm === 'identity') return true;
    if (realm === 'platform') {
      if (context.realm !== 'platform') throw Errors.permissionDenied();
      return true;
    }
    if (context.realm !== 'tenant' || !context.tenantId) throw Errors.permissionDenied();
    if ((await this.tenantStatus.status(context.tenantId)) !== 'active') throw Errors.tenantInactive();
    if (context.readOnly && !SAFE_METHODS.has(ctx.switchToHttp().getRequest<Request>().method)) {
      throw Errors.permissionDenied();
    }
    return true;
  }
}
