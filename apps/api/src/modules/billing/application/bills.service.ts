import { Injectable } from '@nestjs/common';
import type {
  ApplyDepositInput,
  Bill,
  BillingStatus,
  CollectPaymentInput,
  IssueBillInput,
  VisitBilling,
} from '@hms/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { SettingsService } from '../../../platform/settings';
import {
  billBalances,
  billStatusFor,
  discountAmount,
  inclusiveSplit,
  lineTax,
  spreadDiscount,
  visitBillingStatus,
} from '../domain/rules';
import {
  BillRow,
  billLines,
  bills,
  charges,
  creditNoteLines,
  creditNotes,
  deposits,
  discountApprovals,
  PaymentRow,
  payments,
  refunds,
} from '../infrastructure/schema';
import { BillingSource } from './billing-source';
import { actorId, CashDay, iso } from './cash-day';
import { ChargeContext, ChargesService } from './charges.service';
import { RevenueShareService } from './revenue-share.service';

const rupees = (minor: number) => (minor / 100).toFixed(2);

/** Who a discount is checked for: a visit, a patient without a visit, or a walk-in customer. */
interface DiscountContext {
  branchId: string;
  patientId: string | null;
  encounterId: string | null;
}

/** One sold batch of a medicine, priced at its MRP per unit, tax included (R13-25). */
export interface PharmacyBillLine {
  medicineId: string;
  batchId: string;
  schedule: 'none' | 'G' | 'H' | 'H1';
  description: string;
  sacHsn: string | null;
  quantity: number;
  mrpMinor: number;
  taxRateBp: number;
  prescriptionItem: number | null;
  substituteReason: string | null;
  excessReason: string | null;
}

/** A pharmacy sale (R13-23, R13-24), checked and allocated to batches by the pharmacy module. */
export interface PharmacyBillInput {
  hospitalId: string;
  branchId: string;
  storeId: string;
  prescriptionId: string | null;
  patientId: string | null;
  encounterId: string | null;
  customer: { name: string; phone: string | null } | null;
  prescriber: { name: string; registrationNumber: string } | null;
  lines: PharmacyBillLine[];
  discount?: { kind: 'percent' | 'amount'; value: number; reason: string; approvalId?: string };
}

/** OPD bills, payments and receipts (ADJ-05, R9-6, R9-7, OP-08, OP-09) with discounts and payer share (R13-1, R13-7). */
@Injectable()
export class BillsService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly charges: ChargesService,
    private readonly numbers: DocumentNumberService,
    private readonly settings: SettingsService,
    private readonly entitlements: EntitlementService,
    private readonly source: BillingSource,
    private readonly cashDay: CashDay,
    private readonly shares: RevenueShareService,
  ) {}

  async load(db: Db, id: string, permission: string, lock = false): Promise<BillRow> {
    const q = db.select().from(bills).where(eq(bills.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Bill');
    await this.charges.assertBranch(db, row.branchId, permission);
    return row;
  }

  private async can(db: Db, branchId: string, permission: string): Promise<boolean> {
    const chain = await this.access.chain(db, 'branch', branchId);
    return !!chain && this.access.covers(permission, chain);
  }

  async describe(db: Db, rows: BillRow[]): Promise<Bill[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [lines, pays, numbers, notes, credited, refundRows] = await Promise.all([
      db.select().from(billLines).where(inArray(billLines.billId, ids)).orderBy(asc(billLines.lineNo)),
      db.select().from(payments).where(inArray(payments.billId, ids)).orderBy(asc(payments.receivedAt)),
      this.source.encounterRefs(
        db,
        rows.map((r) => r.encounterId),
      ),
      db
        .select()
        .from(creditNotes)
        .where(inArray(creditNotes.billId, ids))
        .orderBy(asc(creditNotes.issuedAt)),
      db
        .select({
          billLineId: creditNoteLines.billLineId,
          amount: sql<string>`sum(${creditNoteLines.amountMinor})`,
          tax: sql<string>`sum(${creditNoteLines.taxMinor})`,
          qty: sql<string>`coalesce(sum(${creditNoteLines.quantity}), 0)`,
        })
        .from(creditNoteLines)
        .innerJoin(creditNotes, eq(creditNotes.id, creditNoteLines.creditNoteId))
        .where(and(inArray(creditNotes.billId, ids), eq(creditNotes.status, 'issued')))
        .groupBy(creditNoteLines.billLineId),
      db.select().from(refunds).where(inArray(refunds.billId, ids)).orderBy(asc(refunds.paidAt)),
    ]);
    const creditedBy = new Map(
      credited.map((c) => [c.billLineId, { a: Number(c.amount), t: Number(c.tax), q: Number(c.qty) }]),
    );
    const batches = await this.source.batchRefs(
      db,
      lines.map((l) => l.batchId),
    );
    return rows.map((r) => {
      const bal = billBalances(r);
      const cancelled = r.status === 'cancelled';
      return {
        id: r.id,
        number: r.number,
        kind: r.kind,
        branchId: r.branchId,
        encounterId: r.encounterId,
        encounterNumber: r.encounterId ? (numbers.get(r.encounterId) ?? '') : null,
        patient: r.patientId ? { id: r.patientId, name: r.patientName, uhid: r.patientUhid ?? '' } : null,
        customer: r.patientId ? null : { name: r.patientName, phone: r.customerPhone },
        storeId: r.storeId,
        prescriptionId: r.prescriptionId,
        prescriber:
          r.prescriberName && r.prescriberRegNo
            ? { name: r.prescriberName, registrationNumber: r.prescriberRegNo }
            : null,
        issuer: r.issuer,
        lines: lines
          .filter((l) => l.billId === r.id)
          .map((l) => ({
            id: l.id,
            lineNo: l.lineNo,
            description: l.description,
            sacHsn: l.sacHsn,
            quantity: l.quantity,
            unitPriceMinor: l.unitPriceMinor,
            amountMinor: l.amountMinor,
            taxRateBp: l.taxRateBp,
            taxMinor: l.taxMinor,
            discountMinor: l.discountMinor,
            creditedMinor: creditedBy.get(l.id)?.a ?? 0,
            creditedTaxMinor: creditedBy.get(l.id)?.t ?? 0,
            medicineId: l.medicineId,
            batch: l.batchId ? (batches.get(l.batchId) ?? null) : null,
            schedule: l.schedule,
            prescriptionItem: l.prescriptionItem,
            substituteReason: l.substituteReason,
            returnedQuantity: creditedBy.get(l.id)?.q ?? 0,
          })),
        subtotalMinor: r.subtotalMinor,
        taxMinor: r.taxMinor,
        totalMinor: r.totalMinor,
        discountMinor: r.discountMinor,
        discountReason: r.discountReason,
        payer: r.payerCoverageId
          ? {
              coverageId: r.payerCoverageId,
              name: r.payerName ?? '',
              amountMinor: r.payerMinor,
              creditedMinor: r.creditedPayerMinor,
              paidMinor: r.payerPaidMinor,
              tdsMinor: r.payerTdsMinor,
              movedMinor: r.payerMovedMinor,
              writtenOffMinor: r.payerWrittenOffMinor,
              balanceMinor: cancelled ? 0 : bal.payerBalance,
            }
          : null,
        paidMinor: r.paidMinor,
        creditedMinor: r.creditedMinor,
        refundedMinor: r.refundedMinor,
        balanceMinor: cancelled ? 0 : bal.balance,
        patientBalanceMinor: cancelled ? 0 : bal.patientBalance,
        refundDueMinor: cancelled ? 0 : bal.refundDue,
        status: r.status,
        issuedAt: r.issuedAt.toISOString(),
        issuedBy: r.issuedBy,
        cancelReason: r.cancelReason,
        cancelledAt: iso(r.cancelledAt),
        payments: pays.filter((p) => p.billId === r.id).map(toPayment),
        creditNotes: notes
          .filter((n) => n.billId === r.id)
          .map((n) => ({
            id: n.id,
            number: n.number,
            totalMinor: n.totalMinor,
            status: n.status,
            issuedAt: n.issuedAt.toISOString(),
          })),
        refunds: refundRows
          .filter((f) => f.billId === r.id)
          .map((f) => ({
            id: f.id,
            number: f.number,
            amountMinor: f.amountMinor,
            mode: f.mode,
            status: f.status,
            paidAt: f.paidAt.toISOString(),
          })),
        version: r.version,
      };
    });
  }

  async get(db: Db, id: string): Promise<Bill> {
    return (await this.describe(db, [await this.load(db, id, 'bill:view')]))[0]!;
  }

  async list(db: Db, tenantId: string, q: { branchId: string; date?: string }) {
    await this.charges.assertBranch(db, q.branchId, 'bill:view');
    const tz = await this.cashDay.timeZone(db, tenantId, q.branchId);
    const date = q.date ?? (await this.cashDay.dateOf(db, tenantId, q.branchId));
    const rows = await db
      .select()
      .from(bills)
      .where(
        and(
          eq(bills.branchId, q.branchId),
          sql`(${bills.issuedAt} AT TIME ZONE ${tz})::date = ${date}::date`,
        ),
      )
      .orderBy(desc(bills.issuedAt))
      .limit(500);
    const data = (await this.describe(db, rows)).map(({ lines: _l, issuer: _i, ...b }) => b);
    return { date, data };
  }

  /** Pharmacy bills of a store on a day (default today), newest first. The caller checks access to the store. */
  async listForStore(db: Db, tenantId: string, q: { storeId: string; branchId: string; date?: string }) {
    const tz = await this.cashDay.timeZone(db, tenantId, q.branchId);
    const date = q.date ?? (await this.cashDay.dateOf(db, tenantId, q.branchId));
    const rows = await db
      .select()
      .from(bills)
      .where(
        and(eq(bills.storeId, q.storeId), sql`(${bills.issuedAt} AT TIME ZONE ${tz})::date = ${date}::date`),
      )
      .orderBy(desc(bills.issuedAt))
      .limit(500);
    return { date, data: await this.describe(db, rows) };
  }

  /**
   * Units dispensed against prescriptions (any version ids given), net of customer returns, per bill line; with
   * the bills. Cancelled bills do not count.
   */
  async dispensed(db: Db, prescriptionIds: string[]) {
    if (!prescriptionIds.length) return { lines: [], bills: [] };
    const billRows = await db
      .select()
      .from(bills)
      .where(and(inArray(bills.prescriptionId, prescriptionIds), sql`${bills.status} <> 'cancelled'`))
      .orderBy(asc(bills.issuedAt));
    if (!billRows.length) return { lines: [], bills: [] };
    const lineRows = await db
      .select({
        billId: billLines.billId,
        medicineId: billLines.medicineId,
        prescriptionItem: billLines.prescriptionItem,
        quantity: billLines.quantity,
        returned: sql<string>`coalesce((SELECT sum(cl.quantity) FROM app.credit_note_lines cl
                    JOIN app.credit_notes cn ON cn.id = cl.credit_note_id
                   WHERE cl.bill_line_id = app.bill_lines.id AND cn.status = 'issued'), 0)`,
      })
      .from(billLines)
      .where(
        inArray(
          billLines.billId,
          billRows.map((b) => b.id),
        ),
      );
    return {
      lines: lineRows.map((l) => ({
        billId: l.billId,
        prescriptionId: billRows.find((b) => b.id === l.billId)!.prescriptionId!,
        medicineId: l.medicineId,
        prescriptionItem: l.prescriptionItem,
        units: l.quantity - Number(l.returned),
      })),
      bills: billRows.map((b) => ({ id: b.id, number: b.number, totalMinor: b.totalMinor })),
    };
  }

  /** Billing of one visit: charges, bills and the derived status (R9-1). */
  async forEncounter(db: Db, encounterId: string): Promise<VisitBilling> {
    const chargeRows = await this.charges.forEncounters(db, [encounterId]);
    const billRows = await db
      .select()
      .from(bills)
      .where(and(eq(bills.encounterId, encounterId), eq(bills.kind, 'opd')))
      .orderBy(asc(bills.issuedAt));
    const described = await this.describe(db, billRows);
    return {
      encounterId,
      status: visitBillingStatus(chargeRows, billRows),
      charges: await this.charges.describe(db, chargeRows),
      bills: described,
      unbilledMinor: chargeRows
        .filter((c) => c.status === 'unbilled')
        .reduce((s, c) => s + c.amountMinor + c.taxMinor, 0),
      balanceMinor: described.reduce((s, b) => s + b.balanceMinor, 0),
    };
  }

  /** Whether the visit has bills that are not cancelled. */
  async hasValidBills(db: Db, encounterId: string): Promise<boolean> {
    const rows = await db
      .select({ id: bills.id })
      .from(bills)
      .where(
        and(eq(bills.encounterId, encounterId), eq(bills.kind, 'opd'), sql`${bills.status} <> 'cancelled'`),
      )
      .limit(1);
    return rows.length > 0;
  }

  /** Derived billing status of many visits (R9-1). */
  async statuses(db: Db, encounterIds: string[]): Promise<Map<string, BillingStatus>> {
    if (!encounterIds.length) return new Map();
    const [chargeRows, billRows] = await Promise.all([
      db
        .select({ encounterId: charges.encounterId, status: charges.status })
        .from(charges)
        .where(inArray(charges.encounterId, encounterIds)),
      db
        .select({ encounterId: bills.encounterId, status: bills.status })
        .from(bills)
        .where(and(inArray(bills.encounterId, encounterIds), eq(bills.kind, 'opd'))),
    ]);
    return new Map(
      encounterIds.map((id) => [
        id,
        visitBillingStatus(
          chargeRows.filter((c) => c.encounterId === id),
          billRows.filter((b) => b.encounterId === id),
        ),
      ]),
    );
  }

  /**
   * Checks a discount against the limit (R13-1, BL-02): within `billing.discountLimitPercent` with
   * `bill:discount`; above it with `discount:approve` or an approved, unused, unexpired approval for the patient.
   */
  private async checkDiscount(
    db: Db,
    tenantId: string,
    ctx: DiscountContext,
    subtotal: number,
    discount: number,
    approvalId: string | undefined,
  ): Promise<string | null> {
    await this.charges.assertBranch(db, ctx.branchId, 'bill:discount');
    const limitPercent = await this.settings.value<number>(db, tenantId, 'billing.discountLimitPercent', {
      scopeType: 'branch',
      scopeId: ctx.branchId,
    });
    const limit = Math.floor((subtotal * limitPercent) / 100);
    if (approvalId) {
      const [a] = await db
        .select()
        .from(discountApprovals)
        .where(eq(discountApprovals.id, approvalId))
        .for('update');
      const problem = !a
        ? 'Discount approval not found.'
        : !ctx.patientId
          ? 'Discount approvals are for registered patients.'
          : a.patientId !== ctx.patientId || (a.encounterId && a.encounterId !== ctx.encounterId)
            ? 'This approval is for another patient or visit.'
            : a.status !== 'approved'
              ? `This approval is ${a.status === 'used' ? 'already used' : a.status}.`
              : a.validUntil <= new Date()
                ? 'This approval has expired.'
                : a.maxAmountMinor < discount
                  ? `This approval covers up to ${rupees(a.maxAmountMinor)}.`
                  : null;
      if (problem)
        throw Errors.validation([{ field: 'discount.approvalId', code: 'approval', message: problem }]);
      return a!.id;
    }
    if (discount <= limit || (await this.can(db, ctx.branchId, 'discount:approve'))) return null;
    throw Errors.validation([
      {
        field: 'discount.value',
        code: 'over_limit',
        message: `Discounts above ${limitPercent}% (${rupees(limit)}) need an approval.`,
      },
    ]);
  }

  /**
   * Issues a numbered bill from the visit's unbilled charges (R9-6), with an optional discount spread over the
   * lines before tax (R13-1) and an optional payer share (R13-7). Stores revenue-share accruals (R13-11).
   */
  async issue(db: Db, tenantId: string, ctx: ChargeContext, input: IssueBillInput = {}): Promise<Bill> {
    await this.charges.assertBranch(db, ctx.branchId, 'bill:create');
    const open = await db
      .select()
      .from(charges)
      .where(and(eq(charges.encounterId, ctx.encounterId), eq(charges.status, 'unbilled')))
      .orderBy(asc(charges.createdAt))
      .for('update');
    if (!open.length) throw Errors.invalidTransition('This visit has no unbilled charges.');
    const patient = await this.source.patient(db, ctx.patientId);
    if (!patient) throw Errors.notFound('Patient');
    const gross = open.reduce((s, c) => s + c.amountMinor, 0);
    const discount = input.discount ? discountAmount(gross, input.discount.kind, input.discount.value) : 0;
    let approvalId: string | null = null;
    if (input.discount) {
      if (discount <= 0)
        throw Errors.validation([
          { field: 'discount.value', code: 'zero', message: 'The discount is zero.' },
        ]);
      approvalId = await this.checkDiscount(db, tenantId, ctx, gross, discount, input.discount.approvalId);
    }
    const parts = spreadDiscount(
      open.map((c) => c.amountMinor),
      discount,
    );
    const priced = open.map((c, i) => {
      const amount = c.amountMinor - parts[i]!;
      return { c, discount: parts[i]!, amount, tax: parts[i] ? lineTax(amount, c.taxRateBp) : c.taxMinor };
    });
    const subtotal = priced.reduce((s, p) => s + p.amount, 0);
    const tax = priced.reduce((s, p) => s + p.tax, 0);
    const total = subtotal + tax;
    let payer: { coverageId: string; name: string; amount: number } | null = null;
    let overApproval: { availableMinor: number; reason: string } | null = null;
    if (input.payer) {
      await this.entitlements.assertFeature(db, tenantId, 'billing.advanced');
      const cov = await this.source.coverage(db, input.payer.coverageId);
      const today = await this.cashDay.dateOf(db, tenantId, ctx.branchId);
      const problem = !cov
        ? 'Coverage not found.'
        : cov.patientId !== ctx.patientId
          ? 'This coverage belongs to another patient.'
          : !cov.active || !cov.validOn(today)
            ? 'This coverage is not active today.'
            : input.payer.amountMinor > total
              ? `The payer share cannot be more than the bill (${rupees(total)}).`
              : null;
      if (problem) throw Errors.validation([{ field: 'payer', code: 'coverage', message: problem }]);
      // R15-6, IN-02: the approved pre-authorization caps the payer share; going over it is an audited override.
      const cap = await this.source.payerCap(db, ctx.encounterId, input.payer.coverageId);
      if (cap && input.payer.amountMinor > cap.availableMinor) {
        if (!input.payer.overrideReason)
          throw Errors.validation([
            {
              field: 'payer.amountMinor',
              code: 'over_approval',
              message: `The approved pre-authorization leaves ${rupees(cap.availableMinor)} for the payer.`,
            },
          ]);
        if (!(await this.can(db, ctx.branchId, 'claim:manage'))) throw Errors.permissionDenied();
        overApproval = { availableMinor: cap.availableMinor, reason: input.payer.overrideReason };
      }
      payer = { coverageId: input.payer.coverageId, name: cov!.payerName, amount: input.payer.amountMinor };
    }
    const { number } = await this.numbers.issue(db, tenantId, 'bill', ctx.branchId);
    const actor = actorId();
    const [bill] = await db
      .insert(bills)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: ctx.hospitalId,
        branchId: ctx.branchId,
        patientId: ctx.patientId,
        encounterId: ctx.encounterId,
        patientName: patient.name,
        patientUhid: patient.uhid,
        issuer: await this.source.issuer(db, ctx.branchId),
        subtotalMinor: subtotal,
        taxMinor: tax,
        totalMinor: total,
        discountMinor: discount,
        discountReason: input.discount?.reason ?? null,
        discountApprovalId: approvalId,
        payerCoverageId: payer?.coverageId ?? null,
        payerName: payer?.name ?? null,
        payerMinor: payer?.amount ?? 0,
        status: billStatusFor({ totalMinor: total, paidMinor: 0 }),
        issuedBy: actor,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    const lines = await db
      .insert(billLines)
      .values(
        priced.map((p, i) => ({
          id: newId(),
          tenantId,
          billId: bill!.id,
          chargeId: p.c.id,
          lineNo: i + 1,
          description: p.c.description,
          sacHsn: p.c.sacHsn,
          quantity: p.c.quantity,
          unitPriceMinor: p.c.unitPriceMinor,
          amountMinor: p.amount,
          taxRateBp: p.c.taxRateBp,
          taxMinor: p.tax,
          discountMinor: p.discount,
        })),
      )
      .returning();
    await db
      .update(charges)
      .set({
        status: 'billed',
        billId: bill!.id,
        version: sql`${charges.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        inArray(
          charges.id,
          open.map((c) => c.id),
        ),
      );
    if (approvalId)
      await db
        .update(discountApprovals)
        .set({
          status: 'used',
          usedBillId: bill!.id,
          version: sql`${discountApprovals.version} + 1`,
          updatedAt: new Date(),
          updatedBy: actor,
        })
        .where(eq(discountApprovals.id, approvalId));
    await this.shares.accrueBill(db, tenantId, bill!, lines, open);
    await this.audit.record(db, {
      tenantId,
      action: 'bill.issued',
      resourceType: 'bill',
      resourceId: bill!.id,
      branchId: ctx.branchId,
      changes: {
        number,
        encounterId: ctx.encounterId,
        totalMinor: total,
        lines: open.length,
        ...(discount ? { discountMinor: discount, approvalId } : {}),
        ...(payer ? { payerMinor: payer.amount } : {}),
        ...(overApproval
          ? { payerOverApproval: true, payerAvailableMinor: overApproval.availableMinor }
          : {}),
      },
      ...(input.discount ? { reason: input.discount.reason } : {}),
    });
    if (overApproval)
      await this.audit.record(db, {
        tenantId,
        action: 'bill.payer_over_approval',
        resourceType: 'bill',
        resourceId: bill!.id,
        branchId: ctx.branchId,
        reason: overApproval.reason,
        changes: { number, payerMinor: payer!.amount, availableMinor: overApproval.availableMinor },
      });
    return (await this.describe(db, [bill!]))[0]!;
  }

  /**
   * Issues a pharmacy bill (R13-23, R13-24): one line per batch at MRP, tax included (R13-25), with an optional
   * discount taken off the gross before tax is worked back (R13-1). The caller checks `pharmacy:dispense`, stock
   * and the sale rules, and posts the stock movements. No revenue share accrues on pharmacy lines.
   */
  async issuePharmacy(db: Db, tenantId: string, input: PharmacyBillInput): Promise<Bill> {
    const patient = input.patientId ? await this.source.patient(db, input.patientId) : null;
    if (input.patientId && !patient) throw Errors.notFound('Patient');
    const grosses = input.lines.map((l) => l.mrpMinor * l.quantity);
    const gross = grosses.reduce((s, g) => s + g, 0);
    const discount = input.discount ? discountAmount(gross, input.discount.kind, input.discount.value) : 0;
    let approvalId: string | null = null;
    if (input.discount) {
      if (discount <= 0)
        throw Errors.validation([
          { field: 'discount.value', code: 'zero', message: 'The discount is zero.' },
        ]);
      approvalId = await this.checkDiscount(
        db,
        tenantId,
        { branchId: input.branchId, patientId: input.patientId, encounterId: input.encounterId },
        gross,
        discount,
        input.discount.approvalId,
      );
    }
    const parts = spreadDiscount(grosses, discount);
    const priced = input.lines.map((l, i) => {
      const { taxable, tax } = inclusiveSplit(grosses[i]! - parts[i]!, l.taxRateBp);
      return { l, discount: parts[i]!, amount: taxable, tax };
    });
    const subtotal = priced.reduce((s, p) => s + p.amount, 0);
    const tax = priced.reduce((s, p) => s + p.tax, 0);
    const total = subtotal + tax;
    const { number } = await this.numbers.issue(db, tenantId, 'pharmacy_bill', input.branchId);
    const actor = actorId();
    const [bill] = await db
      .insert(bills)
      .values({
        id: newId(),
        tenantId,
        number,
        kind: 'pharmacy',
        hospitalId: input.hospitalId,
        branchId: input.branchId,
        storeId: input.storeId,
        prescriptionId: input.prescriptionId,
        patientId: input.patientId,
        encounterId: input.encounterId,
        patientName: patient?.name ?? input.customer?.name ?? '',
        patientUhid: patient?.uhid ?? null,
        customerPhone: patient ? null : (input.customer?.phone ?? null),
        prescriberName: input.prescriber?.name ?? null,
        prescriberRegNo: input.prescriber?.registrationNumber ?? null,
        issuer: await this.source.issuer(db, input.branchId),
        subtotalMinor: subtotal,
        taxMinor: tax,
        totalMinor: total,
        discountMinor: discount,
        discountReason: input.discount?.reason ?? null,
        discountApprovalId: approvalId,
        status: billStatusFor({ totalMinor: total, paidMinor: 0 }),
        issuedBy: actor,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await db.insert(billLines).values(
      priced.map((p, i) => ({
        id: newId(),
        tenantId,
        billId: bill!.id,
        chargeId: null,
        medicineId: p.l.medicineId,
        batchId: p.l.batchId,
        schedule: p.l.schedule,
        prescriptionItem: p.l.prescriptionItem,
        substituteReason: p.l.substituteReason,
        excessReason: p.l.excessReason,
        lineNo: i + 1,
        description: p.l.description,
        sacHsn: p.l.sacHsn,
        quantity: p.l.quantity,
        unitPriceMinor: p.l.mrpMinor,
        amountMinor: p.amount,
        taxRateBp: p.l.taxRateBp,
        taxMinor: p.tax,
        discountMinor: p.discount,
      })),
    );
    if (approvalId)
      await db
        .update(discountApprovals)
        .set({
          status: 'used',
          usedBillId: bill!.id,
          version: sql`${discountApprovals.version} + 1`,
          updatedAt: new Date(),
          updatedBy: actor,
        })
        .where(eq(discountApprovals.id, approvalId));
    await this.audit.record(db, {
      tenantId,
      action: 'bill.issued',
      resourceType: 'bill',
      resourceId: bill!.id,
      branchId: input.branchId,
      changes: {
        number,
        kind: 'pharmacy',
        prescriptionId: input.prescriptionId,
        totalMinor: total,
        lines: priced.length,
        ...(discount ? { discountMinor: discount, approvalId } : {}),
      },
      ...(input.discount ? { reason: input.discount.reason } : {}),
    });
    return (await this.describe(db, [bill!]))[0]!;
  }

  /**
   * Cancels a bill without payments or credit notes; its charges become unbilled again (R9-6, OP-08). Paid bills
   * are corrected with a full credit note and a refund (R13-5).
   */
  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string): Promise<Bill> {
    const row = await this.load(db, id, 'bill:cancel', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status === 'cancelled') throw Errors.invalidTransition('This bill is already cancelled.');
    if (row.kind === 'pharmacy')
      throw Errors.invalidTransition('Pharmacy bills are corrected with a customer return, not cancelled.');
    if (row.paidMinor > 0)
      throw Errors.invalidTransition(
        'This bill has payments. Issue a full credit note and refund the payments instead.',
      );
    if (row.creditedMinor > 0)
      throw Errors.invalidTransition(
        'This bill has credit notes. Credit the rest of it instead of cancelling.',
      );
    const [after] = await db
      .update(bills)
      .set({
        status: 'cancelled',
        cancelReason: reason,
        cancelledAt: new Date(),
        cancelledBy: actorId(),
        version: sql`${bills.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(bills.id, id), eq(bills.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await db
      .update(charges)
      .set({ status: 'unbilled', billId: null, version: sql`${charges.version} + 1`, updatedAt: new Date() })
      .where(and(eq(charges.billId, id), eq(charges.status, 'billed')));
    await this.shares.reverseBill(db, tenantId, id);
    await this.audit.record(db, {
      tenantId,
      action: 'bill.cancelled',
      resourceType: 'bill',
      resourceId: id,
      branchId: row.branchId,
      reason,
      changes: { number: row.number, totalMinor: row.totalMinor },
    });
    return (await this.describe(db, [after]))[0]!;
  }

  /** Recalculates the status after a money change and saves the bill. */
  async saveMoney(db: Db, row: BillRow, patch: Partial<BillRow>): Promise<BillRow> {
    const next = { ...row, ...patch };
    const [after] = await db
      .update(bills)
      .set({
        paidMinor: next.paidMinor,
        payerPaidMinor: next.payerPaidMinor,
        creditedMinor: next.creditedMinor,
        creditedPayerMinor: next.creditedPayerMinor,
        refundedMinor: next.refundedMinor,
        payerTdsMinor: next.payerTdsMinor,
        payerMovedMinor: next.payerMovedMinor,
        payerWrittenOffMinor: next.payerWrittenOffMinor,
        status: billStatusFor(next),
        version: sql`${bills.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(bills.id, row.id))
      .returning();
    return after!;
  }

  private async insertPayment(
    db: Db,
    tenantId: string,
    row: BillRow,
    values: {
      amountMinor: number;
      mode: PaymentRow['mode'];
      reference: string | null;
      payer: boolean;
      depositId: string | null;
    },
  ): Promise<PaymentRow> {
    const { number } = await this.numbers.issue(db, tenantId, 'receipt', row.branchId);
    const actor = actorId();
    const [payment] = await db
      .insert(payments)
      .values({
        id: newId(),
        tenantId,
        receiptNumber: number,
        hospitalId: row.hospitalId,
        branchId: row.branchId,
        patientId: row.patientId,
        billId: row.id,
        ...values,
        receivedBy: actor,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    return payment!;
  }

  private overBalance(balance: number, field = 'amountMinor') {
    return Errors.validation([
      { field, code: 'over_balance', message: `The amount is more than the balance (${rupees(balance)}).` },
    ]);
  }

  /** Records a patient or payer payment with a receipt number; never more than that share's balance (R9-7, BL-04). */
  async collect(db: Db, tenantId: string, billId: string, input: CollectPaymentInput): Promise<Bill> {
    const row = await this.load(db, billId, 'payment:collect', true);
    if (row.status === 'cancelled') throw Errors.invalidTransition('This bill is cancelled.');
    await this.cashDay.assertOpenNow(db, tenantId, row.branchId);
    const bal = billBalances(row);
    if (input.payer && !row.payerCoverageId)
      throw Errors.validation([
        { field: 'payer', code: 'no_payer', message: 'This bill has no payer share.' },
      ]);
    const balance = input.payer ? bal.payerBalance : bal.patientBalance;
    if (balance <= 0)
      throw Errors.invalidTransition(
        input.payer ? 'The payer share is already paid.' : 'This bill is already paid.',
      );
    if (input.amountMinor > balance) throw this.overBalance(balance);
    const payment = await this.insertPayment(db, tenantId, row, {
      amountMinor: input.amountMinor,
      mode: input.mode,
      reference: input.reference ?? null,
      payer: !!input.payer,
      depositId: null,
    });
    const after = await this.saveMoney(db, row, {
      paidMinor: row.paidMinor + input.amountMinor,
      payerPaidMinor: row.payerPaidMinor + (input.payer ? input.amountMinor : 0),
    });
    await this.audit.record(db, {
      tenantId,
      action: 'payment.received',
      resourceType: 'payment',
      resourceId: payment.id,
      branchId: row.branchId,
      changes: {
        receipt: payment.receiptNumber,
        bill: row.number,
        amountMinor: input.amountMinor,
        mode: input.mode,
        ...(input.payer ? { payer: true } : {}),
      },
    });
    return (await this.describe(db, [after]))[0]!;
  }

  /**
   * R16-33: a patient payment confirmed by the gateway's signed callback. There is no cashier and no cash desk: the
   * receipt is issued with the mode `online` and the gateway's payment id as reference. The money was received, so a
   * payment larger than the balance (paid at the desk meanwhile) is kept and shows as a refund due.
   */
  async collectOnline(
    db: Db,
    tenantId: string,
    billId: string,
    input: { amountMinor: number; reference: string },
  ) {
    const [row] = await db.select().from(bills).where(eq(bills.id, billId)).for('update');
    if (!row) throw Errors.notFound('Bill');
    if (row.status === 'cancelled') throw Errors.invalidTransition('This bill is cancelled.');
    const payment = await this.insertPayment(db, tenantId, row, {
      amountMinor: input.amountMinor,
      mode: 'online',
      reference: input.reference,
      payer: false,
      depositId: null,
    });
    await this.saveMoney(db, row, { paidMinor: row.paidMinor + input.amountMinor });
    await this.audit.record(db, {
      tenantId,
      action: 'payment.received',
      resourceType: 'payment',
      resourceId: payment.id,
      branchId: row.branchId,
      changes: {
        receipt: payment.receiptNumber,
        bill: row.number,
        amountMinor: input.amountMinor,
        mode: 'online',
      },
    });
    return { paymentId: payment.id, receiptNumber: payment.receiptNumber };
  }

  /** Issued bills of a visit with a payer share for the coverage, oldest first, with their open payer balance. */
  async payerBills(
    db: Db,
    encounterId: string,
    coverageId: string,
  ): Promise<{ row: BillRow; payerBalance: number }[]> {
    const rows = await db
      .select()
      .from(bills)
      .where(and(eq(bills.encounterId, encounterId), eq(bills.payerCoverageId, coverageId)))
      .orderBy(asc(bills.issuedAt));
    return rows
      .filter((r) => r.status !== 'cancelled')
      .map((row) => ({ row, payerBalance: billBalances(row).payerBalance }));
  }

  /** Cap on the payer share of the visit's next bill for the coverage (R15-6). */
  payerCap(db: Db, encounterId: string, coverageId: string) {
    return this.source.payerCap(db, encounterId, coverageId);
  }

  async rows(db: Db, ids: string[]): Promise<BillRow[]> {
    if (!ids.length) return [];
    return db.select().from(bills).where(inArray(bills.id, ids)).orderBy(asc(bills.issuedAt));
  }

  /** The open payer balance of a bill. */
  payerBalance(row: BillRow): number {
    return row.status === 'cancelled' ? 0 : billBalances(row).payerBalance;
  }

  /**
   * Settles part of a bill's payer share from a claim settlement (R15-8, IN-03): money received is a payer payment
   * with a receipt, TDS counts as settled, a disallowed amount moves to the patient share or is written off. The
   * insurance module checks `claim:settle`, the reason and the amounts against the claim.
   */
  async settlePayer(
    db: Db,
    tenantId: string,
    billId: string,
    input: {
      receivedMinor: number;
      tdsMinor: number;
      movedMinor: number;
      writtenOffMinor: number;
      reference: string | null;
      claimNumber: string;
      reason: string | null;
    },
  ): Promise<BillRow> {
    const row = await this.load(db, billId, 'claim:settle', true);
    if (row.status === 'cancelled') throw Errors.invalidTransition(`Bill ${row.number} is cancelled.`);
    const take = input.receivedMinor + input.tdsMinor + input.movedMinor + input.writtenOffMinor;
    const balance = billBalances(row).payerBalance;
    if (take > balance) throw this.overBalance(balance);
    let receipt: string | null = null;
    if (input.receivedMinor > 0) {
      await this.cashDay.assertOpenNow(db, tenantId, row.branchId);
      const payment = await this.insertPayment(db, tenantId, row, {
        amountMinor: input.receivedMinor,
        mode: 'bank_transfer',
        reference: input.reference,
        payer: true,
        depositId: null,
      });
      receipt = payment.receiptNumber;
    }
    const after = await this.saveMoney(db, row, {
      paidMinor: row.paidMinor + input.receivedMinor,
      payerPaidMinor: row.payerPaidMinor + input.receivedMinor,
      payerTdsMinor: row.payerTdsMinor + input.tdsMinor,
      payerMovedMinor: row.payerMovedMinor + input.movedMinor,
      payerWrittenOffMinor: row.payerWrittenOffMinor + input.writtenOffMinor,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'bill.payer_settled',
      resourceType: 'bill',
      resourceId: row.id,
      branchId: row.branchId,
      ...(input.reason ? { reason: input.reason } : {}),
      changes: {
        bill: row.number,
        claim: input.claimNumber,
        ...(receipt ? { receipt, receivedMinor: input.receivedMinor } : {}),
        ...(input.tdsMinor ? { tdsMinor: input.tdsMinor } : {}),
        ...(input.movedMinor ? { movedToPatientMinor: input.movedMinor } : {}),
        ...(input.writtenOffMinor ? { writtenOffMinor: input.writtenOffMinor } : {}),
      },
    });
    return after;
  }

  /** Pays part of the patient share from one of the patient's deposits (R13-6). */
  async applyDeposit(db: Db, tenantId: string, billId: string, input: ApplyDepositInput): Promise<Bill> {
    const row = await this.load(db, billId, 'payment:collect', true);
    if (row.status === 'cancelled') throw Errors.invalidTransition('This bill is cancelled.');
    const [dep] = await db.select().from(deposits).where(eq(deposits.id, input.depositId)).for('update');
    if (!dep || dep.patientId !== row.patientId || dep.hospitalId !== row.hospitalId)
      throw Errors.validation([
        { field: 'depositId', code: 'not_found', message: 'No deposit of this patient at this hospital.' },
      ]);
    if (dep.status !== 'received') throw Errors.invalidTransition('This deposit is void.');
    const depositLeft = dep.amountMinor - dep.appliedMinor - dep.refundedMinor;
    if (input.amountMinor > depositLeft)
      throw Errors.validation([
        {
          field: 'amountMinor',
          code: 'over_deposit',
          message: `The deposit has ${rupees(depositLeft)} left.`,
        },
      ]);
    const balance = billBalances(row).patientBalance;
    if (balance <= 0) throw Errors.invalidTransition('The patient share is already paid.');
    if (input.amountMinor > balance) throw this.overBalance(balance);
    const payment = await this.insertPayment(db, tenantId, row, {
      amountMinor: input.amountMinor,
      mode: 'deposit',
      reference: dep.receiptNumber,
      payer: false,
      depositId: dep.id,
    });
    await db
      .update(deposits)
      .set({
        appliedMinor: dep.appliedMinor + input.amountMinor,
        version: sql`${deposits.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(deposits.id, dep.id));
    const after = await this.saveMoney(db, row, { paidMinor: row.paidMinor + input.amountMinor });
    await this.audit.record(db, {
      tenantId,
      action: 'deposit.applied',
      resourceType: 'payment',
      resourceId: payment.id,
      branchId: row.branchId,
      changes: {
        receipt: payment.receiptNumber,
        bill: row.number,
        deposit: dep.receiptNumber,
        amountMinor: input.amountMinor,
      },
    });
    return (await this.describe(db, [after]))[0]!;
  }

  /**
   * Voids a wrongly entered payment on the day it was received, unless its cashier closed the day (R9-7, BL-06).
   * The receipt stays, marked void. A deposit payment returns to the deposit.
   */
  async voidPayment(db: Db, tenantId: string, paymentId: string, reason: string): Promise<Bill> {
    const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
    if (!p) throw Errors.notFound('Payment');
    const bill = await this.load(db, p.billId, 'bill:cancel', true);
    if (p.status !== 'received') throw Errors.invalidTransition('This payment is already void.');
    await this.cashDay.assertVoidable(db, tenantId, p.branchId, p.receivedBy, p.receivedAt, 'Payments');
    if (bill.paidMinor - p.amountMinor < bill.refundedMinor)
      throw Errors.invalidTransition('Money was refunded on this bill. Void the refund first.');
    const actor = actorId();
    const now = new Date();
    const [voided] = await db
      .update(payments)
      .set({
        status: 'voided',
        voidReason: reason,
        voidedAt: now,
        voidedBy: actor,
        version: sql`${payments.version} + 1`,
        updatedAt: now,
        updatedBy: actor,
      })
      .where(and(eq(payments.id, paymentId), eq(payments.status, 'received')))
      .returning();
    if (!voided) throw Errors.versionMismatch();
    if (p.depositId)
      await db
        .update(deposits)
        .set({
          appliedMinor: sql`${deposits.appliedMinor} - ${p.amountMinor}`,
          version: sql`${deposits.version} + 1`,
          updatedAt: now,
          updatedBy: actor,
        })
        .where(eq(deposits.id, p.depositId));
    const after = await this.saveMoney(db, bill, {
      paidMinor: bill.paidMinor - p.amountMinor,
      payerPaidMinor: bill.payerPaidMinor - (p.payer ? p.amountMinor : 0),
    });
    await this.audit.record(db, {
      tenantId,
      action: 'payment.voided',
      resourceType: 'payment',
      resourceId: paymentId,
      branchId: p.branchId,
      reason,
      changes: { receipt: p.receiptNumber, bill: bill.number, amountMinor: p.amountMinor },
    });
    return (await this.describe(db, [after]))[0]!;
  }
}

export const toPayment = (p: PaymentRow) => ({
  id: p.id,
  receiptNumber: p.receiptNumber,
  billId: p.billId,
  amountMinor: p.amountMinor,
  mode: p.mode,
  reference: p.reference,
  payer: p.payer,
  depositId: p.depositId,
  receivedAt: p.receivedAt.toISOString(),
  receivedBy: p.receivedBy,
  status: p.status,
  voidReason: p.voidReason,
  voidedAt: iso(p.voidedAt),
});
