import { AsyncLocalStorage } from 'node:async_hooks';
import type { AccessSnapshot } from './access-snapshot';

export type ActorType = 'platform_user' | 'user' | 'patient' | 'system' | 'api_client';

export interface Actor {
  type: ActorType;
  /** Membership id for tenant users; user id for platform staff; null for system. */
  id: string | null;
  label: string;
}

/** `identity`: authenticated but no workplace selected; only account endpoints are allowed. */
export type Realm = 'identity' | 'platform' | 'tenant';

export interface RequestContext {
  requestId: string;
  ip?: string;
  userAgent?: string;
  actor?: Actor;
  realm?: Realm;
  userId?: string;
  sessionId?: string;
  /** Tenant from the access token (never from client input). */
  tenantId?: string;
  membershipId?: string;
  supportGrantId?: string;
  /** Support access sessions are read-only (AR-10). */
  readOnly?: boolean;
  /** Loaded lazily by the permission guard. */
  access?: AccessSnapshot;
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
  requireAccess(): AccessSnapshot {
    const access = storage.getStore()?.access;
    if (!access) throw new Error('Access not loaded for this request');
    return access;
  },
  requireUserId(): string {
    const id = storage.getStore()?.userId;
    if (!id) throw new Error('No user in request context');
    return id;
  },
};

export const SYSTEM_ACTOR: Actor = { type: 'system', id: null, label: 'system' };
