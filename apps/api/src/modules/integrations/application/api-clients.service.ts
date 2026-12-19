import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ApiClient, ApiScope } from '@hms/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import type { Request } from 'express';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { AccessSnapshot, RequestContextStore } from '../../../platform/context';
import { safeEqual } from '../../../platform/crypto';
import { DatabaseService, Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { AppError, Errors, RateLimitService } from '../../../platform/http';
import { SubscriptionStatusCache, TenantStatusCache } from '../../../platform/tenancy';
import { UsageService } from '../../../platform/usage';
import { ApiClientRow, apiClients } from '../infrastructure/schema';

/** Requests per minute for one client; the monthly quota is the plan's `limit.api_calls_monthly`. */
export const PER_MINUTE = 120;
const SCOPE = 'ext:scope';
const READ_ONLY_STATES = ['past_due', 'suspended', 'expired', 'cancelled', 'archived'];
/** What each scope may do, as the internal permissions it stands for (organization-wide). */
const PERMISSIONS: Record<ApiScope, string[]> = {
  'patients:read': ['patient:view'],
  'appointments:read': ['appointment:view'],
  'visits:read': ['encounter:view'],
  'bills:read': ['bill:view'],
  'appointments:write': ['appointment:view', 'appointment:book', 'patient:view'],
  'lab_results:write': ['lab:process'],
};

/** Marks an external API endpoint with the scope it needs. */
export const RequireScope = (scope: ApiScope) => SetMetadata(SCOPE, scope);
const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
const randomPrefix = () => [...randomBytes(12)].map((b) => alphabet[b % alphabet.length]).join('');

/** R16-31: named API clients with scopes and a key shown once (only its hash is kept). */
@Injectable()
export class ApiClientsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  describe(r: ApiClientRow): ApiClient {
    return {
      id: r.id,
      name: r.name,
      keyPrefix: r.keyPrefix,
      scopes: r.scopes,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      revokedAt: r.revokedAt?.toISOString() ?? null,
      lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async list(tenantId: string) {
    this.access.assertOrganization('integration:manage');
    const rows = await this.db.platformTransaction((db) =>
      db
        .select()
        .from(apiClients)
        .where(eq(apiClients.tenantId, tenantId))
        .orderBy(desc(apiClients.createdAt)),
    );
    return { data: rows.map((r) => this.describe(r)) };
  }

  async create(db: Db, tenantId: string, input: { name: string; scopes: ApiScope[]; expiresAt?: string }) {
    this.access.assertOrganization('integration:manage');
    const prefix = randomPrefix();
    const key = `hms_${prefix}_${randomBytes(32).toString('base64url')}`;
    const [row] = await this.db.platformTransaction((p) =>
      p
        .insert(apiClients)
        .values({
          id: newId(),
          tenantId,
          name: input.name,
          keyPrefix: prefix,
          keyHash: hash(key),
          scopes: [...new Set(input.scopes)],
          expiresAt: input.expiresAt ? new Date(`${input.expiresAt}T23:59:59Z`) : null,
          createdBy: RequestContextStore.get()?.actor?.id ?? null,
        })
        .returning(),
    );
    await this.audit.record(db, {
      tenantId,
      action: 'api_client.created',
      resourceType: 'api_client',
      resourceId: row!.id,
      changes: { name: input.name, scopes: row!.scopes, keyPrefix: prefix },
    });
    return { ...this.describe(row!), key };
  }

  async revoke(db: Db, tenantId: string, id: string) {
    this.access.assertOrganization('integration:manage');
    const [row] = await this.db.platformTransaction((p) =>
      p
        .update(apiClients)
        .set({ revokedAt: sql`coalesce(${apiClients.revokedAt}, now())` as unknown as Date })
        .where(and(eq(apiClients.id, id), eq(apiClients.tenantId, tenantId)))
        .returning(),
    );
    if (!row) throw Errors.notFound('API client');
    await this.audit.record(db, {
      tenantId,
      action: 'api_client.revoked',
      resourceType: 'api_client',
      resourceId: id,
    });
    return this.describe(row);
  }

  /** The client of a key, or null; keys are compared by hash in constant time. */
  async authenticate(key: string): Promise<ApiClientRow | null> {
    const m = /^hms_([a-z0-9]{12})_[A-Za-z0-9_-]{20,}$/.exec(key);
    if (!m) return null;
    const [row] = await this.db.platformTransaction((p) =>
      p.select().from(apiClients).where(eq(apiClients.keyPrefix, m[1]!)),
    );
    if (!row || !safeEqual(row.keyHash, hash(key))) return null;
    if (row.revokedAt || (row.expiresAt && row.expiresAt.getTime() < Date.now())) return null;
    return row;
  }

  async touch(id: string) {
    await this.db.platformTransaction((p) =>
      p.update(apiClients).set({ lastUsedAt: new Date() }).where(eq(apiClients.id, id)),
    );
  }
}

/**
 * Authenticates `/api/ext/v1` requests by API key (R16-31): the key's scope, the plan's API feature, the
 * organization's status, a per-minute rate limit and the monthly quota. The client acts with the permissions its
 * scopes stand for, organization-wide, and is the actor in the audit log.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly clients: ApiClientsService,
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementService,
    private readonly rateLimit: RateLimitService,
    private readonly usage: UsageService,
    private readonly tenantStatus: TenantStatusCache,
    private readonly subscriptionStatus: SubscriptionStatusCache,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const key = /^Bearer (\S+)$/.exec(req.header('authorization') ?? '')?.[1];
    const client = key ? await this.clients.authenticate(key) : null;
    if (!client) throw Errors.unauthenticated();
    const scope = this.reflector.get<ApiScope>(SCOPE, ctx.getHandler());
    if (!scope || !client.scopes.includes(scope))
      throw new AppError('permission-denied', `This key does not have the ${scope} scope.`);
    if ((await this.tenantStatus.status(client.tenantId)) !== 'active') throw Errors.tenantInactive();
    const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const sub = await this.subscriptionStatus.status(client.tenantId);
    if (write && sub && READ_ONLY_STATES.includes(sub)) throw Errors.subscriptionRestricted(sub);
    const limit = await this.db.tenantTransaction(client.tenantId, async (db) => {
      await this.entitlements.assertFeature(db, client.tenantId, 'module.api');
      return this.entitlements.getLimit(db, client.tenantId, 'api_calls_monthly');
    });
    await this.rateLimit.consume(`api:${client.id}`, PER_MINUTE, 60);
    const month = new Date().toISOString().slice(0, 7);
    if (limit !== null && (await this.usage.counter(client.tenantId, 'api_calls_monthly', month)) >= limit)
      throw new AppError('rate-limited', 'The monthly API quota of your plan is used up.');
    await this.usage.increment(client.tenantId, 'api_calls_monthly');
    await this.clients.touch(client.id);
    const context = RequestContextStore.require();
    context.realm = 'tenant';
    context.tenantId = client.tenantId;
    context.actor = { type: 'api_client', id: client.id, label: `API client ${client.name}` };
    const grants = new Map<
      string,
      { type: 'organization'; id: string; chain: { organizationId: string } }[]
    >();
    for (const s of client.scopes)
      for (const p of PERMISSIONS[s])
        grants.set(p, [
          { type: 'organization', id: client.tenantId, chain: { organizationId: client.tenantId } },
        ]);
    context.access = new AccessSnapshot(grants);
    return true;
  }
}
