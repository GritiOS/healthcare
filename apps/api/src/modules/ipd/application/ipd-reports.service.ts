import { Injectable } from '@nestjs/common';
import type { IpdReport, IpdReportKind, IpdReportQuery } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { CashDay } from '../../billing';
import { addDays } from '../domain/rules';

type Column = IpdReport['columns'][number];
type Row = IpdReport['rows'][number];
const TITLES: Record<IpdReportKind, string> = {
  census: 'Census (current inpatients)',
  movement: 'Admissions and discharges',
  occupancy: 'Bed occupancy',
  length_of_stay: 'Average length of stay',
};
const TYPES: Record<string, string> = {
  normal: 'Normal',
  on_request: 'On request',
  dama: 'DAMA / LAMA',
  referred: 'Referred',
  absconded: 'Absconded',
  death: 'Death',
};
const round1 = (n: number) => Math.round(n * 10) / 10;

/** IPD reports on screen and as CSV (R14-14). Patient names appear only in the census and movement lists. */
@Injectable()
export class IpdReportsService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly cashDay: CashDay,
  ) {}

  async report(db: Db, tenantId: string, kind: IpdReportKind, q: IpdReportQuery): Promise<IpdReport> {
    const chain = await this.access.chain(db, 'branch', q.branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert('ipd:view', chain, 'Branch');
    const tz = await this.cashDay.timeZone(db, tenantId, q.branchId);
    const today = await this.cashDay.dateOf(db, tenantId, q.branchId);
    const to = q.to ?? today;
    const from = q.from ?? addDays(to, -29);
    if (from > to)
      throw Errors.validation([{ field: 'from', code: 'range', message: 'The start is after the end.' }]);
    const start = sql`(${from}::date::timestamp AT TIME ZONE ${tz})`;
    const end = sql`(${addDays(to, 1)}::date::timestamp AT TIME ZONE ${tz})`;
    let columns: Column[];
    let rows: Row[];
    let totals: Record<string, number>;
    if (kind === 'census') {
      const r = await db.execute<Row>(sql`
        SELECT w.name AS ward, b.code AS bed, a.number, p.name AS patient, p.uhid, u.name AS doctor,
               d.name AS department, (a.admitted_at AT TIME ZONE ${tz})::date::text AS admitted,
               greatest(1, ceil(extract(epoch FROM now() - a.admitted_at) / 86400))::int AS days, a.status
          FROM app.admissions a
          JOIN app.encounters e ON e.id = a.encounter_id
          JOIN app.patients p ON p.id = a.patient_id
          LEFT JOIN app.memberships m ON m.id = e.doctor_membership_id
          LEFT JOIN identity.users u ON u.id = m.user_id
          LEFT JOIN app.departments d ON d.id = e.department_id
          LEFT JOIN app.bed_stays s ON s.admission_id = a.id AND s.to_at IS NULL
          LEFT JOIN app.beds b ON b.id = s.bed_id
          LEFT JOIN app.wards w ON w.id = s.ward_id
         WHERE a.branch_id = ${q.branchId} AND a.status IN ('admitted', 'discharge_initiated')
         ORDER BY w.code NULLS LAST, b.code, a.admitted_at`);
      columns = [
        { key: 'ward', label: 'Ward', type: 'text' },
        { key: 'bed', label: 'Bed', type: 'text' },
        { key: 'number', label: 'IP number', type: 'text' },
        { key: 'patient', label: 'Patient', type: 'text' },
        { key: 'uhid', label: 'UHID', type: 'text' },
        { key: 'doctor', label: 'Doctor', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'admitted', label: 'Admitted', type: 'date' },
        { key: 'days', label: 'Days', type: 'number' },
      ];
      rows = r.rows.map(({ status: _s, ...x }) => ({ ...x, ward: x.ward ?? 'No bed yet' }));
      totals = { number: rows.length };
    } else if (kind === 'movement') {
      const r = await db.execute<Row>(sql`
        SELECT a.number, p.name AS patient, p.uhid,
               (a.admitted_at AT TIME ZONE ${tz})::date::text AS admitted,
               (a.discharged_at AT TIME ZONE ${tz})::date::text AS discharged,
               a.discharge_type AS type,
               CASE WHEN a.discharged_at IS NULL THEN NULL
                    ELSE greatest(1, ceil(extract(epoch FROM a.discharged_at - a.admitted_at) / 86400))::int END AS days,
               (a.admitted_at >= ${start} AND a.admitted_at < ${end}) AS admitted_in,
               (a.discharged_at >= ${start} AND a.discharged_at < ${end}) AS discharged_in
          FROM app.admissions a JOIN app.patients p ON p.id = a.patient_id
         WHERE a.branch_id = ${q.branchId} AND a.status <> 'cancelled'
           AND ((a.admitted_at >= ${start} AND a.admitted_at < ${end})
             OR (a.discharged_at >= ${start} AND a.discharged_at < ${end}))
         ORDER BY a.admitted_at`);
      columns = [
        { key: 'number', label: 'IP number', type: 'text' },
        { key: 'patient', label: 'Patient', type: 'text' },
        { key: 'uhid', label: 'UHID', type: 'text' },
        { key: 'admitted', label: 'Admitted', type: 'date' },
        { key: 'discharged', label: 'Discharged', type: 'date' },
        { key: 'type', label: 'Discharge type', type: 'text' },
        { key: 'days', label: 'Days', type: 'number' },
      ];
      rows = r.rows.map(({ admitted_in: _a, discharged_in: _d, ...x }) => ({
        ...x,
        type: x.type ? (TYPES[String(x.type)] ?? String(x.type)) : null,
      }));
      totals = {
        admitted: r.rows.filter((x) => x.admitted_in).length,
        discharged: r.rows.filter((x) => x.discharged_in).length,
      };
    } else if (kind === 'occupancy') {
      const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
      // Bed-days occupied: the hours of bed stays inside the period, over 24; available: active beds × days.
      const r = await db.execute<{ ward: string; category: string; beds: number; occupied: string }>(sql`
        SELECT w.name AS ward, c.name AS category, count(DISTINCT b.id)::int AS beds,
               coalesce(sum(extract(epoch FROM least(coalesce(s.to_at, now()), ${end}) - greatest(s.from_at, ${start}))
                 / 86400) FILTER (WHERE s.id IS NOT NULL), 0)::text AS occupied
          FROM app.beds b
          JOIN app.wards w ON w.id = b.ward_id
          JOIN app.bed_categories c ON c.id = b.category_id
          LEFT JOIN app.bed_stays s ON s.bed_id = b.id AND s.from_at < ${end} AND coalesce(s.to_at, now()) > ${start}
         WHERE b.branch_id = ${q.branchId} AND b.is_active
         GROUP BY w.code, w.name, c.name ORDER BY w.code, c.name`);
      columns = [
        { key: 'ward', label: 'Ward', type: 'text' },
        { key: 'category', label: 'Category', type: 'text' },
        { key: 'beds', label: 'Beds', type: 'number' },
        { key: 'available', label: 'Bed-days available', type: 'number' },
        { key: 'occupied', label: 'Bed-days occupied', type: 'number' },
        { key: 'occupancy', label: 'Occupancy %', type: 'percent' },
      ];
      rows = r.rows.map((x) => {
        const available = x.beds * days;
        const occupied = round1(Math.max(0, Number(x.occupied)));
        return {
          ward: x.ward,
          category: x.category,
          beds: x.beds,
          available,
          occupied,
          occupancy: available ? round1((occupied / available) * 100) : 0,
        };
      });
      const available = rows.reduce((s, x) => s + Number(x.available), 0);
      const occupied = round1(rows.reduce((s, x) => s + Number(x.occupied), 0));
      totals = {
        beds: rows.reduce((s, x) => s + Number(x.beds), 0),
        available,
        occupied,
        occupancy: available ? round1((occupied / available) * 100) : 0,
      };
    } else {
      const r = await db.execute<{ department: string | null; discharges: number; days: number }>(sql`
        SELECT d.name AS department, count(*)::int AS discharges,
               sum(greatest(1, ceil(extract(epoch FROM a.discharged_at - a.admitted_at) / 86400)))::int AS days
          FROM app.admissions a
          JOIN app.encounters e ON e.id = a.encounter_id
          LEFT JOIN app.departments d ON d.id = e.department_id
         WHERE a.branch_id = ${q.branchId} AND a.status = 'discharged'
           AND a.discharged_at >= ${start} AND a.discharged_at < ${end}
         GROUP BY d.name ORDER BY d.name`);
      columns = [
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'discharges', label: 'Discharges', type: 'number' },
        { key: 'days', label: 'Days of stay', type: 'number' },
        { key: 'average', label: 'Average stay (days)', type: 'number' },
      ];
      rows = r.rows.map((x) => ({
        department: x.department ?? '',
        discharges: x.discharges,
        days: x.days,
        average: round1(x.days / x.discharges),
      }));
      const n = rows.reduce((s, x) => s + Number(x.discharges), 0);
      const d = rows.reduce((s, x) => s + Number(x.days), 0);
      totals = { discharges: n, days: d, average: n ? round1(d / n) : 0 };
    }
    await this.audit.record(db, {
      tenantId,
      action: 'ipd.report_viewed',
      resourceType: 'branch',
      resourceId: q.branchId,
      branchId: q.branchId,
      changes: { kind, from, to, format: q.format },
    });
    const periodic = kind !== 'census';
    return {
      kind,
      title: TITLES[kind],
      branchId: q.branchId,
      from: periodic ? from : null,
      to: periodic ? to : today,
      columns,
      rows,
      totals,
    };
  }

  toCsv(report: IpdReport): string {
    const cell = (v: string | number | null) => {
      if (v === null || v === undefined) return '';
      if (typeof v === 'number') return String(v);
      const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const lines = [report.columns.map((x) => cell(x.label)).join(',')];
    for (const row of report.rows) lines.push(report.columns.map((x) => cell(row[x.key] ?? null)).join(','));
    if (report.totals)
      lines.push(
        report.columns
          .map((x, i) =>
            i === 0 ? cell('Total') : x.key in report.totals! ? cell(report.totals![x.key]!) : '',
          )
          .join(','),
      );
    return `${lines.join('\r\n')}\r\n`;
  }
}
