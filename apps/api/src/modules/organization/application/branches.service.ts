import { Injectable } from '@nestjs/common';
import type { Branch, CreateBranchInput, UpdateBranchInput } from '@hms/contracts';
import { and, asc, count, eq, gt, inArray, sql } from 'drizzle-orm';
import { AuditService, diffChanges } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { OutboxService } from '../../../platform/events';
import { Cursor, Errors, page } from '../../../platform/http';
import { StructureRules } from '../domain/structure-rules';
import { addressToColumns, toBranch } from '../infrastructure/mappers';
import { branches } from '../infrastructure/schema';
import { HospitalsService } from './hospitals.service';
import { lockTenantStructure } from './structure-lock';

const AUDITED: (keyof Branch)[] = [
  'name',
  'type',
  'registrationNumber',
  'hfrId',
  'contactEmail',
  'contactPhone',
  'address',
  'isActive',
];

@Injectable()
export class BranchesService {
  constructor(
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly entitlements: EntitlementService,
    private readonly hospitals: HospitalsService,
    private readonly access: AccessService,
  ) {}

  async list(db: Db, q: { hospitalId?: string; isActive?: boolean; cursor?: string; limit: number }) {
    const filter = await this.access.listFilter(db, 'branch:view');
    if (!filter.all && filter.branchIds.size === 0) return page([], q.limit);
    const after = Cursor.decode(q.cursor);
    const rows = await db
      .select()
      .from(branches)
      .where(
        and(
          filter.all ? undefined : inArray(branches.id, [...filter.branchIds]),
          q.hospitalId ? eq(branches.hospitalId, q.hospitalId) : undefined,
          q.isActive === undefined ? undefined : eq(branches.isActive, q.isActive),
          after ? gt(branches.id, after) : undefined,
        ),
      )
      .orderBy(asc(branches.id))
      .limit(q.limit + 1);
    return page(rows.map(toBranch), q.limit);
  }

  async get(db: Db, id: string, permission = 'branch:view'): Promise<Branch> {
    const [row] = await db.select().from(branches).where(eq(branches.id, id));
    if (!row) throw Errors.notFound('Branch');
    this.access.assert(
      permission,
      { organizationId: row.tenantId, hospitalId: row.hospitalId, branchId: row.id },
      'Branch',
    );
    return toBranch(row);
  }

  async create(db: Db, tenantId: string, input: CreateBranchInput): Promise<Branch> {
    const chain = await this.access.chain(db, 'hospital', input.hospitalId);
    if (!chain)
      throw Errors.validation([{ field: 'hospitalId', code: 'not_found', message: 'Hospital not found.' }]);
    this.access.assert('branch:create', chain, 'Hospital');
    return this.insert(db, tenantId, input);
  }

  /** Inserts without an access check; `isDefault` is used only by tenant provisioning. */
  async insert(
    db: Db,
    tenantId: string,
    input: CreateBranchInput,
    opts: { isDefault?: boolean } = {},
  ): Promise<Branch> {
    await lockTenantStructure(db, tenantId);
    const hospitalActive = await this.hospitals.findActiveState(db, input.hospitalId);
    if (hospitalActive === undefined) {
      throw Errors.validation([{ field: 'hospitalId', code: 'not_found', message: 'Hospital not found.' }]);
    }
    StructureRules.assertCanActivateBranch(hospitalActive);
    await this.entitlements.assertCanAdd(db, tenantId, 'branches', await this.activeCount(db));
    const actorId = RequestContextStore.get()?.actor?.id ?? null;
    const [row] = await db
      .insert(branches)
      .values({
        id: newId(),
        tenantId,
        hospitalId: input.hospitalId,
        code: input.code,
        name: input.name,
        type: input.type,
        registrationNumber: input.registrationNumber ?? null,
        hfrId: input.hfrId ?? null,
        contactEmail: input.contactEmail ?? null,
        contactPhone: input.contactPhone ?? null,
        ...addressToColumns(input.address),
        isDefault: opts.isDefault ?? false,
        createdBy: actorId,
        updatedBy: actorId,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) throw Errors.conflict(`Branch code ${input.code} is already in use.`, { field: 'code' });
    const branch = toBranch(row);
    await this.audit.record(db, {
      tenantId,
      action: 'branch.created',
      resourceType: 'branch',
      resourceId: branch.id,
      branchId: branch.id,
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'branch.created',
      aggregateType: 'branch',
      aggregateId: branch.id,
      payload: { branchId: branch.id, hospitalId: branch.hospitalId, code: branch.code, type: branch.type },
    });
    return branch;
  }

  async update(db: Db, tenantId: string, id: string, input: UpdateBranchInput, expectedVersion: number) {
    const before = await this.get(db, id, 'branch:edit');
    const typeChanges = input.type !== undefined && input.type !== before.type;
    // Decision 2026-12-11: the type may change after use, with a reason; visits keep the type they had.
    if (typeChanges && !input.reason)
      throw Errors.validation([
        { field: 'reason', code: 'required', message: 'Give a reason for changing the branch type.' },
      ]);
    return this.write(
      db,
      tenantId,
      before,
      expectedVersion,
      typeChanges ? 'branch.type_changed' : 'branch.updated',
      {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.type !== undefined && { type: input.type }),
        ...(input.registrationNumber !== undefined && { registrationNumber: input.registrationNumber }),
        ...(input.hfrId !== undefined && { hfrId: input.hfrId }),
        ...(input.contactEmail !== undefined && { contactEmail: input.contactEmail }),
        ...(input.contactPhone !== undefined && { contactPhone: input.contactPhone }),
        ...(input.address !== undefined && addressToColumns(input.address)),
      },
      input.reason,
    );
  }

  async setActive(
    db: Db,
    tenantId: string,
    id: string,
    active: boolean,
    expectedVersion: number,
    reason?: string,
  ) {
    const before = await this.get(db, id, 'branch:edit');
    await lockTenantStructure(db, tenantId);
    if (before.isActive === active)
      throw Errors.invalidTransition(`Branch is already ${active ? 'active' : 'inactive'}.`);
    if (active) {
      StructureRules.assertCanActivateBranch(
        (await this.hospitals.findActiveState(db, before.hospitalId)) === true,
      );
      await this.entitlements.assertCanAdd(db, tenantId, 'branches', await this.activeCount(db));
    } else {
      StructureRules.assertCanDeactivateBranch(await this.activeCount(db));
    }
    return this.write(
      db,
      tenantId,
      before,
      expectedVersion,
      active ? 'branch.activated' : 'branch.deactivated',
      { isActive: active },
      reason,
    );
  }

  async findHospitalId(db: Db, id: string): Promise<string | undefined> {
    const [row] = await db
      .select({ hospitalId: branches.hospitalId })
      .from(branches)
      .where(eq(branches.id, id));
    return row?.hospitalId;
  }

  private async activeCount(db: Db): Promise<number> {
    const [{ n }] = (await db.select({ n: count() }).from(branches).where(eq(branches.isActive, true))) as [
      { n: number },
    ];
    return n;
  }

  private async write(
    db: Db,
    tenantId: string,
    before: Branch,
    expectedVersion: number,
    action: string,
    values: Partial<typeof branches.$inferInsert>,
    reason?: string,
  ): Promise<Branch> {
    const [row] = await db
      .update(branches)
      .set({
        ...values,
        version: sql`${branches.version} + 1`,
        updatedAt: new Date(),
        updatedBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .where(and(eq(branches.id, before.id), eq(branches.version, expectedVersion)))
      .returning();
    if (!row) throw Errors.versionMismatch();
    const after = toBranch(row);
    await this.audit.record(db, {
      tenantId,
      action,
      resourceType: 'branch',
      resourceId: after.id,
      branchId: after.id,
      reason,
      changes: diffChanges(before, after, AUDITED),
    });
    await this.outbox.add(db, {
      tenantId,
      type: action,
      aggregateType: 'branch',
      aggregateId: after.id,
      payload: { branchId: after.id, hospitalId: after.hospitalId, isActive: after.isActive },
    });
    return after;
  }
}
