import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RequestContextStore } from '../context/request-context';
import { Errors } from '../http/app-error';
import { IS_PUBLIC } from '../http/decorators';
import { REQUIRED_PERMISSION } from './permission';

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const permission = this.reflector.get<string | undefined>(REQUIRED_PERMISSION, ctx.getHandler());
    if (!permission) {
      // Fail closed: an endpoint without a declaration is a programming error.
      throw new Error(`Endpoint ${ctx.getClass().name}.${ctx.getHandler().name} has no @RequirePermission`);
    }
    const { permissions } = RequestContextStore.require();
    if (permissions === 'all' || permissions.has(permission)) return true;
    throw Errors.permissionDenied();
  }
}
