import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { READ_ONLY_SUBSCRIPTION_STATES, SubscriptionStatus } from '@hms/contracts';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { API_REALM, ApiRealm } from '../auth/realm';
import { RequestContextStore } from '../context/request-context';
import { Errors } from '../http/app-error';
import { IS_PUBLIC } from '../http/decorators';
import { SubscriptionStatusCache } from './subscription-status.cache';
import { TenantStatusCache } from './tenant-status.cache';

const ALLOW_READ_ONLY = 'hms:allowWhenReadOnly';
/** Endpoints that stay writable while the subscription is read-only (renewing, paying, cancelling) (SR-08). */
export const AllowWhenReadOnly = () => SetMetadata(ALLOW_READ_ONLY, true);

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
    private readonly subscriptionStatus: SubscriptionStatusCache,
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
    const method = ctx.switchToHttp().getRequest<Request>().method;
    if (context.readOnly && !SAFE_METHODS.has(method)) {
      throw Errors.permissionDenied();
    }
    // Subscription state (SR-08): archived blocks the tenant; read-only states block writes, not reads.
    const sub = (await this.subscriptionStatus.status(context.tenantId)) as SubscriptionStatus | null;
    const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_READ_ONLY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (sub === 'archived' && !allowed) throw Errors.subscriptionRestricted(sub);
    if (sub && READ_ONLY_SUBSCRIPTION_STATES.includes(sub) && !SAFE_METHODS.has(method) && !allowed) {
      throw Errors.subscriptionRestricted(sub);
    }
    return true;
  }
}
