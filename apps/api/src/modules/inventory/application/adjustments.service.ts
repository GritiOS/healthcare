import { Injectable } from '@nestjs/common';
import type { StockAdjustment, StockAdjustmentInput } from '@hms/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { adjustmentLines, AdjustmentRow, adjustments, batches } from '../infrastructure/schema';
import { actorId, InventorySource } from './inventory-source';
import { StockService } from './stock.service';
import { StoresService } from './stores.service';

/** Stock adjustments: counts, damage and expiry write-offs, each line with a reason (R13-22). */
@Injectable()
export class AdjustmentsService {
  constructor(
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly source: InventorySource,
    private readonly stores: StoresService,
    private readonly stock: StockService,
  ) {}

  async describe(db: Db, rows: AdjustmentRow[]): Promise<StockAdjustment[]> {
    if (!rows.length) return [];
    const lines = await db
      .select({ l: adjustmentLines, batchNo: batches.batchNo })
      .from(adjustmentLines)
      .innerJoin(batches, eq(batches.id, adjustmentLines.batchId))
      .where(
        inArray(
          adjustmentLines.stockAdjustmentId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(adjustmentLines.lineNo));
    const [meds, storeNames, names] = await Promise.all([
      this.source.medicines(
        db,
        lines.map((x) => x.l.medicineId),
      ),
      this.stores.names(
        db,
        rows.map((r) => r.storeId),
      ),
      this.source.members(
        db,
        rows.map((r) => r.adjustedBy),
      ),
    ]);
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      branchId: r.branchId,
      store: { id: r.storeId, name: storeNames.get(r.storeId) ?? '' },
      note: r.note,
      lines: lines
        .filter((x) => x.l.stockAdjustmentId === r.id)
        .map(({ l, batchNo }) => {
          const m = meds.get(l.medicineId);
          return {
            lineNo: l.lineNo,
            medicine: {
              id: l.medicineId,
              name: m?.name ?? '',
              strength: m?.strength ?? null,
              form: m?.form ?? '',
              schedule: m?.schedule ?? 'none',
            },
            batchId: l.batchId,
            batchNo,
            kind: l.kind,
            quantity: l.quantity,
            reason: l.reason,
          };
        }),
      adjustedAt: r.adjustedAt.toISOString(),
      adjustedBy: r.adjustedBy ? { id: r.adjustedBy, name: names.get(r.adjustedBy) ?? '' } : null,
    }));
  }

  async list(db: Db, tenantId: string, q: { storeId: string; from?: string; to?: string }) {
    const store = await this.stores.load(db, q.storeId, 'stock:view');
    const tz = await this.source.timeZone(db, tenantId, store.branchId);
    const day = (col: unknown) => sql`(${col} AT TIME ZONE ${tz})::date`;
    const rows = await db
      .select()
      .from(adjustments)
      .where(
        and(
          eq(adjustments.storeId, q.storeId),
          q.from ? sql`${day(adjustments.adjustedAt)} >= ${q.from}::date` : undefined,
          q.to ? sql`${day(adjustments.adjustedAt)} <= ${q.to}::date` : undefined,
        ),
      )
      .orderBy(desc(adjustments.adjustedAt))
      .limit(500);
    return { data: await this.describe(db, rows) };
  }

  async create(db: Db, tenantId: string, input: StockAdjustmentInput): Promise<StockAdjustment> {
    const store = await this.stores.load(db, input.storeId, 'stock:adjust', true);
    if (new Set(input.lines.map((l) => l.batchId)).size !== input.lines.length)
      throw Errors.validation([{ field: 'lines', code: 'duplicate', message: 'A batch is listed twice.' }]);
    const locked = await this.stock.lock(
      db,
      input.lines.map((l) => l.batchId),
    );
    input.lines.forEach((l, i) => {
      const b = locked.get(l.batchId);
      if (!b || b.storeId !== store.id)
        throw Errors.validation([
          { field: `lines.${i}.batchId`, code: 'not_found', message: 'No such batch in this store.' },
        ]);
      if (b.quantity + l.quantity < 0)
        throw Errors.validation([
          {
            field: `lines.${i}.quantity`,
            code: 'over_stock',
            message: `Batch ${b.batchNo} has ${b.quantity} units.`,
          },
        ]);
    });
    const { number } = await this.numbers.issue(db, tenantId, 'stock_adjustment', store.branchId);
    const actor = actorId();
    const [row] = await db
      .insert(adjustments)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: store.hospitalId,
        branchId: store.branchId,
        storeId: store.id,
        note: input.note ?? null,
        adjustedBy: actor,
      })
      .returning();
    await db.insert(adjustmentLines).values(
      input.lines.map((l, i) => ({
        id: newId(),
        tenantId,
        stockAdjustmentId: row!.id,
        lineNo: i + 1,
        batchId: l.batchId,
        medicineId: locked.get(l.batchId)!.medicineId,
        kind: l.kind,
        quantity: l.quantity,
        reason: l.reason,
      })),
    );
    await this.stock.post(
      db,
      tenantId,
      store.id,
      input.lines.map((l) => ({
        batch: locked.get(l.batchId)!,
        kind: l.kind === 'count' ? ('adjustment' as const) : ('write_off' as const),
        quantity: l.quantity,
        refType: 'stock_adjustment' as const,
        refId: row!.id,
        refNumber: number,
      })),
    );
    await this.audit.record(db, {
      tenantId,
      action: 'stock_adjustment.posted',
      resourceType: 'stock_adjustment',
      resourceId: row!.id,
      branchId: store.branchId,
      changes: {
        number,
        lines: input.lines.map((l) => ({
          batchId: l.batchId,
          kind: l.kind,
          quantity: l.quantity,
          reason: l.reason,
        })),
      },
    });
    return (await this.describe(db, [row!]))[0]!;
  }
}
