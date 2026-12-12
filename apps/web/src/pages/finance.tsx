import type {
  CashClosing,
  CashDay,
  Deposit,
  DiscountApproval,
  Doctor,
  FinanceReport,
  FinanceReportKind,
  PatientSummary,
  PaymentMode,
  RevenueSharePayout,
  RevenueShareRule,
  RevenueShareStatement,
} from '@hms/contracts';
import { FINANCE_REPORTS } from '@hms/contracts';
import {
  Alert,
  Badge,
  Button,
  Card,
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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { optionLabel, useHospitals, useMasterOptions } from '../lib/data';
import { BranchPicker, useBranchChoice } from './appointments';
import { BillingReasonForm, ModeFields, PAYMENT_MODE, RefundForm } from './billing';
import { PatientPicker } from './patient-picker';
import { usePdf } from './prescribing';

/** Phase 13A finance screens: cash desk (day-end, deposits, discount approvals), reports, revenue share. */

const today = () => new Date().toLocaleDateString('en-CA');
const monthStart = () => `${today().slice(0, 8)}01`;
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium' });
const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

const MODE_LABEL: Record<string, string> = { ...PAYMENT_MODE, cheque: 'Cheque' };

export function DateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="w-44">
      <Field label={label}>
        {(f) => <Input {...f} type="date" value={value} onChange={(e) => onChange(e.target.value)} />}
      </Field>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ cash desk
/** The cashier's day, deposits and discount approvals at one branch (R13-1, R13-6, R13-9). */
export function CashDeskPage() {
  const access = useAccess();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Cash & deposits"
        description="Your cash day and its closing, patient deposits and discount approvals."
      />
      <Card>
        <div className="w-56">
          <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
        </div>
      </Card>
      {branchId && (
        <div className="mt-4 grid gap-4">
          {access.has('billing:close_day') && <CashDayCard branchId={branchId} />}
          {(access.has('deposit:receive') || access.has('bill:view')) && <DepositsCard branchId={branchId} />}
          {(access.has('bill:discount') || access.has('discount:approve')) && (
            <DiscountApprovalsCard branchId={branchId} />
          )}
          {access.has('bill:view') && <ClosingsCard branchId={branchId} />}
        </div>
      )}
    </>
  );
}

function TotalsTable({ totals }: { totals: CashDay['totals'] }) {
  const rows = Object.entries(totals).map(([mode, t]) => ({ mode, ...t }));
  return (
    <Table
      rows={rows}
      rowKey={(r) => r.mode}
      empty="No money received or paid out."
      columns={[
        { header: 'Mode', cell: (r) => MODE_LABEL[r.mode] ?? r.mode },
        { header: 'Received', cell: (r) => formatMoney(r.in) },
        { header: 'Paid out', cell: (r) => formatMoney(r.out) },
        { header: 'Net', cell: (r) => formatMoney(r.in - r.out) },
      ]}
    />
  );
}

function CashDayCard({ branchId }: { branchId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const [date, setDate] = useState(today());
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const day = useQuery({
    queryKey: ['cash-day', branchId, date],
    queryFn: () => api.get<CashDay>('/api/v1/cash-day', { branchId, date }),
  });
  const close = useMutation({
    mutationFn: () =>
      api.post<CashClosing>('/api/v1/cash-closings', {
        branchId,
        date,
        countedCashMinor: toMinor(counted),
        note: note.trim() || undefined,
      }),
    onSuccess: async () => {
      setCounted('');
      setNote('');
      await qc.invalidateQueries({ queryKey: ['cash-day'] });
      await qc.invalidateQueries({ queryKey: ['cash-closings'] });
    },
  });
  const d = day.data;
  return (
    <Card title="My cash day">
      <div className="flex flex-wrap items-end gap-3">
        <DateField label="Business date" value={date} onChange={setDate} />
      </div>
      {day.isError && <Alert>{errorMessage(day.error)}</Alert>}
      {!d ? (
        <Loading />
      ) : (
        <div className="mt-3 grid gap-3">
          <TotalsTable totals={d.totals} />
          <p className="text-sm text-slate-700">
            Cash expected in hand: <strong>{formatMoney(d.expectedCashMinor)}</strong>
          </p>
          {d.closing ? (
            <Alert tone={d.closing.differenceMinor === 0 ? 'success' : 'warning'}>
              Closed {fmtTime(d.closing.closedAt)}: counted {formatMoney(d.closing.countedCashMinor)},
              difference {formatMoney(d.closing.differenceMinor)}
              {d.closing.note ? ` (${d.closing.note})` : ''}. Payments, deposits and refunds of this day can
              no longer be recorded or voided by you.
            </Alert>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-44">
                <Field label="Cash counted (₹)">
                  {(f) => (
                    <Input
                      {...f}
                      inputMode="decimal"
                      value={counted}
                      onChange={(e) => setCounted(e.target.value)}
                    />
                  )}
                </Field>
              </div>
              <div className="min-w-60 flex-1">
                <Field label="Note (explain any difference)">
                  {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
                </Field>
              </div>
              <Button busy={close.isPending} disabled={counted.trim() === ''} onClick={() => close.mutate()}>
                Close the day
              </Button>
            </div>
          )}
          {close.isError && <Alert>{errorMessage(close.error)}</Alert>}
        </div>
      )}
    </Card>
  );
}

type DepositDialog =
  { kind: 'receive' } | { kind: 'refund'; deposit: Deposit } | { kind: 'void'; deposit: Deposit } | null;

function DepositsCard({ branchId }: { branchId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const pdf = usePdf();
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [dialog, setDialog] = useState<DepositDialog>(null);
  const deposits = useQuery({
    queryKey: ['deposits', patient?.id],
    queryFn: () =>
      api.get<{ balanceMinor: number; data: Deposit[] }>('/api/v1/deposits', { patientId: patient!.id }),
    enabled: !!patient,
  });
  const refresh = async () => {
    setDialog(null);
    await qc.invalidateQueries({ queryKey: ['deposits'] });
    await qc.invalidateQueries({ queryKey: ['cash-day'] });
  };
  return (
    <Card
      title="Deposits"
      actions={
        patient &&
        access.has('deposit:receive') && (
          <Button className="px-2 py-1 text-xs" onClick={() => setDialog({ kind: 'receive' })}>
            Receive deposit
          </Button>
        )
      }
    >
      <PatientPicker selected={patient} onSelect={setPatient} />
      {pdf.error && <Alert>{pdf.error}</Alert>}
      {deposits.isError && <Alert>{errorMessage(deposits.error)}</Alert>}
      {patient && deposits.data && (
        <div className="mt-3 grid gap-2">
          <p className="text-sm text-slate-700">
            Unused balance: <strong>{formatMoney(deposits.data.balanceMinor)}</strong>
          </p>
          <Table
            rows={deposits.data.data}
            rowKey={(d) => d.id}
            empty="No deposits."
            columns={[
              { header: 'Receipt', cell: (d) => <span className="font-mono">{d.receiptNumber}</span> },
              { header: 'Received', cell: (d) => fmtTime(d.receivedAt) },
              { header: 'Amount', cell: (d) => `${formatMoney(d.amountMinor)} · ${PAYMENT_MODE[d.mode]}` },
              { header: 'Used', cell: (d) => formatMoney(d.appliedMinor) },
              { header: 'Refunded', cell: (d) => formatMoney(d.refundedMinor) },
              {
                header: 'Balance',
                cell: (d) =>
                  d.status === 'voided' ? <Badge>Voided: {d.voidReason}</Badge> : formatMoney(d.balanceMinor),
              },
              {
                header: '',
                cell: (d) => (
                  <span className="flex flex-wrap gap-2 text-xs">
                    <button
                      type="button"
                      className="text-teal-700 hover:underline"
                      onClick={() => void pdf.open(`/api/v1/deposits/${d.id}/pdf`)}
                    >
                      Receipt PDF
                    </button>
                    {d.status === 'received' && d.balanceMinor > 0 && access.has('refund:pay') && (
                      <button
                        type="button"
                        className="text-teal-700 hover:underline"
                        onClick={() => setDialog({ kind: 'refund', deposit: d })}
                      >
                        Refund
                      </button>
                    )}
                    {d.status === 'received' &&
                      d.appliedMinor === 0 &&
                      d.refundedMinor === 0 &&
                      access.has('deposit:receive') && (
                        <button
                          type="button"
                          className="text-red-700 hover:underline"
                          onClick={() => setDialog({ kind: 'void', deposit: d })}
                        >
                          Void
                        </button>
                      )}
                  </span>
                ),
              },
            ]}
          />
        </div>
      )}
      <Dialog open={dialog?.kind === 'receive'} title="Receive a deposit" onClose={() => setDialog(null)}>
        {dialog?.kind === 'receive' && patient && (
          <ReceiveDepositForm branchId={branchId} patient={patient} onDone={refresh} />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'refund'} title="Refund the deposit" onClose={() => setDialog(null)}>
        {dialog?.kind === 'refund' && (
          <RefundForm
            due={dialog.deposit.balanceMinor}
            note={`Deposit ${dialog.deposit.receiptNumber}: unused ${formatMoney(dialog.deposit.balanceMinor)}`}
            onSubmit={(body) => api.post(`/api/v1/deposits/${dialog.deposit.id}/refunds`, body)}
            onDone={refresh}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'void'} title="Void the deposit" onClose={() => setDialog(null)}>
        {dialog?.kind === 'void' && (
          <BillingReasonForm
            submit="Void deposit"
            note="Only unused deposits received today can be voided. The receipt stays on record, marked void."
            onSubmit={(reason) => api.post(`/api/v1/deposits/${dialog.deposit.id}/void`, { reason })}
            onDone={refresh}
          />
        )}
      </Dialog>
    </Card>
  );
}

function ReceiveDepositForm({
  branchId,
  patient,
  onDone,
}: {
  branchId: string;
  patient: PatientSummary;
  onDone: () => void;
}) {
  const api = useApi();
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<PaymentMode>('cash');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const minor = toMinor(amount);
  const m = useMutation({
    mutationFn: () =>
      api.post<Deposit>('/api/v1/deposits', {
        branchId,
        patientId: patient.id,
        amountMinor: minor,
        mode,
        reference: reference.trim() || undefined,
        note: note.trim() || undefined,
      }),
    onSuccess: onDone,
  });
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">
        {patient.name} ({patient.uhid})
      </p>
      <Field label="Amount (₹)">
        {(f) => (
          <Input {...f} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        )}
      </Field>
      <ModeFields mode={mode} setMode={setMode} reference={reference} setReference={setReference} />
      <Field label="Note">
        {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button
          busy={m.isPending}
          disabled={minor <= 0 || (mode !== 'cash' && !reference.trim())}
          onClick={() => m.mutate()}
        >
          Receive deposit
        </Button>
      </div>
    </div>
  );
}

const APPROVAL_STATUS: Record<
  DiscountApproval['status'],
  [string, 'warning' | 'success' | 'neutral' | 'info']
> = {
  pending: ['Pending', 'warning'],
  approved: ['Approved', 'success'],
  rejected: ['Rejected', 'neutral'],
  used: ['Used', 'info'],
};

function DiscountApprovalsCard({ branchId }: { branchId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const [requesting, setRequesting] = useState(false);
  const list = useQuery({
    queryKey: ['discount-approvals', branchId],
    queryFn: () => api.get<{ data: DiscountApproval[] }>('/api/v1/discount-approvals', { branchId }),
  });
  const decide = useMutation({
    mutationFn: ({ a, decision }: { a: DiscountApproval; decision: 'approve' | 'reject' }) =>
      api.post(`/api/v1/discount-approvals/${a.id}/decision`, { decision }, { version: a.version }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['discount-approvals'] }),
  });
  return (
    <Card
      title="Discount approvals"
      actions={
        access.has('bill:discount') && (
          <Button className="px-2 py-1 text-xs" onClick={() => setRequesting(true)}>
            Request approval
          </Button>
        )
      }
    >
      <p className="mb-2 text-sm text-slate-600">
        Discounts above the hospital limit need an approval. Approvals lapse at the end of the day.
      </p>
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {decide.isError && <Alert>{errorMessage(decide.error)}</Alert>}
      {!list.data ? (
        <Loading />
      ) : (
        <Table
          rows={list.data.data}
          rowKey={(a) => a.id}
          empty="No approval requests in the last 7 days."
          columns={[
            { header: 'Requested', cell: (a) => fmtTime(a.requestedAt) },
            { header: 'Patient', cell: (a) => `${a.patient.name} (${a.patient.uhid})` },
            { header: 'Up to', cell: (a) => formatMoney(a.maxAmountMinor) },
            { header: 'Reason', cell: (a) => a.reason },
            { header: 'By', cell: (a) => a.requestedBy?.name ?? '—' },
            {
              header: 'Status',
              cell: (a) =>
                a.expired && (a.status === 'pending' || a.status === 'approved') ? (
                  <Badge>Lapsed</Badge>
                ) : (
                  <Badge tone={APPROVAL_STATUS[a.status][1]}>
                    {APPROVAL_STATUS[a.status][0]}
                    {a.usedBill ? ` (${a.usedBill.number})` : ''}
                  </Badge>
                ),
            },
            {
              header: '',
              cell: (a) =>
                a.status === 'pending' &&
                !a.expired &&
                access.has('discount:approve') && (
                  <span className="flex gap-2">
                    <Button
                      className="px-2 py-1 text-xs"
                      busy={decide.isPending}
                      onClick={() => decide.mutate({ a, decision: 'approve' })}
                    >
                      Approve
                    </Button>
                    <Button
                      variant="secondary"
                      className="px-2 py-1 text-xs"
                      busy={decide.isPending}
                      onClick={() => decide.mutate({ a, decision: 'reject' })}
                    >
                      Reject
                    </Button>
                  </span>
                ),
            },
          ]}
        />
      )}
      <Dialog open={requesting} title="Request a discount approval" onClose={() => setRequesting(false)}>
        {requesting && (
          <RequestApprovalForm
            branchId={branchId}
            onDone={async () => {
              setRequesting(false);
              await qc.invalidateQueries({ queryKey: ['discount-approvals'] });
            }}
          />
        )}
      </Dialog>
    </Card>
  );
}

function RequestApprovalForm({ branchId, onDone }: { branchId: string; onDone: () => void }) {
  const api = useApi();
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () =>
      api.post('/api/v1/discount-approvals', {
        branchId,
        patientId: patient!.id,
        maxAmountMinor: toMinor(amount),
        reason: reason.trim(),
      }),
    onSuccess: onDone,
  });
  return (
    <div className="grid gap-4">
      <PatientPicker selected={patient} onSelect={setPatient} />
      <Field label="Largest discount (₹)">
        {(f) => (
          <Input {...f} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        )}
      </Field>
      <Field label="Reason">
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button
          busy={m.isPending}
          disabled={!patient || toMinor(amount) <= 0 || reason.trim().length < 3}
          onClick={() => m.mutate()}
        >
          Send request
        </Button>
      </div>
    </div>
  );
}

function ClosingsCard({ branchId }: { branchId: string }) {
  const api = useApi();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const list = useQuery({
    queryKey: ['cash-closings', branchId, from, to],
    queryFn: () => api.get<{ data: CashClosing[] }>('/api/v1/cash-closings', { branchId, from, to }),
    enabled: !!from && !!to,
  });
  return (
    <Card title="Day-end closings">
      <div className="flex flex-wrap gap-3">
        <DateField label="From" value={from} onChange={setFrom} />
        <DateField label="To" value={to} onChange={setTo} />
      </div>
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {list.data && (
        <Table
          rows={list.data.data}
          rowKey={(c) => c.id}
          empty="No closings in this period."
          columns={[
            { header: 'Date', cell: (c) => fmtDate(c.businessDate) },
            { header: 'Cashier', cell: (c) => c.cashier.name },
            { header: 'Expected cash', cell: (c) => formatMoney(c.expectedCashMinor) },
            { header: 'Counted', cell: (c) => formatMoney(c.countedCashMinor) },
            {
              header: 'Difference',
              cell: (c) =>
                c.differenceMinor === 0 ? (
                  formatMoney(0)
                ) : (
                  <Badge tone="warning">{formatMoney(c.differenceMinor)}</Badge>
                ),
            },
            { header: 'Note', cell: (c) => c.note ?? '—' },
            { header: 'Closed', cell: (c) => fmtTime(c.closedAt) },
          ]}
        />
      )}
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ reports
const REPORT_LABEL: Record<FinanceReportKind, string> = {
  collection: 'Collection by mode and cashier',
  bills: 'Bills register',
  credit_notes: 'Credit notes register',
  refunds: 'Refunds register',
  outstanding: 'Outstanding bills',
  gst: 'GST summary by rate and SAC/HSN',
  deposits: 'Deposits register',
};

export function cell(value: string | number | null, type: string) {
  if (value === null || value === '') return '—';
  if (type === 'money') return formatMoney(Number(value));
  if (type === 'date' && typeof value === 'string')
    return value.length > 10 ? fmtTime(value) : fmtDate(value);
  return String(value);
}

/** Finance reports for a branch and period, with CSV download (R13-10). */
export function FinanceReportsPage() {
  const api = useApi();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [kind, setKind] = useState<FinanceReportKind>('collection');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [downloadError, setDownloadError] = useState('');
  const report = useQuery({
    queryKey: ['finance-report', kind, branchId, from, to],
    queryFn: () => api.get<FinanceReport>(`/api/v1/finance-reports/${kind}`, { branchId, from, to }),
    enabled: !!branchId && !!from && !!to,
  });
  const download = async () => {
    setDownloadError('');
    try {
      const qs = new URLSearchParams({ branchId, from, to, format: 'csv' });
      const blob = await api.blob(`/api/v1/finance-reports/${kind}?${qs}`);
      const url = URL.createObjectURL(new Blob([blob], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${kind}-${from}-to-${to}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setDownloadError(errorMessage(err));
    }
  };
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  const r = report.data;
  return (
    <>
      <PageHeader
        title="Finance reports"
        description="Reports are computed from issued records at the time you run them."
      />
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          <div className="w-72">
            <Field label="Report">
              {(f) => (
                <Select {...f} value={kind} onChange={(e) => setKind(e.target.value as FinanceReportKind)}>
                  {FINANCE_REPORTS.map((k) => (
                    <option key={k} value={k}>
                      {REPORT_LABEL[k]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <DateField label="From" value={from} onChange={setFrom} />
          <DateField label="To" value={to} onChange={setTo} />
          <Button variant="secondary" disabled={!r} onClick={() => void download()}>
            Download CSV
          </Button>
        </div>
      </Card>
      <div className="mt-4">
        {downloadError && <Alert>{downloadError}</Alert>}
        {report.isError && <Alert>{errorMessage(report.error)}</Alert>}
        {report.isLoading ? (
          <Loading />
        ) : (
          r && (
            <Card title={r.title}>
              <Table
                rows={(r.totals ? [...r.rows, { __total: 'Total', ...r.totals }] : r.rows).map((row, i) => ({
                  ...row,
                  __row: i,
                }))}
                rowKey={(row) => String(row.__row)}
                empty="Nothing in this period."
                columns={r.columns.map((c, i) => ({
                  header: c.label,
                  cell: (row: Record<string, string | number | null>) =>
                    row.__total && i === 0 ? (
                      <strong>Total</strong>
                    ) : row.__total && c.type !== 'money' && c.type !== 'number' ? (
                      ''
                    ) : (
                      cell(row[c.key] ?? null, c.type)
                    ),
                }))}
              />
            </Card>
          )
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ revenue share
function useDoctors() {
  const api = useApi();
  return useQuery({
    queryKey: ['doctors', 'options'],
    queryFn: () => api.get<{ data: Doctor[] }>('/api/v1/doctors'),
    staleTime: 30_000,
  });
}

function StatementTable({ s }: { s: RevenueShareStatement }) {
  return (
    <div className="grid gap-3">
      <p className="text-sm text-slate-700">
        Accrued {formatMoney(s.accruedMinor)} · Paid {formatMoney(s.paidMinor)} · Balance to date{' '}
        <strong>{formatMoney(s.balanceMinor)}</strong>
      </p>
      <Table
        rows={s.lines.map((l, i) => ({ ...l, key: String(i) }))}
        rowKey={(l) => l.key}
        empty="No accruals in this period."
        columns={[
          { header: 'Date', cell: (l) => fmtTime(l.accruedAt) },
          {
            header: 'Bill',
            cell: (l) => (
              <span className="font-mono">
                {l.billNumber}
                {l.creditNoteNumber ? ` / ${l.creditNoteNumber}` : ''}
              </span>
            ),
          },
          { header: 'Patient', cell: (l) => l.patientUhid },
          { header: 'Service', cell: (l) => l.description },
          { header: 'Base', cell: (l) => formatMoney(l.baseMinor) },
          { header: 'Share', cell: (l) => formatMoney(l.amountMinor) },
        ]}
      />
    </div>
  );
}

/** Doctor revenue-share rules, statements and payouts (R13-11). */
export function RevenueSharePage() {
  const api = useApi();
  const qc = useQueryClient();
  const doctors = useDoctors();
  const services = useMasterOptions('services');
  const categories = useMasterOptions('service-categories');
  const [doctorId, setDoctorId] = useState('');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [dialog, setDialog] = useState<'rule' | 'payout' | { voiding: RevenueSharePayout } | null>(null);
  const rules = useQuery({
    queryKey: ['revenue-share', 'rules', doctorId],
    queryFn: () =>
      api.get<{ data: RevenueShareRule[] }>('/api/v1/revenue-share/rules', {
        doctorId: doctorId || undefined,
      }),
  });
  const statement = useQuery({
    queryKey: ['revenue-share', 'statement', doctorId, from, to],
    queryFn: () => api.get<RevenueShareStatement>('/api/v1/revenue-share/statement', { doctorId, from, to }),
    enabled: !!doctorId && !!from && !!to,
  });
  const refresh = async () => {
    setDialog(null);
    await qc.invalidateQueries({ queryKey: ['revenue-share'] });
  };
  const list = (doctors.data?.data ?? []).filter((d) => d.status === 'active');
  return (
    <>
      <PageHeader
        title="Revenue share"
        description="Doctor share of billed services. Shares accrue when a bill is issued and reverse with credit notes."
      />
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-64">
            <Field label="Doctor">
              {(f) => (
                <Select {...f} value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
                  <option value="">All doctors</option>
                  {list.map((d) => (
                    <option key={d.membershipId} value={d.membershipId}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Button onClick={() => setDialog('rule')}>Add rule</Button>
        </div>
      </Card>
      <div className="mt-4 grid gap-4">
        <Card title="Rules">
          {rules.isError && <Alert>{errorMessage(rules.error)}</Alert>}
          {rules.data && (
            <Table
              rows={rules.data.data}
              rowKey={(r) => r.id}
              empty="No rules. Without a rule, no share accrues."
              columns={[
                { header: 'Doctor', cell: (r) => r.doctor.name },
                {
                  header: 'Applies to',
                  cell: (r) =>
                    r.service
                      ? `${r.service.name} (${r.service.code})`
                      : r.category
                        ? `Category: ${r.category.name}`
                        : 'All services',
                },
                {
                  header: 'Share',
                  cell: (r) =>
                    r.basis === 'percent'
                      ? `${((r.percentBp ?? 0) / 100).toFixed(2)}%`
                      : `${formatMoney(r.amountMinor ?? 0)} per unit`,
                },
                {
                  header: 'Effective',
                  cell: (r) =>
                    `${fmtDate(r.effectiveFrom)} – ${r.effectiveTo ? fmtDate(r.effectiveTo) : 'open'}`,
                },
              ]}
            />
          )}
        </Card>
        {doctorId && (
          <Card
            title="Statement"
            actions={
              <Button className="px-2 py-1 text-xs" onClick={() => setDialog('payout')}>
                Record payout
              </Button>
            }
          >
            <div className="flex flex-wrap gap-3">
              <DateField label="From" value={from} onChange={setFrom} />
              <DateField label="To" value={to} onChange={setTo} />
            </div>
            {statement.isError && <Alert>{errorMessage(statement.error)}</Alert>}
            {statement.data && (
              <div className="mt-3 grid gap-4">
                <StatementTable s={statement.data} />
                <h3 className="text-sm font-semibold">Payouts</h3>
                <Table
                  rows={statement.data.payouts}
                  rowKey={(p) => p.id}
                  empty="No payouts for this period."
                  columns={[
                    { header: 'Paid', cell: (p) => fmtTime(p.paidAt) },
                    { header: 'Period', cell: (p) => `${fmtDate(p.periodFrom)} – ${fmtDate(p.periodTo)}` },
                    {
                      header: 'Amount',
                      cell: (p) => `${formatMoney(p.amountMinor)} · ${MODE_LABEL[p.mode]}`,
                    },
                    {
                      header: '',
                      cell: (p) =>
                        p.status === 'voided' ? (
                          <Badge>Voided: {p.voidReason}</Badge>
                        ) : (
                          <button
                            type="button"
                            className="text-xs text-red-700 hover:underline"
                            onClick={() => setDialog({ voiding: p })}
                          >
                            Void
                          </button>
                        ),
                    },
                  ]}
                />
              </div>
            )}
          </Card>
        )}
      </div>
      <Dialog open={dialog === 'rule'} title="Add a revenue-share rule" onClose={() => setDialog(null)}>
        {dialog === 'rule' && (
          <RuleForm
            doctors={list}
            services={(services.data?.data ?? []).filter((s) => s.isActive)}
            categories={(categories.data?.data ?? []).filter((c) => c.isActive)}
            initialDoctor={doctorId}
            onDone={refresh}
          />
        )}
      </Dialog>
      <Dialog open={dialog === 'payout'} title="Record a payout" onClose={() => setDialog(null)}>
        {dialog === 'payout' && statement.data && (
          <PayoutForm
            doctorId={doctorId}
            from={from}
            to={to}
            due={statement.data.balanceMinor}
            onDone={refresh}
          />
        )}
      </Dialog>
      <Dialog
        open={!!dialog && typeof dialog === 'object'}
        title="Void the payout"
        onClose={() => setDialog(null)}
      >
        {dialog && typeof dialog === 'object' && (
          <BillingReasonForm
            submit="Void payout"
            note="The payout stays on record, marked void, and its amount is owed again."
            onSubmit={(reason) =>
              api.post(
                `/api/v1/revenue-share/payouts/${dialog.voiding.id}/void`,
                { reason },
                { version: dialog.voiding.version },
              )
            }
            onDone={refresh}
          />
        )}
      </Dialog>
    </>
  );
}

function RuleForm({
  doctors,
  services,
  categories,
  initialDoctor,
  onDone,
}: {
  doctors: Doctor[];
  services: { id: string; name?: string; code?: string; isActive: boolean }[];
  categories: { id: string; name?: string; code?: string; isActive: boolean }[];
  initialDoctor: string;
  onDone: () => void;
}) {
  const api = useApi();
  const [doctorId, setDoctorId] = useState(initialDoctor);
  const [target, setTarget] = useState('all');
  const [basis, setBasis] = useState<'percent' | 'fixed'>('percent');
  const [value, setValue] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState(today());
  const [effectiveTo, setEffectiveTo] = useState('');
  const m = useMutation({
    mutationFn: () =>
      api.post('/api/v1/revenue-share/rules', {
        doctorId,
        serviceId: target.startsWith('s:') ? target.slice(2) : null,
        categoryId: target.startsWith('c:') ? target.slice(2) : null,
        basis,
        percentBp: basis === 'percent' ? Math.round(Number(value) * 100) : null,
        amountMinor: basis === 'fixed' ? toMinor(value) : null,
        effectiveFrom,
        effectiveTo: effectiveTo || null,
      }),
    onSuccess: onDone,
  });
  const valid =
    !!doctorId &&
    !!effectiveFrom &&
    (basis === 'percent' ? Number(value) > 0 && Number(value) <= 100 : toMinor(value) > 0);
  return (
    <div className="grid gap-4">
      <Field label="Doctor">
        {(f) => (
          <Select {...f} value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
            <option value="">Choose a doctor</option>
            {doctors.map((d) => (
              <option key={d.membershipId} value={d.membershipId}>
                {d.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Applies to">
        {(f) => (
          <Select {...f} value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="all">All services</option>
            <optgroup label="Category">
              {categories.map((c) => (
                <option key={c.id} value={`c:${c.id}`}>
                  {optionLabel(c)}
                </option>
              ))}
            </optgroup>
            <optgroup label="Service">
              {services.map((s) => (
                <option key={s.id} value={`s:${s.id}`}>
                  {optionLabel(s)}
                </option>
              ))}
            </optgroup>
          </Select>
        )}
      </Field>
      <Field label="Basis">
        {(f) => (
          <Select {...f} value={basis} onChange={(e) => setBasis(e.target.value as 'percent' | 'fixed')}>
            <option value="percent">Percentage of the billed value before tax</option>
            <option value="fixed">Fixed amount per unit</option>
          </Select>
        )}
      </Field>
      <Field label={basis === 'percent' ? 'Share (%)' : 'Amount per unit (₹)'}>
        {(f) => <Input {...f} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />}
      </Field>
      <div className="flex gap-3">
        <DateField label="Effective from" value={effectiveFrom} onChange={setEffectiveFrom} />
        <DateField label="Effective to (optional)" value={effectiveTo} onChange={setEffectiveTo} />
      </div>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!valid} onClick={() => m.mutate()}>
          Save rule
        </Button>
      </div>
    </div>
  );
}

function PayoutForm({
  doctorId,
  from,
  to,
  due,
  onDone,
}: {
  doctorId: string;
  from: string;
  to: string;
  due: number;
  onDone: () => void;
}) {
  const api = useApi();
  const hospitals = useHospitals();
  const list = hospitals.data?.data ?? [];
  const [hospitalId, setHospitalId] = useState('');
  const [amount, setAmount] = useState(due > 0 ? (due / 100).toFixed(2) : '');
  const [mode, setMode] = useState<PaymentMode | 'cheque'>('bank_transfer');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const chosenHospital = hospitalId || list[0]?.id || '';
  const m = useMutation({
    mutationFn: () =>
      api.post('/api/v1/revenue-share/payouts', {
        doctorId,
        hospitalId: chosenHospital,
        periodFrom: from,
        periodTo: to,
        amountMinor: toMinor(amount),
        mode,
        reference: reference.trim() || undefined,
        note: note.trim() || undefined,
      }),
    onSuccess: onDone,
  });
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">
        Period {fmtDate(from)} – {fmtDate(to)} · balance {formatMoney(due)}
      </p>
      {list.length > 1 && (
        <Field label="Paid by hospital">
          {(f) => (
            <Select {...f} value={chosenHospital} onChange={(e) => setHospitalId(e.target.value)}>
              {list.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      <Field label="Amount (₹)">
        {(f) => (
          <Input {...f} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        )}
      </Field>
      <Field label="Mode">
        {(f) => (
          <Select {...f} value={mode} onChange={(e) => setMode(e.target.value as PaymentMode | 'cheque')}>
            {Object.entries(MODE_LABEL)
              .filter(([k]) => k !== 'deposit')
              .map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
          </Select>
        )}
      </Field>
      {mode !== 'cash' && (
        <Field label="Reference">
          {(f) => <Input {...f} value={reference} onChange={(e) => setReference(e.target.value)} />}
        </Field>
      )}
      <Field label="Note">
        {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button
          busy={m.isPending}
          disabled={!chosenHospital || toMinor(amount) <= 0 || (mode !== 'cash' && !reference.trim())}
          onClick={() => m.mutate()}
        >
          Record payout
        </Button>
      </div>
    </div>
  );
}

/** A doctor's own revenue-share statement (R13-11). */
export function MySharePage() {
  const api = useApi();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const statement = useQuery({
    queryKey: ['revenue-share', 'mine', from, to],
    queryFn: () => api.get<RevenueShareStatement>('/api/v1/revenue-share/my-statement', { from, to }),
    enabled: !!from && !!to,
  });
  return (
    <>
      <PageHeader
        title="My revenue share"
        description="Your share of billed services and the payouts made."
      />
      <Card>
        <div className="flex flex-wrap gap-3">
          <DateField label="From" value={from} onChange={setFrom} />
          <DateField label="To" value={to} onChange={setTo} />
        </div>
        {statement.isError && <Alert>{errorMessage(statement.error)}</Alert>}
        {statement.data && (
          <div className="mt-3 grid gap-4">
            <StatementTable s={statement.data} />
            <Table
              rows={statement.data.payouts.filter((p) => p.status === 'paid')}
              rowKey={(p) => p.id}
              empty="No payouts for this period."
              columns={[
                { header: 'Paid', cell: (p) => fmtTime(p.paidAt) },
                { header: 'Period', cell: (p) => `${fmtDate(p.periodFrom)} – ${fmtDate(p.periodTo)}` },
                { header: 'Amount', cell: (p) => `${formatMoney(p.amountMinor)} · ${MODE_LABEL[p.mode]}` },
              ]}
            />
          </div>
        )}
      </Card>
    </>
  );
}
