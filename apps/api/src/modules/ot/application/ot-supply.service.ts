import { Injectable } from '@nestjs/common';
import type { IssueOtSupplyInput, OtSupply, ReturnOtSupplyInput } from '@hms/contracts';
import { asc, eq } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { ChargesService } from '../../billing';
import { Allocation, InventorySource, StockService, StoresService } from '../../inventory';
import { otSupplyLines, otSupplyReturns, otSupplies, SurgeryRow } from '../infrastructure/schema';
import { actorId } from './ot-source';
import { itemName, OtSupplyView } from './ot-supply-view';
import { SurgeriesService } from './surgeries.service';

/** States in which consumables are issued to a surgery (booked, running or done). */
const ISSUABLE = ['scheduled', 'in_progress', 'completed'];

/**
 * Consumables and implants for a surgery (R15-25): issued from a store of the branch, first-expiry-first-out or a
 * chosen batch, each line charged to the visit at MRP with the tax included; implants carry their serial number.
 * Unused units go back while the charge is unbilled (as ward supply, R14-22).
 */
@Injectable()
export class OtSupplyService {
  constructor(
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly charges: ChargesService,
    private readonly stock: StockService,
    private readonly stores: StoresService,
    private readonly inventory: InventorySource,
    private readonly surgeries: SurgeriesService,
    private readonly view: OtSupplyView,
  ) {}

  private ctx(s: SurgeryRow) {
    return {
      encounterId: s.encounterId,
      hospitalId: s.hospitalId,
      branchId: s.branchId,
      patientId: s.patientId,
    };
  }

  private description(item: string, batchNo: string, serial: string | null) {
    return `${item} – batch ${batchNo}${serial ? ` – serial ${serial}` : ''}`.slice(0, 200);
  }

  async list(db: Db, surgeryId: string) {
    await this.surgeries.load(db, surgeryId, 'ot:view');
    return { data: await this.view.forSurgery(db, surgeryId) };
  }

  async issue(db: Db, tenantId: string, surgeryId: string, input: IssueOtSupplyInput): Promise<OtSupply> {
    const s = await this.surgeries.load(db, surgeryId, 'ot_supply:issue', true);
    if (!ISSUABLE.includes(s.status))
      throw Errors.invalidTransition('Consumables are issued to a booked, running or completed surgery.');
    const store = await this.stores.load(db, input.storeId, 'ot_supply:issue', true);
    if (store.branchId !== s.branchId)
      throw Errors.validation([
        {
          field: 'storeId',
          code: 'branch',
          message: 'Choose a store of the branch where the surgery is done.',
        },
      ]);
    const items = await this.inventory.medicines(
      db,
      input.lines.map((l) => l.medicineId),
    );
    const day = await this.stock.day(db, tenantId, store.branchId);
    const errors: { field: string; code: string; message: string }[] = [];
    const taken = new Map<string, number>();
    const chosen = await this.stock.lock(
      db,
      input.lines.flatMap((l) => (l.batchId ? [l.batchId] : [])),
    );
    const allocations: { line: IssueOtSupplyInput['lines'][number]; list: Allocation[] }[] = [];
    for (const [i, l] of input.lines.entries()) {
      if (!items.get(l.medicineId)?.isActive) {
        errors.push({
          field: `lines.${i}.medicineId`,
          code: 'inactive',
          message: 'Item not found or inactive.',
        });
        continue;
      }
      if (l.batchId) {
        const b = chosen.get(l.batchId);
        const free = b ? b.quantity - (taken.get(b.id) ?? 0) : 0;
        if (!b || b.storeId !== store.id || b.medicineId !== l.medicineId)
          errors.push({
            field: `lines.${i}.batchId`,
            code: 'not_found',
            message: 'Batch not found for this item in this store.',
          });
        else if (!this.stock.sellable(b, day))
          errors.push({
            field: `lines.${i}.batchId`,
            code: 'unusable',
            message: 'This batch is expired, blocked or empty.',
          });
        else if (free < l.quantity)
          errors.push({
            field: `lines.${i}.quantity`,
            code: 'stock',
            message: `Only ${free} units of batch ${b.batchNo} can be issued.`,
          });
        else {
          taken.set(b.id, (taken.get(b.id) ?? 0) + l.quantity);
          allocations.push({ line: l, list: [{ batch: b, quantity: l.quantity }] });
        }
        continue;
      }
      const got = await this.stock.allocate(db, store.id, l.medicineId, l.quantity, day, taken);
      if ('available' in got)
        errors.push({
          field: `lines.${i}.quantity`,
          code: 'stock',
          message: got.available
            ? `Only ${got.available} units can be issued from this store (unexpired, not blocked).`
            : 'None in stock that can be issued (unexpired, not blocked).',
        });
      else allocations.push({ line: l, list: got });
    }
    if (errors.length) throw Errors.validation(errors);
    const { number } = await this.numbers.issue(db, tenantId, 'ot_supply', s.branchId);
    const [supply] = await db
      .insert(otSupplies)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: s.hospitalId,
        branchId: s.branchId,
        storeId: store.id,
        surgeryId: s.id,
        encounterId: s.encounterId,
        patientId: s.patientId,
        issuedBy: actorId()!,
      })
      .returning();
    let lineNo = 0;
    const postings: { batchId: string; quantity: number }[] = [];
    for (const al of allocations) {
      const m = items.get(al.line.medicineId)!;
      const serial = al.line.isImplant ? (al.line.serialNumber ?? null) : null;
      for (const x of al.list) {
        lineNo += 1;
        const charge = await this.charges.postMedicine(db, tenantId, this.ctx(s), {
          medicineId: al.line.medicineId,
          description: this.description(itemName(m), x.batch.batchNo, serial),
          quantity: x.quantity,
          mrpMinor: x.batch.mrpMinor,
          taxRateBp: x.batch.taxRateBp,
          sacHsn: m.sacHsn,
        });
        await db.insert(otSupplyLines).values({
          id: newId(),
          tenantId,
          supplyId: supply!.id,
          lineNo,
          medicineId: al.line.medicineId,
          batchId: x.batch.id,
          quantity: x.quantity,
          mrpMinor: x.batch.mrpMinor,
          taxRateBp: x.batch.taxRateBp,
          isImplant: al.line.isImplant,
          serialNumber: serial,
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
        kind: 'ot_issue' as const,
        quantity: -p.quantity,
        refType: 'ot_supply' as const,
        refId: supply!.id,
        refNumber: number,
      })),
    );
    await this.audit.record(db, {
      tenantId,
      action: 'ot_supply.issued',
      resourceType: 'ot_supply',
      resourceId: supply!.id,
      branchId: s.branchId,
      changes: {
        number,
        surgery: s.number,
        lines: lineNo,
        implants: input.lines.filter((l) => l.isImplant).map((l) => l.serialNumber),
      },
    });
    return (await this.view.describe(db, [supply!]))[0]!;
  }

  async returnLine(db: Db, tenantId: string, lineId: string, input: ReturnOtSupplyInput): Promise<OtSupply> {
    const [line] = await db.select().from(otSupplyLines).where(eq(otSupplyLines.id, lineId));
    if (!line) throw Errors.notFound('Supply line');
    const [supply] = await db.select().from(otSupplies).where(eq(otSupplies.id, line.supplyId));
    // The surgery lock serialises returns of the same line.
    const s = await this.surgeries.load(db, supply!.surgeryId, 'ot_supply:issue', true);
    const returns = await db
      .select()
      .from(otSupplyReturns)
      .where(eq(otSupplyReturns.supplyLineId, line.id))
      .orderBy(asc(otSupplyReturns.returnedAt), asc(otSupplyReturns.id));
    const kept = line.quantity - returns.reduce((n, r) => n + r.quantity, 0);
    if (input.quantity > kept)
      throw Errors.validation([
        { field: 'quantity', code: 'too_many', message: `Only ${kept} units of this line can be returned.` },
      ]);
    const current = OtSupplyView.currentCharge(line, returns);
    const reason = `OT return: ${input.reason}`.slice(0, 500);
    if (current && !(await this.charges.cancelSystem(db, tenantId, current, reason)))
      throw Errors.invalidTransition('This item is on a bill. It can no longer be returned to the store.');
    const left = kept - input.quantity;
    const [b] = (await this.stock.lock(db, [line.batchId])).values();
    let replacement: string | null = null;
    if (left > 0) {
      const m = (await this.inventory.medicines(db, [line.medicineId])).get(line.medicineId);
      const charge = await this.charges.postMedicine(db, tenantId, this.ctx(s), {
        medicineId: line.medicineId,
        description: this.description(itemName(m), b?.batchNo ?? '', line.serialNumber),
        quantity: left,
        mrpMinor: line.mrpMinor,
        taxRateBp: line.taxRateBp,
        sacHsn: m?.sacHsn ?? null,
      });
      replacement = charge.id;
    }
    const [ret] = await db
      .insert(otSupplyReturns)
      .values({
        id: newId(),
        tenantId,
        surgeryId: s.id,
        supplyLineId: line.id,
        quantity: input.quantity,
        reason: input.reason,
        chargeId: replacement,
        returnedBy: actorId()!,
      })
      .returning();
    await this.stock.post(db, tenantId, supply!.storeId, [
      {
        batch: b!,
        kind: 'ot_return',
        quantity: input.quantity,
        refType: 'ot_return',
        refId: ret!.id,
        refNumber: supply!.number,
      },
    ]);
    await this.audit.record(db, {
      tenantId,
      action: 'ot_supply.returned',
      resourceType: 'ot_supply',
      resourceId: supply!.id,
      branchId: s.branchId,
      reason: input.reason,
      changes: { number: supply!.number, line: line.lineNo, quantity: input.quantity },
    });
    return (await this.view.describe(db, [supply!]))[0]!;
  }
}
