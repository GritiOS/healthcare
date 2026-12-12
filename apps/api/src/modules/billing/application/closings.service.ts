import { Injectable } from '@nestjs/common';
import type { CashClosing, CashDay as CashDayView, CloseCashDayInput } from '@hms/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { CashClosingRow, cashClosings, ModeTotals } from '../infrastructure/schema';
import { BillingSource } from './billing-source';
import { actorId, CashDay } from './cash-day';
import { ChargesService } from './charges.service';

/** Cashier day-end closing (R13-9, BL-06): totals are computed from records, the counted cash is typed. */
@Injectable()
export class ClosingsService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly charges: ChargesService,
    private readonly source: BillingSource,
    private readonly cashDay: CashDay,
  ) {}

  /** Money in and out per mode for one cashier, branch and business day. Deposit applications move no money. */
  async totals(
    db: Db,
    tenantId: string,
    branchId: string,
    cashierId: string,
    date: string,
  ): Promise<ModeTotals> {
    const tz = await this.cashDay.timeZone(db, tenantId, branchId);
    const r = await db.execute<{ mode: string; dir: 'in' | 'out'; total: string }>(sql`
      SELECT mode, 'in' AS dir, sum(amount_minor) AS total FROM app.payments
       WHERE branch_id = ${branchId} AND received_by = ${cashierId} AND status = 'received' AND mode <> 'deposit'
         AND (received_at AT TIME ZONE ${tz})::date = ${date}::date GROUP BY mode
      UNION ALL
      SELECT mode, 'in', sum(amount_minor) FROM app.deposits
       WHERE branch_id = ${branchId} AND received_by = ${cashierId} AND status = 'received'
         AND (received_at AT TIME ZONE ${tz})::date = ${date}::date GROUP BY mode
      UNION ALL
      SELECT mode, 'out', sum(amount_minor) FROM app.refunds
       WHERE branch_id = ${branchId} AND paid_by = ${cashierId} AND status = 'paid'
         AND (paid_at AT TIME ZONE ${tz})::date = ${date}::date GROUP BY mode`);
    const totals: ModeTotals = {};
    for (const row of r.rows) {
      const t = (totals[row.mode] ??= { in: 0, out: 0 });
      t[row.dir] += Number(row.total);
    }
    return totals;
  }

  private async describe(db: Db, rows: CashClosingRow[]): Promise<CashClosing[]> {
    const names = await this.source.members(
      db,
      rows.map((r) => r.cashierId),
    );
    return rows.map((r) => ({
      id: r.id,
      branchId: r.branchId,
      cashier: { id: r.cashierId, name: names.get(r.cashierId) ?? '' },
      businessDate: r.businessDate,
      totals: r.totals,
      expectedCashMinor: r.expectedCashMinor,
      countedCashMinor: r.countedCashMinor,
      differenceMinor: r.differenceMinor,
      note: r.note,
      closedAt: r.closedAt.toISOString(),
    }));
  }

  private me(): string {
    const id = actorId();
    if (!id) throw Errors.permissionDenied();
    return id;
  }

  /** The signed-in cashier's day: computed totals and the closing, if done. */
  async day(db: Db, tenantId: string, q: { branchId: string; date?: string }): Promise<CashDayView> {
    await this.charges.assertBranch(db, q.branchId, 'billing:close_day');
    const me = this.me();
    const date = q.date ?? (await this.cashDay.dateOf(db, tenantId, q.branchId));
    const totals = await this.totals(db, tenantId, q.branchId, me, date);
    const [closing] = await db
      .select()
      .from(cashClosings)
      .where(
        and(
          eq(cashClosings.branchId, q.branchId),
          eq(cashClosings.cashierId, me),
          eq(cashClosings.businessDate, date),
        ),
      );
    const names = await this.source.members(db, [me]);
    return {
      branchId: q.branchId,
      businessDate: date,
      cashier: { id: me, name: names.get(me) ?? '' },
      totals,
      expectedCashMinor: (totals['cash']?.in ?? 0) - (totals['cash']?.out ?? 0),
      closing: closing ? (await this.describe(db, [closing]))[0]! : null,
    };
  }

  async close(db: Db, tenantId: string, input: CloseCashDayInput): Promise<CashClosing> {
    await this.charges.assertBranch(db, input.branchId, 'billing:close_day');
    const me = this.me();
    const today = await this.cashDay.dateOf(db, tenantId, input.branchId);
    if (input.date > today)
      throw Errors.validation([
        { field: 'date', code: 'future', message: 'A day can be closed only once it has started.' },
      ]);
    const totals = await this.totals(db, tenantId, input.branchId, me, input.date);
    const expected = (totals['cash']?.in ?? 0) - (totals['cash']?.out ?? 0);
    const hospital = await db.execute<{ hospital_id: string }>(
      sql`SELECT hospital_id FROM app.branches WHERE id = ${input.branchId}`,
    );
    let row: CashClosingRow | undefined;
    try {
      [row] = await db
        .insert(cashClosings)
        .values({
          id: newId(),
          tenantId,
          hospitalId: hospital.rows[0]!.hospital_id,
          branchId: input.branchId,
          cashierId: me,
          businessDate: input.date,
          totals,
          expectedCashMinor: expected,
          countedCashMinor: input.countedCashMinor,
          differenceMinor: input.countedCashMinor - expected,
          note: input.note ?? null,
          createdBy: me,
        })
        .returning();
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION)) throw Errors.conflict('This day is already closed.');
      throw e;
    }
    await this.audit.record(db, {
      tenantId,
      action: 'cash_day.closed',
      resourceType: 'cash_closing',
      resourceId: row!.id,
      branchId: input.branchId,
      changes: {
        date: input.date,
        expectedCashMinor: expected,
        countedCashMinor: input.countedCashMinor,
        differenceMinor: input.countedCashMinor - expected,
      },
    });
    return (await this.describe(db, [row!]))[0]!;
  }

  /** Closings of a branch: all with `finance_report:view`, otherwise one's own. */
  async list(db: Db, q: { branchId: string; from: string; to: string }) {
    const chain = await this.access.chain(db, 'branch', q.branchId);
    if (!chain) throw Errors.notFound('Branch');
    const all = this.access.covers('finance_report:view', chain);
    if (!all) this.access.assert('billing:close_day', chain, 'Branch');
    const rows = await db
      .select()
      .from(cashClosings)
      .where(
        and(
          eq(cashClosings.branchId, q.branchId),
          sql`${cashClosings.businessDate} BETWEEN ${q.from}::date AND ${q.to}::date`,
          all ? undefined : eq(cashClosings.cashierId, this.me()),
        ),
      )
      .orderBy(asc(cashClosings.businessDate), asc(cashClosings.closedAt))
      .limit(1000);
    return { data: await this.describe(db, rows) };
  }
}
