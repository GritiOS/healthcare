import { Injectable } from '@nestjs/common';
import type { Batch, Movement, StockAlerts, StockItem } from '@hms/contracts';
import { and, asc, desc, eq, gt, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import {
  articleKey,
  BatchRow,
  batches,
  MovementKind,
  MovementRef,
  MovementRow,
  movements,
  reorderLevels,
} from '../infrastructure/schema';
import { actorId, Articles, InventorySource } from './inventory-source';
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

  /** A batch without an expiry date (a general item) never expires. */
  expired(b: BatchRow, day: StockDay): boolean {
    return b.expiryDate !== null && b.expiryDate <= day.today;
  }

  sellable(b: BatchRow, day: StockDay): boolean {
    return !b.blocked && !this.expired(b, day) && b.quantity > 0;
  }

  describe(rows: BatchRow[], arts: Articles, day: StockDay): Batch[] {
    return rows.map((b) => {
      return {
        id: b.id,
        storeId: b.storeId,
        ...arts.of(b),
        batchNo: b.batchNo,
        expiryDate: b.expiryDate,
        mrpMinor: b.mrpMinor,
        purchaseRateMinor: b.purchaseRateMinor,
        taxRateBp: b.taxRateBp,
        quantity: b.quantity,
        expired: this.expired(b, day),
        nearExpiry: b.expiryDate !== null && b.expiryDate > day.today && b.expiryDate <= day.nearUntil,
        blocked: b.blocked,
        blockReason: b.blockReason,
        version: b.version,
      };
    });
  }

  async describeRows(db: Db, tenantId: string, rows: BatchRow[], branchId: string): Promise<Batch[]> {
    const day = await this.day(db, tenantId, branchId);
    return this.describe(rows, await this.source.articles(db, rows), day);
  }

  /** Stock of a store by medicine or general item, with its batches (R13-20, R15-40). */
  async list(
    db: Db,
    tenantId: string,
    q: {
      storeId: string;
      search?: string;
      medicineId?: string;
      itemId?: string;
      articles?: 'medicines' | 'items';
      all?: boolean;
    },
  ): Promise<{ data: StockItem[] }> {
    const store = await this.stores.load(db, q.storeId, 'stock:view');
    const day = await this.day(db, tenantId, store.branchId);
    const wantMeds = q.articles !== 'items' && !q.itemId;
    const wantItems = q.articles !== 'medicines' && !q.medicineId;
    const medicineIds = q.medicineId
      ? [q.medicineId]
      : q.search && wantMeds
        ? await this.source.searchMedicines(db, q.search)
        : null;
    const itemIds = q.itemId
      ? [q.itemId]
      : q.search && wantItems
        ? await this.source.searchItems(db, q.search)
        : null;
    const articleFilter = or(
      wantMeds
        ? medicineIds
          ? medicineIds.length
            ? inArray(batches.medicineId, medicineIds)
            : sql`false`
          : isNotNull(batches.medicineId)
        : sql`false`,
      wantItems
        ? itemIds
          ? itemIds.length
            ? inArray(batches.itemId, itemIds)
            : sql`false`
          : isNotNull(batches.itemId)
        : sql`false`,
    );
    const rows = await db
      .select()
      .from(batches)
      .where(and(eq(batches.storeId, store.id), q.all ? undefined : gt(batches.quantity, 0), articleFilter))
      .orderBy(sql`${batches.expiryDate} ASC NULLS LAST`, asc(batches.createdAt), asc(batches.batchNo))
      .limit(5000);
    const levels = await db.select().from(reorderLevels).where(eq(reorderLevels.storeId, store.id));
    const levelOf = new Map(levels.map((l) => [articleKey(l), l.reorderLevel]));
    const arts = await this.source.articles(db, rows);
    const described = this.describe(rows, arts, day);
    const keys = [...new Set(rows.map((r) => articleKey(r)))];
    const data = keys
      .map((key) => {
        const idx = rows.flatMap((r, i) => (articleKey(r) === key ? [i] : []));
        const list = idx.map((i) => described[i]!);
        const available = list.filter((b) => !b.expired && !b.blocked).reduce((s, b) => s + b.quantity, 0);
        const level = levelOf.get(key) ?? null;
        return {
          ...arts.of(rows[idx[0]!]!),
          onHand: list.reduce((s, b) => s + b.quantity, 0),
          available,
          reorderLevel: level,
          belowReorder: level !== null && available < level,
          batches: list,
        };
      })
      .sort((a, b) =>
        (a.medicine?.name ?? a.item?.name ?? '').localeCompare(b.medicine?.name ?? b.item?.name ?? ''),
      );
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
      changes: { batchNo: row.batchNo, medicineId: row.medicineId, itemId: row.itemId },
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
        itemId: p.batch.itemId,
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
    /** A medicine id, or a medicine or general item. */
    article: string | { medicineId?: string | null; itemId?: string | null },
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
          this.articleIs(article),
          gt(batches.quantity, 0),
          eq(batches.blocked, false),
          sql`(${batches.expiryDate} IS NULL OR ${batches.expiryDate} > ${day.today}::date)`,
        ),
      )
      .orderBy(sql`${batches.expiryDate} ASC NULLS LAST`, asc(batches.createdAt), asc(batches.id))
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

  /** Batches of one medicine or general item. */
  articleIs(article: string | { medicineId?: string | null; itemId?: string | null }) {
    if (typeof article === 'string') return eq(batches.medicineId, article);
    return article.medicineId
      ? eq(batches.medicineId, article.medicineId)
      : eq(batches.itemId, article.itemId ?? '00000000-0000-0000-0000-000000000000');
  }

  /** Units that can be used per medicine or item in a store (unexpired, unblocked), by article key. */
  async availableByArticle(
    db: Db,
    storeId: string,
    list: { medicineId?: string | null; itemId?: string | null }[],
    day: StockDay,
  ): Promise<Map<string, number>> {
    const meds = [...new Set(list.flatMap((a) => (a.medicineId ? [a.medicineId] : [])))];
    const its = [...new Set(list.flatMap((a) => (!a.medicineId && a.itemId ? [a.itemId] : [])))];
    if (!meds.length && !its.length) return new Map();
    const rows = await db
      .select({
        medicineId: batches.medicineId,
        itemId: batches.itemId,
        q: sql<string>`sum(${batches.quantity})`,
      })
      .from(batches)
      .where(
        and(
          eq(batches.storeId, storeId),
          or(
            meds.length ? inArray(batches.medicineId, meds) : sql`false`,
            its.length ? inArray(batches.itemId, its) : sql`false`,
          ),
          eq(batches.blocked, false),
          sql`(${batches.expiryDate} IS NULL OR ${batches.expiryDate} > ${day.today}::date)`,
        ),
      )
      .groupBy(batches.medicineId, batches.itemId);
    return new Map(rows.map((r) => [articleKey(r), Number(r.q)]));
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
    return new Map(rows.map((r) => [r.medicineId!, Number(r.q)]));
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
    const avail = await this.availableByArticle(db, storeId, levels, day);
    const arts = await this.source.articles(db, [...rows, ...levels]);
    const described = this.describe(rows, arts, day);
    return {
      nearExpiryDays: day.nearExpiryDays,
      expired: described.filter((b) => b.expired),
      nearExpiry: described.filter((b) => b.nearExpiry),
      belowReorder: levels
        .filter((l) => (avail.get(articleKey(l)) ?? 0) < l.reorderLevel)
        .map((l) => ({
          ...arts.of(l),
          available: avail.get(articleKey(l)) ?? 0,
          reorderLevel: l.reorderLevel,
        }))
        .sort((a, b) =>
          (a.medicine?.name ?? a.item?.name ?? '').localeCompare(b.medicine?.name ?? b.item?.name ?? ''),
        ),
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
