import { Injectable } from '@nestjs/common';
import type { SupportGrant, SupportRequestInput } from '@hms/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db, newId } from '../../../platform/database';
import { OutboxService } from '../../../platform/events';
import { Errors } from '../../../platform/http';
import { supportGrants, users } from '../infrastructure/schema';
import { SessionsService } from './sessions.service';

type GrantRow = typeof supportGrants.$inferSelect;

/**
 * Time-boxed, read-only platform support access to a tenant, approved by the tenant (SAAS-06, AR-10).
 * Platform staff never have standing access to tenant data.
 */
@Injectable()
export class SupportAccessService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly access: AccessService,
    private readonly sessions: SessionsService,
  ) {}

  /** Platform side: request access. */
  async request(tenantId: string, input: SupportRequestInput): Promise<SupportGrant> {
    const userId = RequestContextStore.requireUserId();
    return this.db.platformTransaction(async (db) => {
      const tenant = (
        await db.execute<{ status: string; name: string }>(
          sql`SELECT status, display_name AS name FROM platform.tenants WHERE id = ${tenantId}`,
        )
      ).rows[0];
      if (!tenant) throw Errors.notFound('Tenant');
      if (tenant.status !== 'active') throw Errors.tenantInactive();
      const id = newId();
      const [row] = await db
        .insert(supportGrants)
        .values({
          id,
          tenantId,
          platformUserId: userId,
          reason: input.reason,
          durationMinutes: input.durationMinutes,
          status: 'requested',
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'support_access.requested',
        resourceType: 'support_access',
        resourceId: id,
        reason: input.reason,
      });
      await this.outbox.add(db, {
        tenantId,
        type: 'support_access.requested',
        aggregateType: 'support_access',
        aggregateId: id,
        payload: { grantId: id },
      });
      return this.toGrant(row!, tenant.name, null);
    }, tenantId);
  }

  /** Platform side: the caller's own requests across tenants. */
  async mine(): Promise<SupportGrant[]> {
    const userId = RequestContextStore.requireUserId();
    return this.db.platformTransaction(async (db) => {
      await db.execute(sql`SELECT set_config('app.user_id', ${userId}, true)`);
      const rows = await db
        .select({
          g: supportGrants,
          name: sql<string>`(SELECT display_name FROM platform.tenants t WHERE t.id = ${supportGrants.tenantId})`,
        })
        .from(supportGrants)
        .where(eq(supportGrants.platformUserId, userId))
        .orderBy(desc(supportGrants.createdAt))
        .limit(100);
      return rows.map((r) => this.toGrant(r.g, r.name, null));
    });
  }

  /** Tenant side. */
  async list(db: Db): Promise<SupportGrant[]> {
    this.access.assertOrganization('support_access:approve');
    const rows = await db.select().from(supportGrants).orderBy(desc(supportGrants.createdAt)).limit(100);
    const names = await this.platformUserNames(rows.map((r) => r.platformUserId));
    return rows.map((r) => this.toGrant(r, null, names.get(r.platformUserId) ?? null));
  }

  async decide(
    db: Db,
    tenantId: string,
    id: string,
    decision: 'approve' | 'reject' | 'revoke',
    reason: string | undefined,
    expectedVersion: number,
  ) {
    this.access.assertOrganization('support_access:approve');
    const [g] = await db.select().from(supportGrants).where(eq(supportGrants.id, id)).for('update');
    if (!g) throw Errors.notFound('Support access request');
    const allowed = decision === 'revoke' ? g.status === 'approved' : g.status === 'requested';
    if (!allowed)
      throw Errors.invalidTransition(
        `A ${g.status} request cannot be ${decision === 'approve' ? 'approved' : `${decision}d`}.`,
      );
    const now = new Date();
    const values =
      decision === 'approve'
        ? { status: 'approved', startsAt: now, endsAt: new Date(now.getTime() + g.durationMinutes * 60_000) }
        : decision === 'reject'
          ? { status: 'rejected' }
          : { status: 'revoked', endsAt: now };
    const [row] = await db
      .update(supportGrants)
      .set({
        ...values,
        decidedBy: RequestContextStore.get()?.actor?.id ?? null,
        decidedAt: now,
        decisionReason: reason ?? null,
        updatedAt: now,
        version: sql`${supportGrants.version} + 1`,
      })
      .where(and(eq(supportGrants.id, id), eq(supportGrants.version, expectedVersion)))
      .returning();
    if (!row) throw Errors.versionMismatch();
    const action = { approve: 'approved', reject: 'rejected', revoke: 'revoked' }[decision];
    await this.audit.record(db, {
      tenantId,
      action: `support_access.${action}`,
      resourceType: 'support_access',
      resourceId: id,
      reason,
    });
    await this.outbox.add(db, {
      tenantId,
      type: `support_access.${action}`,
      aggregateType: 'support_access',
      aggregateId: id,
      payload: { grantId: id },
    });
    return row;
  }

  /** Ends any session opened with a revoked grant (called after the tenant transaction commits). */
  async endSessions(grantId: string): Promise<void> {
    await this.sessions.revokeWhere({ supportGrantId: grantId }, 'support_access_revoked');
  }

  async toPublic(row: GrantRow): Promise<SupportGrant> {
    const names = await this.platformUserNames([row.platformUserId]);
    return this.toGrant(row, null, names.get(row.platformUserId) ?? null);
  }

  private async platformUserNames(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows = await this.db.platformTransaction((db) =>
      db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, [...new Set(ids)])),
    );
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private toGrant(r: GrantRow, tenantName: string | null, userName: string | null): SupportGrant {
    const now = Date.now();
    return {
      id: r.id,
      tenantId: r.tenantId,
      tenantName,
      platformUserId: r.platformUserId,
      platformUserName: userName,
      reason: r.reason,
      durationMinutes: r.durationMinutes,
      status: r.status as SupportGrant['status'],
      active:
        r.status === 'approved' &&
        !!r.startsAt &&
        !!r.endsAt &&
        r.startsAt.getTime() <= now &&
        r.endsAt.getTime() > now,
      decisionReason: r.decisionReason,
      startsAt: r.startsAt?.toISOString() ?? null,
      endsAt: r.endsAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      version: r.version,
    };
  }
}
