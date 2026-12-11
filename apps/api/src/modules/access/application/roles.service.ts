import { Injectable } from '@nestjs/common';
import type { CreateRoleInput, Role, UpdateRoleInput } from '@hms/contracts';
import { isTenantPermission, ROLE_TEMPLATES, TENANT_PERMISSIONS } from '@hms/permissions';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { OutboxService } from '../../../platform/events';
import { Errors } from '../../../platform/http';
import { roleAssignments, rolePermissions, roles } from '../infrastructure/schema';
import { AccessCache } from './access-cache';

type RoleRow = typeof roles.$inferSelect;

/** Role templates, custom roles and the permission catalogue (AR-09). */
@Injectable()
export class RolesService {
  constructor(
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly access: AccessService,
    private readonly entitlements: EntitlementService,
    private readonly cache: AccessCache,
  ) {}

  /** Creates or updates the tenant's system roles from the product templates. Idempotent. */
  async syncTemplates(db: Db, tenantId: string): Promise<void> {
    for (const [key, template] of Object.entries(ROLE_TEMPLATES)) {
      const [existing] = await db.select().from(roles).where(eq(roles.key, key));
      const roleId = existing?.id ?? newId();
      if (!existing) {
        await db
          .insert(roles)
          .values({
            id: roleId,
            tenantId,
            key,
            name: template.name,
            description: template.description,
            isSystem: true,
          });
      } else if (
        existing.name !== template.name ||
        existing.description !== template.description ||
        !existing.isSystem
      ) {
        await db
          .update(roles)
          .set({
            name: template.name,
            description: template.description,
            isSystem: true,
            updatedAt: new Date(),
            version: sql`${roles.version} + 1`,
          })
          .where(eq(roles.id, roleId));
      }
      const current = new Set(
        (await db.select().from(rolePermissions).where(eq(rolePermissions.roleId, roleId))).map(
          (r) => r.permission,
        ),
      );
      const wanted = new Set<string>(template.permissions);
      const remove = [...current].filter((p) => !wanted.has(p));
      const add = [...wanted].filter((p) => !current.has(p));
      if (remove.length) {
        await db
          .delete(rolePermissions)
          .where(and(eq(rolePermissions.roleId, roleId), inArray(rolePermissions.permission, remove)));
      }
      if (add.length)
        await db.insert(rolePermissions).values(add.map((permission) => ({ tenantId, roleId, permission })));
    }
    await this.cache.bump(tenantId);
  }

  async list(db: Db): Promise<Role[]> {
    const rows = await db.select().from(roles).orderBy(asc(roles.isSystem), asc(roles.name));
    return this.withDetails(db, rows);
  }

  async get(db: Db, id: string): Promise<Role> {
    const [row] = await db.select().from(roles).where(eq(roles.id, id));
    if (!row) throw Errors.notFound('Role');
    return (await this.withDetails(db, [row]))[0]!;
  }

  async byKey(db: Db, key: string): Promise<RoleRow> {
    const [row] = await db.select().from(roles).where(eq(roles.key, key));
    if (!row) throw new Error(`Role ${key} missing`);
    return row;
  }

  async permissionsOf(db: Db, roleId: string): Promise<string[]> {
    return (await db.select().from(rolePermissions).where(eq(rolePermissions.roleId, roleId))).map(
      (r) => r.permission,
    );
  }

  async create(db: Db, tenantId: string, input: CreateRoleInput): Promise<Role> {
    this.access.assertOrganization('role:create');
    await this.entitlements.assertFeature(db, tenantId, 'custom_roles');
    const permissions = this.validatePermissions(input.permissions);
    const base = input.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    const key = `custom_${base || 'role'}_${newId().slice(-6)}`;
    const id = newId();
    const actorId = RequestContextStore.get()?.actor?.id ?? null;
    await db
      .insert(roles)
      .values({
        id,
        tenantId,
        key,
        name: input.name,
        description: input.description ?? null,
        isSystem: false,
        createdBy: actorId,
        updatedBy: actorId,
      });
    await db
      .insert(rolePermissions)
      .values(permissions.map((permission) => ({ tenantId, roleId: id, permission })));
    await this.audit.record(db, {
      tenantId,
      action: 'role.created',
      resourceType: 'role',
      resourceId: id,
      changes: { name: input.name, permissions },
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'role.created',
      aggregateType: 'role',
      aggregateId: id,
      payload: { roleId: id },
    });
    return this.get(db, id);
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    input: UpdateRoleInput,
    expectedVersion: number,
  ): Promise<Role> {
    this.access.assertOrganization('role:edit');
    const before = await this.get(db, id);
    if (before.isSystem)
      throw Errors.invalidTransition('System roles cannot be changed; create a custom role instead.');
    const permissions = input.permissions ? this.validatePermissions(input.permissions) : undefined;
    const [row] = await db
      .update(roles)
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.description !== undefined && { description: input.description }),
        version: sql`${roles.version} + 1`,
        updatedAt: new Date(),
        updatedBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .where(and(eq(roles.id, id), eq(roles.version, expectedVersion)))
      .returning();
    if (!row) throw Errors.versionMismatch();
    if (permissions) {
      await db.delete(rolePermissions).where(eq(rolePermissions.roleId, id));
      await db
        .insert(rolePermissions)
        .values(permissions.map((permission) => ({ tenantId, roleId: id, permission })));
      await this.cache.bump(tenantId);
    }
    await this.audit.record(db, {
      tenantId,
      action: 'role.updated',
      resourceType: 'role',
      resourceId: id,
      changes: {
        ...(input.name !== undefined && { name: { from: before.name, to: input.name } }),
        ...(permissions && { permissions: { from: before.permissions, to: permissions } }),
      },
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'role.updated',
      aggregateType: 'role',
      aggregateId: id,
      payload: { roleId: id },
    });
    return this.get(db, id);
  }

  async remove(db: Db, tenantId: string, id: string, expectedVersion: number): Promise<void> {
    this.access.assertOrganization('role:delete');
    const role = await this.get(db, id);
    if (role.isSystem) throw Errors.invalidTransition('System roles cannot be deleted.');
    if (role.assignmentCount > 0)
      throw Errors.invalidTransition('Remove this role from all users before deleting it.');
    const deleted = await db
      .delete(roles)
      .where(and(eq(roles.id, id), eq(roles.version, expectedVersion)))
      .returning({ id: roles.id });
    if (!deleted.length) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'role.deleted',
      resourceType: 'role',
      resourceId: id,
      changes: { name: role.name },
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'role.deleted',
      aggregateType: 'role',
      aggregateId: id,
      payload: { roleId: id },
    });
  }

  catalogue() {
    return Object.entries(TENANT_PERMISSIONS).map(([key, description]) => ({
      key,
      description,
      group: key.split(':')[0]!,
    }));
  }

  /** Custom roles may contain only tenant permissions the actor holds organization-wide (escalation prevention). */
  private validatePermissions(list: string[]): string[] {
    const unique = [...new Set(list)];
    const errors = unique
      .filter((p) => !isTenantPermission(p))
      .map((p) => ({
        field: 'permissions',
        code: 'unknown_permission',
        message: `Unknown permission ${p}.`,
      }));
    if (errors.length) throw Errors.validation(errors);
    const tenantId = RequestContextStore.requireTenantId();
    const missing = unique.filter((p) => !this.access.covers(p, { organizationId: tenantId }));
    if (missing.length) {
      throw Errors.validation(
        missing.map((p) => ({
          field: 'permissions',
          code: 'not_held',
          message: `You cannot grant ${p} because you do not hold it organization-wide.`,
        })),
      );
    }
    return unique.sort();
  }

  private async withDetails(db: Db, rows: RoleRow[]): Promise<Role[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const perms = await db.select().from(rolePermissions).where(inArray(rolePermissions.roleId, ids));
    const counts = await db
      .select({ roleId: roleAssignments.roleId, n: count() })
      .from(roleAssignments)
      .where(inArray(roleAssignments.roleId, ids))
      .groupBy(roleAssignments.roleId);
    return rows.map((r) => ({
      id: r.id,
      key: r.key,
      name: r.name,
      description: r.description,
      isSystem: r.isSystem,
      permissions: perms
        .filter((p) => p.roleId === r.id)
        .map((p) => p.permission)
        .sort(),
      assignmentCount: Number(counts.find((c) => c.roleId === r.id)?.n ?? 0),
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      version: r.version,
    }));
  }
}
