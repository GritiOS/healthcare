import { Injectable } from '@nestjs/common';
import type { InsuranceReport, InsuranceReportKind, InsuranceReportQuery } from '@hms/contracts';
import { sql, SQL } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { CashDay } from '../../billing';
import { InsuranceContext } from './preauth.service';

type Column = InsuranceReport['columns'][number];
type Row = InsuranceReport['rows'][number];
const col = (key: string, label: string, type: Column['type'] = 'text'): Column => ({ key, label, type });
const MAX_DAYS = 366;
/** Open payer share of a bill (R15-8), as billBalances computes it. */
const PAYER_OPEN = sql.raw(`greatest(0, b.payer_minor - b.credited_payer_minor - b.payer_moved_minor
  - b.payer_written_off_minor - b.payer_paid_minor - b.payer_tds_minor)`);

interface Spec {
  title: string;
  columns: Column[];
  query: SQL;
  totals: string[] | null;
}
type Build = (p: {
  b: string;
  tz: string;
  inRange: (c: SQL) => SQL;
  day: (c: SQL) => SQL;
  from: string;
  to: string;
}) => Spec;

const REPORTS: Record<InsuranceReportKind, Build> = {
  preauthorizations: ({ b, inRange, day }) => ({
    title: 'Pre-authorizations',
    columns: [
      col('number', 'Number'),
      col('created', 'Date', 'date'),
      col('patient', 'Patient'),
      col('uhid', 'UHID'),
      col('visit', 'Visit'),
      col('payer', 'Payer'),
      col('status', 'Status'),
      col('enhancements', 'Enhancements', 'number'),
      col('requested', 'Requested', 'money'),
      col('approved', 'Approved', 'money'),
      col('decided', 'Decided', 'date'),
    ],
    query: sql`SELECT a.number, ${day(sql`a.created_at`)} AS created, p.name AS patient, p.uhid, e.number AS visit,
                      y.name AS payer, a.status, a.enhancements, a.requested_minor AS requested,
                      a.approved_minor AS approved, ${day(sql`a.decided_at`)} AS decided
                 FROM app.preauthorizations a JOIN app.patients p ON p.id = a.patient_id
                 JOIN app.encounters e ON e.id = a.encounter_id JOIN app.payers y ON y.id = a.payer_id
                WHERE a.branch_id = ${b} AND ${inRange(sql`a.created_at`)}
                ORDER BY a.created_at`,
    totals: ['requested', 'approved'],
  }),
  claims: ({ b, inRange, day }) => ({
    title: 'Claims',
    columns: [
      col('number', 'Number'),
      col('created', 'Date', 'date'),
      col('patient', 'Patient'),
      col('uhid', 'UHID'),
      col('payer', 'Payer'),
      col('status', 'Status'),
      col('submitted', 'Submitted', 'date'),
      col('days', 'Days outstanding', 'number'),
      col('claimed', 'Claimed', 'money'),
      col('received', 'Received', 'money'),
      col('tds', 'TDS', 'money'),
      col('disallowed', 'Disallowed', 'money'),
      col('outstanding', 'Outstanding', 'money'),
    ],
    query: sql`SELECT c.number, ${day(sql`c.created_at`)} AS created, p.name AS patient, p.uhid, y.name AS payer,
                      c.status, ${day(sql`c.submitted_at`)} AS submitted,
                      CASE WHEN c.submitted_at IS NOT NULL AND c.settled_at IS NULL AND c.status <> 'cancelled'
                           THEN floor(extract(epoch FROM now() - c.submitted_at) / 86400) END AS days,
                      c.claimed_minor AS claimed, c.received_minor AS received, c.tds_minor AS tds,
                      c.disallowed_minor AS disallowed,
                      CASE WHEN c.settled_at IS NULL AND c.status <> 'cancelled'
                           THEN c.claimed_minor - c.received_minor - c.tds_minor - c.disallowed_minor ELSE 0 END
                        AS outstanding
                 FROM app.claims c JOIN app.patients p ON p.id = c.patient_id JOIN app.payers y ON y.id = c.payer_id
                WHERE c.branch_id = ${b} AND ${inRange(sql`c.created_at`)}
                ORDER BY c.created_at`,
    totals: ['claimed', 'received', 'tds', 'disallowed', 'outstanding'],
  }),
  // Open payer shares by payer and age (R15-9): from submission for submitted claims, from the bill date otherwise.
  receivables: ({ b, tz, to }) => {
    const asOf = sql`(${to}::date + 1)::timestamp AT TIME ZONE ${tz}`;
    return {
      title: 'Payer receivables ageing',
      columns: [
        col('payer', 'Payer'),
        col('d0_30', '0–30 days', 'money'),
        col('d31_60', '31–60 days', 'money'),
        col('d61_90', '61–90 days', 'money'),
        col('d90', 'Over 90 days', 'money'),
        col('total', 'Total', 'money'),
      ],
      query: sql`WITH open AS (
                   SELECT coalesce(y.name, b.payer_name) AS payer, ${PAYER_OPEN} AS amount,
                          coalesce(c.submitted_at, b.issued_at) AS since
                     FROM app.bills b
                     LEFT JOIN app.patient_coverages v ON v.id = b.payer_coverage_id
                     LEFT JOIN app.payers y ON y.id = v.payer_id
                     LEFT JOIN LATERAL (
                       SELECT c.submitted_at FROM app.claim_bills cb JOIN app.claims c ON c.id = cb.claim_id
                        WHERE cb.bill_id = b.id AND c.status NOT IN ('cancelled', 'draft') LIMIT 1) c ON true
                    WHERE b.branch_id = ${b} AND b.payer_coverage_id IS NOT NULL AND b.status <> 'cancelled'
                      AND b.issued_at < ${asOf}),
                 aged AS (SELECT payer, amount, floor(extract(epoch FROM ${asOf} - since) / 86400) AS days
                            FROM open WHERE amount > 0)
                 SELECT payer,
                        sum(amount) FILTER (WHERE days <= 30) AS d0_30,
                        sum(amount) FILTER (WHERE days BETWEEN 31 AND 60) AS d31_60,
                        sum(amount) FILTER (WHERE days BETWEEN 61 AND 90) AS d61_90,
                        sum(amount) FILTER (WHERE days > 90) AS d90,
                        sum(amount) AS total
                   FROM aged GROUP BY payer ORDER BY payer`,
      totals: ['d0_30', 'd31_60', 'd61_90', 'd90', 'total'],
    };
  },
  settlements: ({ b, from, to }) => ({
    title: 'Settlements and deductions by payer',
    columns: [
      col('payer', 'Payer'),
      col('entries', 'Entries', 'number'),
      col('received', 'Received', 'money'),
      col('tds', 'TDS', 'money'),
      col('moved', 'Moved to patients', 'money'),
      col('written_off', 'Written off', 'money'),
    ],
    query: sql`SELECT y.name AS payer, count(*) AS entries, sum(s.received_minor) AS received,
                      sum(s.tds_minor) AS tds,
                      sum(s.disallowed_minor) FILTER (WHERE s.disallowed_action = 'moved_to_patient') AS moved,
                      sum(s.disallowed_minor) FILTER (WHERE s.disallowed_action = 'written_off') AS written_off
                 FROM app.claim_settlements s JOIN app.claims c ON c.id = s.claim_id
                 JOIN app.payers y ON y.id = c.payer_id
                WHERE c.branch_id = ${b} AND s.settled_on BETWEEN ${from}::date AND ${to}::date
                GROUP BY y.name ORDER BY y.name`,
    totals: ['entries', 'received', 'tds', 'moved', 'written_off'],
  }),
};

/** Insurance reports (R15-9): screen and CSV, one branch and a period, from stored records only. */
@Injectable()
export class InsuranceReportsService {
  constructor(
    private readonly audit: AuditService,
    private readonly cashDay: CashDay,
    private readonly ctx: InsuranceContext,
  ) {}

  async run(db: Db, tenantId: string, kind: InsuranceReportKind, q: InsuranceReportQuery) {
    await this.ctx.assertBranch(db, q.branchId, 'insurance:view');
    if (q.to < q.from)
      throw Errors.validation([{ field: 'to', code: 'range', message: 'The end is before the start.' }]);
    if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > MAX_DAYS)
      throw Errors.validation([{ field: 'to', code: 'range', message: 'Choose at most one year.' }]);
    const tz = await this.cashDay.timeZone(db, tenantId, q.branchId);
    const inRange = (c: SQL) =>
      sql`(${c} AT TIME ZONE ${tz})::date BETWEEN ${q.from}::date AND ${q.to}::date`;
    const day = (c: SQL) => sql`to_char(${c} AT TIME ZONE ${tz}, 'YYYY-MM-DD')`;
    const spec = REPORTS[kind]({
      b: q.branchId,
      tz,
      inRange,
      day,
      from: q.from,
      to: q.to,
    });
    const r = await db.execute<Row>(spec.query);
    const rows = r.rows.map((row) => {
      const out: Row = {};
      for (const c of spec.columns) {
        const v = row[c.key];
        out[c.key] =
          v === null || v === undefined
            ? c.type === 'money'
              ? 0
              : null
            : c.type === 'money' || c.type === 'number'
              ? Number(v)
              : String(v);
      }
      return out;
    });
    const totals = spec.totals
      ? Object.fromEntries(spec.totals.map((k) => [k, rows.reduce((s, x) => s + (Number(x[k]) || 0), 0)]))
      : null;
    if (q.format === 'csv')
      await this.audit.record(db, {
        tenantId,
        action: 'insurance_report.exported',
        resourceType: 'insurance_report',
        branchId: q.branchId,
        changes: { kind, from: q.from, to: q.to, rows: rows.length },
      });
    const report: InsuranceReport = {
      kind,
      title: spec.title,
      branchId: q.branchId,
      from: q.from,
      to: q.to,
      columns: spec.columns,
      rows,
      totals,
    };
    return report;
  }

  /** CSV with money in rupees; text cells quoted, formula-like cells prefixed so spreadsheets do not run them. */
  toCsv(report: InsuranceReport): string {
    const cell = (v: string | number | null, type: Column['type']) => {
      if (v === null) return '';
      if (type === 'money') return (Number(v) / 100).toFixed(2);
      if (typeof v === 'number') return String(v);
      const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const lines = [report.columns.map((c) => cell(c.label, 'text')).join(',')];
    for (const r of report.rows)
      lines.push(report.columns.map((c) => cell(r[c.key] ?? null, c.type)).join(','));
    return `${lines.join('\r\n')}\r\n`;
  }
}
