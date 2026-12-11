import { AsyncLocalStorage } from 'node:async_hooks';

export type ActorType = 'platform_user' | 'user' | 'patient' | 'system';

export interface Actor {
  type: ActorType;
  /** Stable identifier (membership or platform user id); null for bootstrap/system actors. */
  id: string | null;
  label: string;
}

export interface RequestContext {
  requestId: string;
  actor?: Actor;
  /** Tenant resolved by authentication (never from client input outside bootstrap mode). */
  tenantId?: string;
  /** Granted permission keys, or 'all' for the bootstrap platform administrator. */
  permissions: ReadonlySet<string> | 'all';
  ip?: string;
  userAgent?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const RequestContextStore = {
  run<T>(ctx: RequestContext, fn: () => T): T {
    return storage.run(ctx, fn);
  },
  get(): RequestContext | undefined {
    return storage.getStore();
  },
  require(): RequestContext {
    const ctx = storage.getStore();
    if (!ctx) throw new Error('No request context');
    return ctx;
  },
  requireTenantId(): string {
    const tenantId = storage.getStore()?.tenantId;
    if (!tenantId) throw new Error('No tenant in request context');
    return tenantId;
  },
};

export const SYSTEM_ACTOR: Actor = { type: 'system', id: null, label: 'system' };
