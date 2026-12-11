import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { API_REALM, ApiRealm } from '../auth/realm';
import { RequestContextStore } from '../context/request-context';
import { Errors } from '../http/app-error';
import { IS_PUBLIC } from '../http/decorators';
import { REQUIRED_PERMISSION } from './permission';
import { PERMISSION_RESOLVER, PermissionResolver } from './permission-resolver';

/**
 * Fail-closed permission check: the permission must be held at some scope. Services then assert the target scope
 * with AccessService (ROLE_PERMISSION_MATRIX.md §1).
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(PERMISSION_RESOLVER) private readonly resolver: PermissionResolver,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const realm = this.reflector.getAllAndOverride<ApiRealm | undefined>(API_REALM, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (realm === 'identity') return true;
    const permission = this.reflector.get<string | undefined>(REQUIRED_PERMISSION, ctx.getHandler());
    if (!permission) {
      throw new Error(`Endpoint ${ctx.getClass().name}.${ctx.getHandler().name} has no @RequirePermission`);
    }
    const context = RequestContextStore.require();
    context.access ??= await this.resolver.load(context);
    if (context.access.has(permission)) return true;
    throw Errors.permissionDenied();
  }
}
