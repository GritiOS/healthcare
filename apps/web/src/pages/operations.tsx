import type { AccountingPreview, BankFilePreview, BarcodeLookup, BiometricDevice } from '@hms/contracts';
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
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useBranches, useHospitals } from '../lib/data';
import { BranchPicker, useBranchChoice } from './appointments';

/** Phase 16E screens: accounting export, bank files, attendance devices, barcode scanning and discharge summary sending. */

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const todayLocal = () =>
  new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const isEntitlementOff = (err: unknown) =>
  err instanceof ApiError && err.problem.type.endsWith('entitlement-required');

function save(blob: Blob, type: string, name: string) {
  const url = URL.createObjectURL(new Blob([blob], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ------------------------------------------------------------------------------------------------ accounting export
function LedgersCard() {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const list = useQuery({
    queryKey: ['accounting-ledgers'],
    queryFn: () =>
      api.get<{ data: { key: string; label: string; name: string; isDefault: boolean }[] }>(
        '/api/v1/accounting/ledgers',
      ),
  });
  const saveLedgers = useMutation({
    mutationFn: () => api.request('/api/v1/accounting/ledgers', { method: 'PUT', body: { ledgers: edits } }),
    onSuccess: async () => {
      setEdits({});
      await qc.invalidateQueries({ queryKey: ['accounting-ledgers'] });
    },
  });
  const orgWide = access.organizationWide('accounting:export');
  return (
    <Card
      title="Ledger names"
      actions={
        orgWide && (
          <Button
            busy={saveLedgers.isPending}
            disabled={!Object.keys(edits).length}
            onClick={() => saveLedgers.mutate()}
          >
            Save names
          </Button>
        )
      }
    >
      <p className="mb-3 text-sm text-slate-600">
        The names of your ledgers in the accounting software. The export posts to these names.
      </p>
      {saveLedgers.error && <Alert>{errorMessage(saveLedgers.error)}</Alert>}
      {list.isLoading ? (
        <Loading />
      ) : (
        <Table
          rows={list.data?.data ?? []}
          rowKey={(l) => l.key}
          columns={[
            { header: 'Account', cell: (l) => l.label },
            {
              header: 'Ledger name',
              cell: (l) =>
                orgWide ? (
                  <Input
                    aria-label={`Ledger for ${l.label}`}
                    value={edits[l.key] ?? l.name}
                    onChange={(e) => setEdits({ ...edits, [l.key]: e.target.value })}
                  />
                ) : (
                  l.name
                ),
            },
          ]}
        />
      )}
    </Card>
  );
}

/** R16-50: day books of a period as a CSV journal or Tally XML; nothing is changed (OP-01). */
export function AccountingPage() {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const hospitals = useHospitals();
  const orgWide = access.organizationWide('accounting:export');
  const month = todayLocal().slice(0, 8) + '01';
  const [q, setQ] = useState({
    from: month,
    to: todayLocal(),
    hospitalId: '',
    format: 'csv' as 'csv' | 'tally',
  });
  const [preview, setPreview] = useState<AccountingPreview | null>(null);
  const [error, setError] = useState('');
  const query = () => ({ from: q.from, to: q.to, ...(q.hospitalId ? { hospitalId: q.hospitalId } : {}) });
  const log = useQuery({
    queryKey: ['accounting-exports'],
    queryFn: () =>
      api.get<{
        data: {
          id: string;
          from: string;
          to: string;
          format: string;
          vouchers: number;
          hospital: string | null;
          exportedAt: string;
          exportedBy: string | null;
        }[];
      }>('/api/v1/accounting/exports'),
  });
  const show = useMutation({
    mutationFn: () => api.get<AccountingPreview>('/api/v1/accounting/preview', query()),
    onSuccess: (p) => {
      setError('');
      setPreview(p);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const download = async () => {
    setError('');
    try {
      const qs = new URLSearchParams({ ...query(), format: q.format });
      const blob = await api.blob(`/api/v1/accounting/export?${qs}`);
      save(
        blob,
        q.format === 'tally' ? 'application/xml' : 'text/csv',
        `day-book-${q.from}-to-${q.to}.${q.format === 'tally' ? 'xml' : 'csv'}`,
      );
      await qc.invalidateQueries({ queryKey: ['accounting-exports'] });
      show.mutate();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <>
      <PageHeader
        title="Accounting export"
        description="Bills, credit notes, receipts, deposits, refunds, payer settlements with TDS, purchases and approved payroll as vouchers for your accounting software. Exporting changes nothing and can be repeated."
      />
      <Card title="Export">
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From">
            {(f) => (
              <Input
                {...f}
                type="date"
                value={q.from}
                onChange={(e) => setQ({ ...q, from: e.target.value })}
              />
            )}
          </Field>
          <Field label="To">
            {(f) => (
              <Input {...f} type="date" value={q.to} onChange={(e) => setQ({ ...q, to: e.target.value })} />
            )}
          </Field>
          <Field label="Hospital">
            {(f) => (
              <Select
                {...f}
                value={q.hospitalId}
                onChange={(e) => setQ({ ...q, hospitalId: e.target.value })}
              >
                {orgWide && <option value="">Whole organization</option>}
                {!orgWide && <option value="">Choose…</option>}
                {(hospitals.data?.data ?? []).map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Format">
            {(f) => (
              <Select
                {...f}
                value={q.format}
                onChange={(e) => setQ({ ...q, format: e.target.value as 'csv' | 'tally' })}
              >
                <option value="csv">CSV journal</option>
                <option value="tally">Tally XML</option>
              </Select>
            )}
          </Field>
          <Button variant="secondary" busy={show.isPending} onClick={() => show.mutate()}>
            Preview
          </Button>
          <Button onClick={download}>Download</Button>
        </div>
        {preview && (
          <div className="mt-4 grid gap-3">
            {preview.exportedBefore.length > 0 && (
              <Alert tone="warning">
                This period was exported before (
                {preview.exportedBefore.map((e) => `${e.from} to ${e.to}, ${fmtTime(e.at)}`).join('; ')}).
                Importing it again would duplicate the vouchers.
              </Alert>
            )}
            <Table
              rows={preview.byType}
              rowKey={(g) => `${g.type}-${g.source}`}
              empty="No vouchers in this period."
              columns={[
                { header: 'Voucher type', cell: (g) => g.type },
                { header: 'From', cell: (g) => g.source },
                { header: 'Vouchers', cell: (g) => g.count },
                { header: 'Amount', cell: (g) => formatMoney(g.amountMinor) },
              ]}
            />
            <p className="text-sm text-slate-700">
              {preview.vouchers} vouchers · debit {formatMoney(preview.debitMinor)} · credit{' '}
              {formatMoney(preview.creditMinor)}
              {preview.debitMinor === preview.creditMinor && <Badge tone="success">Balanced</Badge>}
            </p>
          </div>
        )}
      </Card>
      <LedgersCard />
      <Card title="Exports made">
        <Table
          rows={log.data?.data ?? []}
          rowKey={(e) => e.id}
          empty="Nothing exported yet."
          columns={[
            { header: 'When', cell: (e) => fmtTime(e.exportedAt) },
            { header: 'Period', cell: (e) => `${e.from} to ${e.to}` },
            { header: 'Hospital', cell: (e) => e.hospital ?? 'All' },
            { header: 'Format', cell: (e) => (e.format === 'tally' ? 'Tally XML' : 'CSV') },
            { header: 'Vouchers', cell: (e) => e.vouchers },
            { header: 'By', cell: (e) => e.exportedBy ?? '—' },
          ]}
        />
      </Card>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ bank files
function PreviewTable({ p }: { p: BankFilePreview }) {
  return (
    <div className="grid gap-2">
      {p.missing.length > 0 && (
        <Alert tone="warning">Left out (no bank details): {p.missing.map((m) => m.name).join(', ')}.</Alert>
      )}
      <Table
        rows={p.rows}
        rowKey={(r) => `${r.name}-${r.accountLast4}`}
        empty="Nobody to pay."
        columns={[
          { header: 'Payee', cell: (r) => r.name },
          { header: 'Account', cell: (r) => `••••${r.accountLast4}` },
          { header: 'IFSC', cell: (r) => r.ifsc },
          { header: 'Amount', cell: (r) => formatMoney(r.amountMinor) },
          { header: 'Reference', cell: (r) => r.reference },
        ]}
      />
      <p className="text-sm font-medium">Total {formatMoney(p.totalMinor)}</p>
    </div>
  );
}

/** R16-51: bulk-payment files for approved payroll and vendor payments; vendor bank details. */
export function BankFilesPage() {
  const api = useApi();
  const qc = useQueryClient();
  const [runId, setRunId] = useState('');
  const [grnIds, setGrnIds] = useState<string[]>([]);
  const [vendorId, setVendorId] = useState('');
  const [bank, setBank] = useState({ bankAccount: '', bankIfsc: '' });
  const [payroll, setPayroll] = useState<BankFilePreview | null>(null);
  const [vendors, setVendors] = useState<BankFilePreview | null>(null);
  const [error, setError] = useState('');
  const { branches, branchId, setBranchId } = useBranchChoice();
  const [storeChoice, setStoreChoice] = useState('');
  const stores = useQuery({
    queryKey: ['stores', branchId],
    queryFn: () =>
      api.get<{ data: { id: string; name: string; isActive: boolean }[] }>('/api/v1/stores', { branchId }),
    enabled: !!branchId,
  });
  const activeStores = (stores.data?.data ?? []).filter((s) => s.isActive);
  const storeId = activeStores.some((s) => s.id === storeChoice) ? storeChoice : (activeStores[0]?.id ?? '');
  const runs = useQuery({
    queryKey: ['payroll-runs-approved', branchId],
    enabled: !!branchId,
    queryFn: () =>
      api.get<{
        data: { id: string; number: string; year: number; month: number; status: string; netMinor: number }[];
      }>('/api/v1/payroll-runs', { branchId }),
  });
  const grns = useQuery({
    queryKey: ['goods-receipts-bank', storeId],
    enabled: !!storeId,
    queryFn: () =>
      api.get<{
        data: {
          id: string;
          number: string;
          vendor: { name: string };
          vendorInvoiceNo: string;
          totalMinor: number;
        }[];
      }>('/api/v1/goods-receipts', { storeId }),
  });
  const vendorList = useQuery({
    queryKey: ['vendors-bank'],
    queryFn: () => api.get<{ data: { id: string; name: string }[] }>('/api/v1/vendors'),
  });
  const vendorBank = useQuery({
    queryKey: ['vendor-bank', vendorId],
    queryFn: () =>
      api.get<{ bankAccountLast4: string | null; bankIfsc: string | null }>(
        `/api/v1/vendors/${vendorId}/bank`,
      ),
    enabled: !!vendorId,
  });
  const log = useQuery({
    queryKey: ['bank-files'],
    queryFn: () =>
      api.get<{
        data: {
          id: string;
          kind: string;
          reference: string;
          rows: number;
          totalMinor: number;
          skipped: number;
          createdAt: string;
          createdBy: string | null;
        }[];
      }>('/api/v1/bank-files'),
  });
  const saveBank = useMutation({
    mutationFn: () =>
      api.request(`/api/v1/vendors/${vendorId}/bank`, {
        method: 'PUT',
        body: { bankAccount: bank.bankAccount.trim() || null, bankIfsc: bank.bankIfsc.trim() || null },
      }),
    onSuccess: async () => {
      setBank({ bankAccount: '', bankIfsc: '' });
      await qc.invalidateQueries({ queryKey: ['vendor-bank', vendorId] });
    },
  });
  const run = async (fn: () => Promise<void>) => {
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  if (log.error && isEntitlementOff(log.error)) return <Alert tone="info">Not part of your plan.</Alert>;
  const approved = (runs.data?.data ?? []).filter((r) => r.status === 'approved');
  return (
    <>
      <PageHeader
        title="Bank files"
        description="Bulk-payment files to upload to your bank's corporate portal. Account numbers are shown only as the last four digits; every file made is recorded."
      />
      {error && <Alert>{error}</Alert>}
      {branches.length > 1 && (
        <div className="mb-4 max-w-xs">
          <BranchPicker
            branches={branches}
            value={branchId}
            onChange={(id) => {
              setBranchId(id);
              setRunId('');
              setPayroll(null);
              setGrnIds([]);
              setVendors(null);
            }}
          />
        </div>
      )}
      <Card title="Salaries">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Approved payroll run">
            {(f) => (
              <Select
                {...f}
                value={runId}
                onChange={(e) => {
                  setRunId(e.target.value);
                  setPayroll(null);
                }}
              >
                <option value="">Choose…</option>
                {approved.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.number} · {r.year}-{String(r.month).padStart(2, '0')}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button
            variant="secondary"
            disabled={!runId}
            onClick={() =>
              run(async () => setPayroll(await api.get(`/api/v1/payroll-runs/${runId}/bank-file/preview`)))
            }
          >
            Preview
          </Button>
          <Button
            disabled={!payroll?.rows.length}
            onClick={() =>
              run(async () => {
                save(
                  await api.blob(`/api/v1/payroll-runs/${runId}/bank-file`),
                  'text/csv',
                  `salaries-${runId}.csv`,
                );
                await qc.invalidateQueries({ queryKey: ['bank-files'] });
              })
            }
          >
            Download file
          </Button>
        </div>
        {payroll && (
          <div className="mt-3">
            <PreviewTable p={payroll} />
          </div>
        )}
      </Card>
      <Card title="Vendor payments">
        {activeStores.length > 1 && (
          <div className="mb-3 max-w-xs">
            <Field label="Store">
              {(f) => (
                <Select
                  {...f}
                  value={storeId}
                  onChange={(e) => {
                    setStoreChoice(e.target.value);
                    setGrnIds([]);
                    setVendors(null);
                  }}
                >
                  {activeStores.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        )}
        <fieldset className="mb-3 max-h-48 overflow-auto">
          <legend className="mb-1 text-sm font-medium">Goods receipts to pay</legend>
          {(grns.data?.data ?? []).map((g) => (
            <label key={g.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={grnIds.includes(g.id)}
                onChange={(e) => {
                  setVendors(null);
                  setGrnIds(e.target.checked ? [...grnIds, g.id] : grnIds.filter((x) => x !== g.id));
                }}
              />
              {g.number} · {g.vendor.name} · invoice {g.vendorInvoiceNo} · {formatMoney(g.totalMinor)}
            </label>
          ))}
        </fieldset>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            disabled={!grnIds.length}
            onClick={() =>
              run(async () =>
                setVendors(await api.post('/api/v1/bank-files/vendor/preview', { goodsReceiptIds: grnIds })),
              )
            }
          >
            Preview
          </Button>
          <Button
            disabled={!vendors?.rows.length}
            onClick={() =>
              run(async () => {
                save(
                  await api.blobPost('/api/v1/bank-files/vendor', { goodsReceiptIds: grnIds }),
                  'text/csv',
                  `vendors-${todayLocal()}.csv`,
                );
                await qc.invalidateQueries({ queryKey: ['bank-files'] });
              })
            }
          >
            Download file
          </Button>
        </div>
        {vendors && (
          <div className="mt-3">
            <PreviewTable p={vendors} />
          </div>
        )}
      </Card>
      <Card title="Vendor bank details">
        {saveBank.error && <Alert>{errorMessage(saveBank.error)}</Alert>}
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Vendor">
            {(f) => (
              <Select {...f} value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
                <option value="">Choose…</option>
                {(vendorList.data?.data ?? []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {vendorId && (
            <>
              <Field
                label="Account number"
                hint={
                  vendorBank.data?.bankAccountLast4
                    ? `Saved: ••••${vendorBank.data.bankAccountLast4}`
                    : 'Stored encrypted'
                }
              >
                {(f) => (
                  <Input
                    {...f}
                    inputMode="numeric"
                    autoComplete="off"
                    value={bank.bankAccount}
                    onChange={(e) => setBank({ ...bank, bankAccount: e.target.value })}
                  />
                )}
              </Field>
              <Field
                label="IFSC"
                hint={vendorBank.data?.bankIfsc ? `Saved: ${vendorBank.data.bankIfsc}` : undefined}
              >
                {(f) => (
                  <Input
                    {...f}
                    value={bank.bankIfsc}
                    onChange={(e) => setBank({ ...bank, bankIfsc: e.target.value })}
                  />
                )}
              </Field>
              <Button
                busy={saveBank.isPending}
                disabled={!bank.bankAccount || !bank.bankIfsc}
                onClick={() => saveBank.mutate()}
              >
                Save bank details
              </Button>
            </>
          )}
        </div>
      </Card>
      <Card title="Files made">
        <Table
          rows={log.data?.data ?? []}
          rowKey={(f) => f.id}
          empty="No file yet."
          columns={[
            { header: 'When', cell: (f) => fmtTime(f.createdAt) },
            {
              header: 'For',
              cell: (f) => (f.kind === 'payroll' ? `Salaries ${f.reference}` : `Vendors (${f.reference})`),
            },
            { header: 'Payees', cell: (f) => f.rows },
            { header: 'Total', cell: (f) => formatMoney(f.totalMinor) },
            { header: 'Left out', cell: (f) => f.skipped },
            { header: 'By', cell: (f) => f.createdBy ?? '—' },
          ]}
        />
      </Card>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ attendance devices
/** R16-52: devices that push punches; each key is shown once. */
export function DevicesPage() {
  const api = useApi();
  const qc = useQueryClient();
  const branches = useBranches();
  const [form, setForm] = useState({ branchId: '', code: '', name: '' });
  const [key, setKey] = useState('');
  const [viewing, setViewing] = useState<BiometricDevice | null>(null);
  const list = useQuery({
    queryKey: ['biometric-devices'],
    queryFn: () => api.get<{ data: BiometricDevice[] }>('/api/v1/biometric-devices'),
  });
  const punches = useQuery({
    queryKey: ['device-punches', viewing?.id],
    queryFn: () =>
      api.get<{
        data: {
          id: string;
          employee: string;
          punchedAt: string;
          workDate: string | null;
          outcome: string;
          reason: string | null;
        }[];
      }>(`/api/v1/biometric-devices/${viewing!.id}/punches`),
    enabled: !!viewing,
  });
  const add = useMutation({
    mutationFn: () =>
      api.post<BiometricDevice & { key: string }>('/api/v1/biometric-devices', {
        ...form,
        code: form.code.trim().toUpperCase(),
      }),
    onSuccess: async (d) => {
      setKey(d.key);
      setForm({ branchId: form.branchId, code: '', name: '' });
      await qc.invalidateQueries({ queryKey: ['biometric-devices'] });
    },
  });
  const toggle = useMutation({
    mutationFn: (d: BiometricDevice) =>
      api.post(`/api/v1/biometric-devices/${d.id}/${d.isActive ? 'deactivate' : 'activate'}`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['biometric-devices'] }),
  });
  if (list.error)
    return isEntitlementOff(list.error) ? (
      <Alert tone="info">HR is not part of your plan.</Alert>
    ) : (
      <Alert>{errorMessage(list.error)}</Alert>
    );
  return (
    <>
      <PageHeader
        title="Attendance devices"
        description="Biometric devices push punches with their own key; the first and last punch of a day become the attendance. Punches of people not employed that day are refused and logged."
      />
      <Card title="Register a device">
        {add.error && <Alert>{errorMessage(add.error)}</Alert>}
        {key && (
          <Alert tone="success">
            Device key (shown once; enter it in the device or its software):{' '}
            <code data-testid="new-device-key" className="break-all font-mono">
              {key}
            </code>
          </Alert>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Branch">
            {(f) => (
              <Select
                {...f}
                value={form.branchId}
                onChange={(e) => setForm({ ...form, branchId: e.target.value })}
              >
                <option value="">Choose…</option>
                {(branches.data?.data ?? [])
                  .filter((b) => b.isActive)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label="Device code">
            {(f) => (
              <Input {...f} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
            )}
          </Field>
          <Field label="Device name">
            {(f) => (
              <Input {...f} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            )}
          </Field>
          <Button
            busy={add.isPending}
            disabled={!form.branchId || !form.code.trim() || form.name.trim().length < 2}
            onClick={() => add.mutate()}
          >
            Register device
          </Button>
        </div>
      </Card>
      <Card title="Devices">
        {list.isLoading ? (
          <Loading />
        ) : (
          <Table
            rows={list.data?.data ?? []}
            rowKey={(d) => d.id}
            empty="No device yet."
            columns={[
              { header: 'Code', cell: (d) => <span className="font-mono">{d.code}</span> },
              { header: 'Name', cell: (d) => d.name },
              { header: 'Branch', cell: (d) => d.branch.name },
              { header: 'Last seen', cell: (d) => (d.lastSeenAt ? fmtTime(d.lastSeenAt) : '—') },
              {
                header: 'Status',
                cell: (d) => (
                  <Badge tone={d.isActive ? 'success' : 'neutral'}>{d.isActive ? 'On' : 'Off'}</Badge>
                ),
              },
              {
                header: '',
                cell: (d) => (
                  <div className="flex justify-end gap-1">
                    <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setViewing(d)}>
                      Punches
                    </Button>
                    <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => toggle.mutate(d)}>
                      {d.isActive ? 'Switch off' : 'Switch on'}
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        )}
      </Card>
      <Dialog
        open={!!viewing}
        wide
        title={`Punches from ${viewing?.code ?? ''}`}
        onClose={() => setViewing(null)}
      >
        <Table
          rows={punches.data?.data ?? []}
          rowKey={(p) => p.id}
          empty="No punch yet."
          columns={[
            { header: 'Punched', cell: (p) => fmtTime(p.punchedAt) },
            { header: 'Employee', cell: (p) => p.employee },
            { header: 'Day', cell: (p) => p.workDate ?? '—' },
            {
              header: 'Outcome',
              cell: (p) => (
                <span>
                  <Badge
                    tone={
                      p.outcome === 'accepted' ? 'success' : p.outcome === 'refused' ? 'danger' : 'neutral'
                    }
                  >
                    {p.outcome}
                  </Badge>
                  {p.reason && <span className="ml-2 text-xs text-slate-600">{p.reason}</span>}
                </span>
              ),
            },
          ]}
        />
      </Dialog>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ barcode scanning
/**
 * R16-53: a keyboard-wedge scanner types the code and Enter into this box; the code is looked up in the store and the
 * medicine handed to `onMedicine`.
 */
export function BarcodeScanBox({
  storeId,
  onMedicine,
}: {
  storeId: string;
  onMedicine: (medicineId: string, found: BarcodeLookup) => void;
}) {
  const api = useApi();
  const [code, setCode] = useState('');
  const [note, setNote] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const look = async () => {
    const value = code.trim();
    if (!value) return;
    try {
      const r = await api.get<BarcodeLookup>(`/api/v1/stores/${storeId}/barcode`, { code: value });
      if (r.match === 'none' || !r.medicine)
        setNote({ tone: 'error', text: `Nothing in this store matches ${value}.` });
      else {
        onMedicine(r.medicine.id, r);
        setNote({
          tone: 'success',
          text: `${r.medicine.name}${r.batch ? ` · batch ${r.batch.batchNo} (${r.batch.available} in stock)` : ' · no stock in this store'}`,
        });
      }
    } catch (e) {
      setNote({ tone: 'error', text: errorMessage(e) });
    }
    setCode('');
  };
  return (
    <div className="grid gap-1">
      <Field label="Scan barcode" hint="Scan the pack or batch barcode, or type it and press Enter">
        {(f) => (
          <Input
            {...f}
            value={code}
            autoComplete="off"
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void look();
              }
            }}
          />
        )}
      </Field>
      {note && (
        <p className={`text-xs ${note.tone === 'error' ? 'text-red-700' : 'text-teal-800'}`}>{note.text}</p>
      )}
    </div>
  );
}

/** R16-53: the patient's wristband (IP number barcode) is scanned before giving medicines. */
export function WristbandCheck({ admissionNumber }: { admissionNumber: string }) {
  const [value, setValue] = useState('');
  const [result, setResult] = useState<boolean | null>(null);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Field label="Scan wristband">
        {(f) => (
          <Input
            {...f}
            value={value}
            autoComplete="off"
            onChange={(e) => {
              setValue(e.target.value);
              setResult(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                setResult(value.trim().toUpperCase() === admissionNumber.toUpperCase());
                setValue('');
              }
            }}
          />
        )}
      </Field>
      {result === true && <Badge tone="success">Right patient ({admissionNumber})</Badge>}
      {result === false && (
        <Badge tone="danger">Wrong patient: this wristband is not {admissionNumber}</Badge>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ discharge summary
/** R16-54: the signed discharge summary sent to the patient by email (and WhatsApp when configured). */
export function DischargeShareButton({ admissionId }: { admissionId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [channels, setChannels] = useState<('email' | 'whatsapp')[]>(['email']);
  const [email, setEmail] = useState('');
  const [done, setDone] = useState<string>('');
  const shares = useQuery({
    queryKey: ['discharge-shares', admissionId],
    queryFn: () =>
      api.get<{
        data: { id: string; channel: string; recipient: string; sharedAt: string; sharedBy: string | null }[];
      }>(`/api/v1/admissions/${admissionId}/discharge-summary/shares`),
    enabled: open,
  });
  const send = useMutation({
    mutationFn: () =>
      api.post<{ abdm?: string }>(`/api/v1/admissions/${admissionId}/discharge-summary/share`, {
        channels,
        ...(email.trim() ? { email: email.trim() } : {}),
      }),
    onSuccess: async (r) => {
      setDone(r.abdm === 'linked' ? 'Sent. The admission was also announced to ABDM.' : 'Sent.');
      await qc.invalidateQueries({ queryKey: ['discharge-shares', admissionId] });
    },
  });
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Send summary to patient
      </Button>
      <Dialog open={open} title="Send the discharge summary" onClose={() => setOpen(false)}>
        {send.error && <Alert>{errorMessage(send.error)}</Alert>}
        {done && <Alert tone="success">{done}</Alert>}
        <div className="grid gap-3">
          {(['email', 'whatsapp'] as const).map((c) => (
            <label key={c} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={channels.includes(c)}
                onChange={(e) =>
                  setChannels(e.target.checked ? [...channels, c] : channels.filter((x) => x !== c))
                }
              />
              {c === 'email' ? 'Email (with the PDF)' : 'WhatsApp notice (when WhatsApp is set up)'}
            </label>
          ))}
          <Field label="Email (if not the patient's own)">
            {(f) => <Input {...f} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <Table
            rows={shares.data?.data ?? []}
            rowKey={(s) => s.id}
            empty="Not sent yet."
            columns={[
              { header: 'Sent', cell: (s) => fmtTime(s.sharedAt) },
              { header: 'Channel', cell: (s) => (s.channel === 'email' ? 'Email' : 'WhatsApp') },
              { header: 'To', cell: (s) => s.recipient },
            ]}
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Close
            </Button>
            <Button busy={send.isPending} disabled={!channels.length} onClick={() => send.mutate()}>
              Send
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
