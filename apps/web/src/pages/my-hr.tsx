import type { LeaveRequest, Payslip } from '@hms/contracts';
import {
  Alert,
  ApiError,
  Badge,
  Button,
  Card,
  DescriptionList,
  Dialog,
  errorMessage,
  Field,
  formatMoney,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  useAccess,
  useApi,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  ATTENDANCE_STATUS,
  CREDENTIAL_KIND,
  CREDENTIAL_STATE,
  day,
  days,
  EMPLOYMENT_TYPE,
  hhmm,
  minutes,
  MONTHS,
  MyAttendance,
  MyEmployee,
  MyLeave,
  MyPayslips,
  MyRoster,
  period,
  small,
  useBranchTimeZone,
  weekdayDay,
} from '../lib/hr';
import { addDays, browserToday } from '../lib/time';
import { BalanceTable, LeaveRequests, LeaveTable } from './hr';
import { DialogForm } from './ipd';
import { PayslipView } from './payroll';
import { usePdf } from './prescribing';

/**
 * Staff self-service (R15-66): one's own employee record, roster, attendance, leave balances and requests, and the
 * payslips of approved payroll runs (HR-03).
 */
export function MyHrPage() {
  const api = useApi();
  const access = useAccess();
  const q = useQuery({
    queryKey: ['my-hr', 'employee'],
    queryFn: () => api.get<MyEmployee>('/api/v1/me/hr/employee'),
  });
  if (q.isError)
    return (
      <>
        <PageHeader title="My HR" />
        {q.error instanceof ApiError && q.error.problem.type.endsWith('entitlement-required') ? (
          <Alert tone="info">HR is not part of your organization's subscription.</Alert>
        ) : (
          <Alert>{errorMessage(q.error)}</Alert>
        )}
      </>
    );
  if (!q.data) return <Loading />;
  const { employee: e, credentials } = q.data;
  if (!e)
    return (
      <>
        <PageHeader title="My HR" />
        <Alert tone="info">
          HR has not set up your employee record yet. Once they have, your roster, attendance, leave and
          payslips appear here.
        </Alert>
      </>
    );
  return (
    <>
      <PageHeader title="My HR" description={`${e.name} · ${e.number} · ${e.designation}`} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="My details">
          <DescriptionList
            items={[
              ['Employee number', e.number],
              ['Designation', e.designation],
              ['Department', e.department?.name ?? null],
              ['Branch', e.branch.name],
              ['Employment type', EMPLOYMENT_TYPE[e.employmentType]],
              ['Joined', day(e.joinedOn)],
              ['Reports to', e.reportsTo?.name ?? null],
              ['Bank account', e.bank ? `•••• ${e.bank.accountLast4}` : null],
            ]}
          />
          {credentials.length > 0 && (
            <div className="mt-5">
              <h3 className="mb-2 text-sm font-semibold text-slate-800">Registrations and licences</h3>
              <Table
                rows={credentials}
                rowKey={(c) => c.id}
                columns={[
                  {
                    header: 'Credential',
                    cell: (c) =>
                      `${c.title} · ${[CREDENTIAL_KIND[c.kind], c.number].filter(Boolean).join(' ')}`,
                  },
                  { header: 'Expires', cell: (c) => day(c.expiresOn) },
                  {
                    header: 'State',
                    cell: (c) => (
                      <Badge tone={CREDENTIAL_STATE[c.state][1]}>{CREDENTIAL_STATE[c.state][0]}</Badge>
                    ),
                  },
                ]}
              />
            </div>
          )}
        </Card>
        <MyRosterCard />
        {/* Reporting managers decide their team's leave here; leave approvers use the Leave page (M6). */}
        {!access.has('leave:approve') && (
          <div className="lg:col-span-2">
            <LeaveRequests
              branchId={e.branch.id}
              status="pending"
              title="Leave requests of my team"
              hideWhenEmpty
            />
          </div>
        )}
        <div className="lg:col-span-2">
          <MyLeaveCard />
        </div>
        <div className="lg:col-span-2">
          <MyAttendanceCard branchId={e.branch.id} />
        </div>
        <div className="lg:col-span-2">
          <MyPayslipsCard />
        </div>
      </div>
    </>
  );
}

function MyRosterCard() {
  const api = useApi();
  const from = browserToday();
  const to = addDays(from, 13);
  const q = useQuery({
    queryKey: ['my-hr', 'roster', from],
    queryFn: () => api.get<MyRoster>('/api/v1/me/hr/roster', { from, to }),
  });
  const byDate = new Map((q.data?.entries ?? []).map((r) => [r.date, r]));
  return (
    <Card title="My roster for the next two weeks">
      {q.isError && <Alert>{errorMessage(q.error)}</Alert>}
      {!q.data ? (
        !q.isError && <Loading />
      ) : (
        <ul className="grid grid-cols-2 gap-2 text-sm">
          {Array.from({ length: 14 }, (_, i) => addDays(from, i)).map((d) => {
            const r = byDate.get(d);
            return (
              <li key={d} className="flex justify-between gap-2 rounded-md bg-slate-50 px-3 py-1.5">
                <span className="text-slate-600">{weekdayDay(d)}</span>
                <span className={r ? 'font-medium text-slate-900' : 'text-slate-400'}>
                  {r ? (r.weeklyOff ? 'Weekly off' : `${r.shift?.code} · ${r.shift?.name}`) : 'Not planned'}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function MyAttendanceCard({ branchId }: { branchId: string }) {
  const api = useApi();
  const tz = useBranchTimeZone(branchId);
  const today = browserToday();
  const [ym, setYm] = useState({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) });
  const q = useQuery({
    queryKey: ['my-hr', 'attendance', ym.year, ym.month],
    queryFn: () => api.get<MyAttendance>('/api/v1/me/hr/attendance', ym),
  });
  const c = q.data?.counts;
  return (
    <Card
      title={`My attendance in ${period(ym.year, ym.month)}`}
      actions={
        <span className="flex gap-2">
          <Select
            aria-label="Month"
            className="w-40 py-1 text-xs"
            value={ym.month}
            onChange={(e) => setYm({ ...ym, month: Number(e.target.value) })}
          >
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Year"
            className="w-24 py-1 text-xs"
            value={ym.year}
            onChange={(e) => setYm({ ...ym, year: Number(e.target.value) })}
          >
            {[ym.year - 1, ym.year, ym.year + 1].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
        </span>
      }
    >
      {q.isError && <Alert>{errorMessage(q.error)}</Alert>}
      {!q.data || !c ? (
        !q.isError && <Loading />
      ) : (
        <>
          <p className="mb-3 text-sm text-slate-700">
            Present {c.present} · half days {c.halfDay} · absent {c.absent} · leave {c.leave} · weekly off{' '}
            {c.weeklyOff} · holidays {c.holiday} · not marked {c.unmarked}
            {c.lateDays ? ` · late on ${days(c.lateDays)}` : ''}
            {c.overtimeMinutes ? ` · overtime ${minutes(c.overtimeMinutes)}` : ''}
          </p>
          <Table
            rows={q.data.data}
            rowKey={(r) => r.id}
            empty="No attendance marked in this month."
            columns={[
              { header: 'Date', cell: (r) => day(r.date) },
              {
                header: 'Status',
                cell: (r) => (
                  <Badge tone={ATTENDANCE_STATUS[r.status][1]}>{ATTENDANCE_STATUS[r.status][0]}</Badge>
                ),
              },
              { header: 'In', cell: (r) => hhmm(r.inAt, tz) || '—' },
              { header: 'Out', cell: (r) => hhmm(r.outAt, tz) || '—' },
              { header: 'Late', cell: (r) => (r.lateMinutes ? minutes(r.lateMinutes) : '—') },
              { header: 'Overtime', cell: (r) => (r.overtimeMinutes ? minutes(r.overtimeMinutes) : '—') },
            ]}
          />
        </>
      )}
    </Card>
  );
}

function MyLeaveCard() {
  const api = useApi();
  const qc = useQueryClient();
  const today = browserToday();
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  const [requesting, setRequesting] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const q = useQuery({
    queryKey: ['my-hr', 'leave', year],
    queryFn: () => api.get<MyLeave>('/api/v1/me/hr/leave', { year }),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['my-hr', 'leave'] });
  const cancel = async (r: LeaveRequest) => {
    setBusy(r.id);
    setError('');
    try {
      await api.post(`/api/v1/me/hr/leave-requests/${r.id}/cancel`, {}, { version: r.version });
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  };
  return (
    <Card
      title="My leave"
      actions={
        <span className="flex items-center gap-2">
          <Select
            aria-label="Leave year"
            className="w-24 py-1 text-xs"
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
          >
            {[year - 1, year, year + 1].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
          <Button className={`${small} whitespace-nowrap`} onClick={() => setRequesting(true)}>
            Request leave
          </Button>
        </span>
      }
    >
      {q.isError && <Alert>{errorMessage(q.error)}</Alert>}
      {error && (
        <div className="mb-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {!q.data ? (
        !q.isError && <Loading />
      ) : (
        <div className="grid gap-5">
          <BalanceTable balances={q.data.balances} />
          <div>
            <h3 className="mb-2 text-sm font-semibold text-slate-800">My requests</h3>
            <LeaveTable
              rows={q.data.requests}
              showEmployee={false}
              actions={(r) =>
                // Approved leave can be given back only before it starts.
                (r.status === 'pending' || (r.status === 'approved' && r.from > today)) && (
                  <Button
                    variant="secondary"
                    className={small}
                    busy={busy === r.id}
                    onClick={() => void cancel(r)}
                  >
                    Cancel
                  </Button>
                )
              }
            />
          </div>
        </div>
      )}
      {requesting && q.data && (
        <RequestLeaveDialog
          types={q.data.leaveTypes}
          balances={q.data.balances}
          onClose={() => setRequesting(false)}
          onDone={refresh}
        />
      )}
    </Card>
  );
}

function RequestLeaveDialog({
  types,
  balances,
  onClose,
  onDone,
}: {
  types: MyLeave['leaveTypes'];
  balances: MyLeave['balances'];
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const today = browserToday();
  const [v, setV] = useState({ leaveTypeId: '', from: today, to: today, halfDay: false, reason: '' });
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));
  const balance = balances.data.find((b) => b.leaveType.id === v.leaveTypeId);
  return (
    <DialogForm
      title="Request leave"
      action="Send request"
      disabled={!v.leaveTypeId || v.reason.trim().length < 3}
      onClose={onClose}
      onSubmit={async () => {
        await api.post('/api/v1/me/hr/leave-requests', {
          leaveTypeId: v.leaveTypeId,
          from: v.from,
          to: v.halfDay ? v.from : v.to,
          halfDay: v.halfDay,
          reason: v.reason.trim(),
        });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field
              label="Leave type"
              error={errors.leaveTypeId}
              hint={
                balance?.tracked && balances.year === Number(v.from.slice(0, 4))
                  ? `Balance: ${days(balance.balance)}, of which ${days(balance.pending)} requested and waiting.`
                  : undefined
              }
            >
              {(f) => (
                <Select {...f} value={v.leaveTypeId} onChange={(e) => set({ leaveTypeId: e.target.value })}>
                  <option value="">Choose a leave type</option>
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.isPaid ? '' : ' (unpaid)'}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Field label="From" error={errors.from}>
            {(f) => (
              <Input
                {...f}
                type="date"
                value={v.from}
                onChange={(e) =>
                  set({ from: e.target.value, to: v.to < e.target.value ? e.target.value : v.to })
                }
              />
            )}
          </Field>
          <Field label="To" error={errors.to}>
            {(f) => (
              <Input
                {...f}
                type="date"
                value={v.halfDay ? v.from : v.to}
                disabled={v.halfDay}
                onChange={(e) => set({ to: e.target.value })}
              />
            )}
          </Field>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input
              type="checkbox"
              checked={v.halfDay}
              onChange={(e) => set({ halfDay: e.target.checked, to: v.from })}
            />
            Half day (one day only)
          </label>
          <div className="sm:col-span-2">
            <Field label="Reason" error={errors.reason}>
              {(f) => <Input {...f} value={v.reason} onChange={(e) => set({ reason: e.target.value })} />}
            </Field>
          </div>
        </div>
      )}
    </DialogForm>
  );
}

function MyPayslipsCard() {
  const api = useApi();
  const pdf = usePdf();
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['my-hr', 'payslips'],
    queryFn: () => api.get<MyPayslips>('/api/v1/me/hr/payslips'),
  });
  const slip = useQuery({
    queryKey: ['my-hr', 'payslip', open],
    queryFn: () => api.get<Payslip>(`/api/v1/me/hr/payslips/${open}`),
    enabled: !!open,
  });
  return (
    <Card title="My payslips">
      {q.isError && <Alert>{errorMessage(q.error)}</Alert>}
      {pdf.error && <Alert>{pdf.error}</Alert>}
      {!q.data ? (
        !q.isError && <Loading />
      ) : (
        <Table
          rows={q.data.data}
          rowKey={(p) => p.id}
          empty="No payslips yet. They appear here once payroll for a month is approved."
          columns={[
            { header: 'Month', cell: (p) => period(p.year, p.month) },
            { header: 'Paid days', cell: (p) => `${p.paidDays} of ${p.daysInMonth}` },
            { header: 'Gross', cell: (p) => formatMoney(p.grossMinor), className: 'text-right' },
            { header: 'Deductions', cell: (p) => formatMoney(p.deductionsMinor), className: 'text-right' },
            { header: 'Net pay', cell: (p) => formatMoney(p.netMinor), className: 'text-right font-medium' },
            {
              header: '',
              cell: (p) => (
                <span className="flex gap-1">
                  <Button
                    variant="secondary"
                    className={small}
                    aria-label={`Payslip for ${period(p.year, p.month)}`}
                    onClick={() => setOpen(p.id)}
                  >
                    View
                  </Button>
                  <Button
                    variant="secondary"
                    className={small}
                    aria-label={`Payslip PDF for ${period(p.year, p.month)}`}
                    onClick={() => void pdf.open(`/api/v1/me/hr/payslips/${p.id}/pdf`)}
                  >
                    PDF
                  </Button>
                </span>
              ),
            },
          ]}
        />
      )}
      <Dialog
        open={!!open}
        title={slip.data ? `My payslip for ${period(slip.data.year, slip.data.month)}` : 'My payslip'}
        onClose={() => setOpen(null)}
        wide
      >
        {slip.isError && <Alert>{errorMessage(slip.error)}</Alert>}
        {!slip.data ? (
          !slip.isError && <Loading />
        ) : (
          <PayslipView
            payslip={slip.data}
            onPdf={() => void pdf.open(`/api/v1/me/hr/payslips/${slip.data!.id}/pdf`)}
          />
        )}
      </Dialog>
    </Card>
  );
}
