import { Injectable } from '@nestjs/common';
import type { Batch, Movement, StockAlerts, StockItem } from '@hms/contracts';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import {
  BatchRow,
  batches,
  MovementKind,
  MovementRef,
  MovementRow,
  movements,
  reorderLevels,
} from '../infrastructure/schema';
import { actorId, InventorySource, MedicineInfo } from './inventory-source';
import { StoresService } from './stores.service';

/** Dates that decide whether a batch can be sold: expired on or after its expiry date (PH-01). */
export interface StockDay {
  today: string;
  nearUntil: string;
  nearExpiryDays: number;
}

export interface Posting {
  batch: BatchRow;
  kind: MovementKind;
  /** Signed change: positive into stock, negative out. */
  quantity: number;
  refType: MovementRef;
  refId: string;
  refNumber: string;
}

export interface Allocation {
  batch: BatchRow;
  quantity: number;
}

/** Batches, the stock ledger and stock movements (R13-20, R13-27, ST-01). */
@Injectable()
export class StockService {
  constructor(
    private readonly audit: AuditService,
    private readonly source: InventorySource,
    private readonly stores: StoresService,
  ) {}

  async day(db: Db, tenantId: string, branchId: string): Promise<StockDay> {
    const nearExpiryDays = await this.source.setting<number>(
      db,
      tenantId,
      'pharmacy.nearExpiryDays',
      branchId,
    );
    const { today, until } = await this.source.today(db, tenantId, branchId, nearExpiryDays);
    return { today, nearUntil: until, nearExpiryDays };
  }

  sellable(b: BatchRow, day: StockDay): boolean {
    return !b.blocked && b.expiryDate > day.today && b.quantity > 0;
  }

  describe(rows: BatchRow[], meds: Map<string, MedicineInfo>, day: StockDay): Batch[] {
    return rows.map((b) => {
      const m = meds.get(b.medicineId);
      return {
        id: b.id,
        storeId: b.storeId,
        medicine: {
          id: b.medicineId,
          name: m?.name ?? '',
          strength: m?.strength ?? null,
          form: m?.form ?? '',
          schedule: m?.schedule ?? 'none',
        },
        batchNo: b.batchNo,
        expiryDate: b.expiryDate,
        mrpMinor: b.mrpMinor,
        purchaseRateMinor: b.purchaseRateMinor,
        taxRateBp: b.taxRateBp,
        quantity: b.quantity,
        expired: b.expiryDate <= day.today,
        nearExpiry: b.expiryDate > day.today && b.expiryDate <= day.nearUntil,
        blocked: b.blocked,
        blockReason: b.blockReason,
        version: b.version,
      };
    });
  }

  async describeRows(db: Db, tenantId: string, rows: BatchRow[], branchId: string): Promise<Batch[]> {
    const day = await this.day(db, tenantId, branchId);
    return this.describe(
      rows,
      await this.source.medicines(
        db,
        rows.map((r) => r.medicineId),
      ),
      day,
    );
  }

  /** Stock of a store by medicine with its batches (R13-20). */
  async list(
    db: Db,
    tenantId: string,
    q: { storeId: string; search?: string; medicineId?: string; all?: boolean },
  ): Promise<{ data: StockItem[] }> {
    const store = await this.stores.load(db, q.storeId, 'stock:view');
    const day = await this.day(db, tenantId, store.branchId);
    const medicineIds = q.medicineId
      ? [q.medicineId]
      : q.search
        ? await this.source.searchMedicines(db, q.search)
        : null;
    if (medicineIds && !medicineIds.length) return { data: [] };
    const rows = await db
      .select()
      .from(batches)
      .where(
        and(
          eq(batches.storeId, store.id),
          q.all ? undefined : gt(batches.quantity, 0),
          medicineIds ? inArray(batches.medicineId, medicineIds) : undefined,
        ),
      )
      .orderBy(asc(batches.expiryDate), asc(batches.batchNo))
      .limit(5000);
    const levels = await db.select().from(reorderLevels).where(eq(reorderLevels.storeId, store.id));
    const levelOf = new Map(levels.map((l) => [l.medicineId, l.reorderLevel]));
    const meds = await this.source.medicines(
      db,
      rows.map((r) => r.medicineId),
    );
    const described = this.describe(rows, meds, day);
    const ids = [...new Set(rows.map((r) => r.medicineId))];
    const data = ids
      .map((id) => {
        const list = described.filter((b) => b.medicine.id === id);
        const available = list.filter((b) => !b.expired && !b.blocked).reduce((s, b) => s + b.quantity, 0);
        const level = levelOf.get(id) ?? null;
        return {
          medicine: list[0]!.medicine,
          onHand: list.reduce((s, b) => s + b.quantity, 0),
          available,
          reorderLevel: level,
          belowReorder: level !== null && available < level,
          batches: list,
        };
      })
      .sort((a, b) => a.medicine.name.localeCompare(b.medicine.name));
    return { data };
  }

  async loadBatch(db: Db, id: string, permission: string, lock = false): Promise<BatchRow> {
    const q = db.select().from(batches).where(eq(batches.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Batch');
    await this.stores.load(db, row.storeId, permission);
    return row;
  }

  async ledger(db: Db, tenantId: string, batchId: string): Promise<{ batch: Batch; data: Movement[] }> {
    const row = await this.loadBatch(db, batchId, 'stock:view');
    const store = await this.stores.load(db, row.storeId, 'stock:view');
    const list = await db
      .select()
      .from(movements)
      .where(eq(movements.batchId, batchId))
      .orderBy(asc(movements.createdAt), asc(movements.id));
    return {
      batch: (await this.describeRows(db, tenantId, [row], store.branchId))[0]!,
      data: await this.describeMovements(db, list),
    };
  }

  async describeMovements(db: Db, list: MovementRow[]): Promise<Movement[]> {
    const names = await this.source.members(
      db,
      list.map((m) => m.createdBy),
    );
    return list.map((m) => ({
      id: m.id,
      batchId: m.batchId,
      kind: m.kind,
      quantity: m.quantity,
      balanceAfter: m.balanceAfter,
      refType: m.refType,
      refId: m.refId,
      refNumber: m.refNumber,
      at: m.createdAt.toISOString(),
      by: m.createdBy ? { id: m.createdBy, name: names.get(m.createdBy) ?? '' } : null,
    }));
  }

  /** Blocks a batch (recall) or lifts the block; blocked batches are never sold (R13-20, PH-01). */
  async setBlocked(
    db: Db,
    tenantId: string,
    batchId: string,
    version: number,
    blocked: boolean,
    reason: string,
  ): Promise<Batch> {
    const row = await this.loadBatch(db, batchId, 'stock:adjust', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.blocked === blocked)
      throw Errors.invalidTransition(
        blocked ? 'This batch is already blocked.' : 'This batch is not blocked.',
      );
    const now = new Date();
    const [after] = await db
      .update(batches)
      .set({
        blocked,
        blockReason: blocked ? reason : null,
        blockedAt: blocked ? now : null,
        blockedBy: blocked ? actorId() : null,
        version: sql`${batches.version} + 1`,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(and(eq(batches.id, batchId), eq(batches.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    const store = await this.stores.load(db, row.storeId, 'stock:adjust');
    await this.audit.record(db, {
      tenantId,
      action: blocked ? 'batch.blocked' : 'batch.unblocked',
      resourceType: 'stock_batch',
      resourceId: batchId,
      branchId: store.branchId,
      reason,
      changes: { batchNo: row.batchNo, medicineId: row.medicineId },
    });
    return (await this.describeRows(db, tenantId, [after], store.branchId))[0]!;
  }

  /** Locks batches in a fixed order so concurrent postings do not deadlock (ST-01). */
  async lock(db: Db, ids: string[]): Promise<Map<string, BatchRow>> {
    const list = [...new Set(ids)].sort();
    if (!list.length) return new Map();
    const rows = await db
      .select()
      .from(batches)
      .where(inArray(batches.id, list))
      .orderBy(asc(batches.id))
      .for('update');
    return new Map(rows.map((r) => [r.id, r]));
  }

  /**
   * Posts movements on locked batches: the batch quantity changes with a ledger row holding the balance after
   * (ST-01). A posting that would take a batch below zero is refused. Updates the rows in the map in place.
   */
  async post(db: Db, tenantId: string, storeId: string, list: Posting[]): Promise<void> {
    const actor = actorId();
    const rows: (typeof movements.$inferInsert)[] = [];
    for (const p of list) {
      const balance = p.batch.quantity + p.quantity;
      if (balance < 0)
        throw Errors.conflict(
          `Batch ${p.batch.batchNo} has ${p.batch.quantity} units; ${-p.quantity} cannot be taken out.`,
        );
      const [after] = await db
        .update(batches)
        .set({
          quantity: balance,
          version: sql`${batches.version} + 1`,
          updatedAt: new Date(),
          updatedBy: actor,
        })
        .where(eq(batches.id, p.batch.id))
        .returning();
      Object.assign(p.batch, after);
      rows.push({
        id: newId(),
        tenantId,
        storeId,
        batchId: p.batch.id,
        medicineId: p.batch.medicineId,
        kind: p.kind,
        quantity: p.quantity,
        balanceAfter: balance,
        refType: p.refType,
        refId: p.refId,
        refNumber: p.refNumber,
        createdBy: actor,
      });
    }
    if (rows.length) await db.insert(movements).values(rows);
  }

  /**
   * Chooses batches first-expiry-first-out among unexpired, unblocked batches with stock (R13-23, PH-01) and
   * locks them. Refuses when the store does not have enough.
   */
  async allocate(
    db: Db,
    storeId: string,
    medicineId: string,
    quantity: number,
    day: StockDay,
    taken: Map<string, number>,
  ): Promise<Allocation[] | { available: number }> {
    const candidates = await db
      .select()
      .from(batches)
      .where(
        and(
          eq(batches.storeId, storeId),
          eq(batches.medicineId, medicineId),
          gt(batches.quantity, 0),
          eq(batches.blocked, false),
          sql`${batches.expiryDate} > ${day.today}::date`,
        ),
      )
      .orderBy(asc(batches.expiryDate), asc(batches.createdAt), asc(batches.id))
      .for('update');
    const out: Allocation[] = [];
    let left = quantity;
    for (const b of candidates) {
      const free = b.quantity - (taken.get(b.id) ?? 0);
      if (free <= 0) continue;
      const q = Math.min(free, left);
      out.push({ batch: b, quantity: q });
      taken.set(b.id, (taken.get(b.id) ?? 0) + q);
      left -= q;
      if (!left) break;
    }
    if (left > 0) {
      for (const a of out) taken.set(a.batch.id, (taken.get(a.batch.id) ?? 0) - a.quantity);
      return { available: quantity - left };
    }
    return out;
  }

  /** Units that can be sold per medicine in a store (unexpired, unblocked). */
  async available(
    db: Db,
    storeId: string,
    medicineIds: string[],
    day: StockDay,
  ): Promise<Map<string, number>> {
    const list = [...new Set(medicineIds)];
    if (!list.length) return new Map();
    const rows = await db
      .select({ medicineId: batches.medicineId, q: sql<string>`sum(${batches.quantity})` })
      .from(batches)
      .where(
        and(
          eq(batches.storeId, storeId),
          inArray(batches.medicineId, list),
          eq(batches.blocked, false),
          sql`${batches.expiryDate} > ${day.today}::date`,
        ),
      )
      .groupBy(batches.medicineId);
    return new Map(rows.map((r) => [r.medicineId, Number(r.q)]));
  }

  /** Near-expiry, expired and below-reorder stock (R13-27). */
  async alerts(db: Db, tenantId: string, storeId: string): Promise<StockAlerts> {
    const store = await this.stores.load(db, storeId, 'stock:view');
    const day = await this.day(db, tenantId, store.branchId);
    const rows = await db
      .select()
      .from(batches)
      .where(
        and(
          eq(batches.storeId, storeId),
          gt(batches.quantity, 0),
          sql`${batches.expiryDate} <= ${day.nearUntil}::date`,
        ),
      )
      .orderBy(asc(batches.expiryDate))
      .limit(2000);
    const levels = await db.select().from(reorderLevels).where(eq(reorderLevels.storeId, storeId));
    const avail = await this.available(
      db,
      storeId,
      levels.map((l) => l.medicineId),
      day,
    );
    const meds = await this.source.medicines(db, [
      ...rows.map((r) => r.medicineId),
      ...levels.map((l) => l.medicineId),
    ]);
    const described = this.describe(rows, meds, day);
    return {
      nearExpiryDays: day.nearExpiryDays,
      expired: described.filter((b) => b.expired),
      nearExpiry: described.filter((b) => b.nearExpiry),
      belowReorder: levels
        .filter((l) => (avail.get(l.medicineId) ?? 0) < l.reorderLevel)
        .map((l) => {
          const m = meds.get(l.medicineId);
          return {
            medicine: {
              id: l.medicineId,
              name: m?.name ?? '',
              strength: m?.strength ?? null,
              form: m?.form ?? '',
              schedule: m?.schedule ?? 'none',
            },
            available: avail.get(l.medicineId) ?? 0,
            reorderLevel: l.reorderLevel,
          };
        })
        .sort((a, b) => a.medicine.name.localeCompare(b.medicine.name)),
    };
  }

  /** Latest movements of a store, newest first (for the ledger screen). */
  async recent(db: Db, storeId: string, limit = 200): Promise<MovementRow[]> {
    return db
      .select()
      .from(movements)
      .where(eq(movements.storeId, storeId))
      .orderBy(desc(movements.createdAt))
      .limit(limit);
  }
}
