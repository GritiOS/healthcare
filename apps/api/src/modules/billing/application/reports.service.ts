import { Injectable } from '@nestjs/common';
import type { FinanceReport, FinanceReportKind, FinanceReportQuery } from '@hms/contracts';
import { sql, SQL } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { CashDay } from './cash-day';
import { ChargesService } from './charges.service';

type Column = FinanceReport['columns'][number];
type Row = FinanceReport['rows'][number];
const col = (key: string, label: string, type: Column['type'] = 'text'): Column => ({ key, label, type });
const MAX_DAYS = 366;

/** Finance reports (R13-10): screen and CSV, one branch and a date range, from stored records only. */
@Injectable()
export class ReportsService {
  constructor(
    private readonly audit: AuditService,
    private readonly charges: ChargesService,
    private readonly cashDay: CashDay,
  ) {}

  async run(
    db: Db,
    tenantId: string,
    kind: FinanceReportKind,
    q: FinanceReportQuery,
  ): Promise<FinanceReport> {
    await this.charges.assertBranch(db, q.branchId, 'finance_report:view');
    if (q.to < q.from)
      throw Errors.validation([{ field: 'to', code: 'range', message: 'The end is before the start.' }]);
    const span = (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000;
    if (span > MAX_DAYS)
      throw Errors.validation([{ field: 'to', code: 'range', message: 'Choose at most one year.' }]);
    const tz = await this.cashDay.timeZone(db, tenantId, q.branchId);
    const inRange = (c: SQL) =>
      sql`(${c} AT TIME ZONE ${tz})::date BETWEEN ${q.from}::date AND ${q.to}::date`;
    const day = (c: SQL) => sql`to_char(${c} AT TIME ZONE ${tz}, 'YYYY-MM-DD')`;
    const b = q.branchId;
    const build = REPORTS[kind];
    const { title, columns, query, totals } = build({ b, tz, inRange, day, to: q.to });
    const r = await db.execute<Row>(query);
    const rows = r.rows.map((row) => {
      const out: Row = {};
      for (const c of columns) {
        const v = row[c.key];
        out[c.key] =
          v === null || v === undefined
            ? null
            : c.type === 'money' || c.type === 'number'
              ? Number(v)
              : String(v);
      }
      return out;
    });
    const sums = totals
      ? Object.fromEntries(totals.map((k) => [k, rows.reduce((s, x) => s + (Number(x[k]) || 0), 0)]))
      : null;
    if (q.format === 'csv')
      await this.audit.record(db, {
        tenantId,
        action: 'finance_report.exported',
        resourceType: 'finance_report',
        branchId: b,
        changes: { kind, from: q.from, to: q.to, rows: rows.length },
      });
    return { kind, title, branchId: b, from: q.from, to: q.to, columns, rows, totals: sums };
  }

  /** CSV with money in rupees; text cells quoted, and formula-like cells prefixed so spreadsheets do not run them. */
  toCsv(report: FinanceReport): string {
    const cell = (v: string | number | null, type: Column['type']) => {
      if (v === null) return '';
      if (type === 'money') return (Number(v) / 100).toFixed(2);
      if (typeof v === 'number') return String(v);
      const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const lines = [report.columns.map((c) => cell(c.label, 'text')).join(',')];
    for (const row of report.rows)
      lines.push(report.columns.map((c) => cell(row[c.key] ?? null, c.type)).join(','));
    if (report.totals)
      lines.push(
        report.columns
          .map((c, i) =>
            i === 0
              ? cell('Total', 'text')
              : c.key in report.totals!
                ? cell(report.totals![c.key]!, c.type)
                : '',
          )
          .join(','),
      );
    return `${lines.join('\r\n')}\r\n`;
  }
}

interface Ctx {
  b: string;
  tz: string;
  to: string;
  inRange: (c: SQL) => SQL;
  day: (c: SQL) => SQL;
}
interface Built {
  title: string;
  columns: Column[];
  query: SQL;
  totals?: string[];
}

const REPORTS: Record<FinanceReportKind, (c: Ctx) => Built> = {
  collection: ({ b, inRange, day }) => ({
    title: 'Day collection by mode and cashier',
    columns: [
      col('date', 'Date', 'date'),
      col('cashier', 'Cashier'),
      col('mode', 'Mode'),
      col('received', 'Received', 'money'),
      col('refunded', 'Refunded', 'money'),
      col('net', 'Net', 'money'),
    ],
    totals: ['received', 'refunded', 'net'],
    query: sql`
      WITH m AS (
        SELECT ${day(sql`received_at`)} AS date, received_by AS who, mode, amount_minor AS inn, 0 AS outt
          FROM app.payments WHERE branch_id = ${b} AND status = 'received' AND mode <> 'deposit' AND ${inRange(sql`received_at`)}
        UNION ALL
        SELECT ${day(sql`received_at`)}, received_by, mode, amount_minor, 0
          FROM app.deposits WHERE branch_id = ${b} AND status = 'received' AND ${inRange(sql`received_at`)}
        UNION ALL
        SELECT ${day(sql`paid_at`)}, paid_by, mode, 0, amount_minor
          FROM app.refunds WHERE branch_id = ${b} AND status = 'paid' AND ${inRange(sql`paid_at`)})
      SELECT m.date, coalesce(u.name, '—') AS cashier, m.mode, sum(inn) AS received, sum(outt) AS refunded,
             sum(inn) - sum(outt) AS net
        FROM m LEFT JOIN app.memberships ms ON ms.id = m.who LEFT JOIN identity.users u ON u.id = ms.user_id
       GROUP BY m.date, u.name, m.mode ORDER BY m.date, cashier, m.mode`,
  }),
  bills: ({ b, inRange, day }) => ({
    title: 'Bills register',
    columns: [
      col('number', 'Bill'),
      col('date', 'Date', 'date'),
      col('uhid', 'UHID'),
      col('patient', 'Patient'),
      col('discount', 'Discount', 'money'),
      col('taxable', 'Taxable', 'money'),
      col('tax', 'Tax', 'money'),
      col('total', 'Total', 'money'),
      col('credited', 'Credited', 'money'),
      col('paid', 'Paid', 'money'),
      col('refunded', 'Refunded', 'money'),
      col('payer', 'Payer'),
      col('status', 'Status'),
    ],
    totals: ['discount', 'taxable', 'tax', 'total', 'credited', 'paid', 'refunded'],
    query: sql`
      SELECT number, ${day(sql`issued_at`)} AS date, patient_uhid AS uhid, patient_name AS patient,
             CASE WHEN status = 'cancelled' THEN 0 ELSE discount_minor END AS discount,
             CASE WHEN status = 'cancelled' THEN 0 ELSE subtotal_minor END AS taxable,
             CASE WHEN status = 'cancelled' THEN 0 ELSE tax_minor END AS tax,
             CASE WHEN status = 'cancelled' THEN 0 ELSE total_minor END AS total,
             credited_minor AS credited, paid_minor AS paid, refunded_minor AS refunded, payer_name AS payer, status
        FROM app.bills WHERE branch_id = ${b} AND ${inRange(sql`issued_at`)} ORDER BY issued_at, number`,
  }),
  credit_notes: ({ b, inRange, day }) => ({
    title: 'Credit notes',
    columns: [
      col('number', 'Credit note'),
      col('date', 'Date', 'date'),
      col('bill', 'Bill'),
      col('uhid', 'UHID'),
      col('patient', 'Patient'),
      col('reason', 'Reason'),
      col('taxable', 'Taxable', 'money'),
      col('tax', 'Tax', 'money'),
      col('total', 'Total', 'money'),
      col('status', 'Status'),
    ],
    totals: ['taxable', 'tax', 'total'],
    query: sql`
      SELECT cn.number, ${day(sql`cn.issued_at`)} AS date, bl.number AS bill, bl.patient_uhid AS uhid,
             bl.patient_name AS patient, cn.reason,
             CASE WHEN cn.status = 'issued' THEN cn.subtotal_minor ELSE 0 END AS taxable,
             CASE WHEN cn.status = 'issued' THEN cn.tax_minor ELSE 0 END AS tax,
             CASE WHEN cn.status = 'issued' THEN cn.total_minor ELSE 0 END AS total, cn.status
        FROM app.credit_notes cn JOIN app.bills bl ON bl.id = cn.bill_id
       WHERE cn.branch_id = ${b} AND ${inRange(sql`cn.issued_at`)} ORDER BY cn.issued_at, cn.number`,
  }),
  refunds: ({ b, inRange, day }) => ({
    title: 'Refunds',
    columns: [
      col('number', 'Refund'),
      col('date', 'Date', 'date'),
      col('against', 'Against'),
      col('uhid', 'UHID'),
      col('patient', 'Patient'),
      col('mode', 'Mode'),
      col('reason', 'Reason'),
      col('amount', 'Amount', 'money'),
      col('status', 'Status'),
    ],
    totals: ['amount'],
    query: sql`
      SELECT r.number, ${day(sql`r.paid_at`)} AS date, coalesce(bl.number, d.receipt_number) AS against,
             p.uhid, coalesce(p.name, bl.patient_name) AS patient, r.mode, r.reason,
             CASE WHEN r.status = 'paid' THEN r.amount_minor ELSE 0 END AS amount, r.status
        FROM app.refunds r LEFT JOIN app.patients p ON p.id = r.patient_id
        LEFT JOIN app.bills bl ON bl.id = r.bill_id LEFT JOIN app.deposits d ON d.id = r.deposit_id
       WHERE r.branch_id = ${b} AND ${inRange(sql`r.paid_at`)} ORDER BY r.paid_at, r.number`,
  }),
  outstanding: ({ b, tz, to, inRange, day }) => ({
    title: 'Outstanding bills (current balances, bills issued in the period)',
    columns: [
      col('number', 'Bill'),
      col('date', 'Date', 'date'),
      col('uhid', 'UHID'),
      col('patient', 'Patient'),
      col('patientDue', 'Patient due', 'money'),
      col('payer', 'Payer'),
      col('payerDue', 'Payer due', 'money'),
      col('ageDays', 'Age (days)', 'number'),
      col('bucket', 'Ageing'),
    ],
    totals: ['patientDue', 'payerDue'],
    query: sql`
      WITH x AS (
        SELECT number, issued_at, patient_uhid, patient_name, payer_name,
               -- As billBalances computes them: TDS, write-offs and shares moved to the patient count (R15-8).
               greatest(0, payer_minor - credited_payer_minor - payer_moved_minor - payer_written_off_minor
                          - payer_paid_minor - payer_tds_minor) AS payer_due,
               greatest(0, (total_minor - credited_minor - payer_minor + credited_payer_minor + payer_moved_minor)
                          - (paid_minor - refunded_minor - payer_paid_minor)) AS patient_due,
               ${to}::date - (issued_at AT TIME ZONE ${tz})::date AS age
          FROM app.bills WHERE branch_id = ${b} AND status IN ('issued', 'partially_paid', 'paid', 'credited')
           AND ${inRange(sql`issued_at`)})
      SELECT number, ${day(sql`issued_at`)} AS date, patient_uhid AS uhid, patient_name AS patient,
             patient_due AS "patientDue", payer_name AS payer, payer_due AS "payerDue", age AS "ageDays",
             CASE WHEN age <= 30 THEN '0–30' WHEN age <= 60 THEN '31–60' WHEN age <= 90 THEN '61–90' ELSE '90+' END AS bucket
        FROM x WHERE patient_due + payer_due > 0 ORDER BY issued_at`,
  }),
  gst: ({ b, inRange }) => ({
    title: 'GST summary by rate and HSN/SAC (billed less credited)',
    columns: [
      col('sacHsn', 'HSN/SAC'),
      col('rate', 'Rate %', 'number'),
      col('billedTaxable', 'Billed taxable', 'money'),
      col('billedTax', 'Billed tax', 'money'),
      col('creditedTaxable', 'Credited taxable', 'money'),
      col('creditedTax', 'Credited tax', 'money'),
      col('netTaxable', 'Net taxable', 'money'),
      col('netTax', 'Net tax', 'money'),
    ],
    totals: ['billedTaxable', 'billedTax', 'creditedTaxable', 'creditedTax', 'netTaxable', 'netTax'],
    query: sql`
      WITH x AS (
        SELECT l.sac_hsn, l.tax_rate_bp, l.amount_minor AS bt, l.tax_minor AS bx, 0 AS ct, 0 AS cx
          FROM app.bill_lines l JOIN app.bills bl ON bl.id = l.bill_id
         WHERE bl.branch_id = ${b} AND bl.status <> 'cancelled' AND ${inRange(sql`bl.issued_at`)}
        UNION ALL
        SELECT l.sac_hsn, l.tax_rate_bp, 0, 0, c.amount_minor, c.tax_minor
          FROM app.credit_note_lines c JOIN app.credit_notes cn ON cn.id = c.credit_note_id
          JOIN app.bill_lines l ON l.id = c.bill_line_id
         WHERE cn.branch_id = ${b} AND cn.status = 'issued' AND ${inRange(sql`cn.issued_at`)})
      SELECT coalesce(sac_hsn, '—') AS "sacHsn", tax_rate_bp / 100.0 AS rate, sum(bt) AS "billedTaxable",
             sum(bx) AS "billedTax", sum(ct) AS "creditedTaxable", sum(cx) AS "creditedTax",
             sum(bt) - sum(ct) AS "netTaxable", sum(bx) - sum(cx) AS "netTax"
        FROM x GROUP BY sac_hsn, tax_rate_bp ORDER BY tax_rate_bp, sac_hsn`,
  }),
  deposits: ({ b, inRange, day }) => ({
    title: 'Deposits received in the period, with current balances',
    columns: [
      col('receipt', 'Receipt'),
      col('date', 'Date', 'date'),
      col('uhid', 'UHID'),
      col('patient', 'Patient'),
      col('amount', 'Amount', 'money'),
      col('applied', 'Applied', 'money'),
      col('refunded', 'Refunded', 'money'),
      col('balance', 'Balance', 'money'),
    ],
    totals: ['amount', 'applied', 'refunded', 'balance'],
    query: sql`
      SELECT d.receipt_number AS receipt, ${day(sql`d.received_at`)} AS date, p.uhid, p.name AS patient,
             d.amount_minor AS amount, d.applied_minor AS applied, d.refunded_minor AS refunded,
             d.amount_minor - d.applied_minor - d.refunded_minor AS balance
        FROM app.deposits d JOIN app.patients p ON p.id = d.patient_id
       WHERE d.branch_id = ${b} AND d.status = 'received' AND ${inRange(sql`d.received_at`)}
       ORDER BY d.received_at`,
  }),
};
