import type {
  AnalyticsScope,
  Dashboard,
  Figures,
  ReportFrequency,
  ReportSchedule,
  ReportScheduleInput,
} from '@hms/contracts';
import { REPORT_FREQUENCIES } from '@hms/contracts';
import {
  Alert,
  ApiError,
  Badge,
  Button,
  Card,
  Dialog,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  errorMessage,
  formatMoney,
  useAccess,
  useApi,
  useAuth,
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useBranches, useHospitals } from '../lib/data';

/** Phase 16A screens: management dashboard, report library and scheduled reports (R16-1 to R16-9). */

// ------------------------------------------------------------------------------------------------ helpers
const isoToday = () => new Date().toLocaleDateString('en-CA');
const shiftIso = (d: string, days: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const mondayOf = (d: string) => shiftIso(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
const fmtDay = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtDate = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { dateStyle: 'medium', timeZone: 'UTC' });
const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const isEntitlementOff = (err: unknown) =>
  err instanceof ApiError && err.problem.type.endsWith('entitlement-required');

type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'last_month' | 'days90' | 'year' | 'custom';
const PRESETS: { key: Preset; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'days90', label: 'Last 90 days' },
  { key: 'year', label: 'This year' },
  { key: 'custom', label: 'Choose dates' },
];
export function presetRange(p: Exclude<Preset, 'custom'>, today = isoToday()) {
  switch (p) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: shiftIso(today, -1), to: shiftIso(today, -1) };
    case 'week':
      return { from: mondayOf(today), to: today };
    case 'month':
      return { from: `${today.slice(0, 8)}01`, to: today };
    case 'last_month': {
      const to = shiftIso(`${today.slice(0, 8)}01`, -1);
      return { from: `${to.slice(0, 8)}01`, to };
    }
    case 'days90':
      return { from: shiftIso(today, -89), to: today };
    case 'year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
  }
}

type Unit = 'count' | 'money' | 'percent' | 'days' | 'hours';
const SECTIONS: {
  key: keyof Figures;
  title: string;
  figures: { key: string; label: string; unit: Unit }[];
}[] = [
  {
    key: 'activity',
    title: 'Activity',
    figures: [
      { key: 'patientsRegistered', label: 'Patients registered', unit: 'count' },
      { key: 'opdVisits', label: 'OPD visits', unit: 'count' },
      { key: 'emergencyArrivals', label: 'Emergency arrivals', unit: 'count' },
      { key: 'admissions', label: 'Admissions', unit: 'count' },
      { key: 'discharges', label: 'Discharges', unit: 'count' },
      { key: 'averageStayDays', label: 'Average length of stay', unit: 'days' },
      { key: 'bedOccupancyPercent', label: 'Bed occupancy', unit: 'percent' },
      { key: 'surgeriesCompleted', label: 'Surgeries completed', unit: 'count' },
    ],
  },
  {
    key: 'clinical',
    title: 'Clinical services',
    figures: [
      { key: 'labResults', label: 'Laboratory results verified', unit: 'count' },
      { key: 'labMedianTurnaroundHours', label: 'Laboratory median turnaround', unit: 'hours' },
      { key: 'radiologyReports', label: 'Radiology reports verified', unit: 'count' },
      { key: 'prescriptions', label: 'Prescriptions signed', unit: 'count' },
    ],
  },
  {
    key: 'money',
    title: 'Money',
    figures: [
      { key: 'billedMinor', label: 'Billed (net of credit notes)', unit: 'money' },
      { key: 'collectedMinor', label: 'Collected (net of refunds)', unit: 'money' },
      { key: 'patientDueMinor', label: 'Patient dues on these bills', unit: 'money' },
      { key: 'payerDueMinor', label: 'Payer dues on these bills', unit: 'money' },
      { key: 'pharmacySalesMinor', label: 'Pharmacy sales', unit: 'money' },
    ],
  },
  {
    key: 'staff',
    title: 'Staff',
    figures: [
      { key: 'employeesWorking', label: 'Employees working', unit: 'count' },
      { key: 'attendanceRatePercent', label: 'Attendance rate', unit: 'percent' },
      { key: 'leaveDays', label: 'Leave days taken', unit: 'days' },
      { key: 'payrollCostMinor', label: 'Payroll cost (approved runs)', unit: 'money' },
    ],
  },
];
const PAYER_LABEL: Record<string, string> = {
  self: 'Patients (self-pay share)',
  insurer: 'Insurers',
  tpa: 'TPAs',
  corporate: 'Corporates',
  government_scheme: 'Government schemes',
  other: 'Other payers',
};

const show = (v: number | null, unit: Unit) => {
  if (v === null) return '—';
  if (unit === 'money') return formatMoney(v);
  if (unit === 'percent') return `${v}%`;
  if (unit === 'days') return `${v} ${v === 1 ? 'day' : 'days'}`;
  if (unit === 'hours') return `${v} h`;
  return v.toLocaleString('en-IN');
};
const valueOf = (f: Figures, section: keyof Figures, key: string) =>
  (f[section] as Record<string, number | null>)[key] ?? null;

interface ScopeOption {
  key: string;
  type: AnalyticsScope;
  id?: string;
  label: string;
}

/** The organization, hospitals and branches where the user holds a permission (downward only, AN-01). */
function useScopeOptions(permissions: string[]) {
  const access = useAccess();
  const { me } = useAuth();
  const hospitals = useHospitals();
  const branches = useBranches();
  const organizationId = me?.workplace?.tenantId ?? '';
  const allowed = (target: { organizationId: string; hospitalId?: string; branchId?: string }) =>
    !!organizationId && permissions.every((p) => access.can(p, target));
  const options: ScopeOption[] = [];
  if (allowed({ organizationId }))
    options.push({ key: 'organization', type: 'organization', label: 'Whole organization' });
  for (const h of hospitals.data?.data ?? [])
    if (allowed({ organizationId, hospitalId: h.id }))
      options.push({ key: `hospital:${h.id}`, type: 'hospital', id: h.id, label: `Hospital: ${h.name}` });
  for (const b of branches.data?.data ?? [])
    if (allowed({ organizationId, hospitalId: b.hospitalId, branchId: b.id }))
      options.push({ key: `branch:${b.id}`, type: 'branch', id: b.id, label: `Branch: ${b.name}` });
  return {
    options,
    loading: hospitals.isLoading || branches.isLoading,
    error: hospitals.error ?? branches.error,
  };
}

function ScopeSelect({
  options,
  value,
  onChange,
}: {
  options: ScopeOption[];
  value: string;
  onChange: (key: string) => void;
}) {
  return (
    <Field label="Show figures for">
      {(f) => (
        <Select {...f} value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

// ------------------------------------------------------------------------------------------------ dashboard
function Kpi({
  label,
  value,
  previous,
  unit,
}: {
  label: string;
  value: number | null;
  previous: number | null;
  unit: Unit;
}) {
  let change = 'No figure for the previous period';
  if (value !== null && previous !== null) {
    if (previous === 0) change = value === 0 ? 'Same as the previous period' : 'None in the previous period';
    else {
      const pct = ((value - previous) / Math.abs(previous)) * 100;
      change =
        Math.abs(pct) < 0.05
          ? 'Same as the previous period'
          : `${pct > 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(1)}% on the previous period (${show(previous, unit)})`;
    }
  }
  return (
    <div className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200" data-testid={`kpi-${label}`}>
      <p className="text-sm text-slate-600">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{show(value, unit)}</p>
      <p className="mt-1 text-xs text-slate-500">{change}</p>
    </div>
  );
}

type Series = 'opdVisits' | 'admissions' | 'collectedMinor';
const SERIES: { key: Series; label: string; unit: Unit }[] = [
  { key: 'opdVisits', label: 'OPD visits', unit: 'count' },
  { key: 'admissions', label: 'Admissions', unit: 'count' },
  { key: 'collectedMinor', label: 'Collected', unit: 'money' },
];

/** Bars for one series; each bar has its value on hover, and the same figures can be shown as a table. */
function TrendChart({ trend, series }: { trend: Dashboard['trend']; series: (typeof SERIES)[number] }) {
  const points = trend.points;
  const values = points.map((p) => p[series.key]);
  const max = Math.max(...values, 0);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const W = 720;
  const H = 220;
  const pad = { l: 8, r: 8, t: 16, b: 24 };
  const bw = (W - pad.l - pad.r) / Math.max(points.length, 1);
  const y = (v: number) => pad.t + ((max - v) / span) * (H - pad.t - pad.b);
  const when = (d: string) => (trend.bucket === 'week' ? `Week from ${fmtDay(d)}` : fmtDay(d));
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-56 w-full"
      role="img"
      aria-label={`${series.label} per ${trend.bucket}, highest ${show(max, series.unit)}`}
    >
      <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} stroke="#cbd5e1" />
      <text x={pad.l} y={10} className="fill-slate-500" fontSize="11">
        Highest: {show(max, series.unit)}
      </text>
      {points.map((p, i) => {
        const v = p[series.key];
        const h = Math.abs(y(v) - y(0));
        return (
          <rect
            key={p.date}
            x={pad.l + i * bw + bw * 0.15}
            y={v >= 0 ? y(v) : y(0)}
            width={Math.max(bw * 0.7, 1)}
            height={v === 0 ? 0 : Math.max(h, 1)}
            rx={Math.min(3, bw * 0.2)}
            className={v >= 0 ? 'fill-teal-600' : 'fill-rose-500'}
          >
            <title>{`${when(p.date)}: ${show(v, series.unit)}`}</title>
          </rect>
        );
      })}
      {points.length > 0 && (
        <>
          <text x={pad.l} y={H - 6} className="fill-slate-500" fontSize="11">
            {when(points[0]!.date)}
          </text>
          <text x={W - pad.r} y={H - 6} textAnchor="end" className="fill-slate-500" fontSize="11">
            {when(points[points.length - 1]!.date)}
          </text>
        </>
      )}
    </svg>
  );
}

/** R16-1 to R16-7: figures of a scope and range against the range before, trend, comparison and splits. */
export function AnalyticsPage() {
  const api = useApi();
  const scopes = useScopeOptions(['analytics:view']);
  const [scopeKey, setScopeKey] = useState('');
  const [preset, setPreset] = useState<Preset>('month');
  const [range, setRange] = useState(presetRange('month'));
  const [series, setSeries] = useState<Series>('opdVisits');
  const [asTable, setAsTable] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  useEffect(() => {
    if (!scopeKey && scopes.options[0]) setScopeKey(scopes.options[0].key);
  }, [scopeKey, scopes.options]);
  const scope = scopes.options.find((o) => o.key === scopeKey);
  const query = {
    scopeType: scope?.type ?? 'organization',
    ...(scope?.id && { scopeId: scope.id }),
    ...range,
  };
  const valid = !!scope && !!range.from && !!range.to && range.to >= range.from;
  const dashboard = useQuery({
    queryKey: ['analytics', query],
    queryFn: () => api.get<Dashboard>('/api/v1/analytics/dashboard', query),
    enabled: valid,
  });
  const choosePreset = (p: Preset) => {
    setPreset(p);
    if (p !== 'custom') setRange(presetRange(p));
  };
  const download = async () => {
    setDownloadError('');
    try {
      const qs = new URLSearchParams({ ...query, format: 'csv' });
      const blob = await api.blob(`/api/v1/analytics/dashboard?${qs}`);
      const url = URL.createObjectURL(new Blob([blob], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `dashboard-${range.from}-to-${range.to}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setDownloadError(errorMessage(err));
    }
  };

  if (scopes.error) return <Alert>{errorMessage(scopes.error)}</Alert>;
  if (scopes.loading) return <Loading />;
  if (!scopes.options.length)
    return (
      <>
        <PageHeader title="Analytics" />
        <Alert tone="info">
          You can see the dashboard of a branch, hospital or the organization only where you hold analytics
          access.
        </Alert>
      </>
    );
  const d = dashboard.data;
  const chosen = SERIES.find((s) => s.key === series)!;
  return (
    <>
      <PageHeader
        title="Analytics"
        description="Figures are computed from issued records when you open them, and compared with the period just before. No patient details are shown."
        actions={
          <Button variant="secondary" onClick={download} disabled={!d}>
            Download CSV
          </Button>
        }
      />
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-72">
            <ScopeSelect options={scopes.options} value={scopeKey} onChange={setScopeKey} />
          </div>
          <div className="w-48">
            <Field label="Period">
              {(f) => (
                <Select {...f} value={preset} onChange={(e) => choosePreset(e.target.value as Preset)}>
                  {PRESETS.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="w-44">
            <Field label="From">
              {(f) => (
                <Input
                  {...f}
                  type="date"
                  value={range.from}
                  onChange={(e) => {
                    setPreset('custom');
                    setRange((r) => ({ ...r, from: e.target.value }));
                  }}
                />
              )}
            </Field>
          </div>
          <div className="w-44">
            <Field label="To">
              {(f) => (
                <Input
                  {...f}
                  type="date"
                  value={range.to}
                  onChange={(e) => {
                    setPreset('custom');
                    setRange((r) => ({ ...r, to: e.target.value }));
                  }}
                />
              )}
            </Field>
          </div>
        </div>
        {d && (
          <p className="mt-3 text-sm text-slate-600">
            {d.scope.name}: {fmtDate(d.range.from)} to {fmtDate(d.range.to)} ({d.range.days}{' '}
            {d.range.days === 1 ? 'day' : 'days'}), compared with {fmtDate(d.previousRange.from)} to{' '}
            {fmtDate(d.previousRange.to)}.
          </p>
        )}
      </Card>
      {downloadError && <Alert>{downloadError}</Alert>}
      {!valid && <Alert tone="warning">Choose a start date on or before the end date.</Alert>}
      {dashboard.error &&
        (isEntitlementOff(dashboard.error) ? (
          <Alert tone="info">Analytics is not part of your organization's plan.</Alert>
        ) : (
          <Alert>{errorMessage(dashboard.error)}</Alert>
        ))}
      {dashboard.isLoading && valid && <Loading />}
      {d && (
        <>
          {SECTIONS.map((s) => (
            <section key={s.key} className="space-y-2 pt-2" aria-labelledby={`section-${s.key}`}>
              <h2 id={`section-${s.key}`} className="text-base font-semibold text-slate-900">
                {s.title}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {s.figures
                  .filter(
                    (f) =>
                      !(
                        s.key === 'staff' &&
                        f.key === 'payrollCostMinor' &&
                        d.current.staff.payrollCostMinor === null
                      ),
                  )
                  .map((f) => (
                    <Kpi
                      key={f.key}
                      label={f.label}
                      unit={f.unit}
                      value={valueOf(d.current, s.key, f.key)}
                      previous={valueOf(d.previous, s.key, f.key)}
                    />
                  ))}
              </div>
            </section>
          ))}
          <Card
            title={`Trend (${d.trend.bucket === 'day' ? 'daily' : 'weekly'})`}
            actions={
              <div className="flex items-center gap-2">
                <Select
                  aria-label="Figure to chart"
                  value={series}
                  onChange={(e) => setSeries(e.target.value as Series)}
                >
                  {SERIES.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </Select>
                <Button variant="ghost" className="whitespace-nowrap" onClick={() => setAsTable((v) => !v)}>
                  {asTable ? 'Show chart' : 'Show as table'}
                </Button>
              </div>
            }
          >
            {asTable ? (
              <Table
                rows={d.trend.points}
                rowKey={(p) => p.date}
                columns={[
                  { header: d.trend.bucket === 'week' ? 'Week from' : 'Day', cell: (p) => fmtDate(p.date) },
                  { header: 'OPD visits', cell: (p) => p.opdVisits },
                  { header: 'Admissions', cell: (p) => p.admissions },
                  { header: 'Collected', cell: (p) => formatMoney(p.collectedMinor) },
                ]}
              />
            ) : (
              <TrendChart trend={d.trend} series={chosen} />
            )}
          </Card>
          {d.comparison.length > 0 && (
            <Card title={d.scope.type === 'organization' ? 'Hospitals compared' : 'Branches compared'}>
              <Table
                rows={d.comparison}
                rowKey={(r) => r.id}
                columns={[
                  { header: d.scope.type === 'organization' ? 'Hospital' : 'Branch', cell: (r) => r.name },
                  { header: 'OPD visits', cell: (r) => r.opdVisits.toLocaleString('en-IN') },
                  { header: 'Admissions', cell: (r) => r.admissions.toLocaleString('en-IN') },
                  { header: 'Billed', cell: (r) => formatMoney(r.billedMinor) },
                  { header: 'Collected', cell: (r) => formatMoney(r.collectedMinor) },
                ]}
              />
            </Card>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Billed by department">
              <Table
                rows={d.byDepartment}
                rowKey={(r) => `${r.id ?? ''}${r.name}`}
                empty="Nothing billed in this period."
                columns={[
                  { header: 'Department', cell: (r) => r.name },
                  { header: 'Billed', cell: (r) => formatMoney(r.billedMinor) },
                ]}
              />
            </Card>
            <Card title="Billed by who pays">
              <Table
                rows={d.byPayer}
                rowKey={(r) => r.payer}
                empty="Nothing billed in this period."
                columns={[
                  { header: 'Paid by', cell: (r) => PAYER_LABEL[r.payer] ?? r.payer },
                  { header: 'Billed', cell: (r) => formatMoney(r.billedMinor) },
                ]}
              />
            </Card>
          </div>
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ report library
const LIBRARY: { title: string; to: string; permissions: string[]; reports: string }[] = [
  {
    title: 'Management dashboard',
    to: '/analytics',
    permissions: ['analytics:view'],
    reports: 'Activity, clinical services, money and staff figures with trend and comparison; CSV download.',
  },
  {
    title: 'Finance reports',
    to: '/finance-reports',
    permissions: ['finance_report:view'],
    reports:
      'Collection by mode and cashier, bills, credit notes, refunds, outstanding bills, GST summary, deposits.',
  },
  {
    title: 'Stock reports',
    to: '/stock-reports',
    permissions: ['stock:view'],
    reports: 'Stock position, expiry, movement, consumption and purchase registers.',
  },
  {
    title: 'IPD reports',
    to: '/ipd-reports',
    permissions: ['ipd:view'],
    reports: 'Census, admissions and discharges, bed occupancy, length of stay.',
  },
  {
    title: 'Insurance reports',
    to: '/insurance',
    permissions: ['insurance:view'],
    reports:
      'Pre-authorizations, claims, receivables by payer, settlements (Reports tab of the insurance desk).',
  },
  {
    title: 'Attendance',
    to: '/attendance',
    permissions: ['attendance:manage'],
    reports: 'Month sheet per branch with present, absent, half-day, leave and loss-of-pay days.',
  },
  {
    title: 'Payroll registers',
    to: '/payroll',
    permissions: ['payroll:view'],
    reports: 'Payroll runs by branch and month with payslips and PDFs.',
  },
  {
    title: 'Medical records',
    to: '/medical-records',
    permissions: ['mrd:view'],
    reports: 'Record deficiencies and completion.',
  },
  {
    title: 'Audit log',
    to: '/audit',
    permissions: ['audit:view'],
    reports: 'Who did what and when, with filters.',
  },
];

/** R16-8: every report the user may open, in one place. */
export function ReportLibraryPage() {
  const access = useAccess();
  const visible = LIBRARY.filter((r) => r.permissions.some((p) => access.has(p)));
  return (
    <>
      <PageHeader
        title="Report library"
        description="Reports you can open. Each one is computed when you run it and can be downloaded as CSV."
      />
      {visible.length ? (
        <div className="grid gap-3 md:grid-cols-2">
          {visible.map((r) => (
            <Card
              key={r.to}
              title={r.title}
              actions={
                <Link to={r.to} className="text-sm font-medium text-teal-700 hover:underline">
                  Open
                </Link>
              }
            >
              <p className="text-sm text-slate-600">{r.reports}</p>
            </Card>
          ))}
        </div>
      ) : (
        <Alert tone="info">You do not have access to any reports.</Alert>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ scheduled reports
const FREQUENCY_LABEL: Record<ReportFrequency, string> = {
  daily: 'Daily (yesterday)',
  weekly: 'Weekly on Monday (previous week)',
  monthly: 'Monthly on the 1st (previous month)',
};
const splitEmails = (s: string) =>
  s
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);

function ScheduleDialog({
  open,
  onClose,
  schedule,
  options,
}: {
  open: boolean;
  onClose: () => void;
  schedule: ReportSchedule | null;
  options: ScopeOption[];
}) {
  const api = useApi();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [scopeKey, setScopeKey] = useState('');
  const [frequency, setFrequency] = useState<ReportFrequency>('weekly');
  const [recipients, setRecipients] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!open) return;
    setName(schedule?.name ?? '');
    setScopeKey(
      schedule
        ? schedule.scope.type === 'organization'
          ? 'organization'
          : `${schedule.scope.type}:${schedule.scope.id}`
        : (options[0]?.key ?? ''),
    );
    setFrequency(schedule?.frequency ?? 'weekly');
    setRecipients(schedule?.recipients.join('\n') ?? '');
    setErrors({});
  }, [open, schedule, options]);
  const save = useMutation({
    mutationFn: () => {
      const list = splitEmails(recipients);
      if (schedule)
        return api.request<ReportSchedule>(`/api/v1/report-schedules/${schedule.id}`, {
          method: 'PATCH',
          body: { name, frequency, recipients: list },
          version: schedule.version,
        });
      const scope = options.find((o) => o.key === scopeKey);
      const body: ReportScheduleInput = {
        name,
        scopeType: scope?.type ?? 'organization',
        ...(scope?.id && { scopeId: scope.id }),
        frequency,
        recipients: list,
      };
      return api.request<ReportSchedule>('/api/v1/report-schedules', { method: 'POST', body });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['report-schedules'] });
      onClose();
    },
    onError: (err) => setErrors(err instanceof ApiError ? err.fieldErrors() : {}),
  });
  const recipientError = Object.entries(errors).find(([k]) => k.startsWith('recipients'))?.[1];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={schedule ? 'Change scheduled report' : 'New scheduled report'}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Name" error={errors.name}>
          {(f) => <Input {...f} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        {schedule ? (
          <p className="text-sm text-slate-600">Figures for: {schedule.scope.name}</p>
        ) : (
          <ScopeSelect options={options} value={scopeKey} onChange={setScopeKey} />
        )}
        <Field label="How often" error={errors.frequency}>
          {(f) => (
            <Select
              {...f}
              value={frequency}
              onChange={(e) => setFrequency(e.target.value as ReportFrequency)}
            >
              {REPORT_FREQUENCIES.map((k) => (
                <option key={k} value={k}>
                  {FREQUENCY_LABEL[k]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label="Send to"
          error={recipientError}
          hint="Email addresses, one per line or separated by commas (up to 20). Reports carry figures only, no patient details."
        >
          {({ invalid, ...f }) => (
            <textarea
              {...f}
              aria-invalid={invalid || undefined}
              rows={4}
              className="block w-full rounded-md border-0 px-3 py-2 text-sm ring-1 ring-inset ring-slate-300 focus:ring-2 focus:ring-teal-600"
              value={recipients}
              onChange={(e) => setRecipients(e.target.value)}
            />
          )}
        </Field>
        {save.error && !Object.keys(errors).length && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={save.isPending}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function SendsDialog({ schedule, onClose }: { schedule: ReportSchedule | null; onClose: () => void }) {
  const api = useApi();
  const sends = useQuery({
    queryKey: ['report-sends', schedule?.id],
    queryFn: () =>
      api.get<{ data: { id: string; from: string; to: string; recipients: string[]; sentAt: string }[] }>(
        `/api/v1/report-schedules/${schedule!.id}/sends`,
      ),
    enabled: !!schedule,
  });
  return (
    <Dialog open={!!schedule} onClose={onClose} title={`Reports sent: ${schedule?.name ?? ''}`} wide>
      {sends.error && <Alert>{errorMessage(sends.error)}</Alert>}
      {sends.isLoading ? (
        <Loading />
      ) : (
        <Table
          rows={sends.data?.data ?? []}
          rowKey={(s) => s.id}
          empty="Nothing has been sent yet."
          columns={[
            { header: 'Sent', cell: (s) => fmtTime(s.sentAt) },
            {
              header: 'Period',
              cell: (s) => (s.from === s.to ? fmtDate(s.from) : `${fmtDate(s.from)} to ${fmtDate(s.to)}`),
            },
            { header: 'Recipients', cell: (s) => s.recipients.join(', ') },
          ]}
        />
      )}
      <div className="mt-4 flex justify-end">
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}

/** R16-9: the dashboard by email, daily, weekly or monthly; paused, resumed and sent on request. */
export function ScheduledReportsPage() {
  const api = useApi();
  const qc = useQueryClient();
  const scopes = useScopeOptions(['analytics:view', 'report_schedule:manage']);
  const [editing, setEditing] = useState<ReportSchedule | null>(null);
  const [creating, setCreating] = useState(false);
  const [history, setHistory] = useState<ReportSchedule | null>(null);
  const [notice, setNotice] = useState('');
  const list = useQuery({
    queryKey: ['report-schedules'],
    queryFn: () => api.get<{ data: ReportSchedule[] }>('/api/v1/report-schedules'),
  });
  const toggle = useMutation({
    mutationFn: (s: ReportSchedule) =>
      api.request<ReportSchedule>(`/api/v1/report-schedules/${s.id}`, {
        method: 'PATCH',
        body: { isActive: !s.isActive },
        version: s.version,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['report-schedules'] }),
  });
  const send = useMutation({
    mutationFn: (s: ReportSchedule) =>
      api.request<{ from: string; to: string; recipients: string[] }>(
        `/api/v1/report-schedules/${s.id}/send`,
        {
          method: 'POST',
        },
      ),
    onSuccess: async (r) => {
      setNotice(
        `Sent the report for ${r.from === r.to ? fmtDate(r.from) : `${fmtDate(r.from)} to ${fmtDate(r.to)}`} to ${r.recipients.length} ${r.recipients.length === 1 ? 'address' : 'addresses'}.`,
      );
      await qc.invalidateQueries({ queryKey: ['report-schedules'] });
      await qc.invalidateQueries({ queryKey: ['report-sends'] });
    },
  });
  if (list.error)
    return isEntitlementOff(list.error) ? (
      <Alert tone="info">Analytics is not part of your organization's plan.</Alert>
    ) : (
      <Alert>{errorMessage(list.error)}</Alert>
    );
  if (list.isLoading || scopes.loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Scheduled reports"
        description="The dashboard of a branch, hospital or the organization, emailed at 07:00 with a CSV attached."
        actions={
          <Button onClick={() => setCreating(true)} disabled={!scopes.options.length}>
            New scheduled report
          </Button>
        }
      />
      {notice && <Alert tone="success">{notice}</Alert>}
      {(toggle.error || send.error) && <Alert>{errorMessage(toggle.error ?? send.error)}</Alert>}
      <Card>
        <Table
          rows={list.data?.data ?? []}
          rowKey={(s) => s.id}
          empty="No scheduled reports yet."
          columns={[
            { header: 'Name', cell: (s) => s.name },
            { header: 'Figures for', cell: (s) => s.scope.name },
            { header: 'How often', cell: (s) => FREQUENCY_LABEL[s.frequency] },
            { header: 'Send to', cell: (s) => s.recipients.join(', ') },
            { header: 'Next', cell: (s) => (s.isActive ? fmtTime(s.nextRunAt) : '—') },
            { header: 'Last sent', cell: (s) => (s.lastSentAt ? fmtTime(s.lastSentAt) : 'Never') },
            {
              header: 'Status',
              cell: (s) => (
                <Badge tone={s.isActive ? 'success' : 'neutral'}>{s.isActive ? 'Active' : 'Paused'}</Badge>
              ),
            },
            {
              header: '',
              cell: (s) => (
                <div className="flex flex-wrap justify-end gap-1">
                  <Button variant="ghost" onClick={() => setEditing(s)}>
                    Change
                  </Button>
                  <Button
                    variant="ghost"
                    busy={toggle.isPending && toggle.variables?.id === s.id}
                    onClick={() => toggle.mutate(s)}
                  >
                    {s.isActive ? 'Pause' : 'Resume'}
                  </Button>
                  <Button
                    variant="ghost"
                    busy={send.isPending && send.variables?.id === s.id}
                    onClick={() => send.mutate(s)}
                  >
                    Send now
                  </Button>
                  <Button variant="ghost" onClick={() => setHistory(s)}>
                    History
                  </Button>
                </div>
              ),
            },
          ]}
        />
      </Card>
      <ScheduleDialog
        open={creating || !!editing}
        schedule={editing}
        options={scopes.options}
        onClose={() => {
          setCreating(false);
          setEditing(null);
        }}
      />
      <SendsDialog schedule={history} onClose={() => setHistory(null)} />
    </>
  );
}
