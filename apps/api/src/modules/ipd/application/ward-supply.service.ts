import { Injectable } from '@nestjs/common';
import type { IssueWardSupplyInput, ReturnWardSupplyInput, WardSupply } from '@hms/contracts';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { ChargesService } from '../../billing';
import { Allocation, InventorySource, StockService, StoresService } from '../../inventory';
import {
  AdmissionRow,
  admissions,
  beds,
  medicationOrders,
  wardSupplies,
  WardSupplyLineRow,
  wardSupplyLines,
  WardSupplyReturnRow,
  wardSupplyReturns,
  wards,
} from '../infrastructure/schema';
import { AdmissionAccess, OPEN_STATUSES } from './admission-access';
import { actorId, IpdSource } from './ipd-source';
import { MedicationService } from './medication.service';

/**
 * Ward medication supply (R14-22): the pharmacy issues medicines against inpatient orders, first-expiry-first-out,
 * each line charged to the admission at MRP with the tax included. Unused units are returned while the charge is
 * unbilled: the charge is replaced by one for the units kept. Clearance *pharmacy* (R14-25).
 */
@Injectable()
export class WardSupplyService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly admissionAccess: AdmissionAccess,
    private readonly charges: ChargesService,
    private readonly stock: StockService,
    private readonly stores: StoresService,
    private readonly inventory: InventorySource,
    private readonly medication: MedicationService,
    private readonly source: IpdSource,
  ) {}

  /** The line's charge now: the latest return's replacement, or the line's own (null once all returned). */
  private static currentCharge(line: WardSupplyLineRow, returns: WardSupplyReturnRow[]): string | null {
    const mine = returns.filter((r) => r.supplyLineId === line.id);
    return mine.length ? mine[mine.length - 1]!.chargeId : line.chargeId;
  }

  async describe(db: Db, rows: (typeof wardSupplies.$inferSelect)[]): Promise<WardSupply[]> {
    if (!rows.length) return [];
    const lines = await db
      .select()
      .from(wardSupplyLines)
      .where(
        inArray(
          wardSupplyLines.supplyId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(wardSupplyLines.lineNo));
    const returns = lines.length
      ? await db
          .select()
          .from(wardSupplyReturns)
          .where(
            inArray(
              wardSupplyReturns.supplyLineId,
              lines.map((l) => l.id),
            ),
          )
          .orderBy(asc(wardSupplyReturns.returnedAt), asc(wardSupplyReturns.id))
      : [];
    const chargeIds = lines
      .map((l) => WardSupplyService.currentCharge(l, returns))
      .filter((x): x is string => !!x);
    const [meds, names, storeNames, states, batches] = await Promise.all([
      this.inventory.medicines(
        db,
        lines.map((l) => l.medicineId),
      ),
      this.source.members(db, [...rows.map((r) => r.issuedBy), ...returns.map((r) => r.returnedBy)]),
      this.stores.names(
        db,
        rows.map((r) => r.storeId),
      ),
      this.charges.states(db, chargeIds),
      this.batchInfo(
        db,
        lines.map((l) => l.batchId),
      ),
    ]);
    return rows.map((s) => ({
      id: s.id,
      number: s.number,
      admissionId: s.admissionId,
      store: { id: s.storeId, name: storeNames.get(s.storeId) ?? '' },
      issuedAt: s.issuedAt.toISOString(),
      issuedBy: { id: s.issuedBy, name: names.get(s.issuedBy) ?? '' },
      lines: lines
        .filter((l) => l.supplyId === s.id)
        .map((l) => {
          const mine = returns.filter((r) => r.supplyLineId === l.id);
          const charge = WardSupplyService.currentCharge(l, returns);
          const m = meds.get(l.medicineId);
          const b = batches.get(l.batchId);
          return {
            id: l.id,
            lineNo: l.lineNo,
            orderId: l.orderId,
            medicine: { id: l.medicineId, name: m ? [m.name, m.strength].filter(Boolean).join(' ') : '' },
            batch: { id: l.batchId, batchNumber: b?.batchNo ?? '', expiryDate: b?.expiryDate ?? '' },
            quantity: l.quantity,
            returnedQuantity: mine.reduce((n, r) => n + r.quantity, 0),
            mrpMinor: l.mrpMinor,
            taxRateBp: l.taxRateBp,
            chargeId: charge,
            chargeStatus: charge
              ? ((states.get(charge)?.status as 'unbilled' | 'billed' | 'cancelled') ?? null)
              : null,
            returns: mine.map((r) => ({
              id: r.id,
              quantity: r.quantity,
              reason: r.reason,
              returnedAt: r.returnedAt.toISOString(),
              returnedBy: { id: r.returnedBy, name: names.get(r.returnedBy) ?? '' },
            })),
          };
        }),
    }));
  }

  private async batchInfo(db: Db, ids: string[]) {
    const list = [...new Set(ids)];
    if (!list.length) return new Map<string, { batchNo: string; expiryDate: string }>();
    const r = await db.execute<{ id: string; batch_no: string; expiry_date: string }>(
      sql`SELECT id, batch_no, expiry_date::text FROM app.stock_batches
           WHERE id = ANY(${`{${list.join(',')}}`}::uuid[])`,
    );
    return new Map(r.rows.map((b) => [b.id, { batchNo: b.batch_no, expiryDate: b.expiry_date }]));
  }

  async list(db: Db, admissionId: string) {
    await this.admissionAccess.load(db, admissionId, 'ipd:view');
    const rows = await db
      .select()
      .from(wardSupplies)
      .where(eq(wardSupplies.admissionId, admissionId))
      .orderBy(asc(wardSupplies.issuedAt));
    return { data: await this.describe(db, rows) };
  }

  /** The pharmacy's work list for a branch: active orders on open admissions that name a master medicine. */
  async queue(db: Db, branchId: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert('ward_supply:issue', chain, 'Branch');
    const open = await db
      .select()
      .from(admissions)
      .where(and(eq(admissions.branchId, branchId), inArray(admissions.status, [...OPEN_STATUSES])));
    if (!open.length) return { data: [] };
    const orders = (
      await this.medication.ordersOf(
        db,
        open.map((a) => a.id),
      )
    ).filter((o) => o.medicineId && MedicationService.status(o) === 'active');
    const [described, patients, bedRows] = await Promise.all([
      this.medication.describe(db, orders),
      this.source.patients(
        db,
        open.map((a) => a.patientId),
      ),
      db
        .select({ admissionId: beds.currentAdmissionId, code: beds.code, ward: wards.name })
        .from(beds)
        .innerJoin(wards, eq(wards.id, beds.wardId))
        .where(
          inArray(
            beds.currentAdmissionId,
            open.map((a) => a.id),
          ),
        ),
    ]);
    const byId = new Map(open.map((a) => [a.id, a]));
    const bedOf = new Map(bedRows.map((b) => [b.admissionId!, { code: b.code, ward: b.ward }]));
    return {
      data: described.map((o) => {
        const a = byId.get(o.admissionId)!;
        const p = patients.get(a.patientId);
        return {
          admission: {
            id: a.id,
            number: a.number,
            patient: { id: a.patientId, name: p?.name ?? '', uhid: p?.uhid ?? '' },
            bed: bedOf.get(a.id) ?? null,
          },
          order: o,
        };
      }),
    };
  }

  private ctx(a: AdmissionRow) {
    return {
      encounterId: a.encounterId,
      hospitalId: a.hospitalId,
      branchId: a.branchId,
      patientId: a.patientId,
    };
  }

  async issue(
    db: Db,
    tenantId: string,
    admissionId: string,
    input: IssueWardSupplyInput,
  ): Promise<WardSupply> {
    const a = await this.admissionAccess.open(db, admissionId, 'ward_supply:issue', true);
    const store = await this.stores.load(db, input.storeId, 'ward_supply:issue', true);
    if (store.branchId !== a.branchId)
      throw Errors.validation([
        {
          field: 'storeId',
          code: 'branch',
          message: 'Choose a store of the branch where the patient is admitted.',
        },
      ]);
    const orders = await db
      .select()
      .from(medicationOrders)
      .where(
        inArray(
          medicationOrders.id,
          input.lines.map((l) => l.orderId),
        ),
      );
    const byId = new Map(orders.map((o) => [o.id, o]));
    const errors: { field: string; code: string; message: string }[] = [];
    input.lines.forEach((l, i) => {
      const o = byId.get(l.orderId);
      if (!o || o.admissionId !== a.id)
        errors.push({
          field: `lines.${i}.orderId`,
          code: 'not_found',
          message: 'Order not found on this admission.',
        });
      else if (!o.medicineId)
        errors.push({
          field: `lines.${i}.orderId`,
          code: 'no_medicine',
          message: 'This order names a medicine outside the master and cannot be supplied from stock.',
        });
      else if (MedicationService.status(o) !== 'active')
        errors.push({
          field: `lines.${i}.orderId`,
          code: 'inactive',
          message: 'This order is no longer active.',
        });
    });
    if (errors.length) throw Errors.validation(errors);
    const meds = await this.inventory.medicines(
      db,
      orders.map((o) => o.medicineId),
    );
    const day = await this.stock.day(db, tenantId, store.branchId);
    const taken = new Map<string, number>();
    const allocations: { orderId: string; medicineId: string; list: Allocation[] }[] = [];
    for (const [i, l] of input.lines.entries()) {
      const o = byId.get(l.orderId)!;
      if (!meds.get(o.medicineId!)?.isActive) {
        errors.push({ field: `lines.${i}.orderId`, code: 'inactive', message: 'This medicine is inactive.' });
        continue;
      }
      const got = await this.stock.allocate(db, store.id, o.medicineId!, l.quantity, day, taken);
      if ('available' in got)
        errors.push({
          field: `lines.${i}.quantity`,
          code: 'stock',
          message: got.available
            ? `Only ${got.available} units can be issued from this store (unexpired, not blocked).`
            : 'None in stock that can be issued (unexpired, not blocked).',
        });
      else allocations.push({ orderId: o.id, medicineId: o.medicineId!, list: got });
    }
    if (errors.length) throw Errors.validation(errors);
    const { number } = await this.numbers.issue(db, tenantId, 'ward_supply', a.branchId);
    const [supply] = await db
      .insert(wardSupplies)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: a.hospitalId,
        branchId: a.branchId,
        storeId: store.id,
        admissionId: a.id,
        encounterId: a.encounterId,
        patientId: a.patientId,
        issuedBy: actorId()!,
      })
      .returning();
    let lineNo = 0;
    const postings = [];
    for (const al of allocations) {
      const m = meds.get(al.medicineId)!;
      for (const x of al.list) {
        lineNo += 1;
        const charge = await this.charges.postMedicine(db, tenantId, this.ctx(a), {
          medicineId: al.medicineId,
          description: `${[m.name, m.strength].filter(Boolean).join(' ')} – batch ${x.batch.batchNo}`.slice(
            0,
            200,
          ),
          quantity: x.quantity,
          mrpMinor: x.batch.mrpMinor,
          taxRateBp: x.batch.taxRateBp,
          sacHsn: m.sacHsn,
        });
        await db.insert(wardSupplyLines).values({
          id: newId(),
          tenantId,
          supplyId: supply!.id,
          lineNo,
          orderId: al.orderId,
          medicineId: al.medicineId,
          batchId: x.batch.id,
          quantity: x.quantity,
          mrpMinor: x.batch.mrpMinor,
          taxRateBp: x.batch.taxRateBp,
          chargeId: charge.id,
        });
        postings.push({ batchId: x.batch.id, quantity: x.quantity });
      }
    }
    const locked = await this.stock.lock(
      db,
      postings.map((p) => p.batchId),
    );
    await this.stock.post(
      db,
      tenantId,
      store.id,
      postings.map((p) => ({
        batch: locked.get(p.batchId)!,
        kind: 'ward_issue' as const,
        quantity: -p.quantity,
        refType: 'ward_supply' as const,
        refId: supply!.id,
        refNumber: number,
      })),
    );
    // A new issue needs a new reconciliation before discharge (R14-25).
    if (a.pharmacyClearedAt)
      await db
        .update(admissions)
        .set({
          pharmacyClearedAt: null,
          pharmacyClearedBy: null,
          version: a.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(admissions.id, a.id));
    await this.audit.record(db, {
      tenantId,
      action: 'ward_supply.issued',
      resourceType: 'ward_supply',
      resourceId: supply!.id,
      branchId: a.branchId,
      changes: { number, admission: a.number, lines: lineNo },
    });
    return (await this.describe(db, [supply!]))[0]!;
  }

  async returnLine(
    db: Db,
    tenantId: string,
    lineId: string,
    input: ReturnWardSupplyInput,
  ): Promise<WardSupply> {
    const [line] = await db.select().from(wardSupplyLines).where(eq(wardSupplyLines.id, lineId));
    if (!line) throw Errors.notFound('Supply line');
    const [supply] = await db.select().from(wardSupplies).where(eq(wardSupplies.id, line.supplyId));
    const a = await this.admissionAccess.open(db, supply!.admissionId, 'ward_supply:issue', true);
    // The admission lock serialises returns of the same line.
    const returns = await db
      .select()
      .from(wardSupplyReturns)
      .where(eq(wardSupplyReturns.supplyLineId, line.id))
      .orderBy(asc(wardSupplyReturns.returnedAt), asc(wardSupplyReturns.id));
    const kept = line.quantity - returns.reduce((n, r) => n + r.quantity, 0);
    if (input.quantity > kept)
      throw Errors.validation([
        { field: 'quantity', code: 'too_many', message: `Only ${kept} units of this line can be returned.` },
      ]);
    const current = WardSupplyService.currentCharge(line, returns);
    const reason = `Ward return: ${input.reason}`.slice(0, 500);
    if (current && !(await this.charges.cancelSystem(db, tenantId, current, reason)))
      throw Errors.invalidTransition(
        'This medicine is on a bill. It can no longer be returned to the store.',
      );
    const left = kept - input.quantity;
    let replacement: string | null = null;
    if (left > 0) {
      const m = (await this.inventory.medicines(db, [line.medicineId])).get(line.medicineId);
      const [b] = (await this.stock.lock(db, [line.batchId])).values();
      const charge = await this.charges.postMedicine(db, tenantId, this.ctx(a), {
        medicineId: line.medicineId,
        description: `${[m?.name, m?.strength].filter(Boolean).join(' ')} – batch ${b?.batchNo ?? ''}`.slice(
          0,
          200,
        ),
        quantity: left,
        mrpMinor: line.mrpMinor,
        taxRateBp: line.taxRateBp,
        sacHsn: m?.sacHsn ?? null,
      });
      replacement = charge.id;
    }
    const [ret] = await db
      .insert(wardSupplyReturns)
      .values({
        id: newId(),
        tenantId,
        admissionId: a.id,
        supplyLineId: line.id,
        quantity: input.quantity,
        reason: input.reason,
        chargeId: replacement,
        returnedBy: actorId()!,
      })
      .returning();
    const locked = await this.stock.lock(db, [line.batchId]);
    await this.stock.post(db, tenantId, supply!.storeId, [
      {
        batch: locked.get(line.batchId)!,
        kind: 'ward_return',
        quantity: input.quantity,
        refType: 'ward_return',
        refId: ret!.id,
        refNumber: supply!.number,
      },
    ]);
    await this.audit.record(db, {
      tenantId,
      action: 'ward_supply.returned',
      resourceType: 'ward_supply',
      resourceId: supply!.id,
      branchId: a.branchId,
      reason: input.reason,
      changes: { number: supply!.number, line: line.lineNo, quantity: input.quantity },
    });
    return (await this.describe(db, [supply!]))[0]!;
  }

  /** The pharmacist confirms that unused medicines are back (R14-25). */
  async clear(db: Db, tenantId: string, admissionId: string) {
    const a = await this.admissionAccess.open(db, admissionId, 'ward_supply:issue', true);
    if (a.pharmacyClearedAt) throw Errors.invalidTransition('Pharmacy clearance is already given.');
    const now = new Date();
    const [after] = await db
      .update(admissions)
      .set({ pharmacyClearedAt: now, pharmacyClearedBy: actorId(), version: a.version + 1, updatedAt: now })
      .where(and(eq(admissions.id, a.id), isNull(admissions.pharmacyClearedAt)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.admissionAccess.event(db, tenantId, after, 'pharmacy_cleared', {
      summary: 'Pharmacy clearance given',
    });
    return after;
  }

  /** Clearance *pharmacy*: nothing issued, or the pharmacist has reconciled since the last issue. */
  async clearance(db: Db, a: AdmissionRow): Promise<{ met: boolean; detail: string }> {
    const [any] = await db
      .select({ id: wardSupplies.id })
      .from(wardSupplies)
      .where(eq(wardSupplies.admissionId, a.id))
      .limit(1);
    if (!any) return { met: true, detail: 'No medicines supplied to the ward.' };
    return a.pharmacyClearedAt
      ? { met: true, detail: 'Pharmacy reconciled the ward medicines.' }
      : { met: false, detail: 'The pharmacy must take back unused medicines and give its clearance.' };
  }
}
