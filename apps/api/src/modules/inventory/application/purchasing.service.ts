import { Injectable } from '@nestjs/common';
import type {
  GoodsReceipt,
  GoodsReceiptInput,
  PurchaseOrder,
  PurchaseOrderInput,
  PurchaseReturn,
  PurchaseReturnInput,
  UpdatePurchaseOrderInput,
} from '@hms/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { taxOn } from '../domain/rules';
import {
  BatchRow,
  batches,
  goodsReceiptLines,
  GoodsReceiptRow,
  goodsReceipts,
  PoLine,
  purchaseOrders,
  PurchaseOrderRow,
  purchaseReturnLines,
  PurchaseReturnRow,
  purchaseReturns,
  vendors,
} from '../infrastructure/schema';
import { actorId, InventorySource, iso } from './inventory-source';
import { StockService } from './stock.service';
import { StoresService } from './stores.service';

const rupees = (minor: number) => (minor / 100).toFixed(2);
const poTotal = (lines: PoLine[]) =>
  lines.reduce((s, l) => s + l.rateMinor * l.quantity + taxOn(l.rateMinor * l.quantity, l.taxRateBp), 0);
const dateRange = (col: unknown, tz: string, from?: string, to?: string) =>
  sql`(${from ? sql`(${col} AT TIME ZONE ${tz})::date >= ${from}::date` : sql`true`}
       AND ${to ? sql`(${col} AT TIME ZONE ${tz})::date <= ${to}::date` : sql`true`})`;

/** Purchase orders, goods receipts and purchase returns (R13-21, ST-02). */
@Injectable()
export class PurchasingService {
  constructor(
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly source: InventorySource,
    private readonly stores: StoresService,
    private readonly stock: StockService,
  ) {}

  // ---------------------------------------------------------------------------------------------- purchase orders
  private async received(db: Db, poIds: string[]): Promise<Map<string, Map<number, number>>> {
    if (!poIds.length) return new Map();
    const rows = await db
      .select({
        po: goodsReceipts.purchaseOrderId,
        lineNo: goodsReceiptLines.poLineNo,
        q: sql<string>`sum(${goodsReceiptLines.quantity})`,
      })
      .from(goodsReceiptLines)
      .innerJoin(goodsReceipts, eq(goodsReceipts.id, goodsReceiptLines.goodsReceiptId))
      .where(inArray(goodsReceipts.purchaseOrderId, poIds))
      .groupBy(goodsReceipts.purchaseOrderId, goodsReceiptLines.poLineNo);
    const out = new Map<string, Map<number, number>>();
    for (const r of rows) {
      if (!r.po || r.lineNo === null) continue;
      if (!out.has(r.po)) out.set(r.po, new Map());
      out.get(r.po)!.set(r.lineNo, Number(r.q));
    }
    return out;
  }

  async describeOrders(db: Db, rows: PurchaseOrderRow[]): Promise<PurchaseOrder[]> {
    if (!rows.length) return [];
    const [arts, storeNames, vendorRows, names, got] = await Promise.all([
      this.source.articles(
        db,
        rows.flatMap((r) => r.lines),
      ),
      this.stores.names(
        db,
        rows.map((r) => r.storeId),
      ),
      db
        .select()
        .from(vendors)
        .where(inArray(vendors.id, [...new Set(rows.map((r) => r.vendorId))])),
      this.source.members(
        db,
        rows.flatMap((r) => [r.createdBy, r.approvedBy]),
      ),
      this.received(
        db,
        rows.map((r) => r.id),
      ),
    ]);
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      branchId: r.branchId,
      store: { id: r.storeId, name: storeNames.get(r.storeId) ?? '' },
      vendor: { id: r.vendorId, name: vendorRows.find((v) => v.id === r.vendorId)?.name ?? '' },
      status: r.status,
      expectedDate: r.expectedDate,
      note: r.note,
      lines: r.lines.map((l) => {
        return {
          lineNo: l.lineNo,
          ...arts.of(l),
          quantity: l.quantity,
          rateMinor: l.rateMinor,
          taxRateBp: l.taxRateBp,
          receivedQuantity: got.get(r.id)?.get(l.lineNo) ?? 0,
        };
      }),
      totalMinor: r.totalMinor,
      createdAt: r.createdAt.toISOString(),
      createdBy: r.createdBy ? { id: r.createdBy, name: names.get(r.createdBy) ?? '' } : null,
      submittedAt: iso(r.submittedAt),
      approvedAt: iso(r.approvedAt),
      approvedBy: r.approvedBy ? { id: r.approvedBy, name: names.get(r.approvedBy) ?? '' } : null,
      cancelReason: r.cancelReason,
      version: r.version,
    }));
  }

  private async checkLines(db: Db, lines: PurchaseOrderInput['lines']): Promise<PoLine[]> {
    const arts = await this.source.articles(db, lines);
    return lines.map((l, i) => {
      const active = l.medicineId
        ? arts.medicines.get(l.medicineId)?.isActive
        : arts.items.get(l.itemId!)?.isActive;
      if (!active)
        throw Errors.validation([
          {
            field: `lines.${i}.${l.medicineId ? 'medicineId' : 'itemId'}`,
            code: 'not_found',
            message: l.medicineId ? 'Choose an active medicine.' : 'Choose an active item.',
          },
        ]);
      return {
        lineNo: i + 1,
        ...(l.medicineId ? { medicineId: l.medicineId } : { itemId: l.itemId! }),
        quantity: l.quantity,
        rateMinor: l.rateMinor,
        taxRateBp: l.taxRateBp,
      };
    });
  }

  async loadOrder(db: Db, id: string, permission: string, lock = false): Promise<PurchaseOrderRow> {
    const q = db.select().from(purchaseOrders).where(eq(purchaseOrders.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Purchase order');
    await this.stores.load(db, row.storeId, permission);
    return row;
  }

  async getOrder(db: Db, id: string): Promise<PurchaseOrder> {
    return (await this.describeOrders(db, [await this.loadOrder(db, id, 'stock:view')]))[0]!;
  }

  async listOrders(db: Db, q: { storeId: string; status?: PurchaseOrderRow['status'] }) {
    await this.stores.load(db, q.storeId, 'stock:view');
    const rows = await db
      .select()
      .from(purchaseOrders)
      .where(
        and(
          eq(purchaseOrders.storeId, q.storeId),
          q.status ? eq(purchaseOrders.status, q.status) : undefined,
        ),
      )
      .orderBy(desc(purchaseOrders.createdAt))
      .limit(500);
    return { data: await this.describeOrders(db, rows) };
  }

  async createOrder(db: Db, tenantId: string, input: PurchaseOrderInput): Promise<PurchaseOrder> {
    const store = await this.stores.load(db, input.storeId, 'purchase:order', true);
    await this.stores.vendor(db, input.vendorId, true);
    const lines = await this.checkLines(db, input.lines);
    const { number } = await this.numbers.issue(db, tenantId, 'purchase_order', store.branchId);
    const actor = actorId();
    const [row] = await db
      .insert(purchaseOrders)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: store.hospitalId,
        branchId: store.branchId,
        storeId: store.id,
        vendorId: input.vendorId,
        lines,
        totalMinor: poTotal(lines),
        expectedDate: input.expectedDate ?? null,
        note: input.note ?? null,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'purchase_order.created',
      resourceType: 'purchase_order',
      resourceId: row!.id,
      branchId: store.branchId,
      changes: { number, vendorId: input.vendorId, lines: lines.length, totalMinor: row!.totalMinor },
    });
    return (await this.describeOrders(db, [row!]))[0]!;
  }

  async updateOrder(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdatePurchaseOrderInput,
  ): Promise<PurchaseOrder> {
    const row = await this.loadOrder(db, id, 'purchase:order', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'draft') throw Errors.invalidTransition('Only a draft purchase order can be changed.');
    await this.stores.vendor(db, input.vendorId, true);
    const lines = await this.checkLines(db, input.lines);
    return this.save(db, tenantId, row, 'purchase_order.updated', {
      vendorId: input.vendorId,
      lines,
      totalMinor: poTotal(lines),
      expectedDate: input.expectedDate ?? null,
      note: input.note ?? null,
    });
  }

  private async save(
    db: Db,
    tenantId: string,
    row: PurchaseOrderRow,
    action: string,
    patch: Partial<typeof purchaseOrders.$inferInsert>,
    reason?: string,
  ): Promise<PurchaseOrder> {
    const [after] = await db
      .update(purchaseOrders)
      .set({
        ...patch,
        version: sql`${purchaseOrders.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(purchaseOrders.id, row.id), eq(purchaseOrders.version, row.version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action,
      resourceType: 'purchase_order',
      resourceId: row.id,
      branchId: row.branchId,
      ...(reason ? { reason } : {}),
      changes: { number: row.number, from: row.status, to: after.status },
    });
    return (await this.describeOrders(db, [after]))[0]!;
  }

  async submitOrder(db: Db, tenantId: string, id: string, version: number): Promise<PurchaseOrder> {
    const row = await this.loadOrder(db, id, 'purchase:order', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'draft')
      throw Errors.invalidTransition('Only a draft purchase order can be submitted.');
    return this.save(db, tenantId, row, 'purchase_order.submitted', {
      status: 'submitted',
      submittedAt: new Date(),
      submittedBy: actorId(),
    });
  }

  /** Approval by a holder of `purchase:approve`; by the person who raised it only if allowed (R13-21). */
  async approveOrder(db: Db, tenantId: string, id: string, version: number): Promise<PurchaseOrder> {
    const row = await this.loadOrder(db, id, 'purchase:approve', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'submitted')
      throw Errors.invalidTransition('Only a submitted purchase order can be approved.');
    if (row.createdBy && row.createdBy === actorId()) {
      const self = await this.source.setting<boolean>(
        db,
        tenantId,
        'purchase.allowSelfApproval',
        row.branchId,
      );
      if (!self) throw Errors.invalidTransition('Another approver must approve a purchase order you raised.');
    }
    return this.save(db, tenantId, row, 'purchase_order.approved', {
      status: 'approved',
      approvedAt: new Date(),
      approvedBy: actorId(),
    });
  }

  async cancelOrder(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const row = await this.loadOrder(db, id, 'purchase:order', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (!['draft', 'submitted', 'approved'].includes(row.status))
      throw Errors.invalidTransition('Goods were received on this purchase order. Close it instead.');
    return this.save(
      db,
      tenantId,
      row,
      'purchase_order.cancelled',
      { status: 'cancelled', cancelReason: reason, cancelledAt: new Date(), cancelledBy: actorId() },
      reason,
    );
  }

  /** Closes a partly received order: the rest will not come. */
  async closeOrder(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const row = await this.loadOrder(db, id, 'purchase:order', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'partly_received')
      throw Errors.invalidTransition('Only a partly received purchase order can be closed.');
    return this.save(
      db,
      tenantId,
      row,
      'purchase_order.closed',
      { status: 'closed', closedAt: new Date(), closedBy: actorId() },
      reason,
    );
  }

  // ---------------------------------------------------------------------------------------------- goods receipts
  async describeReceipts(db: Db, rows: GoodsReceiptRow[]): Promise<GoodsReceipt[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const lines = await db
      .select({ l: goodsReceiptLines, batchNo: batches.batchNo, expiryDate: batches.expiryDate })
      .from(goodsReceiptLines)
      .innerJoin(batches, eq(batches.id, goodsReceiptLines.batchId))
      .where(inArray(goodsReceiptLines.goodsReceiptId, ids))
      .orderBy(asc(goodsReceiptLines.lineNo));
    const poIds = rows.flatMap((r) => (r.purchaseOrderId ? [r.purchaseOrderId] : []));
    const [arts, storeNames, vendorRows, names, pos] = await Promise.all([
      this.source.articles(
        db,
        lines.map((x) => x.l),
      ),
      this.stores.names(
        db,
        rows.map((r) => r.storeId),
      ),
      db
        .select()
        .from(vendors)
        .where(inArray(vendors.id, [...new Set(rows.map((r) => r.vendorId))])),
      this.source.members(
        db,
        rows.map((r) => r.receivedBy),
      ),
      poIds.length
        ? db
            .select({ id: purchaseOrders.id, number: purchaseOrders.number })
            .from(purchaseOrders)
            .where(inArray(purchaseOrders.id, poIds))
        : [],
    ]);
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      branchId: r.branchId,
      store: { id: r.storeId, name: storeNames.get(r.storeId) ?? '' },
      vendor: { id: r.vendorId, name: vendorRows.find((v) => v.id === r.vendorId)?.name ?? '' },
      purchaseOrder: r.purchaseOrderId
        ? { id: r.purchaseOrderId, number: pos.find((p) => p.id === r.purchaseOrderId)?.number ?? '' }
        : null,
      vendorInvoiceNo: r.vendorInvoiceNo,
      vendorInvoiceDate: r.vendorInvoiceDate,
      note: r.note,
      lines: lines
        .filter((x) => x.l.goodsReceiptId === r.id)
        .map(({ l, batchNo, expiryDate }) => {
          return {
            lineNo: l.lineNo,
            poLineNo: l.poLineNo,
            ...arts.of(l),
            batchId: l.batchId,
            batchNo,
            expiryDate,
            quantity: l.quantity,
            freeQuantity: l.freeQuantity,
            rateMinor: l.rateMinor,
            taxRateBp: l.taxRateBp,
            mrpMinor: l.mrpMinor,
            amountMinor: l.amountMinor,
            taxMinor: l.taxMinor,
          };
        }),
      subtotalMinor: r.subtotalMinor,
      taxMinor: r.taxMinor,
      totalMinor: r.totalMinor,
      receivedAt: r.receivedAt.toISOString(),
      receivedBy: r.receivedBy ? { id: r.receivedBy, name: names.get(r.receivedBy) ?? '' } : null,
    }));
  }

  async getReceipt(db: Db, id: string): Promise<GoodsReceipt> {
    const [row] = await db.select().from(goodsReceipts).where(eq(goodsReceipts.id, id));
    if (!row) throw Errors.notFound('Goods receipt');
    await this.stores.load(db, row.storeId, 'stock:view');
    return (await this.describeReceipts(db, [row]))[0]!;
  }

  async listReceipts(db: Db, tenantId: string, q: { storeId: string; from?: string; to?: string }) {
    const store = await this.stores.load(db, q.storeId, 'stock:view');
    const tz = await this.source.timeZone(db, tenantId, store.branchId);
    const rows = await db
      .select()
      .from(goodsReceipts)
      .where(and(eq(goodsReceipts.storeId, q.storeId), dateRange(goodsReceipts.receivedAt, tz, q.from, q.to)))
      .orderBy(desc(goodsReceipts.receivedAt))
      .limit(500);
    return { data: await this.describeReceipts(db, rows) };
  }

  /**
   * Posts a goods receipt (R13-21): against an approved purchase order or direct. Each line goes to the batch with
   * that number (identity, expiry, MRP and tax must match an existing batch) or a new one; quantity plus free
   * quantity enter stock. Final once posted (ST-02).
   */
  async receive(db: Db, tenantId: string, input: GoodsReceiptInput): Promise<GoodsReceipt> {
    const store = await this.stores.load(db, input.storeId, 'stock:receive', true);
    await this.stores.vendor(db, input.vendorId, true);
    const day = await this.stock.day(db, tenantId, store.branchId);
    let po: PurchaseOrderRow | null = null;
    let left = new Map<number, number>();
    if (input.purchaseOrderId) {
      po = await this.loadOrder(db, input.purchaseOrderId, 'stock:receive', true);
      if (po.storeId !== store.id || po.vendorId !== input.vendorId)
        throw Errors.validation([
          {
            field: 'purchaseOrderId',
            code: 'mismatch',
            message: 'The purchase order is for another store or vendor.',
          },
        ]);
      if (!['approved', 'partly_received'].includes(po.status))
        throw Errors.invalidTransition('Goods can be received only on an approved purchase order.');
      const got = (await this.received(db, [po.id])).get(po.id) ?? new Map<number, number>();
      left = new Map(po.lines.map((l) => [l.lineNo, l.quantity - (got.get(l.lineNo) ?? 0)]));
    }
    const arts = await this.source.articles(db, input.lines);
    input.lines.forEach((l, i) => {
      const f = (k: string) => `lines.${i}.${k}`;
      if (l.medicineId) {
        if (!arts.medicines.get(l.medicineId)?.isActive)
          throw Errors.validation([
            { field: f('medicineId'), code: 'not_found', message: 'Choose an active medicine.' },
          ]);
      } else {
        const item = arts.items.get(l.itemId!);
        if (!item?.isActive)
          throw Errors.validation([
            { field: f('itemId'), code: 'not_found', message: 'Choose an active item.' },
          ]);
        if (item.batchTracked && !l.batchNo)
          throw Errors.validation([
            {
              field: f('batchNo'),
              code: 'required',
              message: 'This item is batch-tracked: enter the batch.',
            },
          ]);
        if (!item.batchTracked && (l.batchNo || l.expiryDate))
          throw Errors.validation([
            {
              field: f('batchNo'),
              code: 'not_batch_tracked',
              message: 'This item is not batch-tracked: leave the batch and expiry empty.',
            },
          ]);
      }
      if (l.expiryDate && l.expiryDate <= day.today)
        throw Errors.validation([
          { field: f('expiryDate'), code: 'expired', message: 'This batch has expired.' },
        ]);
      if (po) {
        const pl = po.lines.find((x) => x.lineNo === l.poLineNo);
        if (
          !pl ||
          (pl.medicineId ?? null) !== (l.medicineId ?? null) ||
          (pl.itemId ?? null) !== (l.itemId ?? null)
        )
          throw Errors.validation([
            {
              field: f('poLineNo'),
              code: 'po_line',
              message: 'Match the line to a purchase order line of the same medicine or item.',
            },
          ]);
        const rest = left.get(pl.lineNo)!;
        if (l.quantity > rest)
          throw Errors.validation([
            {
              field: f('quantity'),
              code: 'over_order',
              message: `Only ${rest} units are still on order for this line.`,
            },
          ]);
        left.set(pl.lineNo, rest - l.quantity);
      } else if (l.poLineNo)
        throw Errors.validation([
          { field: f('poLineNo'), code: 'no_po', message: 'This receipt has no purchase order.' },
        ]);
    });
    const { number } = await this.numbers.issue(db, tenantId, 'goods_receipt', store.branchId);
    const actor = actorId();
    const priced = input.lines.map((l) => {
      const amount = l.rateMinor * l.quantity;
      return { l, amount, tax: taxOn(amount, l.taxRateBp) };
    });
    const subtotal = priced.reduce((s, p) => s + p.amount, 0);
    const tax = priced.reduce((s, p) => s + p.tax, 0);
    let grn: GoodsReceiptRow;
    try {
      [grn] = (await db
        .insert(goodsReceipts)
        .values({
          id: newId(),
          tenantId,
          number,
          hospitalId: store.hospitalId,
          branchId: store.branchId,
          storeId: store.id,
          vendorId: input.vendorId,
          purchaseOrderId: po?.id ?? null,
          vendorInvoiceNo: input.vendorInvoiceNo,
          vendorInvoiceDate: input.vendorInvoiceDate,
          subtotalMinor: subtotal,
          taxMinor: tax,
          totalMinor: subtotal + tax,
          note: input.note ?? null,
          receivedBy: actor,
        })
        .returning()) as [GoodsReceiptRow];
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('A goods receipt with this vendor invoice number is already posted.');
      throw e;
    }
    const batchRows: BatchRow[] = [];
    for (const [i, p] of priced.entries()) {
      // A general item that is not batch-tracked gets one batch per receipt line, numbered by the receipt.
      const batchNo = p.l.batchNo ?? `${number}/${i + 1}`;
      const b = await this.batchFor(db, tenantId, store.id, { ...p.l, batchNo }, i);
      batchRows.push(b);
    }
    const locked = await this.stock.lock(
      db,
      batchRows.map((b) => b.id),
    );
    await db.insert(goodsReceiptLines).values(
      priced.map((p, i) => ({
        id: newId(),
        tenantId,
        goodsReceiptId: grn.id,
        lineNo: i + 1,
        poLineNo: p.l.poLineNo ?? null,
        medicineId: p.l.medicineId ?? null,
        itemId: p.l.itemId ?? null,
        batchId: batchRows[i]!.id,
        quantity: p.l.quantity,
        freeQuantity: p.l.freeQuantity,
        rateMinor: p.l.rateMinor,
        taxRateBp: p.l.taxRateBp,
        mrpMinor: p.l.mrpMinor ?? 0,
        amountMinor: p.amount,
        taxMinor: p.tax,
      })),
    );
    await this.stock.post(
      db,
      tenantId,
      store.id,
      priced.map((p, i) => ({
        batch: locked.get(batchRows[i]!.id)!,
        kind: 'receipt' as const,
        quantity: p.l.quantity + p.l.freeQuantity,
        refType: 'goods_receipt' as const,
        refId: grn.id,
        refNumber: number,
      })),
    );
    if (po) {
      const done = [...left.values()].every((q) => q <= 0);
      await this.save(db, tenantId, po, 'purchase_order.received', {
        status: done ? 'closed' : 'partly_received',
        ...(done ? { closedAt: new Date(), closedBy: actor } : {}),
      });
    }
    await this.audit.record(db, {
      tenantId,
      action: 'goods_receipt.posted',
      resourceType: 'goods_receipt',
      resourceId: grn.id,
      branchId: store.branchId,
      changes: {
        number,
        vendorId: input.vendorId,
        purchaseOrder: po?.number ?? null,
        lines: priced.length,
        totalMinor: subtotal + tax,
      },
    });
    return (await this.describeReceipts(db, [grn]))[0]!;
  }

  /** The batch a receipt line goes to: an existing one with the same identity and prices, or a new one. */
  private async batchFor(
    db: Db,
    tenantId: string,
    storeId: string,
    l: GoodsReceiptInput['lines'][number] & { batchNo: string },
    i: number,
  ): Promise<BatchRow> {
    const [found] = await db
      .select()
      .from(batches)
      .where(
        and(
          eq(batches.storeId, storeId),
          this.stock.articleIs(l),
          sql`upper(${batches.batchNo}) = upper(${l.batchNo})`,
        ),
      );
    if (found) {
      if (
        found.expiryDate !== (l.expiryDate ?? null) ||
        found.mrpMinor !== (l.mrpMinor ?? 0) ||
        found.taxRateBp !== l.taxRateBp
      )
        throw Errors.validation([
          {
            field: `lines.${i}.batchNo`,
            code: 'batch_differs',
            message: l.medicineId
              ? `Batch ${found.batchNo} is in stock with expiry ${found.expiryDate}, MRP ₹${rupees(found.mrpMinor)} and tax ${found.taxRateBp / 100}%. Check the batch details.`
              : `Batch ${found.batchNo} is in stock with expiry ${found.expiryDate ?? 'none'} and tax ${found.taxRateBp / 100}%. Check the batch details.`,
          },
        ]);
      return found;
    }
    const [row] = await db
      .insert(batches)
      .values({
        id: newId(),
        tenantId,
        storeId,
        medicineId: l.medicineId ?? null,
        itemId: l.itemId ?? null,
        batchNo: l.batchNo,
        expiryDate: l.expiryDate ?? null,
        mrpMinor: l.mrpMinor ?? 0,
        purchaseRateMinor: l.rateMinor,
        taxRateBp: l.taxRateBp,
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    return row!;
  }

  // ---------------------------------------------------------------------------------------------- purchase returns
  async describeReturns(db: Db, rows: PurchaseReturnRow[]): Promise<PurchaseReturn[]> {
    if (!rows.length) return [];
    const lines = await db
      .select({ l: purchaseReturnLines, batchNo: batches.batchNo })
      .from(purchaseReturnLines)
      .innerJoin(batches, eq(batches.id, purchaseReturnLines.batchId))
      .where(
        inArray(
          purchaseReturnLines.purchaseReturnId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(purchaseReturnLines.lineNo));
    const grnIds = rows.flatMap((r) => (r.goodsReceiptId ? [r.goodsReceiptId] : []));
    const [arts, storeNames, vendorRows, names, grns] = await Promise.all([
      this.source.articles(
        db,
        lines.map((x) => x.l),
      ),
      this.stores.names(
        db,
        rows.map((r) => r.storeId),
      ),
      db
        .select()
        .from(vendors)
        .where(inArray(vendors.id, [...new Set(rows.map((r) => r.vendorId))])),
      this.source.members(
        db,
        rows.map((r) => r.returnedBy),
      ),
      grnIds.length
        ? db
            .select({ id: goodsReceipts.id, number: goodsReceipts.number })
            .from(goodsReceipts)
            .where(inArray(goodsReceipts.id, grnIds))
        : [],
    ]);
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      branchId: r.branchId,
      store: { id: r.storeId, name: storeNames.get(r.storeId) ?? '' },
      vendor: { id: r.vendorId, name: vendorRows.find((v) => v.id === r.vendorId)?.name ?? '' },
      goodsReceipt: r.goodsReceiptId
        ? { id: r.goodsReceiptId, number: grns.find((g) => g.id === r.goodsReceiptId)?.number ?? '' }
        : null,
      reason: r.reason,
      lines: lines
        .filter((x) => x.l.purchaseReturnId === r.id)
        .map(({ l, batchNo }) => {
          return {
            lineNo: l.lineNo,
            ...arts.of(l),
            batchId: l.batchId,
            batchNo,
            quantity: l.quantity,
            rateMinor: l.rateMinor,
            taxRateBp: l.taxRateBp,
            amountMinor: l.amountMinor,
            taxMinor: l.taxMinor,
          };
        }),
      subtotalMinor: r.subtotalMinor,
      taxMinor: r.taxMinor,
      totalMinor: r.totalMinor,
      returnedAt: r.returnedAt.toISOString(),
      returnedBy: r.returnedBy ? { id: r.returnedBy, name: names.get(r.returnedBy) ?? '' } : null,
    }));
  }

  async listReturns(db: Db, tenantId: string, q: { storeId: string; from?: string; to?: string }) {
    const store = await this.stores.load(db, q.storeId, 'stock:view');
    const tz = await this.source.timeZone(db, tenantId, store.branchId);
    const rows = await db
      .select()
      .from(purchaseReturns)
      .where(
        and(eq(purchaseReturns.storeId, q.storeId), dateRange(purchaseReturns.returnedAt, tz, q.from, q.to)),
      )
      .orderBy(desc(purchaseReturns.returnedAt))
      .limit(500);
    return { data: await this.describeReturns(db, rows) };
  }

  /** Stock out to the vendor at the batch's purchase rate, with a reason (R13-21). */
  async returnToVendor(db: Db, tenantId: string, input: PurchaseReturnInput): Promise<PurchaseReturn> {
    const store = await this.stores.load(db, input.storeId, 'stock:receive', true);
    await this.stores.vendor(db, input.vendorId);
    if (input.goodsReceiptId) {
      const [g] = await db.select().from(goodsReceipts).where(eq(goodsReceipts.id, input.goodsReceiptId));
      if (!g || g.storeId !== store.id || g.vendorId !== input.vendorId)
        throw Errors.validation([
          {
            field: 'goodsReceiptId',
            code: 'mismatch',
            message: 'The goods receipt is for another store or vendor.',
          },
        ]);
    }
    if (new Set(input.lines.map((l) => l.batchId)).size !== input.lines.length)
      throw Errors.validation([{ field: 'lines', code: 'duplicate', message: 'A batch is listed twice.' }]);
    const locked = await this.stock.lock(
      db,
      input.lines.map((l) => l.batchId),
    );
    const priced = input.lines.map((l, i) => {
      const b = locked.get(l.batchId);
      if (!b || b.storeId !== store.id)
        throw Errors.validation([
          { field: `lines.${i}.batchId`, code: 'not_found', message: 'No such batch in this store.' },
        ]);
      if (l.quantity > b.quantity)
        throw Errors.validation([
          {
            field: `lines.${i}.quantity`,
            code: 'over_stock',
            message: `Batch ${b.batchNo} has ${b.quantity} units.`,
          },
        ]);
      const amount = b.purchaseRateMinor * l.quantity;
      return { l, b, amount, tax: taxOn(amount, b.taxRateBp) };
    });
    const { number } = await this.numbers.issue(db, tenantId, 'purchase_return', store.branchId);
    const subtotal = priced.reduce((s, p) => s + p.amount, 0);
    const tax = priced.reduce((s, p) => s + p.tax, 0);
    const [row] = await db
      .insert(purchaseReturns)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: store.hospitalId,
        branchId: store.branchId,
        storeId: store.id,
        vendorId: input.vendorId,
        goodsReceiptId: input.goodsReceiptId ?? null,
        reason: input.reason,
        subtotalMinor: subtotal,
        taxMinor: tax,
        totalMinor: subtotal + tax,
        returnedBy: actorId(),
      })
      .returning();
    await db.insert(purchaseReturnLines).values(
      priced.map((p, i) => ({
        id: newId(),
        tenantId,
        purchaseReturnId: row!.id,
        lineNo: i + 1,
        batchId: p.b.id,
        medicineId: p.b.medicineId,
        itemId: p.b.itemId,
        quantity: p.l.quantity,
        rateMinor: p.b.purchaseRateMinor,
        taxRateBp: p.b.taxRateBp,
        amountMinor: p.amount,
        taxMinor: p.tax,
      })),
    );
    await this.stock.post(
      db,
      tenantId,
      store.id,
      priced.map((p) => ({
        batch: p.b,
        kind: 'purchase_return' as const,
        quantity: -p.l.quantity,
        refType: 'purchase_return' as const,
        refId: row!.id,
        refNumber: number,
      })),
    );
    await this.audit.record(db, {
      tenantId,
      action: 'purchase_return.posted',
      resourceType: 'purchase_return',
      resourceId: row!.id,
      branchId: store.branchId,
      reason: input.reason,
      changes: { number, vendorId: input.vendorId, lines: priced.length, totalMinor: subtotal + tax },
    });
    return (await this.describeReturns(db, [row!]))[0]!;
  }
}
