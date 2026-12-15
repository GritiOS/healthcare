import { Injectable } from '@nestjs/common';
import type { ReceiveTransferInput, Transfer, TransferInput } from '@hms/contracts';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { BatchRow, batches, StoreRow, transferLines, TransferRow, transfers } from '../infrastructure/schema';
import { actorId, iso, InventorySource } from './inventory-source';
import { Allocation, StockService } from './stock.service';
import { StoresService } from './stores.service';

/**
 * Transfers between stores of the organization, within and across branches (R15-43). Dispatch takes the stock out
 * of the sending store (`transfer_out`); it is in transit until the receiving store receives it (`transfer_in`) into
 * a batch with the same number, expiry, MRP and tax. Units that did not arrive are recorded as a discrepancy with a
 * reason; received plus discrepancy always equals what was sent (ST-02).
 */
@Injectable()
export class TransfersService {
  constructor(
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly source: InventorySource,
    private readonly stock: StockService,
    private readonly stores: StoresService,
  ) {}

  private async visible(db: Db, row: TransferRow, permission: string): Promise<boolean> {
    const [from, to] = await Promise.all([
      this.stores.find(db, row.fromStoreId),
      this.stores.find(db, row.toStoreId),
    ]);
    return (
      (!!from && (await this.stores.canBranch(db, from.branchId, permission))) ||
      (!!to && (await this.stores.canBranch(db, to.branchId, permission)))
    );
  }

  private async load(db: Db, id: string, lock = false): Promise<TransferRow> {
    const q = db.select().from(transfers).where(eq(transfers.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row || !(await this.visible(db, row, 'stock:view'))) throw Errors.notFound('Transfer');
    return row;
  }

  async describe(db: Db, rows: TransferRow[]): Promise<Transfer[]> {
    if (!rows.length) return [];
    const lines = await db
      .select({
        l: transferLines,
        batchNo: batches.batchNo,
        expiryDate: batches.expiryDate,
        rate: batches.purchaseRateMinor,
      })
      .from(transferLines)
      .innerJoin(batches, eq(batches.id, transferLines.fromBatchId))
      .where(
        inArray(
          transferLines.transferId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(transferLines.lineNo));
    const storeIds = rows.flatMap((r) => [r.fromStoreId, r.toStoreId]);
    const [arts, storeRows, names] = await Promise.all([
      this.source.articles(
        db,
        lines.map((x) => x.l),
      ),
      Promise.all([...new Set(storeIds)].map((id) => this.stores.find(db, id))),
      this.source.members(
        db,
        rows.flatMap((r) => [r.dispatchedBy, r.receivedBy]),
      ),
    ]);
    const store = (id: string) => {
      const s = storeRows.find((x) => x?.id === id);
      return { id, name: s?.name ?? '', branchId: s?.branchId ?? '' };
    };
    const who = (id: string | null) => (id ? { id, name: names.get(id) ?? '' } : null);
    return rows.map((r) => {
      const mine = lines.filter((x) => x.l.transferId === r.id);
      return {
        id: r.id,
        number: r.number,
        fromStore: store(r.fromStoreId),
        toStore: store(r.toStoreId),
        note: r.note,
        status: r.status,
        lines: mine.map(({ l, batchNo, expiryDate }) => ({
          id: l.id,
          lineNo: l.lineNo,
          ...arts.of(l),
          batchNo,
          expiryDate,
          quantity: l.quantity,
          receivedQuantity: l.receivedQuantity,
          discrepancyQuantity: l.discrepancyQuantity,
          discrepancyReason: l.discrepancyReason,
        })),
        valueMinor: mine.reduce((s, x) => s + x.l.quantity * x.rate, 0),
        dispatchedAt: r.dispatchedAt.toISOString(),
        dispatchedBy: who(r.dispatchedBy),
        receivedAt: iso(r.receivedAt),
        receivedBy: who(r.receivedBy),
        version: r.version,
      };
    });
  }

  async get(db: Db, id: string): Promise<Transfer> {
    return (await this.describe(db, [await this.load(db, id)]))[0]!;
  }

  async list(
    db: Db,
    q: { storeId: string; direction: 'in' | 'out' | 'both'; status?: 'in_transit' | 'received' },
  ): Promise<{ data: Transfer[] }> {
    await this.stores.load(db, q.storeId, 'stock:view');
    const rows = await db
      .select()
      .from(transfers)
      .where(
        and(
          q.direction === 'in'
            ? eq(transfers.toStoreId, q.storeId)
            : q.direction === 'out'
              ? eq(transfers.fromStoreId, q.storeId)
              : or(eq(transfers.toStoreId, q.storeId), eq(transfers.fromStoreId, q.storeId)),
          q.status ? eq(transfers.status, q.status) : undefined,
        ),
      )
      .orderBy(desc(transfers.dispatchedAt))
      .limit(500);
    return { data: await this.describe(db, rows) };
  }

  /** Dispatches stock to another store: out of the sending store now, in transit until received. */
  async dispatch(db: Db, tenantId: string, input: TransferInput): Promise<Transfer> {
    const from = await this.stores.load(db, input.fromStoreId, 'stock:transfer', true);
    const to: StoreRow | null = await this.stores.find(db, input.toStoreId);
    if (!to?.isActive)
      throw Errors.validation([
        { field: 'toStoreId', code: 'not_found', message: 'Choose an active store.' },
      ]);
    const arts = await this.source.articles(db, input.lines);
    const day = await this.stock.day(db, tenantId, from.branchId);
    const taken = new Map<string, number>();
    const plan: { line: TransferInput['lines'][number]; allocations: Allocation[] }[] = [];
    for (const [i, l] of input.lines.entries()) {
      const f = (k: string) => `lines.${i}.${k}`;
      if (!(l.medicineId ? arts.medicines.get(l.medicineId) : arts.items.get(l.itemId!)))
        throw Errors.validation([
          { field: f(l.medicineId ? 'medicineId' : 'itemId'), code: 'not_found', message: 'Not found.' },
        ]);
      if (l.batchId) {
        const b = (await this.stock.lock(db, [l.batchId])).get(l.batchId);
        if (
          !b ||
          b.storeId !== from.id ||
          (b.medicineId ?? undefined) !== l.medicineId ||
          (b.itemId ?? undefined) !== l.itemId
        )
          throw Errors.validation([
            {
              field: f('batchId'),
              code: 'not_found',
              message: 'No such batch of this article in the store.',
            },
          ]);
        const free = b.quantity - (taken.get(b.id) ?? 0);
        if (b.blocked || this.stock.expired(b, day) || free < l.quantity)
          throw Errors.validation([
            {
              field: f('batchId'),
              code: 'not_usable',
              message: `Batch ${b.batchNo} cannot supply ${l.quantity} units (expired, blocked or short).`,
            },
          ]);
        taken.set(b.id, (taken.get(b.id) ?? 0) + l.quantity);
        plan.push({ line: l, allocations: [{ batch: b, quantity: l.quantity }] });
      } else {
        const got = await this.stock.allocate(db, from.id, l, l.quantity, day, taken);
        if (!Array.isArray(got))
          throw Errors.validation([
            {
              field: f('quantity'),
              code: 'insufficient_stock',
              message: `The store has ${got.available} usable units of ${arts.name(l)}.`,
            },
          ]);
        plan.push({ line: l, allocations: got });
      }
    }
    const locked = await this.stock.lock(
      db,
      plan.flatMap((p) => p.allocations.map((a) => a.batch.id)),
    );
    const { number } = await this.numbers.issue(db, tenantId, 'stock_transfer', from.branchId);
    const actor = actorId()!;
    const [row] = await db
      .insert(transfers)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: from.hospitalId,
        branchId: from.branchId,
        fromStoreId: from.id,
        toStoreId: to.id,
        note: input.note ?? null,
        dispatchedBy: actor,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    const flat = plan.flatMap((p) => p.allocations);
    await db.insert(transferLines).values(
      flat.map((a, i) => ({
        id: newId(),
        tenantId,
        transferId: row!.id,
        lineNo: i + 1,
        medicineId: a.batch.medicineId,
        itemId: a.batch.itemId,
        fromBatchId: a.batch.id,
        quantity: a.quantity,
      })),
    );
    await this.stock.post(
      db,
      tenantId,
      from.id,
      flat.map((a) => ({
        batch: locked.get(a.batch.id)!,
        kind: 'transfer_out' as const,
        quantity: -a.quantity,
        refType: 'stock_transfer' as const,
        refId: row!.id,
        refNumber: number,
      })),
    );
    await this.audit.record(db, {
      tenantId,
      action: 'stock_transfer.dispatched',
      resourceType: 'stock_transfer',
      resourceId: row!.id,
      branchId: from.branchId,
      changes: { number, fromStoreId: from.id, toStoreId: to.id, lines: flat.length },
    });
    return this.get(db, row!.id);
  }

  /** Receives a transfer in full: every line with what arrived and, when short, a reason (ST-02). */
  async receive(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: ReceiveTransferInput,
  ): Promise<Transfer> {
    const row = await this.load(db, id, true);
    const to = await this.stores.load(db, row.toStoreId, 'stock:transfer', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'in_transit') throw Errors.invalidTransition('This transfer has been received.');
    const lines = await db.select().from(transferLines).where(eq(transferLines.transferId, id)).for('update');
    const given = new Map(input.lines.map((l) => [l.lineId, l]));
    if (
      given.size !== input.lines.length ||
      lines.some((l) => !given.has(l.id)) ||
      given.size !== lines.length
    )
      throw Errors.validation([
        { field: 'lines', code: 'incomplete', message: 'Enter what arrived on every line of the transfer.' },
      ]);
    const sources = await this.stock.lock(
      db,
      lines.map((l) => l.fromBatchId),
    );
    const postings: { batch: BatchRow; quantity: number }[] = [];
    for (const [i, l] of lines.entries()) {
      const g = given.get(l.id)!;
      const short = l.quantity - g.receivedQuantity;
      if (short < 0)
        throw Errors.validation([
          {
            field: `lines.${i}.receivedQuantity`,
            code: 'over_sent',
            message: `Only ${l.quantity} units were sent on line ${l.lineNo}.`,
          },
        ]);
      if (short > 0 && !g.discrepancyReason)
        throw Errors.validation([
          {
            field: `lines.${i}.discrepancyReason`,
            code: 'required',
            message: `Line ${l.lineNo} is ${short} units short: give the reason.`,
          },
        ]);
      let toBatchId: string | null = null;
      if (g.receivedQuantity > 0) {
        const target = await this.batchFor(db, tenantId, to.id, sources.get(l.fromBatchId)!, i);
        postings.push({ batch: target, quantity: g.receivedQuantity });
        toBatchId = target.id;
      }
      await db
        .update(transferLines)
        .set({
          toBatchId,
          receivedQuantity: g.receivedQuantity,
          discrepancyQuantity: short,
          discrepancyReason: short > 0 ? g.discrepancyReason! : null,
        })
        .where(eq(transferLines.id, l.id));
    }
    const locked = await this.stock.lock(
      db,
      postings.map((p) => p.batch.id),
    );
    await this.stock.post(
      db,
      tenantId,
      to.id,
      postings.map((p) => ({
        batch: locked.get(p.batch.id)!,
        kind: 'transfer_in' as const,
        quantity: p.quantity,
        refType: 'stock_transfer' as const,
        refId: id,
        refNumber: row.number,
      })),
    );
    const [after] = await db
      .update(transfers)
      .set({
        status: 'received',
        receivedAt: new Date(),
        receivedBy: actorId(),
        version: row.version + 1,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(transfers.id, id), eq(transfers.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    const shortLines = input.lines.filter((l) => {
      const sent = lines.find((x) => x.id === l.lineId)!.quantity;
      return l.receivedQuantity < sent;
    });
    await this.audit.record(db, {
      tenantId,
      action: 'stock_transfer.received',
      resourceType: 'stock_transfer',
      resourceId: id,
      branchId: to.branchId,
      changes: {
        number: row.number,
        discrepancies: shortLines.map((l) => ({ lineId: l.lineId, reason: l.discrepancyReason })),
      },
    });
    return this.get(db, id);
  }

  /** The receiving store's batch with the same identity and prices as the one sent, created if missing. */
  private async batchFor(
    db: Db,
    tenantId: string,
    storeId: string,
    sent: BatchRow,
    i: number,
  ): Promise<BatchRow> {
    const [found] = await db
      .select()
      .from(batches)
      .where(
        and(
          eq(batches.storeId, storeId),
          this.stock.articleIs(sent),
          sql`upper(${batches.batchNo}) = upper(${sent.batchNo})`,
        ),
      );
    if (found) {
      if (
        found.expiryDate !== sent.expiryDate ||
        found.mrpMinor !== sent.mrpMinor ||
        found.taxRateBp !== sent.taxRateBp
      )
        throw Errors.conflict(
          `Line ${i + 1}: batch ${found.batchNo} is in the receiving store with a different expiry, MRP or tax. Adjust it there first.`,
        );
      return found;
    }
    const [row] = await db
      .insert(batches)
      .values({
        id: newId(),
        tenantId,
        storeId,
        medicineId: sent.medicineId,
        itemId: sent.itemId,
        batchNo: sent.batchNo,
        expiryDate: sent.expiryDate,
        mrpMinor: sent.mrpMinor,
        purchaseRateMinor: sent.purchaseRateMinor,
        taxRateBp: sent.taxRateBp,
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    return row!;
  }
}
