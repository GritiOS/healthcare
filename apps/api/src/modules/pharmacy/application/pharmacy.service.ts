import { Injectable } from '@nestjs/common';
import type { Bill, CreditNote, DispenseView, PharmacyReturnInput, PharmacySaleInput } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { RequestContextStore } from '../../../platform/context';
import { BillsService, CreditNotesService, type PharmacyBillLine } from '../../billing';
import {
  type Allocation,
  InventorySource,
  prescribedUnits,
  StockService,
  StoresService,
} from '../../inventory';
import { PharmacySource, PrescriptionInfo } from './pharmacy-source';

const QUEUE_DAYS = 7;
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
type FieldError = { field: string; code: string; message: string };

/** Dispensing, counter sales and customer returns (R13-23 to R13-26, PH-01 to PH-03). */
@Injectable()
export class PharmacyService {
  constructor(
    private readonly audit: AuditService,
    private readonly bills: BillsService,
    private readonly creditNotes: CreditNotesService,
    private readonly inventory: InventorySource,
    private readonly source: PharmacySource,
    private readonly stock: StockService,
    private readonly stores: StoresService,
  ) {}

  /** Net units dispensed per prescription item, across all versions of each prescription. */
  private async dispensedBy(db: Db, list: PrescriptionInfo[]) {
    const { lines, bills } = await this.bills.dispensed(
      db,
      list.flatMap((p) => p.versionIds),
    );
    const byDoc = new Map<string, Map<number, number>>();
    for (const p of list) {
      const m = new Map<number, number>();
      for (const l of lines)
        if (p.versionIds.includes(l.prescriptionId) && l.prescriptionItem !== null)
          m.set(l.prescriptionItem, (m.get(l.prescriptionItem) ?? 0) + l.units);
      byDoc.set(p.documentId, m);
    }
    return { byDoc, lines, bills };
  }

  /** An item is done when its prescribed units are dispensed, or anything is when no number was prescribed. */
  private done(item: { quantity?: string }, units: number): boolean {
    const want = prescribedUnits(item.quantity);
    return want === null ? units > 0 : units >= want;
  }

  /** Signed prescriptions of the branch from the last days with something left to dispense (R13-23). */
  async queue(db: Db, q: { branchId: string }) {
    await this.stores.assertBranch(db, q.branchId, 'pharmacy:dispense');
    const since = new Date(Date.now() - QUEUE_DAYS * 86_400_000);
    const list = (await this.source.signedSince(db, q.branchId, since)).filter((p) => p.items.length > 0);
    const { byDoc } = await this.dispensedBy(db, list);
    const data = list
      .map((p) => {
        const got = byDoc.get(p.documentId)!;
        const pending = p.items.filter((it, i) => !this.done(it, got.get(i) ?? 0)).length;
        return {
          prescriptionId: p.id,
          signedAt: p.signedAt.toISOString(),
          patient: p.patient,
          encounter: p.encounter,
          doctor: p.doctor ? { id: p.doctor.id, name: p.doctor.name } : null,
          items: p.items.length,
          pending,
          status: (got.size && [...got.values()].some((u) => u > 0) ? 'partly_dispensed' : 'new') as
            'new' | 'partly_dispensed',
        };
      })
      .filter((x) => x.pending > 0);
    return { data };
  }

  private async prescriptionFor(db: Db, id: string, branchId: string): Promise<PrescriptionInfo> {
    const p = await this.source.prescription(db, id);
    if (!p || p.branchId !== branchId) throw Errors.notFound('Prescription');
    return p;
  }

  /** A prescription with what is dispensed and what the store can fill (R13-23). */
  async view(db: Db, tenantId: string, id: string, storeId: string): Promise<DispenseView> {
    const store = await this.stores.load(db, storeId, 'pharmacy:dispense');
    const p = await this.prescriptionFor(db, id, store.branchId);
    const { byDoc, bills } = await this.dispensedBy(db, [p]);
    const got = byDoc.get(p.documentId)!;
    const day = await this.stock.day(db, tenantId, store.branchId);
    const avail = await this.stock.available(
      db,
      store.id,
      p.items.flatMap((it) => (it.medicineId ? [it.medicineId] : [])),
      day,
    );
    return {
      prescriptionId: p.id,
      signedAt: p.signedAt.toISOString(),
      patient: p.patient,
      encounter: p.encounter,
      doctor: p.doctor,
      closed: p.closed ? { reason: p.closed.reason, at: p.closed.at.toISOString() } : null,
      lines: p.items.map((it, i) => ({
        item: i,
        medicineId: it.medicineId ?? null,
        text: [it.brandName ? `${it.brandName} (${it.genericName})` : it.genericName, it.strength, it.form]
          .filter(Boolean)
          .join(' · '),
        dose: it.dose ?? null,
        frequency: it.frequency ?? null,
        duration: !it.duration
          ? null
          : it.duration === 'continue'
            ? 'Continue'
            : `${it.duration.value} ${it.duration.unit}`,
        prescribedQuantity: it.quantity ?? null,
        prescribedUnits: prescribedUnits(it.quantity),
        dispensedUnits: got.get(i) ?? 0,
        available: it.medicineId ? (avail.get(it.medicineId) ?? 0) : 0,
      })),
      bills,
    };
  }

  /** Takes a prescription off the queue with the rest not dispensed, with a reason (R13-23). */
  async close(db: Db, tenantId: string, id: string, reason: string, branchId?: string) {
    const p = await this.source.prescription(db, id);
    if (!p) throw Errors.notFound('Prescription');
    await this.stores.assertBranch(db, branchId ?? p.branchId, 'pharmacy:dispense');
    if (p.closed) throw Errors.invalidTransition('This prescription is already closed at the pharmacy.');
    await db.execute(sql`INSERT INTO app.prescription_closures (id, tenant_id, prescription_id, reason, closed_by)
                         VALUES (${newId()}, ${tenantId}, ${p.id}, ${reason}, ${actorId()})`);
    await this.audit.record(db, {
      tenantId,
      action: 'prescription.pharmacy_closed',
      resourceType: 'clinical_document',
      resourceId: p.id,
      branchId: p.branchId,
      reason,
      changes: { encounter: p.encounter.number },
    });
    return { prescriptionId: p.id, closed: true };
  }

  /**
   * A pharmacy sale (R13-23, R13-24): against a prescription, for a registered patient or for a walk-in customer.
   * Checks the medicine rules (PH-01 to PH-03), takes batches first-expiry-first-out, issues the pharmacy bill and
   * posts the sale movements.
   */
  async sell(db: Db, tenantId: string, input: PharmacySaleInput): Promise<Bill> {
    const store = await this.stores.load(db, input.storeId, 'pharmacy:dispense', true);
    let rx: PrescriptionInfo | null = null;
    let patientId = input.patientId ?? null;
    if (input.prescriptionId) {
      rx = await this.prescriptionFor(db, input.prescriptionId, store.branchId);
      if (rx.closed) throw Errors.invalidTransition('This prescription is closed at the pharmacy.');
      if (input.customer)
        throw Errors.validation([
          { field: 'customer', code: 'prescription', message: 'A prescription sale is for its patient.' },
        ]);
      if (patientId && patientId !== rx.patient.id)
        throw Errors.validation([
          { field: 'patientId', code: 'mismatch', message: 'The prescription is for another patient.' },
        ]);
      patientId = rx.patient.id;
    } else if (patientId) {
      const p = await this.source.patient(db, patientId);
      if (!p) throw Errors.notFound('Patient');
      if (p.status === 'merged')
        throw Errors.validation([
          { field: 'patientId', code: 'merged', message: 'This record was merged. Choose the kept patient.' },
        ]);
    }
    const meds = await this.inventory.medicines(
      db,
      input.lines.map((l) => l.medicineId),
    );
    const got = rx ? ((await this.dispensedBy(db, [rx])).byDoc.get(rx.documentId) ?? new Map()) : new Map();
    const asked = new Map<number, number>();
    const errors: FieldError[] = [];
    input.lines.forEach((l, i) => {
      const f = (k: string) => `lines.${i}.${k}`;
      const m = meds.get(l.medicineId);
      if (!m || !m.isActive) {
        errors.push({ field: f('medicineId'), code: 'not_found', message: 'Choose an active medicine.' });
        return;
      }
      if (m.schedule === 'X' || m.schedule === 'narcotic')
        errors.push({
          field: f('medicineId'),
          code: 'controlled',
          message: `${m.name} is a Schedule X or narcotic medicine and cannot be sold here.`,
        });
      if ((m.schedule === 'H' || m.schedule === 'H1') && !rx && !input.prescriber)
        errors.push({
          field: 'prescriber',
          code: 'prescription_required',
          message: `${m.name} is a Schedule ${m.schedule} medicine: choose the prescription or enter the prescriber.`,
        });
      if (l.prescriptionItem !== undefined) {
        const item = rx?.items[l.prescriptionItem];
        if (!rx || !item) {
          errors.push({
            field: f('prescriptionItem'),
            code: 'not_found',
            message: 'No such prescription line.',
          });
          return;
        }
        if (item.medicineId && item.medicineId !== l.medicineId && !l.substituteReason)
          errors.push({
            field: f('substituteReason'),
            code: 'substitute',
            message: 'Give the reason for the substitute.',
          });
        const want = prescribedUnits(item.quantity);
        const total = (got.get(l.prescriptionItem) ?? 0) + (asked.get(l.prescriptionItem) ?? 0) + l.quantity;
        asked.set(l.prescriptionItem, (asked.get(l.prescriptionItem) ?? 0) + l.quantity);
        if (want !== null && total > want && !l.excessReason)
          errors.push({
            field: f('excessReason'),
            code: 'excess',
            message: `${want} units were prescribed. Give the reason for dispensing more.`,
          });
      }
    });
    if (errors.length) throw Errors.validation(errors);
    const day = await this.stock.day(db, tenantId, store.branchId);
    const taken = new Map<string, number>();
    const allocations: { i: number; list: Allocation[] }[] = [];
    for (const [i, l] of input.lines.entries()) {
      const a = await this.stock.allocate(db, store.id, l.medicineId, l.quantity, day, taken);
      if ('available' in a)
        errors.push({
          field: `lines.${i}.quantity`,
          code: 'stock',
          message: a.available
            ? `Only ${a.available} units can be sold from this store (unexpired, not blocked).`
            : 'None in stock that can be sold (unexpired, not blocked).',
        });
      else allocations.push({ i, list: a });
    }
    if (errors.length) throw Errors.validation(errors);
    const lines: PharmacyBillLine[] = allocations.flatMap(({ i, list }) => {
      const l = input.lines[i]!;
      const m = meds.get(l.medicineId)!;
      return list.map((a) => ({
        medicineId: l.medicineId,
        batchId: a.batch.id,
        schedule: m.schedule as PharmacyBillLine['schedule'],
        description: [m.name, m.strength].filter(Boolean).join(' '),
        sacHsn: m.sacHsn,
        quantity: a.quantity,
        mrpMinor: a.batch.mrpMinor,
        taxRateBp: a.batch.taxRateBp,
        prescriptionItem: l.prescriptionItem ?? null,
        substituteReason: l.prescriptionItem !== undefined ? (l.substituteReason ?? null) : null,
        excessReason: l.prescriptionItem !== undefined ? (l.excessReason ?? null) : null,
      }));
    });
    const bill = await this.bills.issuePharmacy(db, tenantId, {
      hospitalId: store.hospitalId,
      branchId: store.branchId,
      storeId: store.id,
      prescriptionId: rx?.id ?? null,
      patientId,
      encounterId: rx?.encounter.id ?? null,
      customer: patientId ? null : { name: input.customer!.name, phone: input.customer!.phone ?? null },
      prescriber: input.prescriber ?? null,
      lines,
      ...(input.discount ? { discount: input.discount } : {}),
    });
    const locked = await this.stock.lock(
      db,
      lines.map((l) => l.batchId),
    );
    await this.stock.post(
      db,
      tenantId,
      store.id,
      bill.lines.map((l) => ({
        batch: locked.get(l.batch!.id)!,
        kind: 'sale' as const,
        quantity: -l.quantity,
        refType: 'bill' as const,
        refId: bill.id,
        refNumber: bill.number,
      })),
    );
    return bill;
  }

  async sales(db: Db, tenantId: string, q: { storeId: string; date?: string }) {
    const store = await this.stores.load(db, q.storeId, 'pharmacy:dispense');
    return this.bills.listForStore(db, tenantId, {
      storeId: store.id,
      branchId: store.branchId,
      ...(q.date ? { date: q.date } : {}),
    });
  }

  /**
   * A customer return within `pharmacy.returnDays` (R13-26): a credit note with quantities; units go back to
   * their batch, or are written off when damaged.
   */
  async returnSale(
    db: Db,
    tenantId: string,
    billId: string,
    input: PharmacyReturnInput,
  ): Promise<CreditNote> {
    const bill = await this.bills.get(db, billId);
    if (bill.kind !== 'pharmacy' || !bill.storeId) throw Errors.notFound('Pharmacy bill');
    const store = await this.stores.load(db, bill.storeId, 'pharmacy:dispense');
    const days = await this.inventory.setting<number>(db, tenantId, 'pharmacy.returnDays', store.branchId);
    const tz = await this.inventory.timeZone(db, tenantId, store.branchId);
    const r = await db.execute<{ age: number }>(
      sql`SELECT ((now() AT TIME ZONE ${tz})::date - (${bill.issuedAt}::timestamptz AT TIME ZONE ${tz})::date) AS age`,
    );
    if (Number(r.rows[0]!.age) > days)
      throw Errors.invalidTransition(`Returns are accepted within ${days} days of the sale.`);
    const { note, lines } = await this.creditNotes.issueReturn(db, tenantId, billId, input);
    const locked = await this.stock.lock(
      db,
      lines.map((l) => l.batchId),
    );
    await this.stock.post(
      db,
      tenantId,
      store.id,
      lines.flatMap((l) => {
        const back = {
          batch: locked.get(l.batchId)!,
          kind: 'sale_return' as const,
          quantity: l.quantity,
          refType: 'credit_note' as const,
          refId: note.id,
          refNumber: note.number,
        };
        return l.damaged ? [back, { ...back, kind: 'write_off' as const, quantity: -l.quantity }] : [back];
      }),
    );
    return note;
  }
}
