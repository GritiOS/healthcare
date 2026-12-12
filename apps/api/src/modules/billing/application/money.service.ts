import { Injectable } from '@nestjs/common';
import type { Deposit, PayRefundInput, ReceiveDepositInput, Refund } from '@hms/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { billBalances } from '../domain/rules';
import { bills, DepositRow, deposits, RefundRow, refunds } from '../infrastructure/schema';
import { BillingSource } from './billing-source';
import { BillsService } from './bills.service';
import { actorId, CashDay, iso } from './cash-day';
import { ChargesService } from './charges.service';

const rupees = (minor: number) => (minor / 100).toFixed(2);

/** Patient deposits (advances, R13-6) and refunds (R13-4, BL-04). */
@Injectable()
export class MoneyService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly entitlements: EntitlementService,
    private readonly bills: BillsService,
    private readonly charges: ChargesService,
    private readonly numbers: DocumentNumberService,
    private readonly source: BillingSource,
    private readonly cashDay: CashDay,
  ) {}

  // ------------------------------------------------------------------------------------------------ deposits
  async describeDeposits(db: Db, rows: DepositRow[]): Promise<Deposit[]> {
    if (!rows.length) return [];
    const [names, patients] = await Promise.all([
      this.source.members(
        db,
        rows.map((r) => r.receivedBy),
      ),
      Promise.all(
        [...new Set(rows.flatMap((r) => (r.patientId ? [r.patientId] : [])))].map(
          async (id) => [id, await this.source.patient(db, id)] as const,
        ),
      ),
    ]);
    const pmap = new Map(patients);
    return rows.map((r) => ({
      id: r.id,
      receiptNumber: r.receiptNumber,
      hospitalId: r.hospitalId,
      branchId: r.branchId,
      patient: {
        id: r.patientId,
        name: pmap.get(r.patientId)?.name ?? '',
        uhid: pmap.get(r.patientId)?.uhid ?? '',
      },
      amountMinor: r.amountMinor,
      appliedMinor: r.appliedMinor,
      refundedMinor: r.refundedMinor,
      balanceMinor: r.status === 'received' ? r.amountMinor - r.appliedMinor - r.refundedMinor : 0,
      mode: r.mode,
      reference: r.reference,
      note: r.note,
      receivedAt: r.receivedAt.toISOString(),
      receivedBy: r.receivedBy ? { id: r.receivedBy, name: names.get(r.receivedBy) ?? '' } : null,
      status: r.status,
      voidReason: r.voidReason,
      voidedAt: iso(r.voidedAt),
      version: r.version,
    }));
  }

  private async loadDeposit(db: Db, id: string, permission: string, lock = false): Promise<DepositRow> {
    const q = db.select().from(deposits).where(eq(deposits.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Deposit');
    await this.charges.assertBranch(db, row.branchId, permission);
    return row;
  }

  async getDeposit(db: Db, id: string): Promise<Deposit> {
    return (await this.describeDeposits(db, [await this.loadDeposit(db, id, 'bill:view')]))[0]!;
  }

  async receiveDeposit(db: Db, tenantId: string, input: ReceiveDepositInput): Promise<Deposit> {
    await this.charges.assertBranch(db, input.branchId, 'deposit:receive');
    await this.entitlements.assertFeature(db, tenantId, 'billing.advanced');
    await this.cashDay.assertOpenNow(db, tenantId, input.branchId);
    const patient = await this.source.patient(db, input.patientId);
    if (!patient)
      throw Errors.validation([{ field: 'patientId', code: 'not_found', message: 'Patient not found.' }]);
    const hospital = await db.execute<{ hospital_id: string }>(
      sql`SELECT hospital_id FROM app.branches WHERE id = ${input.branchId}`,
    );
    const { number } = await this.numbers.issue(db, tenantId, 'deposit', input.branchId);
    const actor = actorId();
    const [row] = await db
      .insert(deposits)
      .values({
        id: newId(),
        tenantId,
        receiptNumber: number,
        hospitalId: hospital.rows[0]!.hospital_id,
        branchId: input.branchId,
        patientId: input.patientId,
        amountMinor: input.amountMinor,
        mode: input.mode,
        reference: input.reference ?? null,
        note: input.note ?? null,
        receivedBy: actor,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'deposit.received',
      resourceType: 'deposit',
      resourceId: row!.id,
      branchId: input.branchId,
      changes: {
        receipt: number,
        patientId: input.patientId,
        amountMinor: input.amountMinor,
        mode: input.mode,
      },
    });
    return (await this.describeDeposits(db, [row!]))[0]!;
  }

  /** A patient's deposits at branches the user may see, with the unused balance. */
  async forPatient(db: Db, patientId: string) {
    const rows = await db
      .select()
      .from(deposits)
      .where(eq(deposits.patientId, patientId))
      .orderBy(desc(deposits.receivedAt))
      .limit(500);
    const visible: DepositRow[] = [];
    const seen = new Map<string, boolean>();
    for (const r of rows) {
      if (!seen.has(r.branchId)) {
        const chain = await this.access.chain(db, 'branch', r.branchId);
        seen.set(r.branchId, !!chain && this.access.covers('bill:view', chain));
      }
      if (seen.get(r.branchId)) visible.push(r);
    }
    const data = await this.describeDeposits(db, visible);
    return { balanceMinor: data.reduce((s, d) => s + d.balanceMinor, 0), data };
  }

  /** Voids a wrongly entered deposit the same day, if nothing of it was used (BL-01, BL-06). */
  async voidDeposit(db: Db, tenantId: string, id: string, reason: string): Promise<Deposit> {
    const row = await this.loadDeposit(db, id, 'deposit:receive', true);
    if (row.status !== 'received') throw Errors.invalidTransition('This deposit is already void.');
    if (row.appliedMinor > 0 || row.refundedMinor > 0)
      throw Errors.invalidTransition('Part of this deposit was used or refunded; it cannot be voided.');
    await this.cashDay.assertVoidable(db, tenantId, row.branchId, row.receivedBy, row.receivedAt, 'Deposits');
    const now = new Date();
    const [after] = await db
      .update(deposits)
      .set({
        status: 'voided',
        voidReason: reason,
        voidedAt: now,
        voidedBy: actorId(),
        version: sql`${deposits.version} + 1`,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(and(eq(deposits.id, id), eq(deposits.status, 'received')))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'deposit.voided',
      resourceType: 'deposit',
      resourceId: id,
      branchId: row.branchId,
      reason,
      changes: { receipt: row.receiptNumber, amountMinor: row.amountMinor },
    });
    return (await this.describeDeposits(db, [after]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ refunds
  async describeRefunds(db: Db, rows: RefundRow[]): Promise<Refund[]> {
    if (!rows.length) return [];
    const billIds = [...new Set(rows.flatMap((r) => (r.billId ? [r.billId] : [])))];
    const depIds = [...new Set(rows.flatMap((r) => (r.depositId ? [r.depositId] : [])))];
    const [billRows, depRows, names] = await Promise.all([
      billIds.length ? db.select().from(bills).where(inArray(bills.id, billIds)) : [],
      depIds.length ? db.select().from(deposits).where(inArray(deposits.id, depIds)) : [],
      this.source.members(
        db,
        rows.map((r) => r.paidBy),
      ),
    ]);
    const patients = new Map(
      await Promise.all(
        [...new Set(rows.flatMap((r) => (r.patientId ? [r.patientId] : [])))].map(
          async (id) => [id, await this.source.patient(db, id)] as const,
        ),
      ),
    );
    return rows.map((r) => {
      const b = billRows.find((x) => x.id === r.billId);
      const d = depRows.find((x) => x.id === r.depositId);
      const p = r.patientId ? patients.get(r.patientId) : null;
      return {
        id: r.id,
        number: r.number,
        branchId: r.branchId,
        patient: r.patientId ? { id: r.patientId, name: p?.name ?? '', uhid: p?.uhid ?? '' } : null,
        customerName: r.patientId ? null : (b?.patientName ?? null),
        bill: b ? { id: b.id, number: b.number } : null,
        deposit: d ? { id: d.id, receiptNumber: d.receiptNumber } : null,
        amountMinor: r.amountMinor,
        mode: r.mode,
        reference: r.reference,
        reason: r.reason,
        paidAt: r.paidAt.toISOString(),
        paidBy: r.paidBy ? { id: r.paidBy, name: names.get(r.paidBy) ?? '' } : null,
        status: r.status,
        voidReason: r.voidReason,
        voidedAt: iso(r.voidedAt),
      };
    });
  }

  async getRefund(db: Db, id: string): Promise<Refund> {
    const [row] = await db.select().from(refunds).where(eq(refunds.id, id));
    if (!row) throw Errors.notFound('Refund');
    await this.charges.assertBranch(db, row.branchId, 'bill:view');
    return (await this.describeRefunds(db, [row]))[0]!;
  }

  private async insertRefund(
    db: Db,
    tenantId: string,
    base: {
      hospitalId: string;
      branchId: string;
      patientId: string | null;
      billId: string | null;
      depositId: string | null;
    },
    input: PayRefundInput,
  ): Promise<RefundRow> {
    const { number } = await this.numbers.issue(db, tenantId, 'refund', base.branchId);
    const actor = actorId();
    const [row] = await db
      .insert(refunds)
      .values({
        id: newId(),
        tenantId,
        number,
        ...base,
        amountMinor: input.amountMinor,
        mode: input.mode,
        reference: input.reference ?? null,
        reason: input.reason,
        paidBy: actor,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    return row!;
  }

  /** Pays back money kept beyond what is owed after credit notes (R13-3, R13-4, BL-04). */
  async refundBill(db: Db, tenantId: string, billId: string, input: PayRefundInput): Promise<Refund> {
    const bill = await this.bills.load(db, billId, 'refund:pay', true);
    await this.cashDay.assertOpenNow(db, tenantId, bill.branchId);
    const due = bill.status === 'cancelled' ? 0 : billBalances(bill).refundDue;
    if (due <= 0) throw Errors.invalidTransition('No refund is due on this bill. Issue a credit note first.');
    if (input.amountMinor > due)
      throw Errors.validation([
        { field: 'amountMinor', code: 'over_due', message: `The refund due is ${rupees(due)}.` },
      ]);
    const row = await this.insertRefund(
      db,
      tenantId,
      {
        hospitalId: bill.hospitalId,
        branchId: bill.branchId,
        patientId: bill.patientId,
        billId,
        depositId: null,
      },
      input,
    );
    await this.bills.saveMoney(db, bill, { refundedMinor: bill.refundedMinor + input.amountMinor });
    await this.audit.record(db, {
      tenantId,
      action: 'refund.paid',
      resourceType: 'refund',
      resourceId: row.id,
      branchId: bill.branchId,
      reason: input.reason,
      changes: { number: row.number, bill: bill.number, amountMinor: input.amountMinor, mode: input.mode },
    });
    return (await this.describeRefunds(db, [row]))[0]!;
  }

  /** Pays back the unused balance of a deposit (R13-6). */
  async refundDeposit(db: Db, tenantId: string, depositId: string, input: PayRefundInput): Promise<Refund> {
    const dep = await this.loadDeposit(db, depositId, 'refund:pay', true);
    if (dep.status !== 'received') throw Errors.invalidTransition('This deposit is void.');
    await this.cashDay.assertOpenNow(db, tenantId, dep.branchId);
    const left = dep.amountMinor - dep.appliedMinor - dep.refundedMinor;
    if (input.amountMinor > left)
      throw Errors.validation([
        { field: 'amountMinor', code: 'over_deposit', message: `The deposit has ${rupees(left)} left.` },
      ]);
    const row = await this.insertRefund(
      db,
      tenantId,
      {
        hospitalId: dep.hospitalId,
        branchId: dep.branchId,
        patientId: dep.patientId,
        billId: null,
        depositId,
      },
      input,
    );
    await db
      .update(deposits)
      .set({
        refundedMinor: dep.refundedMinor + input.amountMinor,
        version: sql`${deposits.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(deposits.id, depositId));
    await this.audit.record(db, {
      tenantId,
      action: 'refund.paid',
      resourceType: 'refund',
      resourceId: row.id,
      branchId: dep.branchId,
      reason: input.reason,
      changes: {
        number: row.number,
        deposit: dep.receiptNumber,
        amountMinor: input.amountMinor,
        mode: input.mode,
      },
    });
    return (await this.describeRefunds(db, [row]))[0]!;
  }

  /** Voids a wrongly entered refund the same day, unless its cashier closed the day (R13-4, BL-06). */
  async voidRefund(db: Db, tenantId: string, id: string, reason: string): Promise<Refund> {
    const [r] = await db.select().from(refunds).where(eq(refunds.id, id)).for('update');
    if (!r) throw Errors.notFound('Refund');
    await this.charges.assertBranch(db, r.branchId, 'refund:pay');
    if (r.status !== 'paid') throw Errors.invalidTransition('This refund is already void.');
    await this.cashDay.assertVoidable(db, tenantId, r.branchId, r.paidBy, r.paidAt, 'Refunds');
    const now = new Date();
    const [after] = await db
      .update(refunds)
      .set({
        status: 'voided',
        voidReason: reason,
        voidedAt: now,
        voidedBy: actorId(),
        version: sql`${refunds.version} + 1`,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(and(eq(refunds.id, id), eq(refunds.status, 'paid')))
      .returning();
    if (!after) throw Errors.versionMismatch();
    if (r.billId) {
      const bill = await this.bills.load(db, r.billId, 'refund:pay', true);
      await this.bills.saveMoney(db, bill, { refundedMinor: bill.refundedMinor - r.amountMinor });
    } else if (r.depositId) {
      await db
        .update(deposits)
        .set({
          refundedMinor: sql`${deposits.refundedMinor} - ${r.amountMinor}`,
          version: sql`${deposits.version} + 1`,
          updatedAt: now,
          updatedBy: actorId(),
        })
        .where(eq(deposits.id, r.depositId));
    }
    await this.audit.record(db, {
      tenantId,
      action: 'refund.voided',
      resourceType: 'refund',
      resourceId: id,
      branchId: r.branchId,
      reason,
      changes: { number: r.number, amountMinor: r.amountMinor },
    });
    return (await this.describeRefunds(db, [after]))[0]!;
  }
}
