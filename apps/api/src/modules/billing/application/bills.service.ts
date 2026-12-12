import { Injectable } from '@nestjs/common';
import type { Bill, BillingStatus, CollectPaymentInput, VisitBilling } from '@hms/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { SettingsService } from '../../../platform/settings';
import { billStatusFor, visitBillingStatus } from '../domain/rules';
import { BillRow, billLines, bills, charges, PaymentRow, payments } from '../infrastructure/schema';
import { BillingSource } from './billing-source';
import { ChargeContext, ChargesService } from './charges.service';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Basic OPD bills, payments and receipts (ADJ-05, R9-6, R9-7, OP-08, OP-09). */
@Injectable()
export class BillsService {
  constructor(
    private readonly audit: AuditService,
    private readonly charges: ChargesService,
    private readonly numbers: DocumentNumberService,
    private readonly settings: SettingsService,
    private readonly source: BillingSource,
  ) {}

  private async load(db: Db, id: string, permission: string, lock = false): Promise<BillRow> {
    const q = db.select().from(bills).where(eq(bills.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Bill');
    await this.charges.assertBranch(db, row.branchId, permission);
    return row;
  }

  async describe(db: Db, rows: BillRow[]): Promise<Bill[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [lines, pays, numbers] = await Promise.all([
      db.select().from(billLines).where(inArray(billLines.billId, ids)).orderBy(asc(billLines.lineNo)),
      db.select().from(payments).where(inArray(payments.billId, ids)).orderBy(asc(payments.receivedAt)),
      this.source.encounterNumbers(db, [...new Set(rows.map((r) => r.encounterId))]),
    ]);
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      branchId: r.branchId,
      encounterId: r.encounterId,
      encounterNumber: numbers.get(r.encounterId) ?? '',
      patient: { id: r.patientId, name: r.patientName, uhid: r.patientUhid },
      issuer: r.issuer,
      lines: lines
        .filter((l) => l.billId === r.id)
        .map((l) => ({
          lineNo: l.lineNo,
          description: l.description,
          sacHsn: l.sacHsn,
          quantity: l.quantity,
          unitPriceMinor: l.unitPriceMinor,
          amountMinor: l.amountMinor,
          taxRateBp: l.taxRateBp,
          taxMinor: l.taxMinor,
        })),
      subtotalMinor: r.subtotalMinor,
      taxMinor: r.taxMinor,
      totalMinor: r.totalMinor,
      paidMinor: r.paidMinor,
      balanceMinor: r.status === 'cancelled' ? 0 : r.totalMinor - r.paidMinor,
      status: r.status,
      issuedAt: r.issuedAt.toISOString(),
      issuedBy: r.issuedBy,
      cancelReason: r.cancelReason,
      cancelledAt: iso(r.cancelledAt),
      payments: pays.filter((p) => p.billId === r.id).map(toPayment),
      version: r.version,
    }));
  }

  async get(db: Db, id: string): Promise<Bill> {
    return (await this.describe(db, [await this.load(db, id, 'bill:view')]))[0]!;
  }

  async list(db: Db, tenantId: string, q: { branchId: string; date?: string }) {
    await this.charges.assertBranch(db, q.branchId, 'bill:view');
    const tz = await this.timeZone(db, tenantId, q.branchId);
    const date =
      q.date ??
      (await db.execute<{ d: string }>(sql`SELECT (now() AT TIME ZONE ${tz})::date::text AS d`)).rows[0]!.d;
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

  private timeZone(db: Db, tenantId: string, branchId: string) {
    return this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: 'branch',
      scopeId: branchId,
    });
  }

  /** Billing of one visit: charges, bills and the derived status (R9-1). */
  async forEncounter(db: Db, encounterId: string): Promise<VisitBilling> {
    const chargeRows = await this.charges.forEncounters(db, [encounterId]);
    const billRows = await db
      .select()
      .from(bills)
      .where(eq(bills.encounterId, encounterId))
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
      .where(and(eq(bills.encounterId, encounterId), sql`${bills.status} <> 'cancelled'`))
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
        .where(inArray(bills.encounterId, encounterIds)),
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

  /** Issues a numbered bill from the visit's unbilled charges (R9-6). */
  async issue(db: Db, tenantId: string, ctx: ChargeContext): Promise<Bill> {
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
    const { number } = await this.numbers.issue(db, tenantId, 'bill', ctx.branchId);
    const subtotal = open.reduce((s, c) => s + c.amountMinor, 0);
    const tax = open.reduce((s, c) => s + c.taxMinor, 0);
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
        totalMinor: subtotal + tax,
        status: billStatusFor(subtotal + tax, 0),
        issuedBy: actor,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await db.insert(billLines).values(
      open.map((c, i) => ({
        id: newId(),
        tenantId,
        billId: bill!.id,
        chargeId: c.id,
        lineNo: i + 1,
        description: c.description,
        sacHsn: c.sacHsn,
        quantity: c.quantity,
        unitPriceMinor: c.unitPriceMinor,
        amountMinor: c.amountMinor,
        taxRateBp: c.taxRateBp,
        taxMinor: c.taxMinor,
      })),
    );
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
    await this.audit.record(db, {
      tenantId,
      action: 'bill.issued',
      resourceType: 'bill',
      resourceId: bill!.id,
      branchId: ctx.branchId,
      changes: { number, encounterId: ctx.encounterId, totalMinor: bill!.totalMinor, lines: open.length },
    });
    return (await this.describe(db, [bill!]))[0]!;
  }

  /** Cancels a bill without payments; its charges become unbilled again (R9-6, OP-08). */
  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string): Promise<Bill> {
    const row = await this.load(db, id, 'bill:cancel', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status === 'cancelled') throw Errors.invalidTransition('This bill is already cancelled.');
    if (row.paidMinor > 0)
      throw Errors.invalidTransition(
        'This bill has payments. Void the payments first; refunds arrive with full billing.',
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

  /** Records a payment with a receipt number; never more than the balance (R9-7). */
  async collect(db: Db, tenantId: string, billId: string, input: CollectPaymentInput): Promise<Bill> {
    const row = await this.load(db, billId, 'payment:collect', true);
    if (row.status === 'cancelled') throw Errors.invalidTransition('This bill is cancelled.');
    const balance = row.totalMinor - row.paidMinor;
    if (balance <= 0) throw Errors.invalidTransition('This bill is already paid.');
    if (input.amountMinor > balance)
      throw Errors.validation([
        {
          field: 'amountMinor',
          code: 'over_balance',
          message: `The amount is more than the balance (${(balance / 100).toFixed(2)}).`,
        },
      ]);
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
        billId,
        amountMinor: input.amountMinor,
        mode: input.mode,
        reference: input.reference ?? null,
        receivedBy: actor,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    const paid = row.paidMinor + input.amountMinor;
    const [after] = await db
      .update(bills)
      .set({
        paidMinor: paid,
        status: billStatusFor(row.totalMinor, paid),
        version: sql`${bills.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actor,
      })
      .where(eq(bills.id, billId))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'payment.received',
      resourceType: 'payment',
      resourceId: payment!.id,
      branchId: row.branchId,
      changes: { receipt: number, bill: row.number, amountMinor: input.amountMinor, mode: input.mode },
    });
    return (await this.describe(db, [after!]))[0]!;
  }

  /** Voids a wrongly entered payment on the day it was received (R9-7). The receipt stays, marked void. */
  async voidPayment(db: Db, tenantId: string, paymentId: string, reason: string): Promise<Bill> {
    const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
    if (!p) throw Errors.notFound('Payment');
    const bill = await this.load(db, p.billId, 'bill:cancel', true);
    if (p.status !== 'received') throw Errors.invalidTransition('This payment is already void.');
    const tz = await this.timeZone(db, tenantId, p.branchId);
    const sameDay = await db.execute<{ ok: boolean }>(
      sql`SELECT (${p.receivedAt}::timestamptz AT TIME ZONE ${tz})::date = (now() AT TIME ZONE ${tz})::date AS ok`,
    );
    if (!sameDay.rows[0]?.ok)
      throw Errors.invalidTransition('Payments can be voided only on the day they were received.');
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
    const paid = bill.paidMinor - p.amountMinor;
    const [after] = await db
      .update(bills)
      .set({
        paidMinor: paid,
        status: billStatusFor(bill.totalMinor, paid),
        version: sql`${bills.version} + 1`,
        updatedAt: now,
        updatedBy: actor,
      })
      .where(eq(bills.id, bill.id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'payment.voided',
      resourceType: 'payment',
      resourceId: paymentId,
      branchId: p.branchId,
      reason,
      changes: { receipt: p.receiptNumber, bill: bill.number, amountMinor: p.amountMinor },
    });
    return (await this.describe(db, [after!]))[0]!;
  }
}

const toPayment = (p: PaymentRow) => ({
  id: p.id,
  receiptNumber: p.receiptNumber,
  billId: p.billId,
  amountMinor: p.amountMinor,
  mode: p.mode,
  reference: p.reference,
  receivedAt: p.receivedAt.toISOString(),
  receivedBy: p.receivedBy,
  status: p.status,
  voidReason: p.voidReason,
  voidedAt: iso(p.voidedAt),
});
