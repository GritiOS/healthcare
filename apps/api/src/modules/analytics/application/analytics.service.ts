import { Injectable } from '@nestjs/common';
import type { AnalyticsScope, Dashboard, DashboardQuery, Figures } from '@hms/contracts';
import { sql, SQL } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import type { Db } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { SettingsService } from '../../../platform/settings';

/** The organization, hospital or branch a dashboard is computed for, with the branches whose records count. */
export interface AnalyticsScopeInfo {
  type: AnalyticsScope;
  id: string;
  name: string;
  branches: { id: string; hospitalId: string; name: string }[];
  hospitals: { id: string; name: string }[];
  timeZone: string;
}

type Row = Record<string, string | number | null>;
const DAY_MS = 86_400_000;
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const orNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const round1 = (v: number | null) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);

export const addDays = (d: string, days: number) =>
  new Date(Date.parse(d) + days * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
/** The range of the same length just before (R16-1). */
export const previousRange = (from: string, to: string) => {
  const end = addDays(from, -1);
  return { from: addDays(end, -(daysBetween(from, to) - 1)), to: end };
};
/** Monday of the week of a date (ISO weeks). */
const monday = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

/** Labels and units of the dashboard figures, shared by the CSV export and the email summary. */
export const FIGURE_LABELS: {
  section: keyof Figures;
  key: string;
  label: string;
  unit: 'count' | 'money' | 'percent' | 'days' | 'hours';
}[] = [
  { section: 'activity', key: 'patientsRegistered', label: 'Patients registered', unit: 'count' },
  { section: 'activity', key: 'opdVisits', label: 'OPD visits', unit: 'count' },
  { section: 'activity', key: 'emergencyArrivals', label: 'Emergency arrivals', unit: 'count' },
  { section: 'activity', key: 'admissions', label: 'Admissions', unit: 'count' },
  { section: 'activity', key: 'discharges', label: 'Discharges', unit: 'count' },
  { section: 'activity', key: 'averageStayDays', label: 'Average length of stay (days)', unit: 'days' },
  { section: 'activity', key: 'bedOccupancyPercent', label: 'Bed occupancy (%)', unit: 'percent' },
  { section: 'activity', key: 'surgeriesCompleted', label: 'Surgeries completed', unit: 'count' },
  { section: 'clinical', key: 'labResults', label: 'Laboratory results verified', unit: 'count' },
  {
    section: 'clinical',
    key: 'labMedianTurnaroundHours',
    label: 'Laboratory median turnaround (hours)',
    unit: 'hours',
  },
  { section: 'clinical', key: 'radiologyReports', label: 'Radiology reports verified', unit: 'count' },
  { section: 'clinical', key: 'prescriptions', label: 'Prescriptions signed', unit: 'count' },
  { section: 'money', key: 'billedMinor', label: 'Billed', unit: 'money' },
  { section: 'money', key: 'collectedMinor', label: 'Collected', unit: 'money' },
  { section: 'money', key: 'patientDueMinor', label: 'Patient dues (bills of the range)', unit: 'money' },
  { section: 'money', key: 'payerDueMinor', label: 'Payer dues (bills of the range)', unit: 'money' },
  { section: 'money', key: 'pharmacySalesMinor', label: 'Pharmacy sales', unit: 'money' },
  { section: 'staff', key: 'employeesWorking', label: 'Employees working', unit: 'count' },
  { section: 'staff', key: 'attendanceRatePercent', label: 'Attendance rate (%)', unit: 'percent' },
  { section: 'staff', key: 'leaveDays', label: 'Leave days taken', unit: 'days' },
  { section: 'staff', key: 'payrollCostMinor', label: 'Payroll cost (approved runs)', unit: 'money' },
];
export const figureValue = (f: Figures, section: keyof Figures, key: string) =>
  (f[section] as Record<string, number | null>)[key] ?? null;

/**
 * Phase 16A management dashboard (R16-1 to R16-7). Every figure is an aggregate of the records of the scope's
 * branches (AN-01) and money comes from issued documents only (AN-02). No patient-identifiable data is read out.
 */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  /** Loads a scope without checking access (the scheduled report job runs as the system). */
  async loadScope(
    db: Db,
    tenantId: string,
    type: AnalyticsScope,
    id?: string,
  ): Promise<AnalyticsScopeInfo | null> {
    const scopeId = type === 'organization' ? tenantId : id;
    if (!scopeId) return null;
    const branchFilter =
      type === 'organization'
        ? sql`true`
        : type === 'hospital'
          ? sql`b.hospital_id = ${scopeId}::uuid`
          : sql`b.id = ${scopeId}::uuid`;
    const named =
      type === 'organization'
        ? sql`SELECT display_name AS name FROM app.organizations WHERE id = ${scopeId}::uuid`
        : type === 'hospital'
          ? sql`SELECT name FROM app.hospitals WHERE id = ${scopeId}::uuid`
          : sql`SELECT name FROM app.branches WHERE id = ${scopeId}::uuid`;
    const [scope] = (await db.execute<{ name: string }>(named)).rows;
    if (!scope) return null;
    const branches = await db.execute<{ id: string; hospital_id: string; name: string }>(
      sql`SELECT b.id::text AS id, b.hospital_id::text AS hospital_id, b.name FROM app.branches b
           WHERE ${branchFilter} ORDER BY b.name`,
    );
    const hospitals = await db.execute<{ id: string; name: string }>(
      sql`SELECT id::text AS id, name FROM app.hospitals
           WHERE id IN (SELECT hospital_id FROM app.branches b WHERE ${branchFilter}) ORDER BY name`,
    );
    const timeZone = await this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: type,
      scopeId,
    });
    return {
      type,
      id: scopeId,
      name: scope.name,
      branches: branches.rows.map((b) => ({ id: b.id, hospitalId: b.hospital_id, name: b.name })),
      hospitals: hospitals.rows,
      timeZone,
    };
  }

  /**
   * AN-01: the viewer's `analytics:view` must reach the whole scope. A grant below the scope (a branch admin asking
   * for the hospital) does not reach up, unlike other view permissions.
   */
  async authorizedScope(
    db: Db,
    tenantId: string,
    type: AnalyticsScope,
    id: string | undefined,
    permission: string,
  ) {
    const what = type === 'hospital' ? 'Hospital' : type === 'branch' ? 'Branch' : 'Organization';
    const chain =
      type === 'organization' ? { organizationId: tenantId } : await this.access.chain(db, type, id ?? '');
    if (!chain) throw Errors.notFound(what);
    if (!this.access.coversWithin(permission, chain)) {
      if (type === 'organization' || this.access.covers(permission, chain)) throw Errors.permissionDenied();
      throw Errors.notFound(what);
    }
    const scope = await this.loadScope(db, tenantId, type, id);
    if (!scope) throw Errors.notFound(what);
    return { scope, chain };
  }

  async dashboard(db: Db, tenantId: string, q: DashboardQuery): Promise<Dashboard> {
    const { scope, chain } = await this.authorizedScope(
      db,
      tenantId,
      q.scopeType,
      q.scopeId,
      'analytics:view',
    );
    // HR-03: pay figures only for viewers whose payroll access reaches the whole scope.
    const withPay = this.access.coversWithin('payroll:view', chain);
    if (q.format === 'json') await db.execute(sql`SET TRANSACTION READ ONLY`);
    const dashboard = await this.compute(db, scope, q.from, q.to, withPay);
    if (q.format === 'csv')
      await this.audit.record(db, {
        tenantId,
        action: 'analytics.exported',
        resourceType: 'analytics_dashboard',
        changes: { scopeType: scope.type, scopeId: scope.id, from: q.from, to: q.to },
      });
    return dashboard;
  }

  /** The whole dashboard of a scope and range; R16-10 keeps it to aggregates. */
  async compute(
    db: Db,
    scope: AnalyticsScopeInfo,
    from: string,
    to: string,
    withPay: boolean,
  ): Promise<Dashboard> {
    const prev = previousRange(from, to);
    const days = daysBetween(from, to);
    const [current, previous, trend, breakdown, comparison] = [
      await this.figures(db, scope, from, to, withPay),
      await this.figures(db, scope, prev.from, prev.to, withPay),
      await this.trend(db, scope, from, to),
      await this.breakdown(db, scope, from, to),
      await this.comparison(db, scope, from, to),
    ];
    return {
      scope: { type: scope.type, id: scope.id, name: scope.name },
      range: { from, to, days },
      previousRange: prev,
      current,
      previous,
      trend,
      byDepartment: breakdown.byDepartment,
      byPayer: breakdown.byPayer,
      comparison,
    };
  }

  private where(scope: AnalyticsScopeInfo, from: string, to: string) {
    const ids = `{${scope.branches.map((b) => b.id).join(',')}}`;
    const start = sql`((${from}::date)::timestamp AT TIME ZONE ${scope.timeZone})`;
    const end = sql`((${to}::date + 1)::timestamp AT TIME ZONE ${scope.timeZone})`;
    return {
      start,
      end,
      inB: (c: SQL) => sql`${c} = ANY(${ids}::uuid[])`,
      inR: (c: SQL) => sql`(${c} >= ${start} AND ${c} < ${end})`,
      onDays: (c: SQL) => sql`(${c} BETWEEN ${from}::date AND ${to}::date)`,
      day: (c: SQL) => sql`(${c} AT TIME ZONE ${scope.timeZone})::date`,
    };
  }

  async figures(
    db: Db,
    scope: AnalyticsScopeInfo,
    from: string,
    to: string,
    withPay: boolean,
  ): Promise<Figures> {
    const { start, end, inB, inR, onDays } = this.where(scope, from, to);
    const [fy, fm] = from.split('-').map(Number) as [number, number];
    const [ty, tm] = to.split('-').map(Number) as [number, number];
    const discharged = sql`FROM app.admissions WHERE ${inB(sql`branch_id`)} AND status = 'discharged'
                             AND ${inR(sql`discharged_at`)}`;
    const firstResults = (kind: string) =>
      sql`FROM app.investigation_results r WHERE ${inB(sql`r.branch_id`)} AND r.kind = ${kind}
            AND r.version_number = 1 AND ${inR(sql`r.verified_at`)}`;
    const liveBills = sql`FROM app.bills b WHERE ${inB(sql`b.branch_id`)} AND b.status <> 'cancelled'
                            AND ${inR(sql`b.issued_at`)}`;
    const credits = sql`FROM app.credit_notes cn JOIN app.bills b ON b.id = cn.bill_id
                         WHERE ${inB(sql`cn.branch_id`)} AND cn.status = 'issued' AND ${inR(sql`cn.issued_at`)}`;
    const marked = sql`FROM app.attendance a JOIN app.employees e ON e.id = a.employee_id
                        WHERE ${inB(sql`e.branch_id`)} AND ${onDays(sql`a.work_date`)}
                          AND a.status IN ('present', 'half_day', 'absent')`;
    const [r] = (
      await db.execute<Row>(sql`SELECT
        (SELECT count(*) FROM app.patients WHERE ${inB(sql`registration_branch_id`)} AND status <> 'merged'
            AND ${inR(sql`created_at`)}) AS patients,
        (SELECT count(*) FROM app.encounters WHERE ${inB(sql`branch_id`)} AND type = 'opd'
            AND status NOT IN ('cancelled', 'entered_in_error') AND ${onDays(sql`service_date`)}) AS opd,
        (SELECT count(*) FROM app.emergency_cases WHERE ${inB(sql`branch_id`)} AND status <> 'cancelled'
            AND ${inR(sql`arrived_at`)}) AS emergency,
        (SELECT count(*) FROM app.admissions WHERE ${inB(sql`branch_id`)} AND status <> 'cancelled'
            AND ${inR(sql`admitted_at`)}) AS admissions,
        (SELECT count(*) ${discharged}) AS discharges,
        (SELECT avg(extract(epoch FROM discharged_at - admitted_at) / 86400) ${discharged}) AS stay,
        (SELECT count(*) FROM app.beds WHERE ${inB(sql`branch_id`)} AND is_active) AS beds,
        (SELECT coalesce(sum(greatest(0, extract(epoch FROM
                  least(coalesce(s.to_at, now()), ${end}, now()) - greatest(s.from_at, ${start})))), 0) / 86400
           FROM app.bed_stays s JOIN app.beds bd ON bd.id = s.bed_id
          WHERE ${inB(sql`bd.branch_id`)} AND s.from_at < least(${end}, now())
            AND (s.to_at IS NULL OR s.to_at > ${start})) AS bed_days,
        (extract(epoch FROM least(${end}, now()) - ${start}) / 86400) AS elapsed_days,
        (SELECT count(*) FROM app.surgeries WHERE ${inB(sql`branch_id`)} AND status = 'completed'
            AND ${inR(sql`completed_at`)}) AS surgeries,
        (SELECT count(*) ${firstResults('lab')}) AS lab,
        (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.verified_at - o.ordered_at) / 3600)
           FROM app.investigation_results r JOIN app.service_orders o ON o.id = r.order_id
          WHERE ${inB(sql`r.branch_id`)} AND r.kind = 'lab' AND r.version_number = 1
            AND ${inR(sql`r.verified_at`)}) AS lab_tat,
        (SELECT count(*) ${firstResults('radiology')}) AS radiology,
        (SELECT count(*) FROM app.clinical_documents WHERE ${inB(sql`branch_id`)} AND kind = 'prescription'
            AND version_no = 1 AND status <> 'entered_in_error' AND ${inR(sql`signed_at`)}) AS prescriptions,
        (SELECT coalesce(sum(b.total_minor), 0) ${liveBills}) AS billed,
        (SELECT coalesce(sum(cn.total_minor), 0) ${credits}) AS credited,
        (SELECT coalesce(sum(b.total_minor) FILTER (WHERE b.kind = 'pharmacy'), 0) ${liveBills}) AS pharmacy,
        (SELECT coalesce(sum(cn.total_minor) FILTER (WHERE b.kind = 'pharmacy'), 0) ${credits}) AS pharmacy_credited,
        (SELECT coalesce(sum(greatest(0,
                  (b.total_minor - b.credited_minor - b.payer_minor + b.credited_payer_minor + b.payer_moved_minor)
                  - (b.paid_minor - b.refunded_minor - b.payer_paid_minor))), 0) ${liveBills}) AS patient_due,
        (SELECT coalesce(sum(greatest(0, b.payer_minor - b.credited_payer_minor - b.payer_moved_minor
                  - b.payer_written_off_minor - b.payer_paid_minor - b.payer_tds_minor)), 0) ${liveBills}) AS payer_due,
        (SELECT coalesce(sum(amount_minor), 0) FROM app.payments WHERE ${inB(sql`branch_id`)} AND status = 'received'
            AND mode <> 'deposit' AND ${inR(sql`received_at`)}) AS payments,
        (SELECT coalesce(sum(amount_minor), 0) FROM app.deposits WHERE ${inB(sql`branch_id`)} AND status = 'received'
            AND ${inR(sql`received_at`)}) AS deposits,
        (SELECT coalesce(sum(s.received_minor), 0) FROM app.claim_settlements s JOIN app.claims c ON c.id = s.claim_id
          WHERE ${inB(sql`c.branch_id`)} AND ${onDays(sql`s.settled_on`)}) AS settlements,
        (SELECT coalesce(sum(amount_minor), 0) FROM app.refunds WHERE ${inB(sql`branch_id`)} AND status = 'paid'
            AND ${inR(sql`paid_at`)}) AS refunds,
        (SELECT count(*) FROM app.employees WHERE ${inB(sql`branch_id`)} AND joined_on <= ${to}::date
            AND (left_on IS NULL OR left_on >= ${from}::date)) AS employees,
        (SELECT sum(CASE a.status WHEN 'present' THEN 1 WHEN 'half_day' THEN 0.5 ELSE 0 END) ${marked}) AS worked,
        (SELECT count(*) ${marked}) AS marked,
        (SELECT coalesce(sum(l.days * (least(l.to_date, ${to}::date) - greatest(l.from_date, ${from}::date) + 1)
                  / (l.to_date - l.from_date + 1)), 0)
           FROM app.leave_requests l JOIN app.employees e ON e.id = l.employee_id
          WHERE ${inB(sql`e.branch_id`)} AND l.status = 'approved'
            AND l.from_date <= ${to}::date AND l.to_date >= ${from}::date) AS leave_days,
        (SELECT coalesce(sum(gross_minor), 0) FROM app.payroll_runs WHERE ${inB(sql`branch_id`)}
            AND status = 'approved' AND year * 12 + month BETWEEN ${fy * 12 + fm} AND ${ty * 12 + tm}) AS payroll`)
    ).rows as [Row];
    const elapsed = n(r.elapsed_days);
    const bedDaysAvailable = n(r.beds) * elapsed;
    const marks = n(r.marked);
    return {
      activity: {
        patientsRegistered: n(r.patients),
        opdVisits: n(r.opd),
        emergencyArrivals: n(r.emergency),
        admissions: n(r.admissions),
        discharges: n(r.discharges),
        averageStayDays: round1(orNull(r.stay)),
        bedOccupancyPercent:
          bedDaysAvailable > 0 ? round1(Math.min(100, (n(r.bed_days) / bedDaysAvailable) * 100)) : null,
        surgeriesCompleted: n(r.surgeries),
      },
      clinical: {
        labResults: n(r.lab),
        labMedianTurnaroundHours: round1(orNull(r.lab_tat)),
        radiologyReports: n(r.radiology),
        prescriptions: n(r.prescriptions),
      },
      money: {
        billedMinor: n(r.billed) - n(r.credited),
        collectedMinor: n(r.payments) + n(r.deposits) + n(r.settlements) - n(r.refunds),
        patientDueMinor: n(r.patient_due),
        payerDueMinor: n(r.payer_due),
        pharmacySalesMinor: n(r.pharmacy) - n(r.pharmacy_credited),
      },
      staff: {
        employeesWorking: n(r.employees),
        attendanceRatePercent: marks > 0 ? round1((n(r.worked) / marks) * 100) : null,
        leaveDays: round1(n(r.leave_days)) ?? 0,
        payrollCostMinor: withPay ? n(r.payroll) : null,
      },
    };
  }

  /** R16-6: daily points, weekly (from Monday) beyond 92 days. */
  async trend(db: Db, scope: AnalyticsScopeInfo, from: string, to: string): Promise<Dashboard['trend']> {
    const { inB, inR, onDays, day } = this.where(scope, from, to);
    const r = await db.execute<{ day: string; m: string; v: string }>(sql`
      SELECT service_date::text AS day, 'opd' AS m, count(*) AS v FROM app.encounters
       WHERE ${inB(sql`branch_id`)} AND type = 'opd' AND status NOT IN ('cancelled', 'entered_in_error')
         AND ${onDays(sql`service_date`)} GROUP BY 1
      UNION ALL
      SELECT ${day(sql`admitted_at`)}::text, 'admissions', count(*) FROM app.admissions
       WHERE ${inB(sql`branch_id`)} AND status <> 'cancelled' AND ${inR(sql`admitted_at`)} GROUP BY 1
      UNION ALL
      SELECT ${day(sql`received_at`)}::text, 'collected', sum(amount_minor) FROM app.payments
       WHERE ${inB(sql`branch_id`)} AND status = 'received' AND mode <> 'deposit' AND ${inR(sql`received_at`)} GROUP BY 1
      UNION ALL
      SELECT ${day(sql`received_at`)}::text, 'collected', sum(amount_minor) FROM app.deposits
       WHERE ${inB(sql`branch_id`)} AND status = 'received' AND ${inR(sql`received_at`)} GROUP BY 1
      UNION ALL
      SELECT s.settled_on::text, 'collected', sum(s.received_minor) FROM app.claim_settlements s
        JOIN app.claims c ON c.id = s.claim_id
       WHERE ${inB(sql`c.branch_id`)} AND ${onDays(sql`s.settled_on`)} GROUP BY 1
      UNION ALL
      SELECT ${day(sql`paid_at`)}::text, 'collected', -sum(amount_minor) FROM app.refunds
       WHERE ${inB(sql`branch_id`)} AND status = 'paid' AND ${inR(sql`paid_at`)} GROUP BY 1`);
    const bucket = daysBetween(from, to) > 92 ? 'week' : 'day';
    const keyOf = (d: string) => (bucket === 'day' ? d : monday(d) < from ? from : monday(d));
    const points = new Map<
      string,
      { date: string; opdVisits: number; admissions: number; collectedMinor: number }
    >();
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const k = keyOf(d);
      if (!points.has(k)) points.set(k, { date: k, opdVisits: 0, admissions: 0, collectedMinor: 0 });
    }
    for (const row of r.rows) {
      const p = points.get(keyOf(row.day));
      if (!p) continue;
      if (row.m === 'opd') p.opdVisits += n(row.v);
      else if (row.m === 'admissions') p.admissions += n(row.v);
      else p.collectedMinor += n(row.v);
    }
    return { bucket, points: [...points.values()] };
  }

  /** R16-4: billed by department and by payer category; credit notes count against the bill they reduce. */
  async breakdown(db: Db, scope: AnalyticsScopeInfo, from: string, to: string) {
    const { inB, inR } = this.where(scope, from, to);
    const docs = sql`
      SELECT b.encounter_id, b.kind, b.payer_coverage_id, b.total_minor AS total, b.payer_minor AS payer
        FROM app.bills b WHERE ${inB(sql`b.branch_id`)} AND b.status <> 'cancelled' AND ${inR(sql`b.issued_at`)}
      UNION ALL
      SELECT b.encounter_id, b.kind, b.payer_coverage_id, -cn.total_minor, -cn.payer_minor
        FROM app.credit_notes cn JOIN app.bills b ON b.id = cn.bill_id
       WHERE ${inB(sql`cn.branch_id`)} AND cn.status = 'issued' AND ${inR(sql`cn.issued_at`)}`;
    const departments = await db.execute<{ id: string | null; name: string; billed: string }>(sql`
      SELECT CASE WHEN count(DISTINCT d.id) = 1 THEN min(d.id::text) END AS id,
             coalesce(d.name, CASE WHEN x.kind = 'pharmacy' THEN 'Pharmacy' ELSE 'No department' END) AS name,
             sum(x.total) AS billed
        FROM (${docs}) x LEFT JOIN app.encounters e ON e.id = x.encounter_id
        LEFT JOIN app.departments d ON d.id = e.department_id
       GROUP BY 2 HAVING sum(x.total) <> 0 ORDER BY 3 DESC, 2`);
    const payers = await db.execute<{ payer: string; billed: string }>(sql`
      SELECT p.payer, sum(p.amount) AS billed FROM (
        SELECT 'self' AS payer, x.total - x.payer AS amount FROM (${docs}) x
        UNION ALL
        SELECT coalesce(y.kind, 'other'), x.payer FROM (${docs}) x
          LEFT JOIN app.patient_coverages pc ON pc.id = x.payer_coverage_id
          LEFT JOIN app.payers y ON y.id = pc.payer_id
         WHERE x.payer <> 0) p
       GROUP BY 1 HAVING sum(p.amount) <> 0 ORDER BY 2 DESC, 1`);
    return {
      byDepartment: departments.rows.map((d) => ({ id: d.id, name: d.name, billedMinor: n(d.billed) })),
      byPayer: payers.rows.map((p) => ({ payer: p.payer, billedMinor: n(p.billed) })),
    };
  }

  /** R16-7: one row per hospital (organization scope) or branch (hospital scope). */
  async comparison(
    db: Db,
    scope: AnalyticsScopeInfo,
    from: string,
    to: string,
  ): Promise<Dashboard['comparison']> {
    if (scope.type === 'branch') return [];
    const { inB, inR, onDays } = this.where(scope, from, to);
    const r = await db.execute<{ branch: string; m: string; v: string }>(sql`
      SELECT branch_id::text AS branch, 'opd' AS m, count(*) AS v FROM app.encounters
       WHERE ${inB(sql`branch_id`)} AND type = 'opd' AND status NOT IN ('cancelled', 'entered_in_error')
         AND ${onDays(sql`service_date`)} GROUP BY 1
      UNION ALL
      SELECT branch_id::text, 'admissions', count(*) FROM app.admissions
       WHERE ${inB(sql`branch_id`)} AND status <> 'cancelled' AND ${inR(sql`admitted_at`)} GROUP BY 1
      UNION ALL
      SELECT branch_id::text, 'billed', sum(total_minor) FROM app.bills
       WHERE ${inB(sql`branch_id`)} AND status <> 'cancelled' AND ${inR(sql`issued_at`)} GROUP BY 1
      UNION ALL
      SELECT branch_id::text, 'billed', -sum(total_minor) FROM app.credit_notes
       WHERE ${inB(sql`branch_id`)} AND status = 'issued' AND ${inR(sql`issued_at`)} GROUP BY 1
      UNION ALL
      SELECT branch_id::text, 'collected', sum(amount_minor) FROM app.payments
       WHERE ${inB(sql`branch_id`)} AND status = 'received' AND mode <> 'deposit' AND ${inR(sql`received_at`)} GROUP BY 1
      UNION ALL
      SELECT branch_id::text, 'collected', sum(amount_minor) FROM app.deposits
       WHERE ${inB(sql`branch_id`)} AND status = 'received' AND ${inR(sql`received_at`)} GROUP BY 1
      UNION ALL
      SELECT c.branch_id::text, 'collected', sum(s.received_minor) FROM app.claim_settlements s
        JOIN app.claims c ON c.id = s.claim_id
       WHERE ${inB(sql`c.branch_id`)} AND ${onDays(sql`s.settled_on`)} GROUP BY 1
      UNION ALL
      SELECT branch_id::text, 'collected', -sum(amount_minor) FROM app.refunds
       WHERE ${inB(sql`branch_id`)} AND status = 'paid' AND ${inR(sql`paid_at`)} GROUP BY 1`);
    const byHospital = scope.type === 'organization';
    const units = byHospital ? scope.hospitals : scope.branches.map((b) => ({ id: b.id, name: b.name }));
    const unitOf = new Map(scope.branches.map((b) => [b.id, byHospital ? b.hospitalId : b.id]));
    const rows = new Map(
      units.map((u) => [
        u.id,
        { id: u.id, name: u.name, opdVisits: 0, admissions: 0, billedMinor: 0, collectedMinor: 0 },
      ]),
    );
    for (const x of r.rows) {
      const row = rows.get(unitOf.get(x.branch) ?? '');
      if (!row) continue;
      if (x.m === 'opd') row.opdVisits += n(x.v);
      else if (x.m === 'admissions') row.admissions += n(x.v);
      else if (x.m === 'billed') row.billedMinor += n(x.v);
      else row.collectedMinor += n(x.v);
    }
    return [...rows.values()];
  }

  /** CSV of the dashboard: money in rupees, formula-like text neutralised as in the other report exports. */
  toCsv(d: Dashboard): string {
    const text = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
    const value = (v: number | null, unit: string) =>
      v === null ? '' : unit === 'money' ? (v / 100).toFixed(2) : String(v);
    const change = (cur: number | null, prev: number | null) =>
      cur === null || prev === null || prev === 0 ? '' : (((cur - prev) / Math.abs(prev)) * 100).toFixed(1);
    const lines: string[] = [
      [text('Dashboard'), text(d.scope.name), text(`${d.range.from} to ${d.range.to}`)].join(','),
      '',
      [
        'Figure',
        `${d.range.from} to ${d.range.to}`,
        `${d.previousRange.from} to ${d.previousRange.to}`,
        'Change %',
      ]
        .map(text)
        .join(','),
    ];
    for (const f of FIGURE_LABELS) {
      const cur = figureValue(d.current, f.section, f.key);
      const prev = figureValue(d.previous, f.section, f.key);
      lines.push([text(f.label), value(cur, f.unit), value(prev, f.unit), change(cur, prev)].join(','));
    }
    if (d.comparison.length) {
      lines.push('', ['Comparison', 'OPD visits', 'Admissions', 'Billed', 'Collected'].map(text).join(','));
      for (const c of d.comparison)
        lines.push(
          [
            text(c.name),
            c.opdVisits,
            c.admissions,
            value(c.billedMinor, 'money'),
            value(c.collectedMinor, 'money'),
          ].join(','),
        );
    }
    lines.push('', ['Department', 'Billed'].map(text).join(','));
    for (const x of d.byDepartment) lines.push([text(x.name), value(x.billedMinor, 'money')].join(','));
    lines.push('', ['Payer', 'Billed'].map(text).join(','));
    for (const x of d.byPayer) lines.push([text(x.payer), value(x.billedMinor, 'money')].join(','));
    lines.push(
      '',
      [
        text(d.trend.bucket === 'day' ? 'Day' : 'Week from'),
        ...['OPD visits', 'Admissions', 'Collected'].map(text),
      ].join(','),
    );
    for (const p of d.trend.points)
      lines.push([p.date, p.opdVisits, p.admissions, value(p.collectedMinor, 'money')].join(','));
    return `${lines.join('\r\n')}\r\n`;
  }
}
