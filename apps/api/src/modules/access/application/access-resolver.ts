import { Inject, Injectable } from '@nestjs/common';
import { PLATFORM_ROLES, PlatformRole, SUPPORT_ACCESS_PERMISSIONS } from '@hms/permissions';
import { and, eq } from 'drizzle-orm';
import type { PermissionResolver } from '../../../platform/authorization';
import { AccessSnapshot, RequestContext } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { SCOPE_RESOLVER, ScopeRef, ScopeResolver, ScopeType } from '../../../platform/scopes';
import {
  platformMembers,
  roleAssignments,
  rolePermissions,
  memberships,
  supportGrants,
} from '../infrastructure/schema';
import { AccessCache } from './access-cache';

const TTL_SECONDS = 300;
const PLATFORM_ORG_REF = (): ScopeRef => ({
  type: 'organization',
  id: 'platform',
  chain: { organizationId: 'platform' },
});

/** Builds and caches the access snapshot of the current principal (PERMISSION_RESOLVER implementation). */
@Injectable()
export class AccessResolver implements PermissionResolver {
  constructor(
    private readonly db: DatabaseService,
    private readonly cache: AccessCache,
    @Inject(SCOPE_RESOLVER) private readonly scopes: ScopeResolver,
  ) {}

  async load(ctx: RequestContext): Promise<AccessSnapshot> {
    if (ctx.realm === 'platform' && ctx.userId) return this.platform(ctx.userId);
    if (ctx.realm === 'tenant' && ctx.tenantId && ctx.supportGrantId)
      return this.support(ctx.tenantId, ctx.supportGrantId);
    if (ctx.realm === 'tenant' && ctx.tenantId && ctx.membershipId)
      return this.membership(ctx.tenantId, ctx.membershipId);
    return AccessSnapshot.empty();
  }

  async platform(userId: string): Promise<AccessSnapshot> {
    const key = `access-platform:${userId}`;
    const cached = await this.cache.get(key);
    if (cached) return AccessSnapshot.deserialize(cached);
    const member = await this.db.platformTransaction(async (db) => {
      const [row] = await db.select().from(platformMembers).where(eq(platformMembers.userId, userId));
      return row;
    });
    const snapshot =
      member?.status === 'active'
        ? new AccessSnapshot(
            new Map(
              PLATFORM_ROLES[member.role as PlatformRole].permissions.map((p) => [p, [PLATFORM_ORG_REF()]]),
            ),
          )
        : AccessSnapshot.empty();
    await this.cache.set(key, snapshot.serialize(), 60);
    return snapshot;
  }

  private async support(tenantId: string, grantId: string): Promise<AccessSnapshot> {
    const active = await this.db.tenantTransaction(tenantId, async (db) => {
      const [g] = await db.select().from(supportGrants).where(eq(supportGrants.id, grantId));
      const now = Date.now();
      return (
        g?.status === 'approved' &&
        !!g.startsAt &&
        !!g.endsAt &&
        g.startsAt.getTime() <= now &&
        g.endsAt.getTime() > now
      );
    });
    if (!active) return AccessSnapshot.empty();
    const org: ScopeRef = { type: 'organization', id: tenantId, chain: { organizationId: tenantId } };
    return new AccessSnapshot(new Map(SUPPORT_ACCESS_PERMISSIONS.map((p) => [p, [org]])), true);
  }

  private async membership(tenantId: string, membershipId: string): Promise<AccessSnapshot> {
    const key = `access:${tenantId}:${membershipId}:${await this.cache.generation(tenantId)}`;
    const cached = await this.cache.get(key);
    if (cached) return AccessSnapshot.deserialize(cached);
    const snapshot = await this.db.tenantTransaction(tenantId, (db) =>
      this.compute(db, tenantId, membershipId),
    );
    await this.cache.set(key, snapshot.serialize(), TTL_SECONDS);
    return snapshot;
  }

  /** Permission → scopes, from the member's role assignments. Inactive memberships have no access (AR-07). */
  async compute(db: Db, tenantId: string, membershipId: string): Promise<AccessSnapshot> {
    const [m] = await db
      .select({ status: memberships.status })
      .from(memberships)
      .where(eq(memberships.id, membershipId));
    if (m?.status !== 'active') return AccessSnapshot.empty();
    const rows = await db
      .select({
        permission: rolePermissions.permission,
        scopeType: roleAssignments.scopeType,
        scopeId: roleAssignments.scopeId,
      })
      .from(roleAssignments)
      .innerJoin(
        rolePermissions,
        and(
          eq(rolePermissions.roleId, roleAssignments.roleId),
          eq(rolePermissions.tenantId, roleAssignments.tenantId),
        ),
      )
      .where(eq(roleAssignments.membershipId, membershipId));
    const chains = new Map<string, ScopeRef>();
    for (const r of rows) {
      const k = `${r.scopeType}:${r.scopeId}`;
      if (chains.has(k)) continue;
      const chain = await this.scopes.resolve(db, tenantId, r.scopeType as ScopeType, r.scopeId);
      if (chain) chains.set(k, { type: r.scopeType as ScopeType, id: r.scopeId, chain });
    }
    const grants = new Map<string, ScopeRef[]>();
    for (const r of rows) {
      const ref = chains.get(`${r.scopeType}:${r.scopeId}`);
      if (!ref) continue;
      const list = grants.get(r.permission) ?? [];
      if (!list.some((x) => x.type === ref.type && x.id === ref.id)) list.push(ref);
      grants.set(r.permission, list);
    }
    return new AccessSnapshot(grants);
  }
}
