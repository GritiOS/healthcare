import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { sql } from 'drizzle-orm';
import type { Request } from 'express';
import { API_REALM, ApiRealm } from '../auth/realm';
import { ENV, Env } from '../config/env';
import { RequestContextStore } from '../context/request-context';
import { DatabaseService } from '../database/database.service';
import { Errors } from '../http/app-error';
import { IS_PUBLIC } from '../http/decorators';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves the tenant for tenant-realm endpoints and refuses inactive tenants (BR-04).
 * Bootstrap mode only: the tenant is named in `X-Tenant-Id` (BR-14). From Phase 04 it comes from the token.
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: DatabaseService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const realm = this.reflector.getAllAndOverride<ApiRealm | undefined>(API_REALM, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    const context = RequestContextStore.require();
    if (!realm) throw new Error(`Controller ${ctx.getClass().name} declares no API realm`);

    if (realm === 'platform') {
      if (context.actor?.type !== 'platform_user') throw Errors.permissionDenied();
      return true;
    }

    if (this.env.AUTH_MODE === 'bootstrap') {
      const header = ctx.switchToHttp().getRequest<Request>().header('x-tenant-id');
      if (!header || !UUID_RE.test(header))
        throw Errors.badRequest('X-Tenant-Id header with a tenant UUID is required.');
      context.tenantId = header.toLowerCase();
    }
    const tenantId = context.tenantId;
    if (!tenantId) throw Errors.unauthenticated();

    const status = await this.db.tenantTransaction(tenantId, async (db) => {
      const result = await db.execute<{ status: string | null }>(
        sql`SELECT platform.tenant_status(${tenantId}::uuid) AS status`,
      );
      return result.rows[0]?.status ?? null;
    });
    if (status !== 'active') throw Errors.tenantInactive();
    return true;
  }
}
