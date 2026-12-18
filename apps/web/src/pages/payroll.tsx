import type { Employee, PayrollRun, Payslip } from '@hms/contracts';
import {
  Alert,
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
  toMinor,
  useAccess,
  useApi,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import {
  fromBasisPoints,
  moneyInput,
  MONTHS,
  PAYROLL_STATUS,
  PayrollRunDetail,
  PayStructure,
  period,
  small,
  toBasisPoints,
  usePayComponents,
} from '../lib/hr';
import { browserToday } from '../lib/time';
import { BranchPicker, useBranchChoice } from './appointments';
import { ReasonDialog } from './common';
import { DialogForm } from './ipd';
import { usePdf } from './prescribing';

/**
 * Phase 15D payroll (R15-65, HR-02, HR-03, P15-1): pay structures, monthly runs per branch with adjustments and
 * approval, and payslips. Pay is shown only to payroll staff and, once approved, to the employee (my-hr.tsx).
 */

/** P15-1: payslips say that nothing statutory is computed. */
export const STATUTORY_NOTE =
  'Statutory deductions (PF, ESI, professional tax, TDS) are not computed by this system; only the pay components your hospital set up are applied.';

const at = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : null;
const percent = (bp: number | null) => (bp === null ? '' : `${fromBasisPoints(bp)}%`);

// ================================================================================================ runs
/** Payroll runs of a branch (R15-65). */
export function PayrollPage() {
  const access = useAccess();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [year, setYear] = useState(Number(browserToday().slice(0, 4)));
  const [creating, setCreating] = useState(false);
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Payroll"
        description="A monthly run per branch works out each employee's payslip from their pay structure and attendance. Approval makes the payslips final and closes the month's attendance and leave."
      />
      <div className="grid gap-4">
        <Card>
          <div className="flex flex-wrap items-end gap-4">
            <div className="w-56">
              <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
            </div>
            <div className="w-28">
              <Field label="Year">
                {(f) => (
                  <Select {...f} value={year} onChange={(e) => setYear(Number(e.target.value))}>
                    {[year - 1, year, year + 1].map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            {access.has('payroll:manage') && branchId && (
              <Button onClick={() => setCreating(true)}>New payroll run</Button>
            )}
          </div>
        </Card>
        <Alert tone="info">{STATUTORY_NOTE}</Alert>
        {branchId && <RunList branchId={branchId} year={year} />}
      </div>
      {creating && <NewRunDialog branchId={branchId} onClose={() => setCreating(false)} />}
    </>
  );
}

function RunList({ branchId, year }: { branchId: string; year: number }) {
  const api = useApi();
  const q = useQuery({
    queryKey: ['payroll-runs', branchId, year],
    queryFn: () => api.get<{ data: PayrollRun[] }>('/api/v1/payroll-runs', { branchId, year }),
  });
  return (
    <Card title={`Payroll runs in ${year}`}>
      {q.isError && <Alert>{errorMessage(q.error)}</Alert>}
      {!q.data ? (
        !q.isError && <Loading />
      ) : (
        <Table
          rows={q.data.data}
          rowKey={(r) => r.id}
          empty="No payroll runs in this year."
          columns={[
            {
              header: 'Month',
              cell: (r) => (
                <Link to="/payroll/$id" params={{ id: r.id }} className="text-teal-700 hover:underline">
                  {period(r.year, r.month)}
                </Link>
              ),
            },
            { header: 'Run', cell: (r) => <span className="font-mono">{r.number}</span> },
            {
              header: 'Status',
              cell: (r) => <Badge tone={PAYROLL_STATUS[r.status][1]}>{PAYROLL_STATUS[r.status][0]}</Badge>,
            },
            { header: 'Employees', cell: (r) => r.employees },
            { header: 'Gross', cell: (r) => formatMoney(r.grossMinor), className: 'text-right' },
            { header: 'Deductions', cell: (r) => formatMoney(r.deductionsMinor), className: 'text-right' },
            { header: 'Net', cell: (r) => formatMoney(r.netMinor), className: 'text-right font-medium' },
            {
              header: 'Approved',
              cell: (r) =>
                r.approvedAt ? `${at(r.approvedAt)}${r.approvedBy ? ` · ${r.approvedBy}` : ''}` : '—',
            },
          ]}
        />
      )}
    </Card>
  );
}

function NewRunDialog({ branchId, onClose }: { branchId: string; onClose: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const today = browserToday();
  // Default: the month that has just ended.
  const last = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() - 1);
  const [year, setYear] = useState(last.getUTCFullYear());
  const [month, setMonth] = useState(last.getUTCMonth() + 1);
  const thisYear = Number(today.slice(0, 4));
  return (
    <DialogForm
      title="New payroll run"
      action="Work out payslips"
      onClose={onClose}
      onSubmit={async () => {
        const detail = await api.post<PayrollRunDetail>('/api/v1/payroll-runs', { branchId, year, month });
        await qc.invalidateQueries({ queryKey: ['payroll-runs'] });
        onClose();
        void navigate({ to: '/payroll/$id', params: { id: detail.run.id } });
      }}
    >
      {(errors) => (
        <>
          <div className="flex gap-3">
            <div className="w-40">
              <Field label="Month" error={errors.month}>
                {(f) => (
                  <Select {...f} value={month} onChange={(e) => setMonth(Number(e.target.value))}>
                    {MONTHS.map((m, i) => (
                      <option key={m} value={i + 1}>
                        {m}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <div className="w-28">
              <Field label="Year" error={errors.year}>
                {(f) => (
                  <Select {...f} value={year} onChange={(e) => setYear(Number(e.target.value))}>
                    {[thisYear - 1, thisYear].map((y) => (
                      <option key={y} value={y}>
                        {y}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          </div>
          <p className="text-sm text-slate-600">
            Every working employee of the branch with a pay structure gets a payslip. Days of absence, unpaid
            leave and days outside employment are loss of pay. The run stays a draft until it is approved.
          </p>
        </>
      )}
    </DialogForm>
  );
}

/** One payroll run: payslips, adjustments and the draft → approved steps (HR-02). */
export function PayrollRunPage({ id }: { id: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const pdf = usePdf();
  const [dialog, setDialog] = useState<
    | { kind: 'approve' }
    | { kind: 'cancel' }
    | { kind: 'adjust' }
    | { kind: 'payslip'; payslip: Payslip }
    | null
  >(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const q = useQuery({
    queryKey: ['payroll-runs', 'detail', id],
    queryFn: () => api.get<PayrollRunDetail>(`/api/v1/payroll-runs/${id}`),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['payroll-runs'] });
  if (q.isError) return <Alert>{errorMessage(q.error)}</Alert>;
  if (!q.data) return <Loading />;
  const { run, payslips, adjustments } = q.data;
  const draft = run.status === 'draft';
  const manage = draft && access.has('payroll:manage');
  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError('');
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      <PageHeader
        title={`Payroll for ${period(run.year, run.month)}`}
        description={`${run.branch.name} · ${run.number}`}
        actions={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={PAYROLL_STATUS[run.status][1]}>{PAYROLL_STATUS[run.status][0]}</Badge>
            {manage && (
              <Button
                variant="secondary"
                busy={busy === 'recalculate'}
                onClick={() =>
                  void act('recalculate', () =>
                    api.post(`/api/v1/payroll-runs/${run.id}/recalculate`, {}, { version: run.version }),
                  )
                }
              >
                Recalculate
              </Button>
            )}
            {draft && access.has('payroll:approve') && (
              <Button onClick={() => setDialog({ kind: 'approve' })}>Approve payroll</Button>
            )}
            {manage && (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'cancel' })}>
                Cancel run
              </Button>
            )}
          </span>
        }
      />
      <div className="grid gap-4">
        {error && <Alert>{error}</Alert>}
        {pdf.error && <Alert>{pdf.error}</Alert>}
        {draft && (
          <Alert tone="warning">
            Draft. Recalculate after changing attendance, leave or pay structures. Approval makes the payslips
            final and closes this month's attendance and leave at the branch; later corrections are
            adjustments in a later run.
          </Alert>
        )}
        {q.data.withoutPayslip.length > 0 && (
          <Alert tone="info">
            No payslip in this run for{' '}
            {q.data.withoutPayslip.map((e) => `${e.name} (${e.number})`).join(', ')}: they have no pay set, or
            another branch's run pays them for this month.
          </Alert>
        )}
        <Card title="Summary">
          <DescriptionList
            items={[
              ['Employees', String(run.employees)],
              ['Gross', formatMoney(run.grossMinor)],
              ['Deductions', formatMoney(run.deductionsMinor)],
              ['Net pay', formatMoney(run.netMinor)],
              ['Worked out', at(run.computedAt)],
              ['Approved', run.approvedAt ? `${at(run.approvedAt)} · ${run.approvedBy ?? ''}` : null],
              ...(run.cancelReason ? ([['Cancelled', run.cancelReason]] as [string, string][]) : []),
            ]}
          />
        </Card>
        <Card title="Payslips">
          <Table
            rows={payslips}
            rowKey={(p) => p.id}
            empty="No employee with a pay structure worked at the branch in this month."
            columns={[
              {
                header: 'Employee',
                cell: (p) => (
                  <span>
                    {p.employee.name}
                    <span className="block text-xs text-slate-500">
                      {p.employee.number} · {p.designation}
                    </span>
                  </span>
                ),
              },
              { header: 'Paid days', cell: (p) => `${p.paidDays} of ${p.daysInMonth}` },
              {
                header: 'Loss of pay',
                cell: (p) => (p.lopDays ? <Badge tone="warning">{p.lopDays} days</Badge> : '—'),
              },
              { header: 'Gross', cell: (p) => formatMoney(p.grossMinor), className: 'text-right' },
              { header: 'Deductions', cell: (p) => formatMoney(p.deductionsMinor), className: 'text-right' },
              {
                header: 'Net',
                cell: (p) => (
                  <span className={p.netMinor < 0 ? 'font-medium text-red-700' : 'font-medium'}>
                    {formatMoney(p.netMinor)}
                  </span>
                ),
                className: 'text-right',
              },
              {
                header: '',
                cell: (p) => (
                  <span className="flex gap-1">
                    <Button
                      variant="secondary"
                      className={small}
                      aria-label={`Payslip of ${p.employee.name}`}
                      onClick={() => setDialog({ kind: 'payslip', payslip: p })}
                    >
                      View
                    </Button>
                    <Button
                      variant="secondary"
                      className={small}
                      aria-label={`Payslip PDF of ${p.employee.name}`}
                      onClick={() => void pdf.open(`/api/v1/payslips/${p.id}/pdf`)}
                    >
                      PDF
                    </Button>
                  </span>
                ),
              },
            ]}
          />
        </Card>
        <Card
          title="Adjustments"
          actions={
            manage && payslips.length > 0 ? (
              <Button variant="secondary" className={small} onClick={() => setDialog({ kind: 'adjust' })}>
                Add adjustment
              </Button>
            ) : undefined
          }
        >
          <p className="mb-3 text-sm text-slate-600">
            One-off earnings and deductions such as arrears and recoveries. They stay when the run is
            recalculated.
          </p>
          <Table
            rows={adjustments}
            rowKey={(a) => a.id}
            empty="No adjustments."
            columns={[
              { header: 'Employee', cell: (a) => `${a.employee.name} (${a.employee.number})` },
              { header: 'Kind', cell: (a) => (a.kind === 'earning' ? 'Earning' : 'Deduction') },
              { header: 'Label', cell: (a) => a.label },
              { header: 'Amount', cell: (a) => formatMoney(a.amountMinor), className: 'text-right' },
              { header: 'Reason', cell: (a) => a.reason },
              {
                header: '',
                cell: (a) =>
                  manage && (
                    <Button
                      variant="secondary"
                      className={small}
                      busy={busy === a.id}
                      onClick={() =>
                        void act(a.id, () =>
                          api.post(
                            `/api/v1/payroll-adjustments/${a.id}/remove`,
                            {},
                            { version: run.version },
                          ),
                        )
                      }
                    >
                      Remove
                    </Button>
                  ),
              },
            ]}
          />
        </Card>
      </div>
      <Dialog
        open={dialog?.kind === 'approve'}
        title={`Approve payroll for ${period(run.year, run.month)}`}
        onClose={() => setDialog(null)}
      >
        <div className="grid gap-4">
          <p className="text-sm text-slate-700">
            {run.employees} payslips with a net pay of {formatMoney(run.netMinor)} become final, and this
            month's attendance and leave at {run.branch.name} can no longer change. Corrections later are
            adjustments in a later run.
          </p>
          <div className="flex gap-2">
            <Button
              busy={busy === 'approve'}
              onClick={() =>
                void act('approve', async () => {
                  await api.post(`/api/v1/payroll-runs/${run.id}/approve`, {}, { version: run.version });
                  setDialog(null);
                })
              }
            >
              Approve
            </Button>
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Not now
            </Button>
          </div>
          {error && <Alert>{error}</Alert>}
        </div>
      </Dialog>
      <ReasonDialog
        title={dialog?.kind === 'cancel' ? `Cancel payroll run ${run.number}` : null}
        action="Cancel run"
        danger
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/payroll-runs/${run.id}/cancel`, { reason }, { version: run.version });
          await refresh();
        }}
      />
      {dialog?.kind === 'adjust' && (
        <AdjustmentDialog
          detail={q.data}
          onClose={() => setDialog(null)}
          onDone={async () => {
            await refresh();
          }}
        />
      )}
      <Dialog
        open={dialog?.kind === 'payslip'}
        title={dialog?.kind === 'payslip' ? `Payslip: ${dialog.payslip.employee.name}` : ''}
        onClose={() => setDialog(null)}
        wide
      >
        {dialog?.kind === 'payslip' && (
          <PayslipView
            payslip={dialog.payslip}
            onPdf={() => void pdf.open(`/api/v1/payslips/${dialog.payslip.id}/pdf`)}
          />
        )}
      </Dialog>
    </>
  );
}

function AdjustmentDialog({
  detail,
  onClose,
  onDone,
}: {
  detail: PayrollRunDetail;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [v, setV] = useState({ employeeId: '', kind: 'earning', label: '', amount: '', reason: '' });
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));
  const amountMinor = toMinor(v.amount);
  return (
    <DialogForm
      title="Add an adjustment"
      action="Add adjustment"
      disabled={
        !v.employeeId || !(amountMinor > 0) || v.label.trim().length < 2 || v.reason.trim().length < 3
      }
      onClose={onClose}
      onSubmit={async () => {
        await api.post(
          `/api/v1/payroll-runs/${detail.run.id}/adjustments`,
          {
            employeeId: v.employeeId,
            kind: v.kind,
            label: v.label.trim(),
            amountMinor,
            reason: v.reason.trim(),
          },
          { version: detail.run.version },
        );
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Employee" error={errors.employeeId}>
              {(f) => (
                <Select {...f} value={v.employeeId} onChange={(e) => set({ employeeId: e.target.value })}>
                  <option value="">Choose an employee</option>
                  {detail.payslips.map((p) => (
                    <option key={p.employee.id} value={p.employee.id}>
                      {p.employee.name} ({p.employee.number})
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Field label="Kind" error={errors.kind}>
            {(f) => (
              <Select {...f} value={v.kind} onChange={(e) => set({ kind: e.target.value })}>
                <option value="earning">Earning (for example arrears)</option>
                <option value="deduction">Deduction (for example a recovery)</option>
              </Select>
            )}
          </Field>
          <Field label="Label on the payslip" error={errors.label}>
            {(f) => <Input {...f} value={v.label} onChange={(e) => set({ label: e.target.value })} />}
          </Field>
          <Field label="Amount (₹)" error={errors.amountMinor}>
            {(f) => (
              <Input
                {...f}
                inputMode="decimal"
                value={v.amount}
                onChange={(e) => set({ amount: moneyInput(e.target.value) })}
              />
            )}
          </Field>
          <Field label="Reason" error={errors.reason}>
            {(f) => <Input {...f} value={v.reason} onChange={(e) => set({ reason: e.target.value })} />}
          </Field>
        </div>
      )}
    </DialogForm>
  );
}

/** A payslip with its earnings and deductions; used by payroll staff and by the employee. */
export function PayslipView({ payslip: p, onPdf }: { payslip: Payslip; onPdf?: () => void }) {
  const earnings = p.lines.filter((l) => l.kind === 'earning');
  const deductions = p.lines.filter((l) => l.kind === 'deduction');
  const lineTable = (rows: Payslip['lines'], header: string) => (
    <Table
      rows={rows}
      rowKey={(l) => `${l.code ?? ''}|${l.name}|${l.amountMinor}`}
      empty={`No ${header.toLowerCase()}.`}
      columns={[
        {
          header,
          cell: (l) => (
            <span>
              {l.name} {l.adjustment && <Badge>Adjustment</Badge>}
            </span>
          ),
        },
        { header: 'Amount', cell: (l) => formatMoney(l.amountMinor), className: 'text-right' },
      ]}
    />
  );
  return (
    <div className="grid gap-4">
      {p.status === 'draft' && <Alert tone="warning">Draft: this payroll run is not approved yet.</Alert>}
      <DescriptionList
        items={[
          ['Employee', `${p.employee.name} (${p.employee.number})`],
          ['Period', period(p.year, p.month)],
          ['Designation', p.designation],
          ['Department', p.department],
          ['Paid days', `${p.paidDays} of ${p.daysInMonth}${p.lopDays ? ` · loss of pay ${p.lopDays}` : ''}`],
          ['Bank account', p.bankAccountLast4 ? `•••• ${p.bankAccountLast4}` : null],
        ]}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          {lineTable(earnings, 'Earnings')}
          <p className="mt-2 text-right text-sm font-medium">Gross {formatMoney(p.grossMinor)}</p>
        </div>
        <div>
          {lineTable(deductions, 'Deductions')}
          <p className="mt-2 text-right text-sm font-medium">Deductions {formatMoney(p.deductionsMinor)}</p>
        </div>
      </div>
      <p className="border-t border-slate-200 pt-3 text-right text-base font-semibold">
        Net pay {formatMoney(p.netMinor)}
      </p>
      <p className="text-xs text-slate-500">{STATUTORY_NOTE}</p>
      {onPdf && (
        <div>
          <Button variant="secondary" onClick={onPdf}>
            Open PDF
          </Button>
        </div>
      )}
    </div>
  );
}

// ================================================================================================ pay structure
/** An employee's pay structure: monthly amounts and percentages of the organization's components (R15-65). */
export function PayStructureCard({ employee }: { employee: Employee }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const [editing, setEditing] = useState(false);
  const q = useQuery({
    queryKey: ['employees', 'pay', employee.id],
    queryFn: () => api.get<PayStructure>(`/api/v1/employees/${employee.id}/pay`),
  });
  return (
    <Card
      title="Pay structure"
      actions={
        access.has('payroll:manage') ? (
          <Button variant="secondary" className={small} onClick={() => setEditing(true)}>
            Set pay
          </Button>
        ) : undefined
      }
    >
      {q.isError && <Alert>{errorMessage(q.error)}</Alert>}
      {!q.data ? (
        !q.isError && <Loading />
      ) : (
        <>
          <Table
            rows={q.data.lines}
            rowKey={(l) => l.component.id}
            empty="No pay set yet. The employee gets no payslip until pay is set."
            columns={[
              {
                header: 'Component',
                cell: (l) => (
                  <span>
                    {l.component.name}
                    {l.component.kind === 'deduction' && (
                      <>
                        {' '}
                        <Badge tone="warning">Deduction</Badge>
                      </>
                    )}
                  </span>
                ),
              },
              {
                header: 'Set as',
                cell: (l) =>
                  l.component.calc === 'fixed' ? formatMoney(l.amountMinor ?? 0) : percent(l.rateBp),
              },
              { header: 'A month', cell: (l) => formatMoney(l.monthlyMinor), className: 'text-right' },
            ]}
          />
          {q.data.lines.length > 0 && (
            <p className="mt-3 text-right text-sm">
              Gross {formatMoney(q.data.grossMinor)} · deductions {formatMoney(q.data.deductionsMinor)} ·{' '}
              <span className="font-medium">net {formatMoney(q.data.netMinor)}</span> for a full month
            </p>
          )}
        </>
      )}
      {editing && q.data && (
        <PayStructureDialog
          employee={employee}
          current={q.data}
          onClose={() => setEditing(false)}
          onDone={() => qc.invalidateQueries({ queryKey: ['employees', 'pay', employee.id] })}
        />
      )}
    </Card>
  );
}

function PayStructureDialog({
  employee,
  current,
  onClose,
  onDone,
}: {
  employee: Employee;
  current: PayStructure;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const components = usePayComponents();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      current.lines.map((l) => [
        l.component.id,
        l.amountMinor !== null
          ? String(l.amountMinor / 100)
          : l.rateBp !== null
            ? fromBasisPoints(l.rateBp)
            : '',
      ]),
    ),
  );
  const active = (components.data?.data ?? []).filter((c) => c.isActive);
  // The API names errors by the position of a line in what was sent: the filled-in components only.
  const [sent, setSent] = useState<string[]>([]);
  const lineError = (errors: Record<string, string>, componentId: string) => {
    const i = sent.indexOf(componentId);
    return i < 0
      ? undefined
      : (errors[`lines.${i}.amountMinor`] ?? errors[`lines.${i}.rateBp`] ?? errors[`lines.${i}.componentId`]);
  };
  return (
    <DialogForm
      title={`Pay of ${employee.name}`}
      action="Save pay"
      onClose={onClose}
      onSubmit={async () => {
        const filled = active.filter((c) => (values[c.id] ?? '').trim() !== '');
        setSent(filled.map((c) => c.id));
        const lines = filled.map((c) =>
          c.calc === 'fixed'
            ? { componentId: c.id, amountMinor: toMinor(values[c.id]!) }
            : { componentId: c.id, rateBp: toBasisPoints(values[c.id]!) },
        );
        await api.put(`/api/v1/employees/${employee.id}/pay`, { lines });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <div className="grid gap-4">
          <p className="text-sm text-slate-600">
            Fill in the components this employee is paid with; leave the others empty. Amounts are for a full
            month.
          </p>
          {components.isError && <Alert>{errorMessage(components.error)}</Alert>}
          {!components.data ? (
            !components.isError && <Loading />
          ) : !active.length ? (
            <Alert tone="info">Add pay components in HR set-up first.</Alert>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {active.map((c) => (
                <Field
                  key={c.id}
                  label={c.calc === 'fixed' ? `${c.name} (₹ a month)` : `${c.name} (%)`}
                  error={lineError(errors, c.id)}
                  hint={
                    c.calc === 'percent'
                      ? `Percentage of ${c.percentOf.map((p) => p.code).join(' + ')}`
                      : c.kind === 'deduction'
                        ? 'Deduction'
                        : undefined
                  }
                >
                  {(f) => (
                    <Input
                      {...f}
                      inputMode="decimal"
                      value={values[c.id] ?? ''}
                      onChange={(e) => setValues({ ...values, [c.id]: moneyInput(e.target.value) })}
                    />
                  )}
                </Field>
              ))}
            </div>
          )}
        </div>
      )}
    </DialogForm>
  );
}
