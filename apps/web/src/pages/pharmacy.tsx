import type { Bill, DispenseView, PatientSummary, Store } from '@hms/contracts';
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
  useAccess,
  useApi,
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { BarcodeScanBox } from './operations';
import { BranchPicker, useBranchChoice } from './appointments';
import { billParty, PaymentForm, RefundForm } from './billing';
import { PatientPicker } from './patient-picker';
import { type Medicine, useMedicines, usePdf } from './prescribing';

/** Phase 13B pharmacy screens: prescription queue, dispensing, counter sales and customer returns. */

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
export const medicineLabel = (m: Pick<Medicine, 'genericName' | 'brandName' | 'strength' | 'dosageForm'>) =>
  [m.brandName ? `${m.brandName} (${m.genericName})` : m.genericName, m.strength, m.dosageForm]
    .filter(Boolean)
    .join(' · ');
const SCHEDULE_NOTE: Record<string, string> = { H: 'Schedule H', H1: 'Schedule H1', G: 'Schedule G' };

/** Stores of a branch the user can see, with the chosen one. */
export function useStoreChoice(branchId: string) {
  const api = useApi();
  const [chosen, setChosen] = useState('');
  const stores = useQuery({
    queryKey: ['stores', branchId],
    queryFn: () => api.get<{ data: Store[] }>('/api/v1/stores', { branchId }),
    enabled: !!branchId,
  });
  const active = (stores.data?.data ?? []).filter((s) => s.isActive);
  const storeId = active.some((s) => s.id === chosen) ? chosen : (active[0]?.id ?? '');
  return { stores: active, storeId, setStoreId: setChosen, loading: stores.isLoading, error: stores.error };
}

export function StorePicker({
  stores,
  value,
  onChange,
}: {
  stores: Store[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <Field label="Store">
      {(f) => (
        <Select {...f} value={value} onChange={(e) => onChange(e.target.value)}>
          {stores.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.code})
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

/** Branch and store pickers shared by the pharmacy and stock pages. */
export function StoreBar({
  children,
  render,
}: {
  children?: React.ReactNode;
  render: (ctx: { branchId: string; storeId: string }) => React.ReactNode;
}) {
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const s = useStoreChoice(branchId);
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <>
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          {s.stores.length > 0 && (
            <div className="w-64">
              <StorePicker stores={s.stores} value={s.storeId} onChange={s.setStoreId} />
            </div>
          )}
          {children}
        </div>
      </Card>
      {s.error && <Alert>{errorMessage(s.error)}</Alert>}
      {s.loading ? (
        <Loading />
      ) : !s.storeId ? (
        <div className="mt-4">
          <Alert tone="info">This branch has no pharmacy store yet. Add one under Pharmacy setup.</Alert>
        </div>
      ) : (
        <div className="mt-4 grid gap-4">{render({ branchId, storeId: s.storeId })}</div>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ page
type SaleDialog =
  | { kind: 'dispense'; prescriptionId: string }
  | { kind: 'counter' }
  | { kind: 'pay'; bill: Bill }
  | { kind: 'return'; bill: Bill }
  | { kind: 'refund'; bill: Bill }
  | null;

export function PharmacyPage() {
  const [dialog, setDialog] = useState<SaleDialog>(null);
  return (
    <>
      <PageHeader
        title="Pharmacy"
        description="Dispense signed prescriptions, sell at the counter and take returns. Medicines sell at MRP, tax included; batches are taken first-expiry-first-out."
      />
      <StoreBar
        render={({ branchId, storeId }) => (
          <>
            <QueueCard
              branchId={branchId}
              onDispense={(id) => setDialog({ kind: 'dispense', prescriptionId: id })}
            />
            <SalesCard storeId={storeId} onAction={setDialog} />
            <PharmacyDialogs storeId={storeId} dialog={dialog} setDialog={setDialog} />
          </>
        )}
      />
    </>
  );
}

function PharmacyDialogs({
  storeId,
  dialog,
  setDialog,
}: {
  storeId: string;
  dialog: SaleDialog;
  setDialog: (d: SaleDialog) => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const done = async (next: SaleDialog = null) => {
    setDialog(next);
    await qc.invalidateQueries({ queryKey: ['pharmacy'] });
    await qc.invalidateQueries({ queryKey: ['stock'] });
  };
  const close = () => setDialog(null);
  return (
    <>
      <Dialog open={dialog?.kind === 'dispense'} title="Dispense prescription" onClose={close} wide>
        {dialog?.kind === 'dispense' && (
          <DispenseForm
            storeId={storeId}
            prescriptionId={dialog.prescriptionId}
            onDone={(bill) => void done({ kind: 'pay', bill })}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'counter'} title="Counter sale" onClose={close} wide>
        {dialog?.kind === 'counter' && (
          <CounterSaleForm storeId={storeId} onDone={(bill) => void done({ kind: 'pay', bill })} />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'pay'} title="Collect payment" onClose={() => void done()}>
        {dialog?.kind === 'pay' &&
          (dialog.bill.balanceMinor > 0 ? (
            <PaymentForm bill={dialog.bill} onDone={() => void done()} />
          ) : (
            <Alert tone="success">Bill {dialog.bill.number} is settled.</Alert>
          ))}
      </Dialog>
      <Dialog open={dialog?.kind === 'return'} title="Customer return" onClose={close} wide>
        {dialog?.kind === 'return' && <ReturnForm bill={dialog.bill} onDone={() => void done()} />}
      </Dialog>
      <Dialog open={dialog?.kind === 'refund'} title="Refund" onClose={close}>
        {dialog?.kind === 'refund' && (
          <RefundForm
            due={dialog.bill.refundDueMinor}
            note={`Bill ${dialog.bill.number}: refund due ${formatMoney(dialog.bill.refundDueMinor)}.`}
            onSubmit={(body) => api.post(`/api/v1/bills/${dialog.bill.id}/refunds`, body)}
            onDone={() => void done()}
          />
        )}
      </Dialog>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ queue
interface QueueItem {
  prescriptionId: string;
  signedAt: string;
  patient: { id: string; name: string; uhid: string };
  encounter: { id: string; number: string };
  doctor: { id: string; name: string } | null;
  items: number;
  pending: number;
  status: 'new' | 'partly_dispensed';
}

function QueueCard({ branchId, onDispense }: { branchId: string; onDispense: (id: string) => void }) {
  const api = useApi();
  // Read-only subscription: returns and refunds stay possible, new sales do not (R13-13).
  const selling = !useAccess().subscriptionReadOnly;
  const queue = useQuery({
    queryKey: ['pharmacy', 'queue', branchId],
    queryFn: () => api.get<{ data: QueueItem[] }>('/api/v1/pharmacy/queue', { branchId }),
    refetchInterval: 30_000,
  });
  return (
    <Card title="Prescriptions to dispense">
      {queue.isError && <Alert>{errorMessage(queue.error)}</Alert>}
      {!queue.data ? (
        <Loading />
      ) : (
        <Table
          rows={queue.data.data}
          rowKey={(q) => q.prescriptionId}
          empty="No signed prescriptions waiting in the last 7 days."
          columns={[
            { header: 'Signed', cell: (q) => fmtTime(q.signedAt) },
            { header: 'Patient', cell: (q) => `${q.patient.name} (${q.patient.uhid})` },
            { header: 'Visit', cell: (q) => q.encounter.number },
            { header: 'Doctor', cell: (q) => q.doctor?.name ?? '—' },
            {
              header: 'Lines',
              cell: (q) => (
                <span className="flex items-center gap-2">
                  {q.pending} of {q.items} to dispense
                  {q.status === 'partly_dispensed' && <Badge tone="warning">Partly dispensed</Badge>}
                </span>
              ),
            },
            {
              header: '',
              cell: (q) =>
                selling && (
                  <Button className="px-2 py-1 text-xs" onClick={() => onDispense(q.prescriptionId)}>
                    Dispense
                  </Button>
                ),
            },
          ]}
        />
      )}
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ dispensing
interface DispenseRow {
  medicineId: string;
  quantity: string;
  substituteReason: string;
  excessReason: string;
}

function DispenseForm({
  storeId,
  prescriptionId,
  onDone,
}: {
  storeId: string;
  prescriptionId: string;
  onDone: (bill: Bill) => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const medicines = useMedicines();
  const view = useQuery({
    queryKey: ['pharmacy', 'prescription', prescriptionId, storeId],
    queryFn: () => api.get<DispenseView>(`/api/v1/pharmacy/prescriptions/${prescriptionId}`, { storeId }),
  });
  const [rows, setRows] = useState<Record<number, DispenseRow>>({});
  const [closeReason, setCloseReason] = useState('');
  const v = view.data;
  const row = (i: number): DispenseRow => {
    if (rows[i]) return rows[i];
    const l = v!.lines[i]!;
    const left = l.prescribedUnits === null ? '' : String(Math.max(0, l.prescribedUnits - l.dispensedUnits));
    return { medicineId: l.medicineId ?? '', quantity: left, substituteReason: '', excessReason: '' };
  };
  const set = (i: number, patch: Partial<DispenseRow>) =>
    setRows((r) => ({ ...r, [i]: { ...row(i), ...patch } }));
  const sale = useMutation({
    mutationFn: () =>
      api.post<Bill>('/api/v1/pharmacy/sales', {
        storeId,
        prescriptionId,
        lines: v!.lines
          .map((l, i) => ({ l, r: row(i) }))
          .filter(({ r }) => r.medicineId && Number(r.quantity) > 0)
          .map(({ l, r }) => ({
            medicineId: r.medicineId,
            quantity: Number(r.quantity),
            prescriptionItem: l.item,
            substituteReason: r.substituteReason.trim() || undefined,
            excessReason: r.excessReason.trim() || undefined,
          })),
      }),
    onSuccess: onDone,
  });
  const close = useMutation({
    mutationFn: () =>
      api.post(`/api/v1/pharmacy/prescriptions/${prescriptionId}/close`, { reason: closeReason.trim() }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['pharmacy'] });
      await view.refetch();
    },
  });
  if (view.isError) return <Alert>{errorMessage(view.error)}</Alert>;
  if (!v || !medicines.data) return <Loading />;
  const meds = medicines.data.data.filter(
    (m) => m.isActive && m.schedule !== 'X' && m.schedule !== 'narcotic',
  );
  const any = v.lines.some((_, i) => row(i).medicineId && Number(row(i).quantity) > 0);
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">
        {v.patient.name} ({v.patient.uhid}) · Visit {v.encounter.number} · Signed {fmtTime(v.signedAt)}
        {v.doctor &&
          ` by ${v.doctor.name}${v.doctor.registrationNumber ? ` (Reg. ${v.doctor.registrationNumber})` : ''}`}
      </p>
      {v.closed && (
        <Alert tone="info">
          Closed at the pharmacy {fmtTime(v.closed.at)}: {v.closed.reason}
        </Alert>
      )}
      <div className="grid gap-3">
        {v.lines.map((l, i) => {
          const r = row(i);
          const substitute = !!l.medicineId && !!r.medicineId && r.medicineId !== l.medicineId;
          const excess =
            l.prescribedUnits !== null && l.dispensedUnits + Number(r.quantity || 0) > l.prescribedUnits;
          const chosen = meds.find((m) => m.id === r.medicineId);
          return (
            <div key={l.item} className="rounded border border-slate-200 p-3">
              <p className="text-sm font-medium text-slate-900">
                {i + 1}. {l.text}
              </p>
              <p className="text-xs text-slate-600">
                {[l.dose, l.frequency, l.duration].filter(Boolean).join(' · ')}
                {l.prescribedQuantity && ` · Prescribed ${l.prescribedQuantity}`} · Dispensed{' '}
                {l.dispensedUnits}
                {l.medicineId && ` · In stock ${l.available}`}
              </p>
              <div className="mt-2 flex flex-wrap items-end gap-3">
                <div className="min-w-72 flex-1">
                  <Field label={`Medicine for line ${i + 1}`}>
                    {(f) => (
                      <Select
                        {...f}
                        value={r.medicineId}
                        onChange={(e) => set(i, { medicineId: e.target.value })}
                      >
                        <option value="">Do not dispense now</option>
                        {meds.map((m) => (
                          <option key={m.id} value={m.id}>
                            {medicineLabel(m)}
                            {m.id === l.medicineId ? ' (prescribed)' : ''}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                </div>
                <div className="w-28">
                  <Field label={`Units for line ${i + 1}`}>
                    {(f) => (
                      <Input
                        {...f}
                        inputMode="numeric"
                        value={r.quantity}
                        onChange={(e) => set(i, { quantity: e.target.value.replace(/\D/g, '') })}
                      />
                    )}
                  </Field>
                </div>
                {chosen && SCHEDULE_NOTE[chosen.schedule] && (
                  <Badge tone="info">{SCHEDULE_NOTE[chosen.schedule]}</Badge>
                )}
              </div>
              {substitute && (
                <div className="mt-2">
                  <Field label={`Reason for the substitute on line ${i + 1}`}>
                    {(f) => (
                      <Input
                        {...f}
                        value={r.substituteReason}
                        onChange={(e) => set(i, { substituteReason: e.target.value })}
                      />
                    )}
                  </Field>
                </div>
              )}
              {excess && (
                <div className="mt-2">
                  <Field label={`Reason for more than prescribed on line ${i + 1}`}>
                    {(f) => (
                      <Input
                        {...f}
                        value={r.excessReason}
                        onChange={(e) => set(i, { excessReason: e.target.value })}
                      />
                    )}
                  </Field>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {v.bills.length > 0 && (
        <p className="text-xs text-slate-600">
          Earlier bills: {v.bills.map((b) => `${b.number} (${formatMoney(b.totalMinor)})`).join(', ')}
        </p>
      )}
      {sale.isError && <Alert>{errorMessage(sale.error)}</Alert>}
      <div className="flex flex-wrap items-end gap-3">
        <Button busy={sale.isPending} disabled={!any || !!v.closed} onClick={() => sale.mutate()}>
          Dispense and bill
        </Button>
      </div>
      {!v.closed && (
        <div className="flex flex-wrap items-end gap-3 border-t border-slate-200 pt-3">
          <div className="min-w-72 flex-1">
            <Field label="Reason to close with the rest not dispensed">
              {(f) => <Input {...f} value={closeReason} onChange={(e) => setCloseReason(e.target.value)} />}
            </Field>
          </div>
          <Button
            variant="secondary"
            busy={close.isPending}
            disabled={closeReason.trim().length < 3}
            onClick={() => close.mutate()}
          >
            Close prescription
          </Button>
          {close.isError && <Alert>{errorMessage(close.error)}</Alert>}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ counter sale
interface SaleRow {
  key: number;
  medicineId: string;
  quantity: string;
}

function CounterSaleForm({ storeId, onDone }: { storeId: string; onDone: (bill: Bill) => void }) {
  const api = useApi();
  const medicines = useMedicines();
  const [walkIn, setWalkIn] = useState(true);
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [prescriber, setPrescriber] = useState('');
  const [regNo, setRegNo] = useState('');
  const [rows, setRows] = useState<SaleRow[]>([{ key: 1, medicineId: '', quantity: '1' }]);
  const meds = (medicines.data?.data ?? []).filter(
    (m) => m.isActive && m.schedule !== 'X' && m.schedule !== 'narcotic',
  );
  const lines = rows.filter((r) => r.medicineId && Number(r.quantity) > 0);
  const needsRx = lines.some((r) =>
    ['H', 'H1'].includes(meds.find((m) => m.id === r.medicineId)?.schedule ?? ''),
  );
  const sale = useMutation({
    mutationFn: () =>
      api.post<Bill>('/api/v1/pharmacy/sales', {
        storeId,
        ...(walkIn
          ? { customer: { name: name.trim(), phone: phone.trim() || undefined } }
          : { patientId: patient!.id }),
        ...(prescriber.trim() || regNo.trim()
          ? { prescriber: { name: prescriber.trim(), registrationNumber: regNo.trim() } }
          : {}),
        lines: lines.map((r) => ({ medicineId: r.medicineId, quantity: Number(r.quantity) })),
      }),
    onSuccess: onDone,
  });
  if (medicines.isError) return <Alert>{errorMessage(medicines.error)}</Alert>;
  if (!medicines.data) return <Loading />;
  const who = walkIn ? name.trim().length > 0 : !!patient;
  const rxOk = !needsRx || (prescriber.trim().length > 0 && regNo.trim().length > 0);
  return (
    <div className="grid gap-4">
      <div className="flex gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="radio" name="counter-who" checked={walkIn} onChange={() => setWalkIn(true)} />
          Walk-in customer
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="counter-who" checked={!walkIn} onChange={() => setWalkIn(false)} />
          Registered patient
        </label>
      </div>
      {walkIn ? (
        <div className="flex flex-wrap gap-3">
          <div className="min-w-60 flex-1">
            <Field label="Customer name">
              {(f) => <Input {...f} value={name} onChange={(e) => setName(e.target.value)} />}
            </Field>
          </div>
          <div className="w-48">
            <Field label="Phone (optional)">
              {(f) => <Input {...f} value={phone} onChange={(e) => setPhone(e.target.value)} />}
            </Field>
          </div>
        </div>
      ) : (
        <PatientPicker selected={patient} onSelect={setPatient} />
      )}
      <BarcodeScanBox
        storeId={storeId}
        onMedicine={(medicineId) =>
          setRows((rs) => {
            const hit = rs.find((r) => r.medicineId === medicineId);
            if (hit)
              return rs.map((r) => (r === hit ? { ...r, quantity: String(Number(r.quantity || 0) + 1) } : r));
            const empty = rs.find((r) => !r.medicineId);
            if (empty) return rs.map((r) => (r === empty ? { ...r, medicineId, quantity: '1' } : r));
            return [...rs, { key: Math.max(...rs.map((r) => r.key)) + 1, medicineId, quantity: '1' }];
          })
        }
      />
      <div className="grid gap-2">
        {rows.map((r, i) => (
          <div key={r.key} className="flex flex-wrap items-end gap-3">
            <div className="min-w-72 flex-1">
              <Field label={`Medicine ${i + 1}`}>
                {(f) => (
                  <Select
                    {...f}
                    value={r.medicineId}
                    onChange={(e) =>
                      setRows((rs) =>
                        rs.map((x) => (x.key === r.key ? { ...x, medicineId: e.target.value } : x)),
                      )
                    }
                  >
                    <option value="">Choose a medicine</option>
                    {meds.map((m) => (
                      <option key={m.id} value={m.id}>
                        {medicineLabel(m)}
                        {SCHEDULE_NOTE[m.schedule] ? ` — ${SCHEDULE_NOTE[m.schedule]}` : ''}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <div className="w-28">
              <Field label={`Units ${i + 1}`}>
                {(f) => (
                  <Input
                    {...f}
                    inputMode="numeric"
                    value={r.quantity}
                    onChange={(e) =>
                      setRows((rs) =>
                        rs.map((x) =>
                          x.key === r.key ? { ...x, quantity: e.target.value.replace(/\D/g, '') } : x,
                        ),
                      )
                    }
                  />
                )}
              </Field>
            </div>
            {rows.length > 1 && (
              <Button variant="secondary" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                Remove
              </Button>
            )}
          </div>
        ))}
        <div>
          <Button
            variant="secondary"
            onClick={() => setRows((rs) => [...rs, { key: Date.now(), medicineId: '', quantity: '1' }])}
          >
            Add medicine
          </Button>
        </div>
      </div>
      <div className="grid gap-2">
        <p className="text-sm text-slate-700">
          {needsRx
            ? 'Schedule H and H1 medicines need the prescriber of the outside prescription.'
            : 'Prescriber of an outside prescription (optional).'}
        </p>
        <div className="flex flex-wrap gap-3">
          <div className="min-w-60 flex-1">
            <Field label="Prescriber name">
              {(f) => <Input {...f} value={prescriber} onChange={(e) => setPrescriber(e.target.value)} />}
            </Field>
          </div>
          <div className="w-56">
            <Field label="Registration number">
              {(f) => <Input {...f} value={regNo} onChange={(e) => setRegNo(e.target.value)} />}
            </Field>
          </div>
        </div>
      </div>
      {sale.isError && <Alert>{errorMessage(sale.error)}</Alert>}
      <div>
        <Button busy={sale.isPending} disabled={!who || !lines.length || !rxOk} onClick={() => sale.mutate()}>
          Sell and bill
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ sales and returns
function SalesCard({ storeId, onAction }: { storeId: string; onAction: (d: SaleDialog) => void }) {
  const api = useApi();
  const access = useAccess();
  const pdf = usePdf();
  const sales = useQuery({
    queryKey: ['pharmacy', 'sales', storeId],
    queryFn: () => api.get<{ date: string; data: Bill[] }>('/api/v1/pharmacy/sales', { storeId }),
  });
  return (
    <Card
      title="Today's pharmacy bills"
      actions={
        !access.subscriptionReadOnly && (
          <Button className="px-2 py-1 text-xs" onClick={() => onAction({ kind: 'counter' })}>
            New counter sale
          </Button>
        )
      }
    >
      {pdf.error && <Alert>{pdf.error}</Alert>}
      {sales.isError && <Alert>{errorMessage(sales.error)}</Alert>}
      {!sales.data ? (
        <Loading />
      ) : (
        <Table
          rows={sales.data.data}
          rowKey={(b) => b.id}
          empty="No pharmacy bills today."
          columns={[
            { header: 'Bill', cell: (b) => <span className="font-mono">{b.number}</span> },
            { header: 'Time', cell: (b) => fmtTime(b.issuedAt) },
            { header: 'Patient or customer', cell: (b) => billParty(b) },
            {
              header: 'Items',
              cell: (b) => (
                <span className="text-xs">
                  {b.lines.map((l) => `${l.description} × ${l.quantity}`).join(', ')}
                </span>
              ),
            },
            { header: 'Total', cell: (b) => formatMoney(b.totalMinor) },
            {
              header: 'Status',
              cell: (b) =>
                b.refundDueMinor > 0 ? (
                  <Badge tone="warning">Refund due {formatMoney(b.refundDueMinor)}</Badge>
                ) : b.balanceMinor > 0 ? (
                  <Badge tone="warning">Due {formatMoney(b.balanceMinor)}</Badge>
                ) : b.status === 'credited' ? (
                  <Badge>Returned</Badge>
                ) : (
                  <Badge tone="success">Paid</Badge>
                ),
            },
            {
              header: '',
              cell: (b) => (
                <span className="flex flex-wrap gap-2 text-xs">
                  <button
                    type="button"
                    className="text-teal-700 hover:underline"
                    onClick={() => void pdf.open(`/api/v1/bills/${b.id}/pdf`)}
                  >
                    PDF
                  </button>
                  {b.balanceMinor > 0 && access.has('payment:collect') && (
                    <button
                      type="button"
                      className="text-teal-700 hover:underline"
                      onClick={() => onAction({ kind: 'pay', bill: b })}
                    >
                      Collect
                    </button>
                  )}
                  {b.lines.some((l) => l.quantity > l.returnedQuantity) && (
                    <button
                      type="button"
                      className="text-teal-700 hover:underline"
                      onClick={() => onAction({ kind: 'return', bill: b })}
                    >
                      Return
                    </button>
                  )}
                  {b.refundDueMinor > 0 && access.has('refund:pay') && (
                    <button
                      type="button"
                      className="text-teal-700 hover:underline"
                      onClick={() => onAction({ kind: 'refund', bill: b })}
                    >
                      Refund
                    </button>
                  )}
                </span>
              ),
            },
          ]}
        />
      )}
    </Card>
  );
}

function ReturnForm({ bill, onDone }: { bill: Bill; onDone: () => void }) {
  const api = useApi();
  const [qty, setQty] = useState<Record<number, string>>({});
  const [damaged, setDamaged] = useState<Record<number, boolean>>({});
  const [reason, setReason] = useState('');
  const open = bill.lines.filter((l) => l.quantity > l.returnedQuantity);
  const lines = open
    .filter((l) => Number(qty[l.lineNo] ?? 0) > 0)
    .map((l) => ({ lineNo: l.lineNo, quantity: Number(qty[l.lineNo]), damaged: !!damaged[l.lineNo] }));
  const m = useMutation({
    mutationFn: () => api.post(`/api/v1/pharmacy/bills/${bill.id}/returns`, { reason: reason.trim(), lines }),
    onSuccess: onDone,
  });
  const over = open.some((l) => Number(qty[l.lineNo] ?? 0) > l.quantity - l.returnedQuantity);
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">
        Bill {bill.number} · {billParty(bill)}. Returned units go back to their batch unless marked damaged.
      </p>
      {open.map((l) => (
        <div key={l.lineNo} className="flex flex-wrap items-end gap-3">
          <p className="min-w-64 flex-1 text-sm">
            {l.lineNo}. {l.description}
            {l.batch && ` · Batch ${l.batch.batchNo}`} · Sold {l.quantity}
            {l.returnedQuantity ? `, returned ${l.returnedQuantity}` : ''}
          </p>
          <div className="w-28">
            <Field label={`Return units ${l.lineNo}`}>
              {(f) => (
                <Input
                  {...f}
                  inputMode="numeric"
                  value={qty[l.lineNo] ?? ''}
                  onChange={(e) => setQty((q) => ({ ...q, [l.lineNo]: e.target.value.replace(/\D/g, '') }))}
                />
              )}
            </Field>
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              checked={!!damaged[l.lineNo]}
              onChange={(e) => setDamaged((d) => ({ ...d, [l.lineNo]: e.target.checked }))}
            />
            Damaged
          </label>
        </div>
      ))}
      <Field label="Reason">
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {over && <Alert tone="warning">A line has fewer units left to return.</Alert>}
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button
          busy={m.isPending}
          disabled={!lines.length || over || reason.trim().length < 3}
          onClick={() => m.mutate()}
        >
          Take return
        </Button>
      </div>
    </div>
  );
}
