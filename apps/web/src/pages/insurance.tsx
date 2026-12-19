import type {
  Claim,
  ClaimStatus,
  ClaimSummary,
  InsuranceEvent,
  InsuranceReport,
  InsuranceReportKind,
  Payer,
  PayerKind,
  Preauthorization,
  PreauthStatus,
  PreauthSummary,
  VisitInsurance,
} from '@hms/contracts';
import { CLAIM_STATUSES, INSURANCE_REPORTS, PAYER_KINDS, PREAUTH_STATUSES } from '@hms/contracts';
import {
  Alert,
  Badge,
  Button,
  Card,
  DescriptionList,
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
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useMasterOptions, optionLabel } from '../lib/data';
import { dateTimeIn } from '../lib/time';
import { NhcxCard } from './interop';
import { BranchPicker, useBranchChoice } from './appointments';
import { ReasonDialog } from './common';
import { cell, DateField } from './finance';
import { DialogForm } from './ipd';

/**
 * Phase 15A (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md §4–§6): payers, the payer of a visit, pre-authorizations,
 * claims, settlements and insurance reports.
 */

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const at = (iso: string | null) => (iso ? dateTimeIn(iso, LOCAL_TZ) : '—');
const today = () => new Date().toLocaleDateString('en-CA');
const monthStart = () => `${today().slice(0, 8)}01`;
const rupees = (minor: number) => (minor / 100).toFixed(2);

export const PAYER_KIND: Record<PayerKind, string> = {
  insurer: 'Insurer',
  tpa: 'TPA',
  corporate: 'Corporate',
  government_scheme: 'Government scheme',
};
export const PREAUTH_STATUS: Record<PreauthStatus, [string, Tone]> = {
  draft: ['Draft', 'neutral'],
  submitted: ['Submitted', 'info'],
  query: ['Query', 'warning'],
  approved: ['Approved', 'success'],
  partially_approved: ['Partly approved', 'success'],
  rejected: ['Rejected', 'danger'],
  cancelled: ['Cancelled', 'neutral'],
};
export const CLAIM_STATUS: Record<ClaimStatus, [string, Tone]> = {
  draft: ['Draft', 'neutral'],
  submitted: ['Submitted', 'info'],
  query: ['Query', 'warning'],
  partially_settled: ['Partly settled', 'warning'],
  settled: ['Settled', 'success'],
  rejected: ['Rejected', 'danger'],
  cancelled: ['Cancelled', 'neutral'],
};
const EVENT_LABEL: Record<string, string> = {
  created: 'Created',
  updated: 'Changed',
  refreshed: 'Bills refreshed',
  submitted: 'Submitted',
  query: 'Payer query',
  query_answered: 'Query answered',
  decided: 'Payer decision',
  enhancement: 'Enhancement requested',
  settlement: 'Settlement',
  cancelled: 'Cancelled',
};
const REPORT_LABEL: Record<InsuranceReportKind, string> = {
  preauthorizations: 'Pre-authorizations',
  claims: 'Claims',
  receivables: 'Payer receivables ageing',
  settlements: 'Settlements and deductions',
};

const StatusBadge = ({ s }: { s: [string, Tone] | undefined }) =>
  s ? <Badge tone={s[1]}>{s[0]}</Badge> : null;

function useInvalidateInsurance() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [
        'payers',
        'preauths',
        'preauth',
        'claims',
        'claim',
        'visit-insurance',
        'visit',
        'visit-billing',
        'bills',
      ].map((k) => qc.invalidateQueries({ queryKey: [k] })),
    );
}

// ------------------------------------------------------------------------------------------------ payers (R15-1)
export function usePayers(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['payers'],
    queryFn: () => api.get<{ data: Payer[] }>('/api/v1/payers'),
    enabled,
    staleTime: 30_000,
  });
}

export function PayersPage() {
  const access = useAccess();
  const payers = usePayers();
  const [editing, setEditing] = useState<Payer | 'new' | null>(null);
  const manage = access.organizationWide('payer:manage');
  if (payers.isError) return <Alert>{errorMessage(payers.error)}</Alert>;
  if (!payers.data) return <Loading />;
  return (
    <>
      <PageHeader
        title="Payers"
        description="Insurers, TPAs, corporates and government schemes, with their price lists."
        actions={manage && <Button onClick={() => setEditing('new')}>New payer</Button>}
      />
      <Card>
        <Table
          rows={payers.data.data}
          rowKey={(p) => p.id}
          empty="No payers yet."
          columns={[
            { header: 'Code', cell: (p) => <span className="font-mono">{p.code}</span> },
            { header: 'Name', cell: (p) => p.name },
            { header: 'Kind', cell: (p) => PAYER_KIND[p.kind] },
            { header: 'TPA', cell: (p) => p.tpa?.name ?? '—' },
            { header: 'Price list', cell: (p) => p.priceCategory?.name ?? 'Standard prices' },
            { header: 'Credit days', cell: (p) => p.creditDays },
            {
              header: 'Status',
              cell: (p) => (p.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>),
            },
            {
              header: '',
              cell: (p) =>
                manage && (
                  <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setEditing(p)}>
                    Edit
                  </Button>
                ),
            },
          ]}
        />
      </Card>
      {editing && (
        <PayerDialog
          payer={editing === 'new' ? null : editing}
          tpas={payers.data.data.filter((p) => p.kind === 'tpa' && p.isActive)}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

function PayerDialog({ payer, tpas, onClose }: { payer: Payer | null; tpas: Payer[]; onClose: () => void }) {
  const api = useApi();
  const invalidate = useInvalidateInsurance();
  const categories = useMasterOptions('patient-categories');
  const [v, setV] = useState({
    code: payer?.code ?? '',
    name: payer?.name ?? '',
    kind: payer?.kind ?? ('insurer' as PayerKind),
    tpaId: payer?.tpa?.id ?? '',
    contactPerson: payer?.contactPerson ?? '',
    email: payer?.email ?? '',
    phone: payer?.phone ?? '',
    address: payer?.address ?? '',
    claimNote: payer?.claimNote ?? '',
    creditDays: String(payer?.creditDays ?? 30),
    priceCategoryId: payer?.priceCategory?.id ?? '',
    nhcxCode: payer?.nhcxCode ?? '',
    isActive: payer?.isActive ?? true,
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) =>
    setV({ ...v, [k]: e.target.value });
  const orNull = (s: string) => (s.trim() ? s.trim() : null);
  const hasTpa = v.kind === 'insurer' || v.kind === 'government_scheme';
  const fields = {
    name: v.name.trim(),
    kind: v.kind,
    tpaId: hasTpa && v.tpaId ? v.tpaId : null,
    contactPerson: orNull(v.contactPerson),
    email: orNull(v.email),
    phone: orNull(v.phone),
    address: orNull(v.address),
    claimNote: orNull(v.claimNote),
    creditDays: Number(v.creditDays),
    priceCategoryId: v.priceCategoryId || null,
    nhcxCode: orNull(v.nhcxCode),
  };
  return (
    <DialogForm
      title={payer ? `Edit ${payer.name}` : 'New payer'}
      action={payer ? 'Save' : 'Add payer'}
      onClose={onClose}
      disabled={!v.name.trim() || (!payer && !v.code.trim())}
      onSubmit={async () => {
        if (payer)
          await api.patch(`/api/v1/payers/${payer.id}`, { ...fields, isActive: v.isActive }, payer.version);
        else await api.post('/api/v1/payers', { code: v.code.trim(), ...fields });
        await invalidate();
        onClose();
      }}
    >
      {(errors) => (
        <>
          {!payer && (
            <Field label="Code" error={errors.code}>
              {(f) => <Input {...f} value={v.code} onChange={set('code')} />}
            </Field>
          )}
          <Field label="Name" error={errors.name}>
            {(f) => <Input {...f} value={v.name} onChange={set('name')} />}
          </Field>
          <Field label="Kind" error={errors.kind}>
            {(f) => (
              <Select {...f} value={v.kind} onChange={set('kind')}>
                {PAYER_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {PAYER_KIND[k]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {hasTpa && (
            <Field label="Administered by (TPA)" error={errors.tpaId}>
              {(f) => (
                <Select {...f} value={v.tpaId} onChange={set('tpaId')}>
                  <option value="">No TPA</option>
                  {tpas
                    .filter((t) => t.id !== payer?.id)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
          )}
          <Field label="Price list (patient category)" error={errors.priceCategoryId}>
            {(f) => (
              <Select {...f} value={v.priceCategoryId} onChange={set('priceCategoryId')}>
                <option value="">Standard prices</option>
                {(categories.data?.data ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {optionLabel(c)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Credit days" error={errors.creditDays}>
            {(f) => <Input {...f} inputMode="numeric" value={v.creditDays} onChange={set('creditDays')} />}
          </Field>
          <Field label="Contact person" error={errors.contactPerson}>
            {(f) => <Input {...f} value={v.contactPerson} onChange={set('contactPerson')} />}
          </Field>
          <Field label="Email" error={errors.email}>
            {(f) => <Input {...f} type="email" value={v.email} onChange={set('email')} />}
          </Field>
          <Field label="Phone" error={errors.phone}>
            {(f) => <Input {...f} value={v.phone} onChange={set('phone')} />}
          </Field>
          <Field label="Address" error={errors.address}>
            {(f) => <Input {...f} value={v.address} onChange={set('address')} />}
          </Field>
          <Field label="Claim submission note" error={errors.claimNote}>
            {(f) => <Input {...f} value={v.claimNote} onChange={set('claimNote')} />}
          </Field>
          <Field
            label="NHCX participant code"
            error={errors.nhcxCode}
            hint="Given by the claims exchange; needed to send claims through it"
          >
            {(f) => <Input {...f} value={v.nhcxCode} onChange={set('nhcxCode')} />}
          </Field>
          {payer && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={v.isActive}
                onChange={(e) => setV({ ...v, isActive: e.target.checked })}
              />
              Active
            </label>
          )}
        </>
      )}
    </DialogForm>
  );
}

// ------------------------------------------------------------------------------------------------ insurance desk
type Tab = 'preauths' | 'claims' | 'reports';
const TABS: [Tab, string][] = [
  ['preauths', 'Pre-authorizations'],
  ['claims', 'Claims'],
  ['reports', 'Reports'],
];

export function InsuranceDeskPage() {
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [tab, setTab] = useState<Tab>('preauths');
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Insurance desk"
        description="Pre-authorizations, claims and their settlement. Start them from the patient’s visit."
      />
      <div className="mb-4 w-64">
        <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
      </div>
      <div role="tablist" className="mb-4 flex flex-wrap gap-1 border-b border-slate-200">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            type="button"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
              tab === key
                ? 'border-teal-700 text-teal-800'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {branchId && (
        <div role="tabpanel">
          {tab === 'preauths' && <PreauthsTab branchId={branchId} />}
          {tab === 'claims' && <ClaimsTab branchId={branchId} />}
          {tab === 'reports' && <ReportsTab branchId={branchId} />}
        </div>
      )}
    </>
  );
}

function PayerFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const payers = usePayers();
  return (
    <Field label="Payer">
      {(f) => (
        <Select {...f} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">All payers</option>
          {(payers.data?.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

function PreauthTable({ rows }: { rows: PreauthSummary[] }) {
  return (
    <Table
      rows={rows}
      rowKey={(a) => a.id}
      empty="No pre-authorizations."
      columns={[
        {
          header: 'Number',
          cell: (a) => (
            <Link
              to="/preauthorizations/$id"
              params={{ id: a.id }}
              className="font-mono text-teal-700 hover:underline"
            >
              {a.number}
            </Link>
          ),
        },
        { header: 'Patient', cell: (a) => `${a.patient.name} (${a.patient.uhid})` },
        { header: 'Payer', cell: (a) => a.payer.name },
        { header: 'Status', cell: (a) => <StatusBadge s={PREAUTH_STATUS[a.status]} /> },
        { header: 'Requested', cell: (a) => formatMoney(a.requestedMinor) },
        { header: 'Approved', cell: (a) => formatMoney(a.approvedMinor) },
        { header: 'Created', cell: (a) => at(a.createdAt) },
      ]}
    />
  );
}

function ClaimTable({ rows }: { rows: ClaimSummary[] }) {
  return (
    <Table
      rows={rows}
      rowKey={(c) => c.id}
      empty="No claims."
      columns={[
        {
          header: 'Number',
          cell: (c) => (
            <Link to="/claims/$id" params={{ id: c.id }} className="font-mono text-teal-700 hover:underline">
              {c.number}
            </Link>
          ),
        },
        { header: 'Patient', cell: (c) => `${c.patient.name} (${c.patient.uhid})` },
        { header: 'Payer', cell: (c) => c.payer.name },
        { header: 'Status', cell: (c) => <StatusBadge s={CLAIM_STATUS[c.status]} /> },
        { header: 'Claimed', cell: (c) => formatMoney(c.claimedMinor) },
        { header: 'Outstanding', cell: (c) => formatMoney(c.outstandingMinor) },
        { header: 'Days', cell: (c) => c.daysOutstanding ?? '—' },
      ]}
    />
  );
}

function PreauthsTab({ branchId }: { branchId: string }) {
  const api = useApi();
  const [status, setStatus] = useState('');
  const [payerId, setPayerId] = useState('');
  const list = useQuery({
    queryKey: ['preauths', branchId, status, payerId],
    queryFn: () =>
      api.get<{ data: PreauthSummary[] }>('/api/v1/preauthorizations', {
        branchId,
        status: status || undefined,
        payerId: payerId || undefined,
      }),
  });
  return (
    <Card>
      <div className="mb-4 flex flex-wrap gap-3">
        <div className="w-48">
          <Field label="Status">
            {(f) => (
              <Select {...f} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All</option>
                {PREAUTH_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {PREAUTH_STATUS[s][0]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <div className="w-64">
          <PayerFilter value={payerId} onChange={setPayerId} />
        </div>
      </div>
      {list.isError ? (
        <Alert>{errorMessage(list.error)}</Alert>
      ) : !list.data ? (
        <Loading />
      ) : (
        <PreauthTable rows={list.data.data} />
      )}
    </Card>
  );
}

function ClaimsTab({ branchId }: { branchId: string }) {
  const api = useApi();
  const [status, setStatus] = useState('');
  const [payerId, setPayerId] = useState('');
  const list = useQuery({
    queryKey: ['claims', branchId, status, payerId],
    queryFn: () =>
      api.get<{ data: ClaimSummary[] }>('/api/v1/claims', {
        branchId,
        status: status || undefined,
        payerId: payerId || undefined,
      }),
  });
  return (
    <Card>
      <div className="mb-4 flex flex-wrap gap-3">
        <div className="w-48">
          <Field label="Status">
            {(f) => (
              <Select {...f} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All</option>
                {CLAIM_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {CLAIM_STATUS[s][0]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <div className="w-64">
          <PayerFilter value={payerId} onChange={setPayerId} />
        </div>
      </div>
      {list.isError ? (
        <Alert>{errorMessage(list.error)}</Alert>
      ) : !list.data ? (
        <Loading />
      ) : (
        <ClaimTable rows={list.data.data} />
      )}
    </Card>
  );
}

function ReportsTab({ branchId }: { branchId: string }) {
  const api = useApi();
  const [kind, setKind] = useState<InsuranceReportKind>('receivables');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [downloadError, setDownloadError] = useState('');
  const report = useQuery({
    queryKey: ['insurance-report', kind, branchId, from, to],
    queryFn: () => api.get<InsuranceReport>(`/api/v1/insurance-reports/${kind}`, { branchId, from, to }),
    enabled: !!from && !!to,
  });
  const download = async () => {
    setDownloadError('');
    try {
      const qs = new URLSearchParams({ branchId, from, to, format: 'csv' });
      const blob = await api.blob(`/api/v1/insurance-reports/${kind}?${qs}`);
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
  const r = report.data;
  return (
    <>
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-72">
            <Field label="Report">
              {(f) => (
                <Select {...f} value={kind} onChange={(e) => setKind(e.target.value as InsuranceReportKind)}>
                  {INSURANCE_REPORTS.map((k) => (
                    <option key={k} value={k}>
                      {REPORT_LABEL[k]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <DateField
            label={kind === 'receivables' ? 'From (unused)' : 'From'}
            value={from}
            onChange={setFrom}
          />
          <DateField label={kind === 'receivables' ? 'As of' : 'To'} value={to} onChange={setTo} />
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

function EventsTable({ events }: { events: InsuranceEvent[] }) {
  return (
    <Table
      rows={events}
      rowKey={(e) => e.id}
      empty="No events."
      columns={[
        { header: 'When', cell: (e) => at(e.recordedAt) },
        { header: 'Event', cell: (e) => EVENT_LABEL[e.kind] ?? e.kind },
        { header: 'Amount', cell: (e) => (e.amountMinor !== null ? formatMoney(e.amountMinor) : '—') },
        { header: 'Payer reference', cell: (e) => e.payerReference ?? '—' },
        { header: 'Note', cell: (e) => e.note ?? '—' },
        { header: 'By', cell: (e) => e.recordedBy?.name ?? '—' },
      ]}
    />
  );
}

/** A note and an optional payer reference, for submissions, queries and answers. */
function StepDialog({
  title,
  action,
  noteRequired,
  withReference,
  onClose,
  onSubmit,
}: {
  title: string;
  action: string;
  noteRequired?: boolean;
  withReference?: boolean;
  onClose: () => void;
  onSubmit: (body: { note?: string; payerReference?: string }) => Promise<unknown>;
}) {
  const [note, setNote] = useState('');
  const [reference, setReference] = useState('');
  return (
    <DialogForm
      title={title}
      action={action}
      onClose={onClose}
      disabled={noteRequired && !note.trim()}
      onSubmit={async () => {
        await onSubmit({ note: note.trim() || undefined, payerReference: reference.trim() || undefined });
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label={noteRequired ? 'What the payer asked' : 'Note'} error={errors.note}>
            {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          {withReference && (
            <Field label="Payer reference" error={errors.payerReference}>
              {(f) => <Input {...f} value={reference} onChange={(e) => setReference(e.target.value)} />}
            </Field>
          )}
        </>
      )}
    </DialogForm>
  );
}

function AmountDialog({
  title,
  action,
  label,
  initial = '',
  withReference,
  noteLabel,
  onClose,
  onSubmit,
}: {
  title: string;
  action: string;
  label: string;
  initial?: string;
  withReference?: boolean;
  noteLabel: string;
  onClose: () => void;
  onSubmit: (b: { amountMinor: number; note: string; payerReference?: string }) => Promise<unknown>;
}) {
  const [amount, setAmount] = useState(initial);
  const [note, setNote] = useState('');
  const [reference, setReference] = useState('');
  return (
    <DialogForm
      title={title}
      action={action}
      onClose={onClose}
      disabled={amount.trim() === ''}
      onSubmit={async () => {
        await onSubmit({
          amountMinor: toMinor(amount),
          note: note.trim(),
          payerReference: reference.trim() || undefined,
        });
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label={label} error={errors.approvedMinor ?? errors.amountMinor}>
            {(f) => (
              <Input {...f} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            )}
          </Field>
          {withReference && (
            <Field label="Payer reference" error={errors.payerReference}>
              {(f) => <Input {...f} value={reference} onChange={(e) => setReference(e.target.value)} />}
            </Field>
          )}
          <Field label={noteLabel} error={errors.note}>
            {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ------------------------------------------------------------------------------------------------ pre-authorization page
type PreauthDialog = 'submit' | 'query' | 'decide' | 'enhance' | 'cancel' | null;

export function PreauthPage({ id }: { id: string }) {
  const api = useApi();
  const access = useAccess();
  const invalidate = useInvalidateInsurance();
  const [dialog, setDialog] = useState<PreauthDialog>(null);
  const detail = useQuery({
    queryKey: ['preauth', id],
    queryFn: () => api.get<Preauthorization>(`/api/v1/preauthorizations/${id}`),
  });
  if (detail.isError) return <Alert>{errorMessage(detail.error)}</Alert>;
  if (!detail.data) return <Loading />;
  const a = detail.data;
  const manage = access.has('preauth:manage');
  const post = (path: string, body: object) =>
    api.post(`/api/v1/preauthorizations/${id}/${path}`, body, { version: a.version }).then(invalidate);
  return (
    <>
      <PageHeader
        title={`Pre-authorization ${a.number}`}
        description={`${a.patient.name} (${a.patient.uhid}) · ${a.payer.name}${a.tpa ? ` via ${a.tpa.name}` : ''}`}
        actions={
          <span className="flex flex-wrap gap-2">
            <Link
              to="/visits/$id"
              params={{ id: a.encounter.id }}
              className="rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
            >
              Visit {a.encounter.number}
            </Link>
            {manage && (a.status === 'draft' || a.status === 'query') && (
              <Button onClick={() => setDialog('submit')}>
                {a.status === 'query' ? 'Answer query' : 'Submit'}
              </Button>
            )}
            {manage && a.status === 'submitted' && (
              <>
                <Button variant="secondary" onClick={() => setDialog('query')}>
                  Record query
                </Button>
                <Button onClick={() => setDialog('decide')}>Record decision</Button>
              </>
            )}
            {manage && (a.status === 'approved' || a.status === 'partially_approved') && (
              <Button variant="secondary" onClick={() => setDialog('enhance')}>
                Request enhancement
              </Button>
            )}
            {manage && ['draft', 'submitted', 'query'].includes(a.status) && a.approvedMinor === 0 && (
              <Button variant="danger" onClick={() => setDialog('cancel')}>
                Cancel
              </Button>
            )}
          </span>
        }
      />
      <div className="grid gap-4">
        <Card title="Request">
          <DescriptionList
            items={[
              ['Status', <StatusBadge key="s" s={PREAUTH_STATUS[a.status]} />],
              ['Requested', formatMoney(a.requestedMinor)],
              ['Approved', formatMoney(a.approvedMinor)],
              ['Enhancements', a.enhancements],
              ['Policy', [a.coverage.policyNumber, a.coverage.memberId].filter(Boolean).join(' · ') || '—'],
              ['Diagnosis', a.diagnosis],
              ['Treatment', a.treatment],
              ['Expected stay', a.expectedDays ? `${a.expectedDays} days` : '—'],
              ['Payer reference', a.payerReference ?? '—'],
              ['Submitted', at(a.submittedAt)],
              ['Decided', at(a.decidedAt)],
              ...(a.cancelReason ? ([['Cancelled', a.cancelReason]] as [string, string][]) : []),
            ]}
          />
        </Card>
        <Card title="History">
          <EventsTable events={a.events} />
        </Card>
        <DocumentsCard docs={a.documents} />
        <NhcxCard
          use="preauthorization"
          id={a.id}
          submitted={a.status !== 'draft' && a.status !== 'cancelled'}
        />
      </div>
      {(dialog === 'submit' || dialog === 'query') && (
        <StepDialog
          title={
            dialog === 'query'
              ? 'Payer query'
              : a.status === 'query'
                ? 'Answer the query'
                : 'Submit to the payer'
          }
          action={dialog === 'query' ? 'Record query' : 'Submit'}
          noteRequired={dialog === 'query'}
          withReference={dialog === 'submit'}
          onClose={() => setDialog(null)}
          onSubmit={(b) => post(dialog, b)}
        />
      )}
      {dialog === 'decide' && (
        <AmountDialog
          title="Payer decision"
          action="Record decision"
          label="Amount approved now (₹, 0 rejects)"
          initial={rupees(a.requestedMinor - a.approvedMinor)}
          withReference
          noteLabel="Note"
          onClose={() => setDialog(null)}
          onSubmit={(b) =>
            post('decision', {
              approvedMinor: b.amountMinor,
              payerReference: b.payerReference,
              note: b.note || undefined,
            })
          }
        />
      )}
      {dialog === 'enhance' && (
        <AmountDialog
          title="Request an enhancement"
          action="Request"
          label="Further amount (₹)"
          noteLabel="Why more is needed"
          onClose={() => setDialog(null)}
          onSubmit={(b) => post('enhancements', { amountMinor: b.amountMinor, note: b.note })}
        />
      )}
      <ReasonDialog
        title={dialog === 'cancel' ? 'Cancel the pre-authorization' : null}
        action="Cancel it"
        danger
        onClose={() => setDialog(null)}
        onSubmit={(reason) => post('cancel', { reason })}
      />
    </>
  );
}

function DocumentsCard({ docs }: { docs: Preauthorization['documents'] }) {
  return (
    <Card title="Documents">
      {docs.length === 0 ? (
        <p className="text-sm text-slate-600">
          No documents attached. Upload them on the patient record (category Insurance).
        </p>
      ) : (
        <ul className="grid gap-1 text-sm">
          {docs.map((d) => (
            <li key={d.id}>
              {d.title} · {at(d.addedAt)}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ claim page
type ClaimDialog = 'submit' | 'query' | 'settle' | 'cancel' | null;

export function ClaimPage({ id }: { id: string }) {
  const api = useApi();
  const access = useAccess();
  const invalidate = useInvalidateInsurance();
  const [dialog, setDialog] = useState<ClaimDialog>(null);
  const [error, setError] = useState('');
  const detail = useQuery({
    queryKey: ['claim', id],
    queryFn: () => api.get<Claim>(`/api/v1/claims/${id}`),
  });
  if (detail.isError) return <Alert>{errorMessage(detail.error)}</Alert>;
  if (!detail.data) return <Loading />;
  const c = detail.data;
  const manage = access.has('claim:manage');
  const post = (path: string, body: object) =>
    api.post(`/api/v1/claims/${id}/${path}`, body, { version: c.version }).then(invalidate);
  const open = ['submitted', 'query', 'partially_settled'].includes(c.status) && c.outstandingMinor > 0;
  return (
    <>
      <PageHeader
        title={`Claim ${c.number}`}
        description={`${c.patient.name} (${c.patient.uhid}) · ${c.payer.name}${c.tpa ? ` via ${c.tpa.name}` : ''}`}
        actions={
          <span className="flex flex-wrap gap-2">
            <Link
              to="/visits/$id"
              params={{ id: c.encounter.id }}
              className="rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
            >
              Visit {c.encounter.number}
            </Link>
            {manage && c.status === 'draft' && (
              <Button
                variant="secondary"
                onClick={() => {
                  setError('');
                  post('refresh', {}).catch((e) => setError(errorMessage(e)));
                }}
              >
                Refresh bills
              </Button>
            )}
            {manage && (c.status === 'draft' || c.status === 'query') && (
              <Button onClick={() => setDialog('submit')}>
                {c.status === 'query' ? 'Answer query' : 'Submit claim'}
              </Button>
            )}
            {manage && c.status === 'submitted' && (
              <Button variant="secondary" onClick={() => setDialog('query')}>
                Record query
              </Button>
            )}
            {access.has('claim:settle') && open && (
              <Button onClick={() => setDialog('settle')}>Record settlement</Button>
            )}
            {manage && c.status === 'draft' && (
              <Button variant="danger" onClick={() => setDialog('cancel')}>
                Cancel
              </Button>
            )}
          </span>
        }
      />
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      <div className="grid gap-4">
        <Card title="Claim">
          <DescriptionList
            items={[
              ['Status', <StatusBadge key="s" s={CLAIM_STATUS[c.status]} />],
              ['Claimed', formatMoney(c.claimedMinor)],
              ['Received', formatMoney(c.receivedMinor)],
              ['TDS', formatMoney(c.tdsMinor)],
              ['Disallowed', formatMoney(c.disallowedMinor)],
              ['Outstanding', formatMoney(c.outstandingMinor)],
              ['Policy', [c.coverage.policyNumber, c.coverage.memberId].filter(Boolean).join(' · ') || '—'],
              ['Payer reference', c.payerReference ?? '—'],
              ['Submitted', at(c.submittedAt)],
              ['Days outstanding', c.daysOutstanding ?? '—'],
              ['Closed', at(c.settledAt)],
              ...(c.cancelReason ? ([['Cancelled', c.cancelReason]] as [string, string][]) : []),
            ]}
          />
        </Card>
        <Card title="Bills">
          <Table
            rows={c.bills}
            rowKey={(b) => b.billId}
            columns={[
              { header: 'Bill', cell: (b) => <span className="font-mono">{b.number}</span> },
              { header: 'Issued', cell: (b) => at(b.issuedAt) },
              { header: 'Payer share', cell: (b) => formatMoney(b.payerMinor) },
              { header: 'Received', cell: (b) => formatMoney(b.payerPaidMinor) },
              { header: 'TDS', cell: (b) => formatMoney(b.payerTdsMinor) },
              { header: 'Moved to patient', cell: (b) => formatMoney(b.payerMovedMinor) },
              { header: 'Written off', cell: (b) => formatMoney(b.payerWrittenOffMinor) },
              { header: 'Payer due', cell: (b) => formatMoney(b.payerBalanceMinor) },
            ]}
          />
        </Card>
        <Card title="Settlements">
          <Table
            rows={c.settlements}
            rowKey={(s) => s.id}
            empty="No settlement yet."
            columns={[
              { header: 'Date', cell: (s) => s.settledOn },
              { header: 'Received', cell: (s) => formatMoney(s.receivedMinor) },
              { header: 'TDS', cell: (s) => formatMoney(s.tdsMinor) },
              {
                header: 'Disallowed',
                cell: (s) =>
                  s.disallowedMinor
                    ? `${formatMoney(s.disallowedMinor)} ${
                        s.disallowedAction === 'moved_to_patient' ? '(to patient)' : '(written off)'
                      }`
                    : '—',
              },
              { header: 'Reason', cell: (s) => s.reason ?? '—' },
              { header: 'UTR', cell: (s) => s.payerReference ?? '—' },
              { header: 'By', cell: (s) => s.recordedBy?.name ?? '—' },
            ]}
          />
        </Card>
        <Card title="History">
          <EventsTable events={c.events} />
        </Card>
        <DocumentsCard docs={c.documents} />
        <NhcxCard use="claim" id={c.id} submitted={c.status !== 'draft' && c.status !== 'cancelled'} />
      </div>
      {(dialog === 'submit' || dialog === 'query') && (
        <StepDialog
          title={
            dialog === 'query'
              ? 'Payer query'
              : c.status === 'query'
                ? 'Answer the query'
                : 'Submit the claim'
          }
          action={dialog === 'query' ? 'Record query' : 'Submit'}
          noteRequired={dialog === 'query'}
          withReference={dialog === 'submit'}
          onClose={() => setDialog(null)}
          onSubmit={(b) => post(dialog, b)}
        />
      )}
      {dialog === 'settle' && (
        <SettleDialog claim={c} onClose={() => setDialog(null)} onSubmit={(b) => post('settlements', b)} />
      )}
      <ReasonDialog
        title={dialog === 'cancel' ? 'Cancel the claim' : null}
        action="Cancel it"
        danger
        onClose={() => setDialog(null)}
        onSubmit={(reason) => post('cancel', { reason })}
      />
    </>
  );
}

function SettleDialog({
  claim,
  onClose,
  onSubmit,
}: {
  claim: Claim;
  onClose: () => void;
  onSubmit: (body: object) => Promise<unknown>;
}) {
  const [v, setV] = useState({
    received: '',
    tds: '',
    disallowed: '',
    action: 'moved_to_patient',
    reason: '',
    reference: '',
    settledOn: today(),
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) =>
    setV({ ...v, [k]: e.target.value });
  const disallowed = toMinor(v.disallowed || '0');
  return (
    <DialogForm
      title={`Settlement of ${claim.number}`}
      action="Record settlement"
      onClose={onClose}
      onSubmit={async () => {
        await onSubmit({
          receivedMinor: toMinor(v.received || '0'),
          tdsMinor: toMinor(v.tds || '0'),
          disallowedMinor: disallowed,
          disallowedAction: disallowed > 0 ? v.action : undefined,
          reason: disallowed > 0 ? v.reason.trim() : undefined,
          payerReference: v.reference.trim() || undefined,
          settledOn: v.settledOn,
        });
        onClose();
      }}
    >
      {(errors) => (
        <>
          <p className="text-sm text-slate-700">Outstanding {formatMoney(claim.outstandingMinor)}</p>
          <Field label="Amount received (₹)" error={errors.receivedMinor}>
            {(f) => <Input {...f} inputMode="decimal" value={v.received} onChange={set('received')} />}
          </Field>
          <Field label="Payment reference (UTR)" error={errors.payerReference}>
            {(f) => <Input {...f} value={v.reference} onChange={set('reference')} />}
          </Field>
          <Field label="TDS deducted (₹)" error={errors.tdsMinor}>
            {(f) => <Input {...f} inputMode="decimal" value={v.tds} onChange={set('tds')} />}
          </Field>
          <Field label="Disallowed (₹)" error={errors.disallowedMinor}>
            {(f) => <Input {...f} inputMode="decimal" value={v.disallowed} onChange={set('disallowed')} />}
          </Field>
          {disallowed > 0 && (
            <>
              <Field label="Disallowed amount" error={errors.disallowedAction}>
                {(f) => (
                  <Select {...f} value={v.action} onChange={set('action')}>
                    <option value="moved_to_patient">Move to the patient’s share</option>
                    <option value="written_off">Write off</option>
                  </Select>
                )}
              </Field>
              <Field label="Reason for the deduction" error={errors.reason}>
                {(f) => <Input {...f} value={v.reason} onChange={set('reason')} />}
              </Field>
            </>
          )}
          <Field label="Settlement date" error={errors.settledOn}>
            {(f) => <Input {...f} type="date" value={v.settledOn} onChange={set('settledOn')} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ------------------------------------------------------------------------------------------------ visit card (R15-4)
/** Payer, pre-authorizations and claims of a visit; shown on the visit page and the inpatient chart. */
export function VisitInsuranceCard({ visitId }: { visitId: string }) {
  const api = useApi();
  const access = useAccess();
  const invalidate = useInvalidateInsurance();
  const [dialog, setDialog] = useState<'payer' | 'preauth' | null>(null);
  const [error, setError] = useState('');
  const info = useQuery({
    queryKey: ['visit-insurance', visitId],
    queryFn: () => api.get<VisitInsurance>(`/api/v1/visits/${visitId}/insurance`),
    retry: false,
  });
  if (info.isError) return null;
  if (!info.data) return <Loading />;
  const d = info.data;
  const isOpen = ['arrived', 'in_progress', 'on_hold'].includes(d.encounterStatus);
  const linked = d.coverages.filter((c) => c.payer);
  const claimable =
    d.payer?.payer && !d.claims.some((c) => c.coverage.id === d.payer!.id && c.status !== 'cancelled');
  return (
    <Card
      title="Insurance"
      actions={
        <span className="flex flex-wrap gap-2">
          {access.has('preauth:manage') && isOpen && d.coverages.length > 0 && (
            <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setDialog('payer')}>
              {d.payer ? 'Change payer' : 'Bill to a payer'}
            </Button>
          )}
          {access.has('preauth:manage') && isOpen && linked.length > 0 && (
            <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setDialog('preauth')}>
              New pre-authorization
            </Button>
          )}
          {access.has('claim:manage') && claimable && (
            <Button
              variant="secondary"
              className="px-2 py-1 text-xs"
              onClick={() => {
                setError('');
                api
                  .post('/api/v1/claims', { encounterId: visitId, coverageId: d.payer!.id })
                  .then(invalidate)
                  .catch((e) => setError(errorMessage(e)));
              }}
            >
              Make claim
            </Button>
          )}
        </span>
      }
    >
      <div className="grid gap-3 text-sm">
        {error && <Alert>{error}</Alert>}
        <p>
          {d.payer ? (
            <>
              Billed to <strong>{d.payer.payer?.name ?? d.payer.payerName}</strong>
              {d.payer.policyNumber ? ` · policy ${d.payer.policyNumber}` : ''}
            </>
          ) : d.coverages.length ? (
            'The patient pays. Choose a payer to price new charges by its price list.'
          ) : (
            'No active coverage on the patient record.'
          )}
        </p>
        {d.cap && (
          <p>
            Approved {formatMoney(d.cap.approvedMinor)} · billed to the payer {formatMoney(d.cap.billedMinor)}{' '}
            · available {formatMoney(d.cap.availableMinor)}
          </p>
        )}
        {d.preauthorizations.length > 0 && <PreauthTable rows={d.preauthorizations} />}
        {d.claims.length > 0 && <ClaimTable rows={d.claims} />}
      </div>
      {dialog === 'payer' && (
        <VisitPayerDialog info={d} visitId={visitId} onClose={() => setDialog(null)} onDone={invalidate} />
      )}
      {dialog === 'preauth' && (
        <NewPreauthDialog info={d} visitId={visitId} onClose={() => setDialog(null)} onDone={invalidate} />
      )}
    </Card>
  );
}

function VisitPayerDialog({
  info,
  visitId,
  onClose,
  onDone,
}: {
  info: VisitInsurance;
  visitId: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [coverageId, setCoverageId] = useState(info.payer?.id ?? info.coverages[0]?.id ?? '');
  const [reason, setReason] = useState('');
  return (
    <DialogForm
      title="Payer of the visit"
      action="Save"
      onClose={onClose}
      disabled={reason.trim().length < 3}
      onSubmit={async () => {
        await api.put(
          `/api/v1/visits/${visitId}/payer`,
          { coverageId: coverageId || null, reason: reason.trim() },
          info.version,
        );
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Coverage" error={errors.coverageId}>
            {(f) => (
              <Select {...f} value={coverageId} onChange={(e) => setCoverageId(e.target.value)}>
                <option value="">Patient pays</option>
                {info.coverages.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.payer?.name ?? c.payerName}
                    {c.policyNumber ? ` (${c.policyNumber})` : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Alert tone="info">
            Charges posted from now on use the payer’s price list; earlier charges keep their price.
          </Alert>
          <Field label="Reason" error={errors.reason}>
            {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

function NewPreauthDialog({
  info,
  visitId,
  onClose,
  onDone,
}: {
  info: VisitInsurance;
  visitId: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const linked = info.coverages.filter((c) => c.payer);
  const [v, setV] = useState({
    coverageId: info.payer?.payer ? info.payer.id : (linked[0]?.id ?? ''),
    requested: '',
    diagnosis: '',
    treatment: '',
    days: '',
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) =>
    setV({ ...v, [k]: e.target.value });
  return (
    <DialogForm
      title="New pre-authorization"
      action="Save draft"
      onClose={onClose}
      disabled={!v.coverageId || !v.requested || !v.diagnosis.trim() || !v.treatment.trim()}
      onSubmit={async () => {
        await api.post('/api/v1/preauthorizations', {
          encounterId: visitId,
          coverageId: v.coverageId,
          requestedMinor: toMinor(v.requested),
          diagnosis: v.diagnosis.trim(),
          treatment: v.treatment.trim(),
          expectedDays: v.days ? Number(v.days) : null,
        });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Coverage" error={errors.coverageId}>
            {(f) => (
              <Select {...f} value={v.coverageId} onChange={set('coverageId')}>
                {linked.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.payer!.name}
                    {c.policyNumber ? ` (${c.policyNumber})` : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Amount requested (₹)" error={errors.requestedMinor}>
            {(f) => <Input {...f} inputMode="decimal" value={v.requested} onChange={set('requested')} />}
          </Field>
          <Field label="Diagnosis" error={errors.diagnosis}>
            {(f) => <Input {...f} value={v.diagnosis} onChange={set('diagnosis')} />}
          </Field>
          <Field label="Planned treatment" error={errors.treatment}>
            {(f) => <Input {...f} value={v.treatment} onChange={set('treatment')} />}
          </Field>
          <Field label="Expected stay (days)" error={errors.expectedDays}>
            {(f) => <Input {...f} inputMode="numeric" value={v.days} onChange={set('days')} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}
