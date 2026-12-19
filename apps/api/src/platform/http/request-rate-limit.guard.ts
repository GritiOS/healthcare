import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ENV, Env } from '../config/env';
import { RequestContextStore } from '../context/request-context';
import { RateLimitService } from './rate-limit.service';

/** The endpoint groups that share a request budget (R16-61; table in SECURITY_COMPLIANCE.md §5). */
export type RateLimitGroup = 'none' | 'user' | 'public' | 'provider';

/**
 * Which budget a request draws on. Endpoints with their own, narrower limit (API clients, devices, sign-in) keep it;
 * this guard adds the general budget on top.
 */
export function rateLimitGroup(path: string, authenticated: boolean): RateLimitGroup {
  if (path.startsWith('/health') || path === '/metrics') return 'none';
  // API clients (per key) and attendance devices (per device) are limited where they are authenticated.
  if (path.startsWith('/api/ext/') || path.startsWith('/api/device/')) return 'none';
  if (authenticated) return 'user';
  // Gateways and payment providers call back in bursts from a few addresses.
  if (
    path.startsWith('/api/v1/abdm-bridge/') ||
    path.startsWith('/api/v1/nhcx-bridge/') ||
    path.startsWith('/api/v1/integration-callbacks/')
  )
    return 'provider';
  return 'public';
}

/**
 * General request budgets per endpoint group: a signed-in user per minute, an address per minute for public pages
 * (sign-in, booking, sign-up) and for provider callbacks. Runs after authentication, so the user is known.
 */
@Injectable()
export class RequestRateLimitGuard implements CanActivate {
  constructor(
    private readonly limits: RateLimitService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const context = RequestContextStore.get();
    const group = rateLimitGroup(req.path, Boolean(context?.userId));
    if (group === 'none') return true;
    const ns = this.env.RATE_LIMIT_NAMESPACE ? `${this.env.RATE_LIMIT_NAMESPACE}:` : '';
    if (group === 'user') {
      await this.limits.consume(`req:${ns}user:${context!.userId}`, this.env.RATE_LIMIT_USER_PER_MINUTE, 60);
      return true;
    }
    const ip = context?.ip ?? req.ip ?? 'unknown';
    const limit =
      group === 'provider' ? this.env.RATE_LIMIT_PROVIDER_PER_MINUTE : this.env.RATE_LIMIT_PUBLIC_PER_MINUTE;
    await this.limits.consume(`req:${ns}${group}:${ip}`, limit, 60);
    return true;
  }
}
