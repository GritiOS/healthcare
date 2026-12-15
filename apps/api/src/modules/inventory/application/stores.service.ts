import { Injectable } from '@nestjs/common';
import type {
  CreateStoreInput,
  CreateVendorInput,
  SetReorderLevelInput,
  Store,
  UpdateStoreInput,
  UpdateVendorInput,
  Vendor,
} from '@hms/contracts';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { reorderLevels, StoreRow, stores, VendorRow, vendors } from '../infrastructure/schema';
import { actorId, InventorySource } from './inventory-source';

const toStore = (r: StoreRow, departments: Map<string, { name: string }>): Store => ({
  id: r.id,
  hospitalId: r.hospitalId,
  branchId: r.branchId,
  code: r.code,
  name: r.name,
  kind: r.kind,
  department: r.departmentId
    ? { id: r.departmentId, name: departments.get(r.departmentId)?.name ?? '' }
    : null,
  isActive: r.isActive,
  version: r.version,
});
export const toVendor = (r: VendorRow): Vendor => ({
  id: r.id,
  code: r.code,
  name: r.name,
  gstin: r.gstin,
  drugLicence: r.drugLicence,
  contactName: r.contactName,
  phone: r.phone,
  email: r.email,
  address: r.address,
  isActive: r.isActive,
  version: r.version,
});

/** Stores per branch, vendors and reorder levels (R13-20, R13-21). */
@Injectable()
export class StoresService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly source: InventorySource,
  ) {}

  async assertBranch(db: Db, branchId: string, permission: string): Promise<void> {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
  }

  async canBranch(db: Db, branchId: string, permission: string): Promise<boolean> {
    const chain = await this.access.chain(db, 'branch', branchId);
    return !!chain && this.access.covers(permission, chain);
  }

  /** A store without an access check (for naming it on a request). */
  async find(db: Db, id: string): Promise<StoreRow | null> {
    const [row] = await db.select().from(stores).where(eq(stores.id, id));
    return row ?? null;
  }

  /** A store the caller may act on with the permission (404 outside their scope). */
  async load(db: Db, id: string, permission: string, active = false): Promise<StoreRow> {
    const [row] = await db.select().from(stores).where(eq(stores.id, id));
    if (!row) throw Errors.notFound('Store');
    const chain = await this.access.chain(db, 'branch', row.branchId);
    if (!chain) throw Errors.notFound('Store');
    this.access.assert(permission, chain, 'Store');
    if (active && !row.isActive) throw Errors.invalidTransition('This store is inactive.');
    return row;
  }

  async describe(db: Db, rows: StoreRow[]): Promise<Store[]> {
    const departments = await this.source.departments(
      db,
      rows.map((r) => r.departmentId),
    );
    return rows.map((r) => toStore(r, departments));
  }

  async names(db: Db, ids: string[]): Promise<Map<string, string>> {
    const list = [...new Set(ids)];
    const rows = list.length
      ? await db.select({ id: stores.id, name: stores.name }).from(stores).where(inArray(stores.id, list))
      : [];
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async list(db: Db, q: { branchId?: string }): Promise<{ data: Store[] }> {
    const rows = await db
      .select()
      .from(stores)
      .where(q.branchId ? eq(stores.branchId, q.branchId) : undefined)
      .orderBy(asc(stores.name));
    const visible: StoreRow[] = [];
    for (const r of rows) if (await this.canBranch(db, r.branchId, 'stock:view')) visible.push(r);
    return { data: await this.describe(db, visible) };
  }

  /** Active stores of a branch that a department or ward can ask for stock (R15-42): names only, no stock. */
  async forIndents(db: Db, branchId: string): Promise<{ data: Store[] }> {
    const rows = await db
      .select()
      .from(stores)
      .where(and(eq(stores.branchId, branchId), eq(stores.isActive, true)))
      .orderBy(asc(stores.name));
    return { data: await this.describe(db, rows) };
  }

  async create(db: Db, tenantId: string, input: CreateStoreInput): Promise<Store> {
    await this.assertBranch(db, input.branchId, 'store:manage');
    const branch = await this.source.branch(db, input.branchId);
    if (!branch) throw Errors.notFound('Branch');
    if (input.departmentId) {
      const dept = (await this.source.departments(db, [input.departmentId])).get(input.departmentId);
      if (!dept || dept.branchId !== input.branchId)
        throw Errors.validation([
          { field: 'departmentId', code: 'not_found', message: 'Department not found at this branch.' },
        ]);
    }
    try {
      const [row] = await db
        .insert(stores)
        .values({
          id: newId(),
          tenantId,
          hospitalId: branch.hospitalId,
          branchId: input.branchId,
          code: input.code,
          name: input.name,
          kind: input.kind,
          departmentId: input.departmentId ?? null,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'store.created',
        resourceType: 'store',
        resourceId: row!.id,
        branchId: input.branchId,
        changes: { code: input.code, name: input.name, kind: input.kind, departmentId: input.departmentId },
      });
      return (await this.describe(db, [row!]))[0]!;
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('A store with this code exists at the branch.');
      throw e;
    }
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateStoreInput,
  ): Promise<Store> {
    const row = await this.load(db, id, 'store:manage');
    if (row.version !== version) throw Errors.versionMismatch();
    const [after] = await db
      .update(stores)
      .set({ ...input, version: sql`${stores.version} + 1`, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(stores.id, id), eq(stores.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'store.updated',
      resourceType: 'store',
      resourceId: id,
      branchId: row.branchId,
      changes: input,
    });
    return (await this.describe(db, [after]))[0]!;
  }

  // ---------------------------------------------------------------------------------------------- vendors
  async vendors(db: Db): Promise<{ data: Vendor[] }> {
    const rows = await db.select().from(vendors).orderBy(asc(vendors.name));
    return { data: rows.map(toVendor) };
  }

  async vendor(db: Db, id: string, active = false): Promise<VendorRow> {
    const [row] = await db.select().from(vendors).where(eq(vendors.id, id));
    if (!row) throw Errors.notFound('Vendor');
    if (active && !row.isActive) throw Errors.invalidTransition('This vendor is inactive.');
    return row;
  }

  async createVendor(db: Db, tenantId: string, input: CreateVendorInput): Promise<Vendor> {
    try {
      const [row] = await db
        .insert(vendors)
        .values({
          id: newId(),
          tenantId,
          code: input.code,
          name: input.name,
          gstin: input.gstin ?? null,
          drugLicence: input.drugLicence ?? null,
          contactName: input.contactName ?? null,
          phone: input.phone ?? null,
          email: input.email ?? null,
          address: input.address ?? null,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'vendor.created',
        resourceType: 'vendor',
        resourceId: row!.id,
        changes: { code: input.code, name: input.name },
      });
      return toVendor(row!);
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION)) throw Errors.conflict('A vendor with this code exists.');
      throw e;
    }
  }

  async updateVendor(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateVendorInput,
  ): Promise<Vendor> {
    const row = await this.vendor(db, id);
    if (row.version !== version) throw Errors.versionMismatch();
    const [after] = await db
      .update(vendors)
      .set({ ...input, version: sql`${vendors.version} + 1`, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(vendors.id, id), eq(vendors.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'vendor.updated',
      resourceType: 'vendor',
      resourceId: id,
      changes: input,
    });
    return toVendor(after);
  }

  // ---------------------------------------------------------------------------------------------- reorder levels
  async setReorderLevel(db: Db, tenantId: string, input: SetReorderLevelInput) {
    const store = await this.load(db, input.storeId, 'store:manage');
    if (input.medicineId) {
      if (!(await this.source.medicines(db, [input.medicineId])).get(input.medicineId))
        throw Errors.notFound('Medicine');
    } else if (!(await this.source.items(db, [input.itemId])).get(input.itemId!))
      throw Errors.notFound('Item');
    const values = {
      id: newId(),
      tenantId,
      storeId: input.storeId,
      medicineId: input.medicineId ?? null,
      itemId: input.itemId ?? null,
      reorderLevel: input.reorderLevel,
      createdBy: actorId(),
      updatedBy: actorId(),
    };
    const set = {
      reorderLevel: input.reorderLevel,
      version: sql`${reorderLevels.version} + 1`,
      updatedAt: new Date(),
      updatedBy: actorId(),
    };
    if (input.medicineId)
      await db
        .insert(reorderLevels)
        .values(values)
        .onConflictDoUpdate({
          target: [reorderLevels.tenantId, reorderLevels.storeId, reorderLevels.medicineId],
          set,
        });
    else
      await db
        .insert(reorderLevels)
        .values(values)
        .onConflictDoUpdate({
          target: [reorderLevels.tenantId, reorderLevels.storeId, reorderLevels.itemId],
          targetWhere: sql`item_id IS NOT NULL`,
          set,
        });
    await this.audit.record(db, {
      tenantId,
      action: 'reorder_level.set',
      resourceType: 'store',
      resourceId: store.id,
      branchId: store.branchId,
      changes: { medicineId: input.medicineId, itemId: input.itemId, reorderLevel: input.reorderLevel },
    });
    return {
      storeId: input.storeId,
      medicineId: input.medicineId ?? null,
      itemId: input.itemId ?? null,
      reorderLevel: input.reorderLevel,
    };
  }
}
