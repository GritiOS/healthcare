import { Injectable } from '@nestjs/common';
import type { OtSupply } from '@hms/contracts';
import { asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../../platform/database';
import { ChargesService } from '../../billing';
import { InventorySource, StoresService } from '../../inventory';
import {
  OtSupplyLineRow,
  otSupplyLines,
  OtSupplyReturnRow,
  otSupplyReturns,
  OtSupplyRow,
  otSupplies,
} from '../infrastructure/schema';
import { OtSource } from './ot-source';

export const itemName = (m: { name: string; strength?: string | null } | undefined) =>
  m ? [m.name, m.strength].filter(Boolean).join(' ') : '';

/** Reads OT consumable issues (no dependency on the surgery service, which shows them in its detail). */
@Injectable()
export class OtSupplyView {
  constructor(
    private readonly inventory: InventorySource,
    private readonly stores: StoresService,
    private readonly charges: ChargesService,
    private readonly source: OtSource,
  ) {}

  /** The line's charge now: the latest return's replacement, or the line's own (null once all returned). */
  static currentCharge(line: OtSupplyLineRow, returns: OtSupplyReturnRow[]): string | null {
    const mine = returns.filter((r) => r.supplyLineId === line.id);
    return mine.length ? mine[mine.length - 1]!.chargeId : line.chargeId;
  }

  async forSurgery(db: Db, surgeryId: string): Promise<OtSupply[]> {
    const rows = await db
      .select()
      .from(otSupplies)
      .where(eq(otSupplies.surgeryId, surgeryId))
      .orderBy(asc(otSupplies.issuedAt));
    return this.describe(db, rows);
  }

  async describe(db: Db, rows: OtSupplyRow[]): Promise<OtSupply[]> {
    if (!rows.length) return [];
    const lines = await db
      .select()
      .from(otSupplyLines)
      .where(
        inArray(
          otSupplyLines.supplyId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(otSupplyLines.lineNo));
    const returns = lines.length
      ? await db
          .select()
          .from(otSupplyReturns)
          .where(
            inArray(
              otSupplyReturns.supplyLineId,
              lines.map((l) => l.id),
            ),
          )
          .orderBy(asc(otSupplyReturns.returnedAt), asc(otSupplyReturns.id))
      : [];
    const chargeIds = lines
      .map((l) => OtSupplyView.currentCharge(l, returns))
      .filter((x): x is string => !!x);
    const [items, names, storeNames, states, batches] = await Promise.all([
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
      this.source.batches(
        db,
        lines.map((l) => l.batchId),
      ),
    ]);
    const name = (id: string) => names.get(id)?.name ?? '';
    return rows.map((s) => ({
      id: s.id,
      number: s.number,
      surgeryId: s.surgeryId,
      store: { id: s.storeId, name: storeNames.get(s.storeId) ?? '' },
      issuedAt: s.issuedAt.toISOString(),
      issuedBy: { id: s.issuedBy, name: name(s.issuedBy) },
      lines: lines
        .filter((l) => l.supplyId === s.id)
        .map((l) => {
          const mine = returns.filter((r) => r.supplyLineId === l.id);
          const charge = OtSupplyView.currentCharge(l, returns);
          const b = batches.get(l.batchId);
          return {
            id: l.id,
            lineNo: l.lineNo,
            item: { id: l.medicineId, name: itemName(items.get(l.medicineId)) },
            batch: { id: l.batchId, batchNumber: b?.batchNo ?? '', expiryDate: b?.expiryDate ?? '' },
            quantity: l.quantity,
            returnedQuantity: mine.reduce((n, r) => n + r.quantity, 0),
            mrpMinor: l.mrpMinor,
            taxRateBp: l.taxRateBp,
            isImplant: l.isImplant,
            serialNumber: l.serialNumber,
            chargeId: charge,
            chargeStatus: charge
              ? ((states.get(charge)?.status as 'unbilled' | 'billed' | 'cancelled') ?? null)
              : null,
            returns: mine.map((r) => ({
              id: r.id,
              quantity: r.quantity,
              reason: r.reason,
              returnedAt: r.returnedAt.toISOString(),
              returnedBy: { id: r.returnedBy, name: name(r.returnedBy) },
            })),
          };
        }),
    }));
  }
}
