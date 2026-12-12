import { Injectable } from '@nestjs/common';
import type { AuditEvent, AuditQuery } from '@hms/contracts';
import { and, desc, eq, gte, inArray, isNull, lt, lte, notInArray, or, sql, SQL } from 'drizzle-orm';
import { AccessService } from '../authorization/access.service';
import type { Db } from '../database/database.service';
import { Errors } from '../http/app-error';
import { auditEvents } from './audit.schema';

type Row = typeof auditEvents.$inferSelect;

const encode = (r: Row) =>
  Buffer.from(JSON.stringify([r.occurredAt.toISOString(), r.id])).toString('base64url');
function decode(cursor?: string): [Date, string] | undefined {
  if (!cursor) return undefined;
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [string, string];
    return [new Date(at), id];
  } catch {
    throw Errors.badRequest('Invalid cursor.');
  }
}

const toEvent = (r: Row): AuditEvent => ({
  id: r.id,
  tenantId: r.tenantId,
  occurredAt: r.occurredAt.toISOString(),
  actorType: r.actorType,
  actorId: r.actorId,
  actorLabel: r.actorLabel,
  action: r.action,
  resourceType: r.resourceType,
  resourceId: r.resourceId,
  branchId: r.branchId,
  requestId: r.requestId,
  ip: r.ip,
  reason: r.reason,
  changes: r.changes ?? null,
});

/** Audit viewer queries (ADJ-03). Newest first, cursor over (occurred_at, id). */
@Injectable()
export class AuditQueryService {
  constructor(private readonly access: AccessService) {}

  /** Tenant view: organization-wide holders see everything; branch-scoped holders see their branches' events. */
  async tenant(db: Db, q: AuditQuery) {
    const filter = await this.access.listFilter(db, 'audit:view');
    if (!filter.all && filter.branchIds.size === 0)
      return { data: [], page: { nextCursor: null, limit: q.limit } };
    return this.query(db, q, filter.all ? undefined : inArray(auditEvents.branchId, [...filter.branchIds]));
  }

  /** Platform view (runs as platform_user, which may read every tenant's events). */
  async platform(db: Db, q: AuditQuery & { tenantId?: string; platformOnly?: boolean }) {
    const scope = q.tenantId
      ? eq(auditEvents.tenantId, q.tenantId)
      : q.platformOnly
        ? isNull(auditEvents.tenantId)
        : undefined;
    return this.query(db, q, scope);
  }

  /**
   * History of specific resources for a module that has already checked its own view permission (for example the
   * patient timeline). Runs in the tenant transaction, so only the tenant's events are visible.
   */
  async forResources(
    db: Db,
    resourceType: string,
    resourceIds: string[],
    q: { cursor?: string; limit: number },
    excludeActions: string[] = [],
  ) {
    return this.query(
      db,
      q as AuditQuery,
      and(
        eq(auditEvents.resourceType, resourceType),
        inArray(auditEvents.resourceId, resourceIds),
        excludeActions.length ? notInArray(auditEvents.action, excludeActions) : undefined,
      ),
    );
  }

  /** Events of several resource types at once (for example a patient and the patient's appointments). */
  async forResourceSets(
    db: Db,
    sets: { resourceType: string; ids: string[] }[],
    q: { cursor?: string; limit: number },
    excludeActions: string[] = [],
  ) {
    const parts = sets
      .filter((s) => s.ids.length)
      .map((s) => and(eq(auditEvents.resourceType, s.resourceType), inArray(auditEvents.resourceId, s.ids)));
    return this.query(
      db,
      q as AuditQuery,
      and(
        parts.length ? or(...parts) : sql`false`,
        excludeActions.length ? notInArray(auditEvents.action, excludeActions) : undefined,
      ),
    );
  }

  private async query(db: Db, q: AuditQuery, scope?: SQL) {
    const after = decode(q.cursor);
    const conditions: (SQL | undefined)[] = [
      scope,
      q.resourceType ? eq(auditEvents.resourceType, q.resourceType) : undefined,
      q.resourceId ? eq(auditEvents.resourceId, q.resourceId) : undefined,
      q.action ? eq(auditEvents.action, q.action) : undefined,
      q.actorId ? eq(auditEvents.actorId, q.actorId) : undefined,
      q.from ? gte(auditEvents.occurredAt, new Date(q.from)) : undefined,
      q.to ? lte(auditEvents.occurredAt, new Date(q.to)) : undefined,
      after
        ? or(
            lt(auditEvents.occurredAt, after[0]),
            and(eq(auditEvents.occurredAt, after[0]), lt(auditEvents.id, after[1])),
          )
        : undefined,
    ];
    const rows = await db
      .select()
      .from(auditEvents)
      .where(and(...conditions))
      .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id))
      .limit(q.limit + 1);
    const more = rows.length > q.limit;
    const data = more ? rows.slice(0, q.limit) : rows;
    return {
      data: data.map(toEvent),
      page: { nextCursor: more ? encode(data[data.length - 1]!) : null, limit: q.limit },
    };
  }
}
