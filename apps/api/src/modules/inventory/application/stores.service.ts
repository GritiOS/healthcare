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

const toStore = (r: StoreRow): Store => ({
  id: r.id,
  hospitalId: r.hospitalId,
  branchId: r.branchId,
  code: r.code,
  name: r.name,
  kind: r.kind,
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
    return { data: visible.map(toStore) };
  }

  async create(db: Db, tenantId: string, input: CreateStoreInput): Promise<Store> {
    await this.assertBranch(db, input.branchId, 'store:manage');
    const branch = await this.source.branch(db, input.branchId);
    if (!branch) throw Errors.notFound('Branch');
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
        changes: { code: input.code, name: input.name },
      });
      return toStore(row!);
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
    return toStore(after);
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
    const med = (await this.source.medicines(db, [input.medicineId])).get(input.medicineId);
    if (!med) throw Errors.notFound('Medicine');
    await db
      .insert(reorderLevels)
      .values({
        id: newId(),
        tenantId,
        storeId: input.storeId,
        medicineId: input.medicineId,
        reorderLevel: input.reorderLevel,
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .onConflictDoUpdate({
        target: [reorderLevels.tenantId, reorderLevels.storeId, reorderLevels.medicineId],
        set: {
          reorderLevel: input.reorderLevel,
          version: sql`${reorderLevels.version} + 1`,
          updatedAt: new Date(),
          updatedBy: actorId(),
        },
      });
    await this.audit.record(db, {
      tenantId,
      action: 'reorder_level.set',
      resourceType: 'store',
      resourceId: store.id,
      branchId: store.branchId,
      changes: { medicineId: input.medicineId, reorderLevel: input.reorderLevel },
    });
    return { storeId: input.storeId, medicineId: input.medicineId, reorderLevel: input.reorderLevel };
  }
}
