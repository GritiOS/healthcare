import { Injectable } from '@nestjs/common';
import type { CreditNote, IssueCreditNoteInput } from '@hms/contracts';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { creditPayerPart, creditTax, proportion } from '../domain/rules';
import {
  billLines,
  bills,
  CreditNoteRow,
  creditNoteLines,
  creditNotes,
  refunds,
} from '../infrastructure/schema';
import { BillingSource } from './billing-source';
import { BillsService } from './bills.service';
import { actorId, CashDay, iso } from './cash-day';
import { ChargesService } from './charges.service';
import { RevenueShareService } from './revenue-share.service';

const rupees = (minor: number) => (minor / 100).toFixed(2);

/** Credit notes (R13-2, R13-5, BL-03): reverse all or part of an issued bill; never edited. */
@Injectable()
export class CreditNotesService {
  constructor(
    private readonly audit: AuditService,
    private readonly bills: BillsService,
    private readonly charges: ChargesService,
    private readonly numbers: DocumentNumberService,
    private readonly source: BillingSource,
    private readonly cashDay: CashDay,
    private readonly shares: RevenueShareService,
  ) {}

  async describe(db: Db, rows: CreditNoteRow[]): Promise<CreditNote[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [lines, billRows, names] = await Promise.all([
      db
        .select({ cn: creditNoteLines, line: billLines })
        .from(creditNoteLines)
        .innerJoin(billLines, eq(billLines.id, creditNoteLines.billLineId))
        .where(inArray(creditNoteLines.creditNoteId, ids))
        .orderBy(asc(billLines.lineNo)),
      db
        .select()
        .from(bills)
        .where(
          inArray(
            bills.id,
            rows.map((r) => r.billId),
          ),
        ),
      this.source.members(
        db,
        rows.map((r) => r.issuedBy),
      ),
    ]);
    const billById = new Map(billRows.map((b) => [b.id, b]));
    return rows.map((r) => {
      const b = billById.get(r.billId)!;
      return {
        id: r.id,
        number: r.number,
        branchId: r.branchId,
        bill: { id: b.id, number: b.number, issuedAt: b.issuedAt.toISOString() },
        patient: r.patientId ? { id: r.patientId, name: b.patientName, uhid: b.patientUhid ?? '' } : null,
        customerName: r.patientId ? null : b.patientName,
        reason: r.reason,
        lines: lines
          .filter((l) => l.cn.creditNoteId === r.id)
          .map((l) => ({
            billLineId: l.line.id,
            lineNo: l.line.lineNo,
            description: l.line.description,
            sacHsn: l.line.sacHsn,
            taxRateBp: l.line.taxRateBp,
            amountMinor: l.cn.amountMinor,
            taxMinor: l.cn.taxMinor,
            quantity: l.cn.quantity,
            damaged: l.cn.damaged,
          })),
        subtotalMinor: r.subtotalMinor,
        taxMinor: r.taxMinor,
        totalMinor: r.totalMinor,
        payerMinor: r.payerMinor,
        status: r.status,
        issuedAt: r.issuedAt.toISOString(),
        issuedBy: r.issuedBy ? { id: r.issuedBy, name: names.get(r.issuedBy) ?? '' } : null,
        cancelReason: r.cancelReason,
        cancelledAt: iso(r.cancelledAt),
        version: r.version,
      };
    });
  }

  async get(db: Db, id: string): Promise<CreditNote> {
    const [row] = await db.select().from(creditNotes).where(eq(creditNotes.id, id));
    if (!row) throw Errors.notFound('Credit note');
    await this.charges.assertBranch(db, row.branchId, 'bill:view');
    return (await this.describe(db, [row]))[0]!;
  }

  async forBill(db: Db, billId: string): Promise<CreditNote[]> {
    await this.bills.load(db, billId, 'bill:view');
    const rows = await db
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.billId, billId))
      .orderBy(desc(creditNotes.issuedAt));
    return this.describe(db, rows);
  }

  /** What is left of each line: value and tax not yet reversed by issued credit notes (BL-03). */
  private async done(db: Db, billId: string) {
    const rows = await db
      .select({
        billLineId: creditNoteLines.billLineId,
        amount: sql<string>`sum(${creditNoteLines.amountMinor})`,
        tax: sql<string>`sum(${creditNoteLines.taxMinor})`,
      })
      .from(creditNoteLines)
      .innerJoin(creditNotes, eq(creditNotes.id, creditNoteLines.creditNoteId))
      .where(and(eq(creditNotes.billId, billId), eq(creditNotes.status, 'issued')))
      .groupBy(creditNoteLines.billLineId);
    return new Map(
      rows.map((r) => [r.billLineId, { amountMinor: Number(r.amount), taxMinor: Number(r.tax) }]),
    );
  }

  async issue(db: Db, tenantId: string, billId: string, input: IssueCreditNoteInput): Promise<CreditNote> {
    const bill = await this.bills.load(db, billId, 'credit_note:issue', true);
    if (bill.status === 'cancelled') throw Errors.invalidTransition('This bill is cancelled.');
    if (bill.kind === 'pharmacy')
      throw Errors.invalidTransition(
        'Pharmacy bills are credited with a customer return, which also returns the stock.',
      );
    const lines = await db
      .select()
      .from(billLines)
      .where(eq(billLines.billId, billId))
      .orderBy(asc(billLines.lineNo));
    const done = await this.done(db, billId);
    const zero = { amountMinor: 0, taxMinor: 0 };
    const wanted = input.full
      ? lines
          .map((l) => ({ line: l, amount: l.amountMinor - (done.get(l.id) ?? zero).amountMinor }))
          .filter((x) => x.amount > 0 || taxLeft(x.line, done.get(x.line.id) ?? zero) > 0)
      : (input.lines ?? []).map((w, i) => {
          const line = lines.find((l) => l.lineNo === w.lineNo);
          if (!line)
            throw Errors.validation([
              { field: `lines.${i}.lineNo`, code: 'not_found', message: 'No such line on the bill.' },
            ]);
          const left = line.amountMinor - (done.get(line.id) ?? zero).amountMinor;
          if (w.amountMinor > left)
            throw Errors.validation([
              {
                field: `lines.${i}.amountMinor`,
                code: 'over_line',
                message: `Line ${line.lineNo} has ${rupees(left)} left to credit.`,
              },
            ]);
          return { line, amount: w.amountMinor };
        });
    if (new Set(wanted.map((w) => w.line.id)).size !== wanted.length)
      throw Errors.validation([{ field: 'lines', code: 'duplicate', message: 'A line is listed twice.' }]);
    const parts = wanted.map((w) => {
      const before = done.get(w.line.id) ?? zero;
      const tax = creditTax(w.line, before, w.amount);
      return { ...w, tax, full: before.amountMinor + w.amount >= w.line.amountMinor };
    });
    const subtotal = parts.reduce((s, p) => s + p.amount, 0);
    const tax = parts.reduce((s, p) => s + p.tax, 0);
    const total = subtotal + tax;
    if (total <= 0) throw Errors.invalidTransition('Nothing is left to credit on this bill.');
    const payerPart = creditPayerPart(bill, total);
    const { number } = await this.numbers.issue(db, tenantId, 'credit_note', bill.branchId);
    const actor = actorId();
    const [note] = await db
      .insert(creditNotes)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: bill.hospitalId,
        branchId: bill.branchId,
        patientId: bill.patientId,
        billId,
        reason: input.reason,
        subtotalMinor: subtotal,
        taxMinor: tax,
        totalMinor: total,
        payerMinor: payerPart,
        issuedBy: actor,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await db.insert(creditNoteLines).values(
      parts.map((p) => ({
        id: newId(),
        tenantId,
        creditNoteId: note!.id,
        billLineId: p.line.id,
        amountMinor: p.amount,
        taxMinor: p.tax,
      })),
    );
    await this.bills.saveMoney(db, bill, {
      creditedMinor: bill.creditedMinor + total,
      creditedPayerMinor: bill.creditedPayerMinor + payerPart,
    });
    await this.shares.reverseForCredit(
      db,
      tenantId,
      note!.id,
      parts.map((p) => ({ line: p.line, amountMinor: p.amount, full: p.full })),
    );
    await this.audit.record(db, {
      tenantId,
      action: 'credit_note.issued',
      resourceType: 'credit_note',
      resourceId: note!.id,
      branchId: bill.branchId,
      reason: input.reason,
      changes: { number, bill: bill.number, totalMinor: total, full: input.full },
    });
    return (await this.describe(db, [note!]))[0]!;
  }

  /**
   * A customer return on a pharmacy bill (R13-26): a credit note with quantities. Each line's value and tax are
   * taken in proportion to the units returned; the return that brings a line back to zero takes what is left.
   * The caller checks `pharmacy:dispense` and the return window, and posts the stock movements.
   */
  async issueReturn(
    db: Db,
    tenantId: string,
    billId: string,
    input: { reason: string; lines: { lineNo: number; quantity: number; damaged: boolean }[] },
  ): Promise<{
    note: CreditNote;
    lines: { billLineId: string; batchId: string; medicineId: string; quantity: number; damaged: boolean }[];
  }> {
    const bill = await this.bills.load(db, billId, 'pharmacy:dispense', true);
    if (bill.kind !== 'pharmacy') throw Errors.invalidTransition('This is not a pharmacy bill.');
    if (bill.status === 'cancelled') throw Errors.invalidTransition('This bill is cancelled.');
    const lines = await db.select().from(billLines).where(eq(billLines.billId, billId));
    const done = await this.done(db, billId);
    const returned = await db
      .select({
        billLineId: creditNoteLines.billLineId,
        qty: sql<string>`coalesce(sum(${creditNoteLines.quantity}), 0)`,
      })
      .from(creditNoteLines)
      .innerJoin(creditNotes, eq(creditNotes.id, creditNoteLines.creditNoteId))
      .where(and(eq(creditNotes.billId, billId), eq(creditNotes.status, 'issued')))
      .groupBy(creditNoteLines.billLineId);
    const back = new Map(returned.map((r) => [r.billLineId, Number(r.qty)]));
    const zero = { amountMinor: 0, taxMinor: 0 };
    const parts = input.lines.map((w, i) => {
      const line = lines.find((l) => l.lineNo === w.lineNo);
      if (!line)
        throw Errors.validation([
          { field: `lines.${i}.lineNo`, code: 'not_found', message: 'No such line on the bill.' },
        ]);
      const left = line.quantity - (back.get(line.id) ?? 0);
      if (w.quantity > left)
        throw Errors.validation([
          {
            field: `lines.${i}.quantity`,
            code: 'over_line',
            message: left
              ? `Line ${line.lineNo} has ${left} units left to return.`
              : `Line ${line.lineNo} is fully returned.`,
          },
        ]);
      const before = done.get(line.id) ?? zero;
      const full = w.quantity === left;
      const amount = full
        ? line.amountMinor - before.amountMinor
        : Math.min(
            line.amountMinor - before.amountMinor,
            proportion(line.amountMinor, w.quantity, line.quantity),
          );
      const tax = full ? line.taxMinor - before.taxMinor : creditTax(line, before, amount);
      return { line, quantity: w.quantity, damaged: w.damaged, amount, tax };
    });
    if (new Set(parts.map((p) => p.line.id)).size !== parts.length)
      throw Errors.validation([{ field: 'lines', code: 'duplicate', message: 'A line is listed twice.' }]);
    const subtotal = parts.reduce((s, p) => s + p.amount, 0);
    const tax = parts.reduce((s, p) => s + p.tax, 0);
    const total = subtotal + tax;
    const payerPart = creditPayerPart(bill, total);
    const { number } = await this.numbers.issue(db, tenantId, 'credit_note', bill.branchId);
    const actor = actorId();
    const [note] = await db
      .insert(creditNotes)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: bill.hospitalId,
        branchId: bill.branchId,
        patientId: bill.patientId,
        billId,
        reason: input.reason,
        subtotalMinor: subtotal,
        taxMinor: tax,
        totalMinor: total,
        payerMinor: payerPart,
        issuedBy: actor,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await db.insert(creditNoteLines).values(
      parts.map((p) => ({
        id: newId(),
        tenantId,
        creditNoteId: note!.id,
        billLineId: p.line.id,
        quantity: p.quantity,
        damaged: p.damaged,
        amountMinor: p.amount,
        taxMinor: p.tax,
      })),
    );
    await this.bills.saveMoney(db, bill, {
      creditedMinor: bill.creditedMinor + total,
      creditedPayerMinor: bill.creditedPayerMinor + payerPart,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'credit_note.issued',
      resourceType: 'credit_note',
      resourceId: note!.id,
      branchId: bill.branchId,
      reason: input.reason,
      changes: {
        number,
        bill: bill.number,
        totalMinor: total,
        returnedUnits: parts.reduce((s, p) => s + p.quantity, 0),
        damagedUnits: parts.filter((p) => p.damaged).reduce((s, p) => s + p.quantity, 0),
      },
    });
    return {
      note: (await this.describe(db, [note!]))[0]!,
      lines: parts.map((p) => ({
        billLineId: p.line.id,
        batchId: p.line.batchId!,
        medicineId: p.line.medicineId!,
        quantity: p.quantity,
        damaged: p.damaged,
      })),
    };
  }

  /** Same-day cancel with a reason, if nothing was refunded on the bill since the note (R13-2). */
  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string): Promise<CreditNote> {
    const [note] = await db.select().from(creditNotes).where(eq(creditNotes.id, id));
    if (!note) throw Errors.notFound('Credit note');
    const bill = await this.bills.load(db, note.billId, 'credit_note:issue', true);
    if (note.version !== version) throw Errors.versionMismatch();
    if (note.status !== 'issued') throw Errors.invalidTransition('This credit note is already cancelled.');
    if (bill.kind === 'pharmacy')
      throw Errors.invalidTransition('A customer return moved stock and cannot be cancelled.');
    if (!(await this.cashDay.isToday(db, tenantId, note.branchId, note.issuedAt)))
      throw Errors.invalidTransition('Credit notes can be cancelled only on the day they were issued.');
    const later = await db
      .select({ id: refunds.id })
      .from(refunds)
      .where(
        and(eq(refunds.billId, note.billId), eq(refunds.status, 'paid'), gt(refunds.paidAt, note.issuedAt)),
      )
      .limit(1);
    if (later.length)
      throw Errors.invalidTransition('Money was refunded against this credit note. Void the refund first.');
    const now = new Date();
    const [after] = await db
      .update(creditNotes)
      .set({
        status: 'cancelled',
        cancelReason: reason,
        cancelledAt: now,
        cancelledBy: actorId(),
        version: sql`${creditNotes.version} + 1`,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(and(eq(creditNotes.id, id), eq(creditNotes.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.bills.saveMoney(db, bill, {
      creditedMinor: bill.creditedMinor - note.totalMinor,
      creditedPayerMinor: bill.creditedPayerMinor - note.payerMinor,
    });
    await this.shares.restoreForCancelledCredit(db, tenantId, id);
    await this.audit.record(db, {
      tenantId,
      action: 'credit_note.cancelled',
      resourceType: 'credit_note',
      resourceId: id,
      branchId: note.branchId,
      reason,
      changes: { number: note.number, bill: bill.number, totalMinor: note.totalMinor },
    });
    return (await this.describe(db, [after]))[0]!;
  }
}

const taxLeft = (line: { taxMinor: number }, done: { taxMinor: number }) => line.taxMinor - done.taxMinor;
