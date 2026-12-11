import { Injectable } from '@nestjs/common';
import type { RegisterTenantInput, Tenant, TenantStatus, UpdateTenantInput } from '@hms/contracts';
import { and, asc, eq, gt, ilike, or, sql } from 'drizzle-orm';
import { AuditService, diffChanges } from '../../../platform/audit';
import { DatabaseService, newId } from '../../../platform/database';
import { OutboxService } from '../../../platform/events';
import { Cursor, Errors, page } from '../../../platform/http';
import { AccessProvisioningService } from '../../access';
import { OrganizationProvisioningService } from '../../organization';
import { SubscriptionsService } from '../../subscriptions';
import { MailService } from '../../../platform/mail';
import { TenantStatusCache } from '../../../platform/tenancy';
import { nextTenantStatus, TenantStatusAction } from '../domain/tenant-status';
import { tenants, TenantRow } from '../infrastructure/schema';

const toTenant = (r: TenantRow): Tenant => ({
  id: r.id,
  slug: r.slug,
  displayName: r.displayName,
  customerCategory: r.customerCategory as Tenant['customerCategory'],
  status: r.status as TenantStatus,
  statusReason: r.statusReason,
  statusChangedAt: r.statusChangedAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  version: r.version,
});

/** Tenant registry management for the platform (catalog module A, tenant directory). */
@Injectable()
export class TenantsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly provisioning: OrganizationProvisioningService,
    private readonly accessProvisioning: AccessProvisioningService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly mail: MailService,
    private readonly statusCache: TenantStatusCache,
    private readonly subscriptions: SubscriptionsService,
  ) {}

  /** BR-01: registry entry, organization, default hospital and branch in one transaction. */
  async register(
    input: RegisterTenantInput,
  ): Promise<Tenant & { hospitalId: string; branchId: string; ownerMembershipId: string }> {
    const tenantId = newId();
    const created = await this.db.platformTransaction(async (db) => {
      const [row] = await db
        .insert(tenants)
        .values({
          id: tenantId,
          slug: input.slug,
          displayName: input.organization.displayName,
          customerCategory: input.customerCategory,
          status: 'active',
          statusChangedAt: new Date(),
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw Errors.conflict(`Tenant slug ${input.slug} is already in use.`, { field: 'slug' });
      const structure = await this.provisioning.provision(db, tenantId, input);
      const access = await this.accessProvisioning.provision(db, tenantId, input.owner);
      await this.subscriptions.startTrial(db, tenantId);
      await this.audit.record(db, {
        tenantId,
        action: 'tenant.registered',
        resourceType: 'tenant',
        resourceId: tenantId,
        changes: { slug: input.slug, customerCategory: input.customerCategory },
      });
      await this.outbox.add(db, {
        tenantId,
        type: 'tenant.registered',
        aggregateType: 'tenant',
        aggregateId: tenantId,
        payload: { tenantId, customerCategory: input.customerCategory, ...structure },
      });
      return {
        tenant: {
          ...toTenant(row),
          hospitalId: structure.hospitalId,
          branchId: structure.branchId,
          ownerMembershipId: access.ownerMembershipId,
        },
        mail: access.mail,
      };
    }, tenantId);
    for (const m of created.mail) await this.mail.send(m);
    return created.tenant;
  }

  async list(q: { status?: TenantStatus; search?: string; cursor?: string; limit: number }) {
    const after = Cursor.decode(q.cursor);
    return this.db.platformTransaction(async (db) => {
      const pattern = q.search ? `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : undefined;
      const rows = await db
        .select()
        .from(tenants)
        .where(
          and(
            q.status ? eq(tenants.status, q.status) : undefined,
            pattern ? or(ilike(tenants.displayName, pattern), ilike(tenants.slug, pattern)) : undefined,
            after ? gt(tenants.id, after) : undefined,
          ),
        )
        .orderBy(asc(tenants.id))
        .limit(q.limit + 1);
      return page(rows.map(toTenant), q.limit);
    });
  }

  async get(id: string): Promise<Tenant> {
    return this.db.platformTransaction(async (db) => toTenant(await this.load(db, id)));
  }

  async update(id: string, input: UpdateTenantInput, expectedVersion: number): Promise<Tenant> {
    return this.db.platformTransaction(async (db) => {
      const before = toTenant(await this.load(db, id));
      const [row] = await db
        .update(tenants)
        .set({
          ...(input.displayName !== undefined && { displayName: input.displayName }),
          ...(input.customerCategory !== undefined && { customerCategory: input.customerCategory }),
          version: sql`${tenants.version} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(tenants.id, id), eq(tenants.version, expectedVersion)))
        .returning();
      if (!row) throw Errors.versionMismatch();
      const after = toTenant(row);
      await this.audit.record(db, {
        tenantId: id,
        action: 'tenant.updated',
        resourceType: 'tenant',
        resourceId: id,
        changes: diffChanges(before, after, ['displayName', 'customerCategory']),
      });
      await this.outbox.add(db, {
        tenantId: id,
        type: 'tenant.updated',
        aggregateType: 'tenant',
        aggregateId: id,
        payload: { tenantId: id },
      });
      return after;
    }, id);
  }

  /** BR-03/BR-04: status changes never delete data. */
  async changeStatus(
    id: string,
    action: TenantStatusAction,
    reason: string,
    expectedVersion: number,
  ): Promise<Tenant> {
    return this.db
      .platformTransaction(async (db) => {
        const current = await this.load(db, id, true);
        const next = nextTenantStatus(current.status as TenantStatus, action);
        const [row] = await db
          .update(tenants)
          .set({
            status: next,
            statusReason: reason,
            statusChangedAt: new Date(),
            version: sql`${tenants.version} + 1`,
            updatedAt: new Date(),
          })
          .where(and(eq(tenants.id, id), eq(tenants.version, expectedVersion)))
          .returning();
        if (!row) throw Errors.versionMismatch();
        await this.audit.record(db, {
          tenantId: id,
          action: `tenant.${action === 'reactivate' ? 'reactivated' : `${action}ed`}`,
          resourceType: 'tenant',
          resourceId: id,
          reason,
          changes: { status: { from: current.status, to: next } },
        });
        await this.outbox.add(db, {
          tenantId: id,
          type: 'tenant.status_changed',
          aggregateType: 'tenant',
          aggregateId: id,
          payload: { tenantId: id, from: current.status, to: next },
        });
        return toTenant(row);
      }, id)
      .then(async (tenant) => {
        await this.statusCache.invalidate(id);
        return tenant;
      });
  }

  private async load(
    db: Parameters<Parameters<DatabaseService['platformTransaction']>[0]>[0],
    id: string,
    lock = false,
  ) {
    const query = db.select().from(tenants).where(eq(tenants.id, id));
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw Errors.notFound('Tenant');
    return row;
  }
}
