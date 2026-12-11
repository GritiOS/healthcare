import { Injectable } from '@nestjs/common';
import type { CreateDepartmentInput, Department, UpdateDepartmentInput } from '@hms/contracts';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { AuditService, diffChanges } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { OutboxService } from '../../../platform/events';
import { Cursor, Errors, page } from '../../../platform/http';
import { toDepartment } from '../infrastructure/mappers';
import { branches, departments } from '../infrastructure/schema';

/** Minimal department entity (Phase 04, for department-scoped access). Phase 06 extends it as the department master. */
@Injectable()
export class DepartmentsService {
  constructor(
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly access: AccessService,
  ) {}

  async list(db: Db, q: { branchId?: string; isActive?: boolean; cursor?: string; limit: number }) {
    const filter = await this.access.listFilter(db, 'department:view');
    if (!filter.all && filter.departmentIds.size === 0) return page([], q.limit);
    const after = Cursor.decode(q.cursor);
    const rows = await db
      .select()
      .from(departments)
      .where(
        and(
          filter.all ? undefined : inArray(departments.id, [...filter.departmentIds]),
          q.branchId ? eq(departments.branchId, q.branchId) : undefined,
          q.isActive === undefined ? undefined : eq(departments.isActive, q.isActive),
          after ? gt(departments.id, after) : undefined,
        ),
      )
      .orderBy(asc(departments.id))
      .limit(q.limit + 1);
    return page(rows.map(toDepartment), q.limit);
  }

  async get(db: Db, id: string, permission = 'department:view'): Promise<Department> {
    const chain = await this.access.chain(db, 'department', id);
    if (!chain) throw Errors.notFound('Department');
    this.access.assert(permission, chain, 'Department');
    const [row] = await db.select().from(departments).where(eq(departments.id, id));
    return toDepartment(row!);
  }

  /** Specialties are an organization master (Phase 06); inactive ones cannot be chosen (MD-04). */
  private async assertSpecialty(db: Db, specialtyId: string | null | undefined) {
    if (!specialtyId) return;
    const { rows } = await db.execute<{ is_active: boolean }>(
      sql`SELECT is_active FROM app.specialties WHERE id = ${specialtyId}`,
    );
    if (!rows[0]?.is_active)
      throw Errors.validation([
        { field: 'specialtyId', code: 'not_found', message: 'Specialty not found or inactive.' },
      ]);
  }

  async create(db: Db, tenantId: string, input: CreateDepartmentInput): Promise<Department> {
    const chain = await this.access.chain(db, 'branch', input.branchId);
    if (!chain)
      throw Errors.validation([{ field: 'branchId', code: 'not_found', message: 'Branch not found.' }]);
    this.access.assert('department:create', chain, 'Branch');
    const [branch] = await db
      .select({ isActive: branches.isActive })
      .from(branches)
      .where(eq(branches.id, input.branchId));
    if (!branch?.isActive)
      throw Errors.invalidTransition('Departments can only be added to an active branch.');
    await this.assertSpecialty(db, input.specialtyId);
    const actorId = RequestContextStore.get()?.actor?.id ?? null;
    const [row] = await db
      .insert(departments)
      .values({
        id: newId(),
        tenantId,
        branchId: input.branchId,
        code: input.code,
        name: input.name,
        kind: input.kind,
        specialtyId: input.specialtyId ?? null,
        description: input.description ?? null,
        createdBy: actorId,
        updatedBy: actorId,
      })
      .onConflictDoNothing()
      .returning();
    if (!row)
      throw Errors.conflict(`Department code ${input.code} is already used in this branch.`, {
        field: 'code',
      });
    const dept = toDepartment(row);
    await this.audit.record(db, {
      tenantId,
      action: 'department.created',
      resourceType: 'department',
      resourceId: dept.id,
      branchId: dept.branchId,
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'department.created',
      aggregateType: 'department',
      aggregateId: dept.id,
      payload: { departmentId: dept.id, branchId: dept.branchId },
    });
    return dept;
  }

  async update(db: Db, tenantId: string, id: string, input: UpdateDepartmentInput, expectedVersion: number) {
    const before = await this.get(db, id, 'department:edit');
    if (input.specialtyId && input.specialtyId !== before.specialtyId)
      await this.assertSpecialty(db, input.specialtyId);
    return this.write(db, tenantId, before, expectedVersion, 'department.updated', {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.kind !== undefined && { kind: input.kind }),
      ...(input.specialtyId !== undefined && { specialtyId: input.specialtyId }),
      ...(input.description !== undefined && { description: input.description }),
    });
  }

  async setActive(
    db: Db,
    tenantId: string,
    id: string,
    active: boolean,
    expectedVersion: number,
    reason?: string,
  ) {
    const before = await this.get(db, id, 'department:edit');
    if (before.isActive === active)
      throw Errors.invalidTransition(`Department is already ${active ? 'active' : 'inactive'}.`);
    return this.write(
      db,
      tenantId,
      before,
      expectedVersion,
      active ? 'department.activated' : 'department.deactivated',
      { isActive: active },
      reason,
    );
  }

  private async write(
    db: Db,
    tenantId: string,
    before: Department,
    expectedVersion: number,
    action: string,
    values: Partial<typeof departments.$inferInsert>,
    reason?: string,
  ) {
    const [row] = await db
      .update(departments)
      .set({
        ...values,
        version: sql`${departments.version} + 1`,
        updatedAt: new Date(),
        updatedBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .where(and(eq(departments.id, before.id), eq(departments.version, expectedVersion)))
      .returning();
    if (!row) throw Errors.versionMismatch();
    const after = toDepartment(row);
    await this.audit.record(db, {
      tenantId,
      action,
      resourceType: 'department',
      resourceId: after.id,
      branchId: after.branchId,
      reason,
      changes: diffChanges(before, after, ['name', 'kind', 'specialtyId', 'description', 'isActive']),
    });
    await this.outbox.add(db, {
      tenantId,
      type: action,
      aggregateType: 'department',
      aggregateId: after.id,
      payload: { departmentId: after.id, isActive: after.isActive },
    });
    return after;
  }
}
