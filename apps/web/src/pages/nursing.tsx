import type {
  Admission,
  Administration,
  AdministrationOutcome,
  Handover,
  IntakeOutputEntry,
  Mar,
  MedicationFrequency,
  MedicationOrder,
  NursingNote,
  NursingNoteKind,
  Shift,
  StationBoard,
  Store,
  Ward,
  WardSupply,
} from '@hms/contracts';
import { INTAKE_ROUTES, OUTPUT_ROUTES } from '@hms/contracts';
import {
  Alert,
  Badge,
  Button,
  Card,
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
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { browserToday, dateTimeIn, timeIn } from '../lib/time';
import { BranchPicker, useBranchChoice } from './appointments';
import { ReasonDialog } from './common';
import { DialogForm } from './ipd';
import { useMedicines, type Medicine } from './prescribing';
import { WristbandCheck } from './operations';

/**
 * Phase 14B (docs/phases/PHASE_14_IPD_NURSING.md §8–§10): medication orders and the MAR, ward medicine supply,
 * intake and output, nursing notes, shift handovers and the nursing station board.
 */

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const at = (iso: string | null) => (iso ? dateTimeIn(iso, LOCAL_TZ) : '—');
const clock = (iso: string) => timeIn(iso, LOCAL_TZ);
/** A datetime-local value (browser time) as an ISO instant, or undefined for "now". */
const instant = (local: string) => (local ? new Date(local).toISOString() : undefined);

const DOSE_STATE: Record<string, [string, Tone]> = {
  upcoming: ['Upcoming', 'neutral'],
  due: ['Due', 'info'],
  overdue: ['Overdue', 'danger'],
  given: ['Given', 'success'],
  held: ['Held', 'warning'],
  refused: ['Refused', 'warning'],
  omitted: ['Omitted', 'warning'],
};
const OUTCOME_LABEL: Record<AdministrationOutcome, string> = {
  given: 'Given',
  held: 'Held',
  refused: 'Refused',
  omitted: 'Omitted',
};
const NOTE_KIND: Record<NursingNoteKind, string> = {
  assessment: 'Nursing assessment',
  care_plan: 'Care plan',
  note: 'Nursing note',
};
const ROUTE_LABEL: Record<string, string> = {
  oral: 'Oral',
  iv: 'IV',
  tube: 'Tube',
  blood: 'Blood',
  urine: 'Urine',
  drain: 'Drain',
  vomit: 'Vomit',
  stool: 'Stool',
  other: 'Other',
};
const SHIFT_LABEL: Record<Shift, string> = { morning: 'Morning', evening: 'Evening', night: 'Night' };

function useRefresh(id: string) {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [
        'mar',
        'medication-orders',
        'intake-output',
        'nursing-notes',
        'ward-supplies',
        'admission',
        'billing',
      ].map((k) => qc.invalidateQueries({ queryKey: [k, id] })),
    ).then(() => qc.invalidateQueries({ queryKey: ['admission'] }));
}

function Textarea({
  p,
  value,
  onChange,
  rows = 4,
}: {
  p: { id: string; 'aria-describedby'?: string };
  value: string;
  onChange: (v: string) => void;
  rows?: number;
}) {
  return (
    <textarea
      id={p.id}
      aria-describedby={p['aria-describedby']}
      rows={rows}
      className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function ErrorMark({ entry }: { entry: { errorAt: string | null; errorReason: string | null } }) {
  return entry.errorAt ? <Badge tone="danger">Entered in error: {entry.errorReason}</Badge> : null;
}

function Late({ minutes }: { minutes: number | null }) {
  return minutes ? <Badge tone="warning">Late by {minutes} min</Badge> : null;
}

// ---------------------------------------------------------------------------------------------- the chart panels
/** Nursing and medication panels on the inpatient chart. */
export function InpatientCare({ admission: a }: { admission: Admission }) {
  const open = a.status === 'admitted' || a.status === 'discharge_initiated';
  return (
    <>
      <MedicationCard admission={a} open={open} />
      <WardSupplyCard admission={a} open={open} />
      <IntakeOutputCard admission={a} open={open} />
      <NursingNotesCard admission={a} open={open} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------- medication and MAR
function MedicationCard({ admission: a, open }: { admission: Admission; open: boolean }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useRefresh(a.id);
  const [date, setDate] = useState(browserToday());
  const [ordering, setOrdering] = useState(false);
  const [changing, setChanging] = useState<MedicationOrder | null>(null);
  const [stopping, setStopping] = useState<MedicationOrder | null>(null);
  const [recording, setRecording] = useState<{ order: MedicationOrder; scheduledAt: string | null } | null>(
    null,
  );
  const [erring, setErring] = useState<Administration | null>(null);
  const mar = useQuery({
    queryKey: ['mar', a.id, date],
    queryFn: () => api.get<Mar>(`/api/v1/admissions/${a.id}/mar`, { date }),
  });
  const supplies = useQuery({
    queryKey: ['ward-supplies', a.id],
    queryFn: () => api.get<{ data: WardSupply[] }>(`/api/v1/admissions/${a.id}/ward-supplies`),
  });
  const write = access.has('medication_order:write') && open;
  const record = access.has('mar:record') && open;
  const done = async () => {
    setOrdering(false);
    setChanging(null);
    setRecording(null);
    await refresh();
  };
  return (
    <Card
      title="Medication orders and MAR"
      actions={
        <span className="flex items-center gap-2">
          <label className="sr-only" htmlFor="mar-date">
            MAR date
          </label>
          <Input id="mar-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          {write && <Button onClick={() => setOrdering(true)}>Order medicine</Button>}
        </span>
      }
    >
      {mar.isError && <Alert>{errorMessage(mar.error)}</Alert>}
      {record && (
        <div className="mb-3">
          <WristbandCheck admissionNumber={a.number} />
        </div>
      )}
      {!mar.data ? (
        <Loading />
      ) : !mar.data.orders.length ? (
        <p className="text-sm text-slate-600">No medication orders on this day.</p>
      ) : (
        <ul className="grid gap-3" aria-label="Medication orders">
          {mar.data.orders.map(({ order: o, doses, administrations }) => (
            <li key={o.id} className="rounded-md p-3 ring-1 ring-slate-200">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-900">{o.medicineName}</span>
                <span className="text-sm text-slate-700">
                  {o.dose} · {o.route} · {o.prn ? `As needed: ${o.prnIndication}` : o.frequency?.name}
                </span>
                <Badge tone={o.status === 'active' ? 'success' : 'neutral'}>
                  {o.status === 'active' ? 'Active' : o.status === 'stopped' ? 'Stopped' : 'Completed'}
                </Badge>
                {o.medicineId && (
                  <span className="text-xs text-slate-500">Supplied: {o.suppliedQuantity}</span>
                )}
                {write && o.status === 'active' && (
                  <span className="ml-auto flex gap-2">
                    <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setChanging(o)}>
                      Change
                    </Button>
                    <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setStopping(o)}>
                      Stop
                    </Button>
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">
                Ordered by {o.orderedBy.name} · from {at(o.startAt)}
                {o.endAt ? ` to ${at(o.endAt)}` : ''}
                {o.stoppedAt ? ` · stopped ${at(o.stoppedAt)} (${o.stopReason})` : ''}
                {o.instructions ? ` · ${o.instructions}` : ''}
              </p>
              {doses.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2" aria-label={`Doses of ${o.medicineName}`}>
                  {doses.map((d) => {
                    const [label, tone] = DOSE_STATE[d.state]!;
                    const can = record && !d.administrationId && d.state !== 'upcoming';
                    return (
                      <span
                        key={d.scheduledAt}
                        className="flex items-center gap-1 rounded bg-slate-50 px-2 py-1"
                      >
                        <span className="font-mono text-sm">{clock(d.scheduledAt)}</span>
                        <Badge tone={tone}>{label}</Badge>
                        {can && (
                          <Button
                            className="px-2 py-0.5 text-xs"
                            onClick={() => setRecording({ order: o, scheduledAt: d.scheduledAt })}
                          >
                            Record
                          </Button>
                        )}
                      </span>
                    );
                  })}
                </div>
              )}
              {o.prn && record && o.status === 'active' && (
                <div className="mt-2">
                  <Button
                    variant="secondary"
                    className="px-2 py-1 text-xs"
                    onClick={() => setRecording({ order: o, scheduledAt: null })}
                  >
                    Give as-needed dose
                  </Button>
                </div>
              )}
              {administrations.length > 0 && (
                <ul className="mt-2 grid gap-1 text-xs text-slate-700">
                  {administrations.map((x) => (
                    <li key={x.id} className="flex flex-wrap items-center gap-2">
                      <span className={x.errorAt ? 'line-through' : ''}>
                        {OUTCOME_LABEL[x.outcome]} {x.dose ?? ''} at {at(x.actualAt)}
                        {x.scheduledAt ? ` (dose of ${clock(x.scheduledAt)})` : ' (as needed)'}
                        {x.batch ? ` · batch ${x.batch.batchNumber}` : ''}
                        {x.reason ? ` · ${x.reason}` : ''} · {x.recordedBy.name}
                      </span>
                      <Late minutes={x.lateMinutes} />
                      <ErrorMark entry={x} />
                      {record && !x.errorAt && (
                        <button className="text-teal-700 underline" onClick={() => setErring(x)}>
                          Mark in error
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {ordering && <OrderDialog admission={a} onClose={() => setOrdering(false)} onDone={done} />}
      {changing && (
        <OrderDialog admission={a} change={changing} onClose={() => setChanging(null)} onDone={done} />
      )}
      {recording && (
        <AdministerDialog
          admission={a}
          order={recording.order}
          scheduledAt={recording.scheduledAt}
          supplies={supplies.data?.data ?? []}
          onClose={() => setRecording(null)}
          onDone={done}
        />
      )}
      <ReasonDialog
        title={stopping ? `Stop ${stopping.medicineName}` : null}
        action="Stop order"
        danger
        onClose={() => setStopping(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/medication-orders/${stopping!.id}/stop`, { reason });
          setStopping(null);
          await refresh();
        }}
      />
      <ReasonDialog
        title={erring ? 'Mark this record entered in error' : null}
        action="Mark in error"
        danger
        onClose={() => setErring(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/administrations/${erring!.id}/error`, { reason });
          setErring(null);
          await refresh();
        }}
      />
    </Card>
  );
}

function useFrequencies() {
  const api = useApi();
  return useQuery({
    queryKey: ['medication-frequencies'],
    queryFn: () => api.get<{ data: MedicationFrequency[] }>('/api/v1/medication-frequencies'),
  });
}

const medicineLabel = (m: Medicine) =>
  [m.brandName ? `${m.brandName} (${m.genericName})` : m.genericName, m.strength].filter(Boolean).join(' ');

function OrderDialog({
  admission: a,
  change,
  onClose,
  onDone,
}: {
  admission: Admission;
  change?: MedicationOrder;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const medicines = useMedicines();
  const frequencies = useFrequencies();
  const [medicineId, setMedicineId] = useState(change?.medicineId ?? '');
  const [medicineName, setMedicineName] = useState(change && !change.medicineId ? change.medicineName : '');
  const [dose, setDose] = useState(change?.dose ?? '');
  const [route, setRoute] = useState(change?.route ?? 'oral');
  const [prn, setPrn] = useState(change?.prn ?? false);
  const [frequencyId, setFrequencyId] = useState(change?.frequency?.id ?? '');
  const [indication, setIndication] = useState(change?.prnIndication ?? '');
  const [days, setDays] = useState('');
  const [start, setStart] = useState('');
  const [instructions, setInstructions] = useState(change?.instructions ?? '');
  const [reason, setReason] = useState('');
  const body = {
    ...(medicineId ? { medicineId } : { medicineName }),
    dose,
    route,
    prn,
    ...(prn ? { prnIndication: indication } : { frequencyId }),
    ...(days ? { durationDays: Number(days) } : {}),
    ...(start ? { startAt: instant(start) } : {}),
    ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
  };
  return (
    <DialogForm
      title={change ? `Change ${change.medicineName}` : 'Order medicine'}
      action={change ? 'Stop and replace' : 'Order'}
      disabled={!dose.trim() || (!medicineId && !medicineName.trim()) || (change && reason.trim().length < 3)}
      onClose={onClose}
      onSubmit={async () => {
        if (change) await api.post(`/api/v1/medication-orders/${change.id}/change`, { ...body, reason });
        else await api.post(`/api/v1/admissions/${a.id}/medication-orders`, { orders: [body] });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <Field label="Medicine (master)" error={errors['orders.0.medicineId'] ?? errors.medicineId}>
            {(p) => (
              <Select {...p} value={medicineId} onChange={(e) => setMedicineId(e.target.value)}>
                <option value="">Not in the master (write the name)</option>
                {(medicines.data?.data ?? [])
                  .filter((m) => m.isActive)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {medicineLabel(m)}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          {!medicineId && (
            <Field label="Medicine name" hint="Cannot be supplied from pharmacy stock.">
              {(p) => <Input {...p} value={medicineName} onChange={(e) => setMedicineName(e.target.value)} />}
            </Field>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Dose" error={errors['orders.0.dose'] ?? errors.dose}>
              {(p) => <Input {...p} value={dose} onChange={(e) => setDose(e.target.value)} />}
            </Field>
            <Field label="Route">
              {(p) => <Input {...p} value={route} onChange={(e) => setRoute(e.target.value)} />}
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={prn} onChange={(e) => setPrn(e.target.checked)} /> As needed (PRN)
          </label>
          {prn ? (
            <Field label="Indication" error={errors['orders.0.prnIndication'] ?? errors.prnIndication}>
              {(p) => <Input {...p} value={indication} onChange={(e) => setIndication(e.target.value)} />}
            </Field>
          ) : (
            <Field label="Frequency" error={errors['orders.0.frequencyId'] ?? errors.frequencyId}>
              {(p) => (
                <Select {...p} value={frequencyId} onChange={(e) => setFrequencyId(e.target.value)}>
                  <option value="">Choose…</option>
                  {(frequencies.data?.data ?? [])
                    .filter((f) => f.isActive)
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.code} – {f.name} ({f.times.join(', ')})
                      </option>
                    ))}
                </Select>
              )}
            </Field>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Starts"
              hint="Leave empty to start now."
              error={errors['orders.0.startAt'] ?? errors.startAt}
            >
              {(p) => (
                <Input
                  {...p}
                  type="datetime-local"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              )}
            </Field>
            <Field label="Duration (days)" hint="Leave empty to continue until stopped.">
              {(p) => (
                <Input {...p} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
              )}
            </Field>
            <Field label="Instructions">
              {(p) => <Input {...p} value={instructions} onChange={(e) => setInstructions(e.target.value)} />}
            </Field>
          </div>
          {change && (
            <Field label="Reason for the change" error={errors.reason}>
              {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
            </Field>
          )}
        </>
      )}
    </DialogForm>
  );
}

function AdministerDialog({
  admission: a,
  order,
  scheduledAt,
  supplies,
  onClose,
  onDone,
}: {
  admission: Admission;
  order: MedicationOrder;
  scheduledAt: string | null;
  supplies: WardSupply[];
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [outcome, setOutcome] = useState<AdministrationOutcome>('given');
  const [dose, setDose] = useState(order.dose);
  const [batchId, setBatchId] = useState('');
  const [reason, setReason] = useState('');
  const [actual, setActual] = useState('');
  const batches = [
    ...new Map(
      supplies
        .flatMap((s) => s.lines)
        .filter((l) => l.orderId === order.id)
        .map((l) => [l.batch.id, l.batch.batchNumber]),
    ).entries(),
  ];
  const given = outcome === 'given';
  return (
    <DialogForm
      title={`${order.medicineName}${scheduledAt ? ` – dose of ${clock(scheduledAt)}` : ' – as needed'}`}
      action="Record"
      disabled={given ? !dose.trim() : reason.trim().length < 3}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/admissions/${a.id}/administrations`, {
          orderId: order.id,
          ...(scheduledAt ? { scheduledAt } : {}),
          outcome,
          ...(given ? { dose, ...(batchId ? { batchId } : {}) } : { reason }),
          ...(reason && given ? { reason } : {}),
          ...(actual ? { actualAt: instant(actual) } : {}),
        });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          {scheduledAt && (
            <Field label="Outcome">
              {(p) => (
                <Select
                  {...p}
                  value={outcome}
                  onChange={(e) => setOutcome(e.target.value as AdministrationOutcome)}
                >
                  {Object.entries(OUTCOME_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          {given && (
            <Field label="Dose given" error={errors.dose}>
              {(p) => <Input {...p} value={dose} onChange={(e) => setDose(e.target.value)} />}
            </Field>
          )}
          {given && batches.length > 0 && (
            <Field label="Batch (ward stock)" error={errors.batchId}>
              {(p) => (
                <Select {...p} value={batchId} onChange={(e) => setBatchId(e.target.value)}>
                  <option value="">Not recorded</option>
                  {batches.map(([id, no]) => (
                    <option key={id} value={id}>
                      {no}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field label={given ? 'Note (optional)' : 'Reason'} error={errors.reason}>
            {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          <Field
            label="Time given"
            hint="Leave empty for now. Entries made later are flagged late."
            error={errors.actualAt}
          >
            {(p) => (
              <Input
                {...p}
                type="datetime-local"
                value={actual}
                onChange={(e) => setActual(e.target.value)}
              />
            )}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ---------------------------------------------------------------------------------------------- ward supply
function useStores(branchId: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['stores', branchId],
    queryFn: () => api.get<{ data: Store[] }>('/api/v1/stores', { branchId }),
    enabled: !!branchId,
  });
}

function WardSupplyCard({ admission: a, open }: { admission: Admission; open: boolean }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useRefresh(a.id);
  const [issuing, setIssuing] = useState(false);
  const [returning, setReturning] = useState<{ id: string; max: number; name: string } | null>(null);
  const [error, setError] = useState('');
  const pharmacy = access.has('ward_supply:issue') && open;
  const supplies = useQuery({
    queryKey: ['ward-supplies', a.id],
    queryFn: () => api.get<{ data: WardSupply[] }>(`/api/v1/admissions/${a.id}/ward-supplies`),
  });
  const clear = useMutation({
    mutationFn: () => api.post(`/api/v1/admissions/${a.id}/pharmacy-clearance`, {}),
    onSuccess: () => refresh(),
    onError: (e) => setError(errorMessage(e)),
  });
  const rows = (supplies.data?.data ?? []).flatMap((s) => s.lines.map((l) => ({ s, l })));
  if (!rows.length && !pharmacy) return null;
  return (
    <Card
      title="Ward medicines"
      actions={
        pharmacy && (
          <span className="flex gap-2">
            <Button onClick={() => setIssuing(true)}>Issue medicines</Button>
            <Button variant="secondary" busy={clear.isPending} onClick={() => clear.mutate()}>
              Give pharmacy clearance
            </Button>
          </span>
        )
      }
    >
      {error && <Alert>{error}</Alert>}
      <Table
        rows={rows}
        rowKey={(r) => r.l.id}
        empty="No medicines supplied to the ward for this patient."
        columns={[
          { header: 'Supply', cell: (r) => <span className="font-mono text-xs">{r.s.number}</span> },
          { header: 'Medicine', cell: (r) => `${r.l.medicine.name} · batch ${r.l.batch.batchNumber}` },
          {
            header: 'Qty',
            cell: (r) => (r.l.returnedQuantity ? `${r.l.quantity} (−${r.l.returnedQuantity})` : r.l.quantity),
          },
          { header: 'MRP', cell: (r) => formatMoney(r.l.mrpMinor) },
          {
            header: 'Charge',
            cell: (r) =>
              r.l.chargeStatus === 'billed' ? (
                <Badge tone="success">Billed</Badge>
              ) : r.l.chargeStatus === 'unbilled' ? (
                <Badge tone="info">Unbilled</Badge>
              ) : (
                <Badge tone="neutral">Returned</Badge>
              ),
          },
          {
            header: '',
            cell: (r) =>
              pharmacy &&
              r.l.chargeStatus === 'unbilled' && (
                <Button
                  variant="secondary"
                  className="px-2 py-1 text-xs"
                  onClick={() =>
                    setReturning({
                      id: r.l.id,
                      max: r.l.quantity - r.l.returnedQuantity,
                      name: r.l.medicine.name,
                    })
                  }
                >
                  Return
                </Button>
              ),
          },
        ]}
      />
      {issuing && (
        <IssueDialog
          admission={a}
          onClose={() => setIssuing(false)}
          onDone={async () => {
            setIssuing(false);
            await refresh();
          }}
        />
      )}
      {returning && (
        <ReturnDialog
          line={returning}
          onClose={() => setReturning(null)}
          onDone={async () => {
            setReturning(null);
            await refresh();
          }}
        />
      )}
    </Card>
  );
}

function IssueDialog({
  admission: a,
  onClose,
  onDone,
}: {
  admission: Admission;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const stores = useStores(a.branchId);
  const orders = useQuery({
    queryKey: ['medication-orders', a.id],
    queryFn: () => api.get<{ data: MedicationOrder[] }>(`/api/v1/admissions/${a.id}/medication-orders`),
  });
  const [storeId, setStoreId] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const list = (orders.data?.data ?? []).filter((o) => o.medicineId && o.status === 'active');
  const lines = list
    .filter((o) => Number(qty[o.id]) > 0)
    .map((o) => ({ orderId: o.id, quantity: Number(qty[o.id]) }));
  const store = storeId || stores.data?.data.find((s) => s.isActive)?.id || '';
  return (
    <DialogForm
      title="Issue medicines to the ward"
      action="Issue"
      disabled={!store || !lines.length}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/admissions/${a.id}/ward-supplies`, { storeId: store, lines });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <Field label="Store" error={errors.storeId}>
            {(p) => (
              <Select {...p} value={store} onChange={(e) => setStoreId(e.target.value)}>
                {(stores.data?.data ?? [])
                  .filter((s) => s.isActive)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          {!list.length && (
            <p className="text-sm text-slate-600">No active orders name a medicine from the master.</p>
          )}
          {list.map((o) => (
            <Field
              key={o.id}
              label={`${o.medicineName} – ${o.dose} ${o.prn ? 'as needed' : (o.frequency?.code ?? '')} (supplied ${o.suppliedQuantity})`}
              error={errors[`lines.${lines.findIndex((l) => l.orderId === o.id)}.quantity`]}
            >
              {(p) => (
                <Input
                  {...p}
                  inputMode="numeric"
                  placeholder="Units"
                  value={qty[o.id] ?? ''}
                  onChange={(e) => setQty({ ...qty, [o.id]: e.target.value })}
                />
              )}
            </Field>
          ))}
        </>
      )}
    </DialogForm>
  );
}

function ReturnDialog({
  line,
  onClose,
  onDone,
}: {
  line: { id: string; max: number; name: string };
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [qty, setQty] = useState(String(line.max));
  const [reason, setReason] = useState('Unused');
  return (
    <DialogForm
      title={`Return ${line.name}`}
      action="Return to store"
      disabled={!(Number(qty) > 0) || reason.trim().length < 3}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/ward-supply-lines/${line.id}/return`, { quantity: Number(qty), reason });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <Field label={`Units (up to ${line.max})`} error={errors.quantity}>
            {(p) => <Input {...p} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />}
          </Field>
          <Field label="Reason" error={errors.reason}>
            {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ---------------------------------------------------------------------------------------------- intake and output
function IntakeOutputCard({ admission: a, open }: { admission: Admission; open: boolean }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useRefresh(a.id);
  const [adding, setAdding] = useState(false);
  const [erring, setErring] = useState<IntakeOutputEntry | null>(null);
  const chart = access.has('nursing:chart') && open;
  const io = useQuery({
    queryKey: ['intake-output', a.id],
    queryFn: () =>
      api.get<{
        data: IntakeOutputEntry[];
        balances: { date: string; intakeMl: number; outputMl: number; balanceMl: number }[];
      }>(`/api/v1/admissions/${a.id}/intake-output`),
  });
  return (
    <Card
      title="Intake and output"
      actions={chart && <Button onClick={() => setAdding(true)}>Record</Button>}
    >
      {io.data && io.data.balances.length > 0 && (
        <table className="mb-3 text-sm" aria-label="24-hour balance">
          <thead>
            <tr className="text-left text-slate-600">
              <th className="pr-4 font-medium">Day</th>
              <th className="pr-4 font-medium">Intake (ml)</th>
              <th className="pr-4 font-medium">Output (ml)</th>
              <th className="font-medium">Balance (ml)</th>
            </tr>
          </thead>
          <tbody>
            {io.data.balances.map((b) => (
              <tr key={b.date}>
                <td className="pr-4">{b.date}</td>
                <td className="pr-4">{b.intakeMl}</td>
                <td className="pr-4">{b.outputMl}</td>
                <td className={b.balanceMl < 0 ? 'text-red-700' : ''}>{b.balanceMl}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Table
        rows={io.data?.data ?? []}
        rowKey={(r) => r.id}
        empty="No entries yet."
        columns={[
          { header: 'Time', cell: (r) => at(r.actualAt) },
          {
            header: 'Entry',
            cell: (r) => `${r.kind === 'intake' ? 'Intake' : 'Output'} · ${ROUTE_LABEL[r.route] ?? r.route}`,
          },
          {
            header: 'ml',
            cell: (r) => <span className={r.errorAt ? 'line-through' : ''}>{r.volumeMl}</span>,
          },
          {
            header: 'By',
            cell: (r) => (
              <span className="flex flex-wrap items-center gap-1">
                {r.recordedBy.name} <Late minutes={r.lateMinutes} /> <ErrorMark entry={r} />
              </span>
            ),
          },
          {
            header: '',
            cell: (r) =>
              chart &&
              !r.errorAt && (
                <button className="text-xs text-teal-700 underline" onClick={() => setErring(r)}>
                  Mark in error
                </button>
              ),
          },
        ]}
      />
      {adding && (
        <IntakeOutputDialog
          admission={a}
          onClose={() => setAdding(false)}
          onDone={async () => {
            setAdding(false);
            await refresh();
          }}
        />
      )}
      <ReasonDialog
        title={erring ? 'Mark this entry in error' : null}
        action="Mark in error"
        danger
        onClose={() => setErring(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/intake-output/${erring!.id}/error`, { reason });
          setErring(null);
          await refresh();
        }}
      />
    </Card>
  );
}

function IntakeOutputDialog({
  admission: a,
  onClose,
  onDone,
}: {
  admission: Admission;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [kind, setKind] = useState<'intake' | 'output'>('intake');
  const [route, setRoute] = useState('oral');
  const [volume, setVolume] = useState('');
  const [note, setNote] = useState('');
  const [actual, setActual] = useState('');
  const routes = kind === 'intake' ? INTAKE_ROUTES : OUTPUT_ROUTES;
  return (
    <DialogForm
      title="Record intake or output"
      action="Record"
      disabled={volume === '' || !(Number(volume) >= 0)}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/admissions/${a.id}/intake-output`, {
          kind,
          route,
          volumeMl: Number(volume),
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(actual ? { actualAt: instant(actual) } : {}),
        });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Kind">
              {(p) => (
                <Select
                  {...p}
                  value={kind}
                  onChange={(e) => {
                    const k = e.target.value as 'intake' | 'output';
                    setKind(k);
                    setRoute(k === 'intake' ? 'oral' : 'urine');
                  }}
                >
                  <option value="intake">Intake</option>
                  <option value="output">Output</option>
                </Select>
              )}
            </Field>
            <Field label="Route" error={errors.route}>
              {(p) => (
                <Select {...p} value={route} onChange={(e) => setRoute(e.target.value)}>
                  {routes.map((r) => (
                    <option key={r} value={r}>
                      {ROUTE_LABEL[r]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Field label="Volume (ml)" error={errors.volumeMl}>
            {(p) => (
              <Input {...p} inputMode="numeric" value={volume} onChange={(e) => setVolume(e.target.value)} />
            )}
          </Field>
          <Field label="Note">
            {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <Field label="Time" hint="Leave empty for now." error={errors.actualAt}>
            {(p) => (
              <Input
                {...p}
                type="datetime-local"
                value={actual}
                onChange={(e) => setActual(e.target.value)}
              />
            )}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ---------------------------------------------------------------------------------------------- nursing notes
function NursingNotesCard({ admission: a, open }: { admission: Admission; open: boolean }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useRefresh(a.id);
  const [writing, setWriting] = useState(false);
  const [erring, setErring] = useState<NursingNote | null>(null);
  const chart = access.has('nursing:chart') && open;
  const notes = useQuery({
    queryKey: ['nursing-notes', a.id],
    queryFn: () => api.get<{ data: NursingNote[] }>(`/api/v1/admissions/${a.id}/nursing-notes`),
  });
  return (
    <Card title="Nursing notes" actions={chart && <Button onClick={() => setWriting(true)}>Write</Button>}>
      {!notes.data?.data.length ? (
        <p className="text-sm text-slate-600">No nursing notes yet.</p>
      ) : (
        <ul className="grid gap-3" aria-label="Nursing notes">
          {notes.data.data.map((n) => (
            <li key={n.id} className="rounded-md p-3 ring-1 ring-slate-200">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge tone="info">{NOTE_KIND[n.kind]}</Badge>
                <span className="text-slate-600">
                  {at(n.actualAt)} · {n.recordedBy.name}
                </span>
                <Late minutes={n.lateMinutes} />
                <ErrorMark entry={n} />
                {chart && !n.errorAt && (
                  <button className="ml-auto text-xs text-teal-700 underline" onClick={() => setErring(n)}>
                    Mark in error
                  </button>
                )}
              </div>
              <p className={`mt-1 whitespace-pre-wrap text-sm ${n.errorAt ? 'line-through' : ''}`}>
                {n.text}
              </p>
            </li>
          ))}
        </ul>
      )}
      {writing && (
        <NoteDialog
          admission={a}
          onClose={() => setWriting(false)}
          onDone={async () => {
            setWriting(false);
            await refresh();
          }}
        />
      )}
      <ReasonDialog
        title={erring ? 'Mark this note in error' : null}
        action="Mark in error"
        danger
        onClose={() => setErring(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/nursing-notes/${erring!.id}/error`, { reason });
          setErring(null);
          await refresh();
        }}
      />
    </Card>
  );
}

function NoteDialog({
  admission: a,
  onClose,
  onDone,
}: {
  admission: Admission;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [kind, setKind] = useState<NursingNoteKind>('note');
  const [text, setText] = useState('');
  const [actual, setActual] = useState('');
  return (
    <DialogForm
      title="Nursing note"
      action="Save"
      disabled={!text.trim()}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/admissions/${a.id}/nursing-notes`, {
          kind,
          text,
          ...(actual ? { actualAt: instant(actual) } : {}),
        });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <Field label="Kind">
            {(p) => (
              <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as NursingNoteKind)}>
                {Object.entries(NOTE_KIND).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Note" error={errors.text}>
            {(p) => <Textarea p={p} value={text} onChange={setText} rows={6} />}
          </Field>
          <Field label="Time" hint="Leave empty for now." error={errors.actualAt}>
            {(p) => (
              <Input
                {...p}
                type="datetime-local"
                value={actual}
                onChange={(e) => setActual(e.target.value)}
              />
            )}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ---------------------------------------------------------------------------------------------- station board
function useWards(branchId: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['wards', branchId],
    queryFn: () => api.get<{ data: Ward[] }>('/api/v1/wards', { branchId }),
    enabled: !!branchId,
  });
}

export function StationPage() {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const choice = useBranchChoice();
  const wards = useWards(choice.branchId);
  const [wardId, setWardId] = useState('');
  const [hours, setHours] = useState('2');
  const ward = wardId || wards.data?.data.find((w) => w.isActive)?.id || '';
  const board = useQuery({
    queryKey: ['station', ward, hours],
    queryFn: () => api.get<StationBoard>(`/api/v1/wards/${ward}/station`, { hoursAhead: hours }),
    enabled: !!ward,
    refetchInterval: 60_000,
  });
  const [shift, setShift] = useState<Shift>('morning');
  const [note, setNote] = useState('');
  const write = useMutation({
    mutationFn: () =>
      api.post<Handover>(`/api/v1/wards/${ward}/handovers`, { shiftDate: browserToday(), shift, note }),
    onSuccess: async () => {
      setNote('');
      await qc.invalidateQueries({ queryKey: ['station'] });
    },
  });
  return (
    <>
      <PageHeader
        title="Nursing station"
        description="Due doses and specimen collections per ward, and the shift handover."
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <BranchPicker branches={choice.branches} value={choice.branchId} onChange={choice.setBranchId} />
        <Field label="Ward">
          {(p) => (
            <Select {...p} value={ward} onChange={(e) => setWardId(e.target.value)}>
              {(wards.data?.data ?? [])
                .filter((w) => w.isActive)
                .map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} – {w.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field label="Show tasks due within">
          {(p) => (
            <Select {...p} value={hours} onChange={(e) => setHours(e.target.value)}>
              {['1', '2', '4', '8', '12', '24'].map((h) => (
                <option key={h} value={h}>
                  {h} hour{h === '1' ? '' : 's'}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {board.isError && <Alert>{errorMessage(board.error)}</Alert>}
      {!ward ? (
        <p className="text-sm text-slate-600">No wards at this branch.</p>
      ) : !board.data ? (
        <Loading />
      ) : (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title={`Patients in ${board.data.ward.name}`} className="lg:col-span-2">
            <Table
              rows={board.data.patients}
              rowKey={(p) => p.admission.id}
              empty="No patients in this ward."
              columns={[
                { header: 'Bed', cell: (p) => p.bed?.code ?? '—' },
                {
                  header: 'Patient',
                  cell: (p) => (
                    <Link
                      to="/admissions/$id"
                      params={{ id: p.admission.id }}
                      className="text-teal-800 hover:underline"
                    >
                      {p.patient.name}
                    </Link>
                  ),
                },
                {
                  header: 'Tasks',
                  cell: (p) =>
                    p.tasks.length ? (
                      <ul className="grid gap-1" aria-label={`Tasks for ${p.patient.name}`}>
                        {p.tasks.map((t) => (
                          <li
                            key={`${t.kind}-${t.refId}-${t.at}`}
                            className="flex flex-wrap items-center gap-2 text-sm"
                          >
                            {t.kind === 'dose' && <span className="font-mono">{clock(t.at)}</span>}
                            <span>{t.label}</span>
                            {t.overdue && <Badge tone="danger">Overdue</Badge>}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="text-sm text-slate-500">Nothing due</span>
                    ),
                },
              ]}
            />
          </Card>
          <Card title="Shift handover">
            {board.data.handoversToday.length ? (
              <ul className="mb-3 grid gap-2" aria-label="Handovers today">
                {board.data.handoversToday.map((h) => (
                  <li key={h.id} className="text-sm">
                    <span className="font-medium">{SHIFT_LABEL[h.shift]}</span> · {h.writtenBy.name} ·{' '}
                    {clock(h.writtenAt)}
                    <p className="whitespace-pre-wrap text-slate-700">{h.note}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mb-3 text-sm text-slate-600">No handover written today.</p>
            )}
            {access.has('nursing:chart') && (
              <form
                className="grid gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  write.mutate();
                }}
              >
                <Field label="Shift">
                  {(p) => (
                    <Select {...p} value={shift} onChange={(e) => setShift(e.target.value as Shift)}>
                      {Object.entries(SHIFT_LABEL).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Handover note">
                  {(p) => <Textarea p={p} value={note} onChange={setNote} />}
                </Field>
                {write.isError && <Alert>{errorMessage(write.error)}</Alert>}
                <div>
                  <Button type="submit" busy={write.isPending} disabled={!note.trim()}>
                    Write handover
                  </Button>
                </div>
              </form>
            )}
          </Card>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------- pharmacy work list
interface QueueRow {
  admission: {
    id: string;
    number: string;
    patient: { name: string; uhid: string };
    bed: { code: string; ward: string } | null;
  };
  order: MedicationOrder;
}

export function WardSupplyPage() {
  const api = useApi();
  const choice = useBranchChoice();
  const queue = useQuery({
    queryKey: ['ward-supply-queue', choice.branchId],
    queryFn: () => api.get<{ data: QueueRow[] }>('/api/v1/ward-supply/queue', { branchId: choice.branchId }),
    enabled: !!choice.branchId,
  });
  const groups = new Map<string, QueueRow[]>();
  for (const r of queue.data?.data ?? [])
    groups.set(r.admission.id, [...(groups.get(r.admission.id) ?? []), r]);
  return (
    <>
      <PageHeader
        title="Ward medicine supply"
        description="Active inpatient orders for medicines in the master. Issue and return from the patient's chart."
      />
      <div className="mb-4 max-w-sm">
        <BranchPicker branches={choice.branches} value={choice.branchId} onChange={choice.setBranchId} />
      </div>
      {queue.isError && <Alert>{errorMessage(queue.error)}</Alert>}
      {!queue.data ? (
        <Loading />
      ) : !groups.size ? (
        <p className="text-sm text-slate-600">No active inpatient medicine orders.</p>
      ) : (
        <div className="grid gap-4">
          {[...groups.values()].map((rows) => {
            const a = rows[0]!.admission;
            return (
              <Card
                key={a.id}
                title={
                  <Link to="/admissions/$id" params={{ id: a.id }} className="hover:underline">
                    {a.patient.name} · {a.number}
                    {a.bed ? ` · ${a.bed.ward} / ${a.bed.code}` : ''}
                  </Link>
                }
              >
                <Table
                  rows={rows}
                  rowKey={(r) => r.order.id}
                  columns={[
                    { header: 'Medicine', cell: (r) => r.order.medicineName },
                    {
                      header: 'Dose',
                      cell: (r) =>
                        `${r.order.dose} · ${r.order.route} · ${r.order.prn ? 'as needed' : (r.order.frequency?.code ?? '')}`,
                    },
                    { header: 'Since', cell: (r) => at(r.order.startAt) },
                    { header: 'Supplied', cell: (r) => r.order.suppliedQuantity },
                  ]}
                />
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------- frequency master
export function FrequenciesCard() {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const frequencies = useFrequencies();
  const [editing, setEditing] = useState<MedicationFrequency | 'new' | null>(null);
  const edit = access.has('master:edit');
  return (
    <Card
      title="Medication frequencies"
      actions={edit && <Button onClick={() => setEditing('new')}>Add frequency</Button>}
    >
      <Table
        rows={frequencies.data?.data ?? []}
        rowKey={(f) => f.id}
        empty="No frequencies yet. Add the ones your doctors use, such as BD → 09:00, 21:00."
        columns={[
          { header: 'Code', cell: (f) => <span className="font-mono">{f.code}</span> },
          { header: 'Name', cell: (f) => f.name },
          { header: 'Times', cell: (f) => f.times.join(', ') },
          {
            header: 'Status',
            cell: (f) => (
              <Badge tone={f.isActive ? 'success' : 'neutral'}>{f.isActive ? 'Active' : 'Inactive'}</Badge>
            ),
          },
          {
            header: '',
            cell: (f) =>
              edit && (
                <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setEditing(f)}>
                  Edit
                </Button>
              ),
          },
        ]}
      />
      {editing && (
        <FrequencyDialog
          frequency={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onDone={async () => {
            setEditing(null);
            await qc.invalidateQueries({ queryKey: ['medication-frequencies'] });
          }}
          api={api}
        />
      )}
    </Card>
  );
}

function FrequencyDialog({
  frequency: f,
  onClose,
  onDone,
  api,
}: {
  frequency: MedicationFrequency | null;
  onClose: () => void;
  onDone: () => Promise<unknown>;
  api: ReturnType<typeof useApi>;
}) {
  const [code, setCode] = useState(f?.code ?? '');
  const [name, setName] = useState(f?.name ?? '');
  const [times, setTimes] = useState(f?.times.join(', ') ?? '');
  const [active, setActive] = useState(f?.isActive ?? true);
  const list = times
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return (
    <DialogForm
      title={f ? `Edit ${f.code}` : 'Add frequency'}
      action="Save"
      disabled={!name.trim() || !list.length || (!f && !code.trim())}
      onClose={onClose}
      onSubmit={async () => {
        if (f)
          await api.patch(
            `/api/v1/medication-frequencies/${f.id}`,
            { name, times: list, isActive: active },
            f.version,
          );
        else await api.post('/api/v1/medication-frequencies', { code, name, times: list });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          {!f && (
            <Field label="Code" hint="For example BD or 1-0-1." error={errors.code}>
              {(p) => <Input {...p} value={code} onChange={(e) => setCode(e.target.value)} />}
            </Field>
          )}
          <Field label="Name" error={errors.name}>
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field
            label="Administration times (HH:MM)"
            hint="Separate with commas, e.g. 09:00, 21:00."
            error={errors.times}
          >
            {(p) => <Input {...p} value={times} onChange={(e) => setTimes(e.target.value)} />}
          </Field>
          {f && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active
            </label>
          )}
        </>
      )}
    </DialogForm>
  );
}
