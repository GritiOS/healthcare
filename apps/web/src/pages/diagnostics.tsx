import type {
  InvestigationResult,
  InvestigationWorklistItem,
  LabDefinition,
  LabFlag,
  Modality,
  OrderAttachment,
  OrderStatus,
  RadiologyDefinition,
  ResultForm,
  ServiceOrder,
  Specimen,
  Visit,
} from '@hms/contracts';
import { deltaCheck, isCriticalFlag, labFlag, pickRange, rangeText } from '@hms/contracts';
import {
  Alert,
  ApiError,
  Badge,
  Button,
  Card,
  Dialog,
  errorMessage,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  useAccess,
  useApi,
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ReactNode, useState } from 'react';
import { browserToday, timeIn, zonedInstant } from '../lib/time';
import { ImagingStudyPanel, useImagingStudy } from './interop';
import { BranchPicker, useBranchChoice } from './appointments';
import { ReasonDialog } from './common';
import { Grid, usePdf } from './prescribing';

/**
 * Phase 12 (docs/phases/PHASE_12_LABORATORY_RADIOLOGY.md): laboratory and radiology worklists, result entry,
 * released results on the visit and the patient record, critical-result acknowledgement and order attachments.
 * Flags compare values with the organization's own limits; the product adds no interpretation (D-08).
 */

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const textarea = 'block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300';
type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export const ORDER_STATUS: Record<OrderStatus, [string, Tone]> = {
  ordered: ['Ordered', 'neutral'],
  scheduled: ['Scheduled', 'info'],
  collected: ['Sample collected', 'info'],
  received: ['In the lab', 'info'],
  rejected: ['Sample rejected', 'danger'],
  in_progress: ['Exam in progress', 'info'],
  resulted: ['Awaiting verification', 'warning'],
  reported: ['Reported', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};

export function OrderStatusBadge({ order: o }: { order: ServiceOrder }) {
  if (o.status === 'cancelled') return <Badge tone="neutral">Cancelled: {o.cancelReason}</Badge>;
  const [label, tone] = ORDER_STATUS[o.status];
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={tone}>
        {o.service.kind === 'radiology' && o.status === 'resulted' ? 'Report in work' : label}
      </Badge>
      {o.result?.hasCritical && <Badge tone="danger">Critical</Badge>}
      {o.result && !o.result.hasCritical && o.result.hasAbnormal && <Badge tone="warning">Abnormal</Badge>}
      {o.result?.corrected && <Badge tone="info">Corrected</Badge>}
      {o.externalLab && <Badge tone="neutral">Sent to {o.externalLab}</Badge>}
    </span>
  );
}

const FLAG: Record<LabFlag, [string, Tone]> = {
  low: ['Low', 'warning'],
  high: ['High', 'warning'],
  critical_low: ['Critical low', 'danger'],
  critical_high: ['Critical high', 'danger'],
  abnormal: ['Abnormal', 'warning'],
};
const FlagBadge = ({ flag }: { flag: LabFlag | null }) =>
  flag ? <Badge tone={FLAG[flag][1]}>{FLAG[flag][0]}</Badge> : null;

function PatientCell({ item }: { item: InvestigationWorklistItem }) {
  return (
    <span>
      <Link
        to="/visits/$id"
        params={{ id: item.encounterId }}
        className="font-medium text-teal-800 hover:underline"
      >
        {item.patient.name}
      </Link>
      <span className="block text-xs text-slate-500">
        {item.patient.uhid} · {item.patient.sex.charAt(0).toUpperCase()} {item.patient.ageText ?? ''}
      </span>
    </span>
  );
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: [T, string][];
  value: T;
  onChange: (t: T) => void;
}) {
  return (
    <div role="tablist" className="mb-4 flex flex-wrap gap-1 border-b border-slate-200">
      {tabs.map(([key, label]) => (
        <button
          key={key}
          role="tab"
          type="button"
          aria-selected={value === key}
          onClick={() => onChange(key)}
          className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
            value === key
              ? 'border-teal-700 text-teal-800'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function useWorklist(kind: 'lab' | 'radiology', branchId: string, status: string, search: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['diagnostics', kind, 'worklist', branchId, status, search],
    queryFn: () =>
      api.get<{ data: InvestigationWorklistItem[] }>(`/api/v1/${kind}/worklist`, {
        branchId,
        status,
        search: search.trim() || undefined,
      }),
    enabled: !!branchId,
    refetchInterval: 30_000,
  });
}

function useRefresh() {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['diagnostics'] }),
      qc.invalidateQueries({ queryKey: ['visit'] }),
      qc.invalidateQueries({ queryKey: ['patient'] }),
    ]);
}

const due = (o: InvestigationWorklistItem) =>
  o.dueAt ? (
    <span className={o.overdue ? 'font-medium text-red-700' : ''}>
      {when(o.dueAt)} {o.overdue && <Badge tone="danger">Overdue</Badge>}
    </span>
  ) : (
    '—'
  );

// ------------------------------------------------------------------------------------------------- laboratory
type LabTab = 'collect' | 'receive' | 'process' | 'done';
const LAB_TABS: [LabTab, string][] = [
  ['collect', 'To collect'],
  ['receive', 'To receive'],
  ['process', 'In the lab'],
  ['done', 'Reported'],
];
const LAB_STATUSES: Record<LabTab, string> = {
  collect: 'ordered,rejected',
  receive: 'collected',
  process: 'received,in_progress,resulted',
  done: 'reported',
};

export function LabPage() {
  const api = useApi();
  const access = useAccess();
  const refresh = useRefresh();
  const pdf = usePdf();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [tab, setTab] = useState<LabTab>('collect');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [collected, setCollected] = useState<Specimen[]>([]);
  const [rejecting, setRejecting] = useState<InvestigationWorklistItem | null>(null);
  const [sending, setSending] = useState<InvestigationWorklistItem | null>(null);
  const [entering, setEntering] = useState<InvestigationWorklistItem | null>(null);
  const [actionError, setActionError] = useState('');
  const list = useWorklist('lab', branchId, LAB_STATUSES[tab], search);
  const rows = list.data?.data ?? [];
  const canCollect = access.has('specimen:collect');
  const canProcess = access.has('lab:process');
  const canVerify = access.has('lab_result:verify');

  const collect = useMutation({
    mutationFn: () => api.post<{ data: Specimen[] }>('/api/v1/lab/collect', { orderIds: selected }),
    onSuccess: async (r) => {
      setActionError('');
      setSelected([]);
      setCollected(r.data);
      await refresh();
    },
    onError: (err) => setActionError(errorMessage(err)),
  });
  const receive = useMutation({
    mutationFn: (o: InvestigationWorklistItem) =>
      api.post(`/api/v1/specimens/${o.specimen!.id}/receive`, undefined, { version: o.specimen!.version }),
    onSuccess: async () => {
      setActionError('');
      await refresh();
    },
    onError: (err) => setActionError(errorMessage(err)),
  });
  const labels = (ids: string[]) => pdf.open(`/api/v1/specimens/labels?ids=${[...new Set(ids)].join(',')}`);
  const toggle = (id: string) =>
    setSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);

  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  const visitOf = (id: string) => rows.find((r) => r.id === id)?.encounterId;
  const oneVisit = new Set(selected.map(visitOf)).size === 1;

  return (
    <>
      <PageHeader
        title="Laboratory"
        description="Collect samples, receive them in the lab, enter and verify results. Flags compare values with your organization's limits."
      />
      <Card>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          <div className="w-64">
            <Field label="Search (name, UHID, order or sample number)">
              {(f) => <Input {...f} value={search} onChange={(e) => setSearch(e.target.value)} />}
            </Field>
          </div>
        </div>
        <Tabs
          tabs={LAB_TABS}
          value={tab}
          onChange={(t) => {
            setTab(t);
            setSelected([]);
          }}
        />
        {(actionError || pdf.error) && (
          <div className="mb-3">
            <Alert>{actionError || pdf.error}</Alert>
          </div>
        )}
        {collected.length > 0 && (
          <div className="mb-3">
            <Alert tone="success">
              Collected {collected.map((s) => `${s.number} (${s.sampleType})`).join(', ')}.{' '}
              <button
                type="button"
                className="font-medium underline"
                onClick={() => void labels(collected.map((s) => s.id))}
              >
                Print labels
              </button>
            </Alert>
          </div>
        )}
        {tab === 'collect' && canCollect && (
          <div className="mb-3 flex items-center gap-3">
            <Button
              disabled={!selected.length || !oneVisit}
              busy={collect.isPending}
              onClick={() => collect.mutate()}
            >
              Collect selected ({selected.length})
            </Button>
            <span className="text-xs text-slate-500">
              Choose tests of one visit. One sample is taken per sample type.
            </span>
          </div>
        )}
        {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
        {!list.data ? (
          <Loading />
        ) : (
          <Grid
            columns={[
              tab === 'collect' && canCollect ? 'Select' : '',
              'Order',
              'Patient',
              'Test',
              'Due',
              'Sample',
              'Status',
              '',
            ]}
            rows={rows.map((o) => [
              tab === 'collect' && canCollect ? (
                <input
                  key="c"
                  type="checkbox"
                  aria-label={`Select ${o.number}`}
                  checked={selected.includes(o.id)}
                  onChange={() => toggle(o.id)}
                />
              ) : (
                ''
              ),
              <span key="n" className="font-mono text-xs">
                {o.number}
                {o.priority === 'urgent' && (
                  <span className="ml-1">
                    <Badge tone="danger">Urgent</Badge>
                  </span>
                )}
              </span>,
              <PatientCell key="p" item={o} />,
              <span key="t">
                {o.service.name}
                {o.clinicalNote && <span className="block text-xs text-slate-600">{o.clinicalNote}</span>}
              </span>,
              due(o),
              o.specimen ? <span className="font-mono text-xs">{o.specimen.number}</span> : '—',
              <OrderStatusBadge key="s" order={o} />,
              <span key="a" className="flex flex-wrap gap-1">
                {tab === 'receive' && canCollect && o.specimen && (
                  <Button variant="ghost" onClick={() => void labels([o.specimen!.id])}>
                    Label
                  </Button>
                )}
                {tab === 'receive' && canProcess && o.specimen && (
                  <>
                    <Button variant="secondary" busy={receive.isPending} onClick={() => receive.mutate(o)}>
                      Receive
                    </Button>
                    <Button variant="ghost" onClick={() => setRejecting(o)}>
                      Reject
                    </Button>
                  </>
                )}
                {tab === 'process' &&
                  canProcess &&
                  o.status === 'received' &&
                  !o.working &&
                  !o.externalLab &&
                  !access.subscriptionReadOnly && (
                    <Button variant="ghost" onClick={() => setSending(o)}>
                      Send out
                    </Button>
                  )}
                {tab === 'process' &&
                  canProcess &&
                  o.status === 'received' &&
                  o.specimen?.status === 'received' && (
                    <Button variant="ghost" onClick={() => setRejecting(o)}>
                      Reject
                    </Button>
                  )}
                {tab === 'process' && (canProcess || canVerify) && (
                  <Button variant="secondary" onClick={() => setEntering(o)}>
                    {o.working?.status === 'entered'
                      ? canVerify
                        ? 'Review and verify'
                        : 'View'
                      : 'Enter result'}
                  </Button>
                )}
                {tab === 'done' && (
                  <Button variant="ghost" onClick={() => setEntering(o)}>
                    Open
                  </Button>
                )}
              </span>,
            ])}
            empty="Nothing here."
          />
        )}
      </Card>
      <ReasonDialog
        title={rejecting ? `Reject sample ${rejecting.specimen?.number ?? ''}` : null}
        label="Reason (for example haemolysed, clotted, wrong container)"
        action="Reject sample"
        danger
        onClose={() => setRejecting(null)}
        onSubmit={async (reason) => {
          await api.post(
            `/api/v1/specimens/${rejecting!.specimen!.id}/reject`,
            { reason },
            { version: rejecting!.specimen!.version },
          );
          await refresh();
        }}
      />
      <Dialog
        open={!!sending}
        title={`Send ${sending?.number ?? ''} to an external laboratory`}
        onClose={() => setSending(null)}
      >
        {sending && (
          <SendOutForm
            order={sending}
            onDone={async () => {
              setSending(null);
              await refresh();
            }}
          />
        )}
      </Dialog>
      <Dialog
        open={!!entering}
        wide
        title={entering ? `${entering.service.name} · ${entering.number}` : ''}
        onClose={() => setEntering(null)}
      >
        {entering && <ResultEditor orderId={entering.id} onChanged={refresh} />}
      </Dialog>
    </>
  );
}

function SendOutForm({
  order,
  onDone,
}: {
  order: InvestigationWorklistItem;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [lab, setLab] = useState('');
  const m = useMutation({
    mutationFn: () =>
      api.post(`/api/v1/lab/orders/${order.id}/send-out`, { externalLab: lab }, { version: order.version }),
    onSuccess: onDone,
  });
  return (
    <div className="grid gap-4">
      <Field label="External laboratory">
        {(f) => <Input {...f} value={lab} onChange={(e) => setLab(e.target.value)} />}
      </Field>
      <p className="text-xs text-slate-500">
        Enter the result here when the report comes back, and attach the external report to the order.
      </p>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!lab.trim()} onClick={() => m.mutate()}>
          Record send-out
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- radiology
type RadTab = 'schedule' | 'scheduled' | 'work' | 'done';
const RAD_TABS: [RadTab, string][] = [
  ['schedule', 'To schedule'],
  ['scheduled', 'Scheduled'],
  ['work', 'In progress'],
  ['done', 'Reported'],
];
const RAD_STATUSES: Record<RadTab, string> = {
  schedule: 'ordered',
  scheduled: 'scheduled',
  work: 'in_progress,resulted',
  done: 'reported',
};

export function RadiologyPage() {
  const api = useApi();
  const access = useAccess();
  const refresh = useRefresh();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [tab, setTab] = useState<RadTab>('schedule');
  const [search, setSearch] = useState('');
  const [scheduling, setScheduling] = useState<InvestigationWorklistItem | null>(null);
  const [reporting, setReporting] = useState<InvestigationWorklistItem | null>(null);
  const [actionError, setActionError] = useState('');
  const list = useWorklist('radiology', branchId, RAD_STATUSES[tab], search);
  const start = useMutation({
    mutationFn: (o: InvestigationWorklistItem) =>
      api.post(`/api/v1/radiology/orders/${o.id}/start`, undefined, { version: o.version }),
    onSuccess: async () => {
      setActionError('');
      await refresh();
    },
    onError: (err) => setActionError(errorMessage(err)),
  });
  const canSchedule = access.has('radiology:schedule');
  const canPerform = access.has('radiology:perform');
  const canReport = access.has('radiology_report:write');
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Radiology"
        description="Book exams on a modality, perform them and write the report from your organization's sections."
      />
      <Card>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          <div className="w-64">
            <Field label="Search (name, UHID or order number)">
              {(f) => <Input {...f} value={search} onChange={(e) => setSearch(e.target.value)} />}
            </Field>
          </div>
        </div>
        <Tabs tabs={RAD_TABS} value={tab} onChange={setTab} />
        {actionError && (
          <div className="mb-3">
            <Alert>{actionError}</Alert>
          </div>
        )}
        {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
        {!list.data ? (
          <Loading />
        ) : (
          <Grid
            columns={['Order', 'Patient', 'Exam', 'Due', 'Booking', 'Status', '']}
            rows={list.data.data.map((o) => [
              <span key="n" className="font-mono text-xs">
                {o.number}
                {o.priority === 'urgent' && (
                  <span className="ml-1">
                    <Badge tone="danger">Urgent</Badge>
                  </span>
                )}
              </span>,
              <PatientCell key="p" item={o} />,
              <span key="t">
                {o.service.name}
                {o.clinicalNote && <span className="block text-xs text-slate-600">{o.clinicalNote}</span>}
              </span>,
              due(o),
              o.modality && o.scheduledStart ? (
                <span key="b">
                  {o.modality.name}
                  <span className="block text-xs text-slate-500">{when(o.scheduledStart)}</span>
                </span>
              ) : (
                '—'
              ),
              <OrderStatusBadge key="s" order={o} />,
              <span key="a" className="flex flex-wrap gap-1">
                {['ordered', 'scheduled'].includes(o.status) && canSchedule && (
                  <Button variant="secondary" onClick={() => setScheduling(o)}>
                    {o.status === 'scheduled' ? 'Reschedule' : 'Schedule'}
                  </Button>
                )}
                {['ordered', 'scheduled'].includes(o.status) && canPerform && (
                  <Button variant="secondary" busy={start.isPending} onClick={() => start.mutate(o)}>
                    Start exam
                  </Button>
                )}
                {['in_progress', 'resulted', 'reported'].includes(o.status) &&
                  (canReport || o.status === 'reported') && (
                    <Button
                      variant={o.status === 'reported' ? 'ghost' : 'secondary'}
                      onClick={() => setReporting(o)}
                    >
                      {o.status === 'reported' ? 'Open' : 'Report'}
                    </Button>
                  )}
              </span>,
            ])}
            empty="Nothing here."
          />
        )}
      </Card>
      <Dialog
        open={!!scheduling}
        wide
        title={`Book ${scheduling?.service.name ?? ''} · ${scheduling?.number ?? ''}`}
        onClose={() => setScheduling(null)}
      >
        {scheduling && (
          <ScheduleForm
            order={scheduling}
            onDone={async () => {
              setScheduling(null);
              await refresh();
            }}
          />
        )}
      </Dialog>
      <Dialog
        open={!!reporting}
        wide
        title={reporting ? `${reporting.service.name} · ${reporting.number}` : ''}
        onClose={() => setReporting(null)}
      >
        {reporting && <ResultEditor orderId={reporting.id} onChanged={refresh} />}
      </Dialog>
    </>
  );
}

function ScheduleForm({
  order,
  onDone,
}: {
  order: InvestigationWorklistItem;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const modalities = useQuery({
    queryKey: ['diagnostics', 'modalities', order.branchId],
    queryFn: () => api.get<{ data: Modality[] }>('/api/v1/modalities', { branchId: order.branchId }),
  });
  const active = (modalities.data?.data ?? []).filter((m) => m.isActive);
  const [modalityId, setModalityId] = useState(order.modality?.id ?? '');
  const [date, setDate] = useState(browserToday());
  const [time, setTime] = useState('10:00');
  const chosen = modalityId || active[0]?.id || '';
  const schedule = useQuery({
    queryKey: ['diagnostics', 'modality-schedule', chosen, date],
    queryFn: () =>
      api.get<{
        timeZone: string;
        data: { orderNumber: string; serviceName: string; patientName: string; start: string; end: string }[];
      }>(`/api/v1/modalities/${chosen}/schedule`, { date }),
    enabled: !!chosen && !!date,
  });
  const tz = schedule.data?.timeZone;
  const m = useMutation({
    mutationFn: () =>
      api.post(
        `/api/v1/radiology/orders/${order.id}/schedule`,
        { modalityId: chosen, start: zonedInstant(date, time, tz!).toISOString() },
        { version: order.version },
      ),
    onSuccess: onDone,
  });
  if (modalities.isError) return <Alert>{errorMessage(modalities.error)}</Alert>;
  if (!modalities.data) return <Loading />;
  if (!active.length)
    return (
      <Alert tone="info">No modality is set up for this branch. Add one under Investigations setup.</Alert>
    );
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Modality">
          {(f) => (
            <Select {...f} value={chosen} onChange={(e) => setModalityId(e.target.value)}>
              {active.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} ({x.modalityType}, {x.slotMinutes} min)
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Date">
          {(f) => <Input {...f} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}
        </Field>
        <Field label={`Start time${tz ? ` (${tz})` : ''}`}>
          {(f) => <Input {...f} type="time" value={time} onChange={(e) => setTime(e.target.value)} />}
        </Field>
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-slate-800">Booked on this day</h3>
        {!schedule.data ? (
          <Loading />
        ) : schedule.data.data.length === 0 ? (
          <p className="text-sm text-slate-500">No bookings.</p>
        ) : (
          <ul className="grid gap-1 text-sm">
            {schedule.data.data.map((b) => (
              <li key={b.orderNumber}>
                {timeIn(b.start, schedule.data.timeZone)}–{timeIn(b.end, schedule.data.timeZone)} ·{' '}
                {b.serviceName} · {b.patientName}
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="text-xs text-slate-500">
        The patient is emailed the booking and any preparation your organization recorded for the exam.
      </p>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!tz || !time} onClick={() => m.mutate()}>
          Book
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- result entry
type LabDraft = Record<string, { value: string; comment: string }>;

function labDraftOf(
  def: LabDefinition,
  r: InvestigationResult | undefined,
): { values: LabDraft; comment: string } {
  const values: LabDraft = {};
  for (const p of def.parameters) values[p.code] = { value: '', comment: '' };
  if (r?.content.kind === 'lab') {
    for (const v of r.content.values)
      values[v.code] = { value: v.value === null ? '' : String(v.value), comment: v.comment ?? '' };
    return { values, comment: r.content.comment ?? '' };
  }
  return { values, comment: '' };
}

function radDraftOf(def: RadiologyDefinition, r: InvestigationResult | undefined) {
  const sections: Record<string, string> = {};
  for (const s of def.sections) sections[s.key] = s.defaultText ?? '';
  if (r?.content.kind === 'radiology') {
    for (const s of r.content.sections) sections[s.key] = s.text;
    return { sections, impression: r.content.impression, imageLink: r.content.imageLink ?? '' };
  }
  return { sections, impression: '', imageLink: '' };
}

/** Entry, verification and correction of one order's result (lab or radiology). */
export function ResultEditor({ orderId, onChanged }: { orderId: string; onChanged: () => Promise<unknown> }) {
  const api = useApi();
  const qc = useQueryClient();
  const form = useQuery({
    queryKey: ['diagnostics', 'result-form', orderId],
    queryFn: () => api.get<ResultForm>(`/api/v1/orders/${orderId}/result-form`),
  });
  if (form.isError) return <Alert>{errorMessage(form.error)}</Alert>;
  if (!form.data) return <Loading />;
  const done = async () => {
    await qc.invalidateQueries({ queryKey: ['diagnostics', 'result-form', orderId] });
    await onChanged();
  };
  return <ResultEditorBody key={form.dataUpdatedAt} form={form.data} onChanged={done} />;
}

function ResultEditorBody({ form, onChanged }: { form: ResultForm; onChanged: () => Promise<unknown> }) {
  const api = useApi();
  const access = useAccess();
  const pdf = usePdf();
  const kind = form.definition.kind;
  const working = form.versions.find((v) => v.status === 'draft' || v.status === 'entered');
  const final = form.versions.find((v) => v.status === 'final');
  const [correcting, setCorrecting] = useState(false);
  const [reason, setReason] = useState('');
  const base = working ?? (correcting ? final : undefined);
  const [lab, setLab] = useState(() =>
    form.definition.kind === 'lab' ? labDraftOf(form.definition, base) : { values: {}, comment: '' },
  );
  const [rad, setRad] = useState(() =>
    form.definition.kind === 'radiology'
      ? radDraftOf(form.definition, base)
      : { sections: {}, impression: '', imageLink: '' },
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const writer = kind === 'lab' ? access.has('lab:process') : access.has('radiology_report:write');
  const canVerify = kind === 'lab' ? access.has('lab_result:verify') : writer;
  const editable =
    writer &&
    (working?.status === 'draft' || (!working && (!final || correcting)) || working?.status === 'entered');
  const blocked = ['ordered', 'scheduled', 'collected', 'rejected', 'cancelled'].includes(form.order.status);

  const content = () => {
    if (form.definition.kind === 'lab') {
      return {
        kind: 'lab' as const,
        values: form.definition.parameters.map((p) => {
          const raw = lab.values[p.code]?.value.trim() ?? '';
          const num = Number(raw);
          return {
            code: p.code,
            value: raw === '' ? null : p.type === 'numeric' && Number.isFinite(num) ? num : raw,
            ...(lab.values[p.code]?.comment.trim() ? { comment: lab.values[p.code]!.comment.trim() } : {}),
          };
        }),
        ...(lab.comment.trim() ? { comment: lab.comment.trim() } : {}),
      };
    }
    return {
      kind: 'radiology' as const,
      sections: form.definition.sections.map((s) => ({ key: s.key, text: rad.sections[s.key] ?? '' })),
      impression: rad.impression,
      ...(rad.imageLink.trim() ? { imageLink: rad.imageLink.trim() } : {}),
    };
  };

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setError('');
    setErrors({});
    try {
      await fn();
      await onChanged();
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setErrors(err.fieldErrors());
    } finally {
      setBusy('');
    }
  };
  const path = kind === 'lab' ? 'lab' : 'radiology';
  const resultPath = kind === 'lab' ? 'lab/results' : 'radiology/reports';
  /** Saves the editor and returns the version in work. */
  const save = async (): Promise<InvestigationResult> => {
    if (working)
      return api.patch<InvestigationResult>(
        `/api/v1/${resultPath}/${working.id}`,
        { content: content() },
        working.version,
      );
    return api.post<InvestigationResult>(
      `/api/v1/${path}/orders/${form.order.id}/${kind === 'lab' ? 'results' : 'reports'}`,
      {
        content: content(),
        ...(correcting ? { reason } : {}),
      },
    );
  };

  return (
    <div className="grid gap-4">
      <div className="text-sm text-slate-700">
        <span className="font-medium">{form.patient.name}</span> · {form.patient.uhid} · {form.patient.sex}{' '}
        {form.patient.ageText ?? ''}
        {form.order.clinicalNote && (
          <span className="block text-xs text-slate-600">Note: {form.order.clinicalNote}</span>
        )}
        {form.definitionNumber === null ? (
          <span className="block text-xs text-amber-800">
            No definition is published for this test: one free-text result is used.
          </span>
        ) : (
          <span className="block text-xs text-slate-500">Definition version {form.definitionNumber}</span>
        )}
      </div>
      {blocked && kind === 'lab' && (
        <Alert tone="info">Receive the sample in the lab before entering results.</Alert>
      )}
      {blocked && kind === 'radiology' && (
        <Alert tone="info">Start the exam before writing the report.</Alert>
      )}
      {final && !working && !correcting && (
        <>
          <ResultView result={final} />
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => void pdf.open(`/api/v1/results/${final.id}/pdf`)}>
              Print report
            </Button>
            {writer && (
              <Button variant="ghost" onClick={() => setCorrecting(true)}>
                Correct the released result
              </Button>
            )}
          </div>
          {pdf.error && <Alert>{pdf.error}</Alert>}
        </>
      )}
      {working?.status === 'entered' && (
        <Alert tone="warning">
          Entered by {working.enteredBy?.name ?? '—'} and awaiting verification. Saving a change returns it to
          draft.
        </Alert>
      )}
      {working && working.versionNumber > 1 && (
        <Alert tone="info">
          Correction (version {working.versionNumber}): {working.correctionReason}
        </Alert>
      )}
      {(working || !final || correcting) && !blocked && (
        <>
          {correcting && !working && (
            <Field label="Reason for the correction" error={errors.reason}>
              {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
            </Field>
          )}
          {form.definition.kind === 'lab' ? (
            <LabValuesEditor
              form={form}
              def={form.definition}
              draft={lab}
              onChange={setLab}
              readOnly={!editable}
              errors={errors}
            />
          ) : (
            <RadiologyEditorWithArchive
              orderId={form.order.id}
              def={form.definition}
              draft={rad}
              onChange={setRad}
              readOnly={!editable}
              errors={errors}
            />
          )}
          {error && <Alert>{error}</Alert>}
          <div className="flex flex-wrap gap-2">
            {editable && (
              <Button
                variant="secondary"
                busy={busy === 'save'}
                disabled={correcting && !working && reason.trim().length < 3}
                onClick={() => void run('save', save)}
              >
                Save draft
              </Button>
            )}
            {kind === 'lab' && editable && working?.status !== 'entered' && (
              <Button
                busy={busy === 'submit'}
                disabled={correcting && !working && reason.trim().length < 3}
                onClick={() =>
                  void run('submit', async () => {
                    const r = await save();
                    await api.post(`/api/v1/lab/results/${r.id}/submit`, undefined, { version: r.version });
                  })
                }
              >
                Submit for verification
              </Button>
            )}
            {kind === 'lab' && working?.status === 'entered' && canVerify && (
              <Button
                busy={busy === 'verify'}
                onClick={() =>
                  void run('verify', () =>
                    api.post(`/api/v1/lab/results/${working.id}/verify`, undefined, {
                      version: working.version,
                    }),
                  )
                }
              >
                Verify and release
              </Button>
            )}
            {kind === 'radiology' && writer && (
              <Button
                busy={busy === 'finalize'}
                disabled={correcting && !working && reason.trim().length < 3}
                onClick={() =>
                  void run('finalize', async () => {
                    const r = await save();
                    await api.post(`/api/v1/radiology/reports/${r.id}/finalize`, undefined, {
                      version: r.version,
                    });
                  })
                }
              >
                Finalize report
              </Button>
            )}
            {correcting && !working && (
              <Button variant="ghost" onClick={() => setCorrecting(false)}>
                Cancel correction
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function LabValuesEditor({
  form,
  def,
  draft,
  onChange,
  readOnly,
  errors,
}: {
  form: ResultForm;
  def: LabDefinition;
  draft: { values: LabDraft; comment: string };
  onChange: (d: { values: LabDraft; comment: string }) => void;
  readOnly: boolean;
  errors: Record<string, string>;
}) {
  const set = (code: string, patch: Partial<LabDraft[string]>) =>
    onChange({
      ...draft,
      values: { ...draft.values, [code]: { value: '', comment: '', ...draft.values[code], ...patch } },
    });
  return (
    <div className="grid gap-3">
      <p className="text-xs text-slate-500">
        Sample: {def.sampleType}
        {def.method ? ` · Method: ${def.method}` : ''}
      </p>
      <Grid
        columns={['Parameter', 'Value', 'Unit', 'Range', 'Flag', 'Comment']}
        rows={def.parameters.map((p, i) => {
          const raw = draft.values[p.code]?.value ?? '';
          const num = raw.trim() === '' ? null : Number(raw);
          const value =
            p.type === 'numeric' ? (num !== null && Number.isFinite(num) ? num : null) : raw.trim() || null;
          const range = pickRange(p.ranges, form.patient.sex, form.ageDays);
          const flag = labFlag(p, value, range);
          const delta = deltaCheck(p, value, form.previous[p.code]?.value ?? null);
          const err = errors[`content.values.${i}.value`] ?? errors[`values.${i}.value`];
          return [
            <span key="n">
              {p.name} <span className="text-xs text-slate-500">{p.code}</span>
            </span>,
            <span key="v" className="block w-36">
              {p.type === 'choice' ? (
                <Select
                  aria-label={p.name}
                  value={raw}
                  disabled={readOnly}
                  onChange={(e) => set(p.code, { value: e.target.value })}
                >
                  <option value="">—</option>
                  {p.choices!.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input
                  aria-label={p.name}
                  value={raw}
                  disabled={readOnly}
                  inputMode={p.type === 'numeric' ? 'decimal' : undefined}
                  onChange={(e) => set(p.code, { value: e.target.value })}
                />
              )}
              {p.type === 'numeric' && raw.trim() !== '' && value === null && (
                <span className="text-xs text-red-700">Enter a number.</span>
              )}
              {err && <span className="text-xs text-red-700">{err}</span>}
            </span>,
            p.unit ?? '',
            rangeText(range) ?? '—',
            <span key="f" className="flex flex-wrap gap-1">
              <FlagBadge flag={flag} />
              {delta !== null && (
                <Badge tone="info">
                  Δ {delta > 0 ? '+' : ''}
                  {delta}% since {when(form.previous[p.code]!.at)}
                </Badge>
              )}
            </span>,
            <span key="c" className="block w-40">
              <Input
                aria-label={`${p.name} comment`}
                value={draft.values[p.code]?.comment ?? ''}
                disabled={readOnly}
                onChange={(e) => set(p.code, { comment: e.target.value })}
              />
            </span>,
          ];
        })}
        empty="No parameters."
      />
      <Field label="Comment on the result">
        {(f) => (
          <textarea
            id={f.id}
            aria-describedby={f['aria-describedby']}
            className={textarea}
            rows={2}
            disabled={readOnly}
            value={draft.comment}
            onChange={(e) => onChange({ ...draft, comment: e.target.value })}
          />
        )}
      </Field>
      {def.parameters.some((p) =>
        isCriticalFlag(
          labFlag(
            p,
            numeric(draft.values[p.code]?.value),
            pickRange(p.ranges, form.patient.sex, form.ageDays),
          ),
        ),
      ) && (
        <Alert tone="warning">
          A value is at or beyond a critical limit. When released, the ordering doctor is emailed a notice to
          open the result.
        </Alert>
      )}
    </div>
  );
}
const numeric = (raw: string | undefined) => {
  if (!raw || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
};

function RadiologyEditorWithArchive(props: Parameters<typeof RadiologyEditor>[0] & { orderId: string }) {
  const { orderId, ...rest } = props;
  const study = useImagingStudy(orderId);
  return (
    <>
      <ImagingStudyPanel orderId={orderId} />
      <RadiologyEditor {...rest} hideImageLink={!!study.data?.archiveConnected} />
    </>
  );
}

function RadiologyEditor({
  def,
  draft,
  onChange,
  readOnly,
  errors,
  hideImageLink = false,
}: {
  def: RadiologyDefinition;
  draft: { sections: Record<string, string>; impression: string; imageLink: string };
  onChange: (d: { sections: Record<string, string>; impression: string; imageLink: string }) => void;
  readOnly: boolean;
  errors: Record<string, string>;
  /** R16-43: with an image archive connected, its viewer replaces the free image link. */
  hideImageLink?: boolean;
}) {
  return (
    <div className="grid gap-3">
      {def.preparation && <p className="text-xs text-slate-500">Preparation: {def.preparation}</p>}
      {def.sections.map((s) => (
        <Field key={s.key} label={s.label}>
          {(f) => (
            <textarea
              id={f.id}
              aria-describedby={f['aria-describedby']}
              className={textarea}
              rows={4}
              disabled={readOnly}
              value={draft.sections[s.key] ?? ''}
              onChange={(e) =>
                onChange({ ...draft, sections: { ...draft.sections, [s.key]: e.target.value } })
              }
            />
          )}
        </Field>
      ))}
      <Field label="Impression" error={errors['content.impression']}>
        {(f) => (
          <textarea
            id={f.id}
            aria-describedby={f['aria-describedby']}
            className={textarea}
            rows={2}
            disabled={readOnly}
            value={draft.impression}
            onChange={(e) => onChange({ ...draft, impression: e.target.value })}
          />
        )}
      </Field>
      {!hideImageLink && (
        <Field label="Image link (optional, https)" error={errors['content.imageLink']}>
          {(f) => (
            <Input
              {...f}
              value={draft.imageLink}
              disabled={readOnly}
              placeholder="https://"
              onChange={(e) => onChange({ ...draft, imageLink: e.target.value })}
            />
          )}
        </Field>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- viewing
export function ResultView({ result: r }: { result: InvestigationResult }) {
  const c = r.content;
  return (
    <div className="grid gap-2">
      {r.status === 'superseded' && <Alert tone="warning">Replaced by a corrected version.</Alert>}
      {r.correctionReason && (
        <Alert tone="info">
          Corrected (version {r.versionNumber}): {r.correctionReason}
        </Alert>
      )}
      {c.kind === 'lab' ? (
        <>
          <Grid
            columns={['Parameter', 'Result', 'Unit', 'Range', 'Flag']}
            rows={c.values.map((v) => [
              v.name,
              <span key="v" className={v.flag ? 'font-semibold' : ''}>
                {v.display || '—'}
                {v.comment && <span className="block text-xs font-normal text-slate-600">{v.comment}</span>}
              </span>,
              v.unit ?? '',
              v.range ?? '—',
              <span key="f" className="flex flex-wrap gap-1">
                <FlagBadge flag={v.flag} />
                {v.delta && (
                  <Badge tone="info">
                    Δ {v.delta.changePercent > 0 ? '+' : ''}
                    {v.delta.changePercent}%
                  </Badge>
                )}
              </span>,
            ])}
            empty="No values."
          />
          {c.comment && <p className="text-sm text-slate-700">Comment: {c.comment}</p>}
        </>
      ) : (
        <div className="grid gap-2 text-sm">
          {c.sections
            .filter((s) => s.text)
            .map((s) => (
              <div key={s.key}>
                <h4 className="font-semibold text-slate-800">{s.label}</h4>
                <p className="whitespace-pre-wrap text-slate-700">{s.text}</p>
              </div>
            ))}
          <div>
            <h4 className="font-semibold text-slate-800">Impression</h4>
            <p className="whitespace-pre-wrap font-medium text-slate-900">{c.impression}</p>
          </div>
          <ImagingStudyPanel orderId={r.orderId} compact />
          {c.imageLink && (
            <a
              href={c.imageLink}
              target="_blank"
              rel="noreferrer noopener"
              className="text-teal-800 underline"
            >
              Open images
            </a>
          )}
        </div>
      )}
      <p className="text-xs text-slate-500">
        {r.enteredBy && <>Entered by {r.enteredBy.name}. </>}
        {r.verifiedBy && r.verifiedAt && (
          <>
            {r.kind === 'lab' ? 'Verified' : 'Reported'} by {r.verifiedBy.name} on {when(r.verifiedAt)}.{' '}
          </>
        )}
        Version {r.versionNumber}
      </p>
    </div>
  );
}

function ResultActions({
  result: r,
  onChanged,
}: {
  result: InvestigationResult;
  onChanged: () => Promise<unknown>;
}) {
  const api = useApi();
  const access = useAccess();
  const pdf = usePdf();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    setError('');
    setMessage('');
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void pdf.open(`/api/v1/results/${r.id}/pdf`)}>
          Print
        </Button>
        {r.status === 'final' && !access.subscriptionReadOnly && (
          <Button
            variant="ghost"
            busy={busy === 'share'}
            onClick={() =>
              void act('share', async () => {
                await api.post(`/api/v1/results/${r.id}/share`, { channel: 'email' });
                setMessage('The report is queued to be emailed to the patient.');
              })
            }
          >
            Email to patient
          </Button>
        )}
        {r.hasCritical && !r.acknowledgement && r.status === 'final' && (
          <Button
            variant="danger"
            busy={busy === 'ack'}
            onClick={() =>
              void act('ack', async () => {
                await api.post(`/api/v1/results/${r.id}/acknowledge`, {});
                await onChanged();
              })
            }
          >
            Acknowledge critical result
          </Button>
        )}
      </div>
      {r.acknowledgement && (
        <p className="text-xs text-slate-600">
          Critical result acknowledged by {r.acknowledgement.by.name} on {when(r.acknowledgement.at)}.
        </p>
      )}
      {message && <Alert tone="success">{message}</Alert>}
      {(error || pdf.error) && <Alert>{error || pdf.error}</Alert>}
    </div>
  );
}

function ResultSummary({ result: r }: { result: InvestigationResult }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className="font-medium">{r.serviceName}</span>
      {r.hasCritical && <Badge tone="danger">Critical</Badge>}
      {!r.hasCritical && r.hasAbnormal && <Badge tone="warning">Abnormal</Badge>}
      {r.status === 'superseded' && <Badge tone="neutral">Replaced</Badge>}
      {r.correctionReason && <Badge tone="info">Corrected</Badge>}
    </span>
  );
}

function ResultList({
  results,
  onChanged,
  empty,
  extra,
}: {
  results: InvestigationResult[];
  onChanged: () => Promise<unknown>;
  empty: string;
  extra?: (r: InvestigationResult) => ReactNode;
}) {
  const [open, setOpen] = useState<string | null>(null);
  if (!results.length) return <p className="text-sm text-slate-500">{empty}</p>;
  return (
    <ul className="divide-y divide-slate-200">
      {results.map((r) => (
        <li key={r.id} className="py-3">
          <button
            type="button"
            className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
            aria-expanded={open === r.id}
            onClick={() => setOpen(open === r.id ? null : r.id)}
          >
            <ResultSummary result={r} />
            <span className="text-xs text-slate-500">
              {r.orderNumber} · {r.verifiedAt ? when(r.verifiedAt) : ''} {extra?.(r)}
            </span>
          </button>
          {open === r.id && (
            <div className="mt-3 grid gap-3">
              <ResultView result={r} />
              <ResultActions result={r} onChanged={onChanged} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Released results on the visit page. */
export function VisitResults({ visit: v }: { visit: Visit }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const pdf = usePdf();
  const results = useQuery({
    queryKey: ['visit', v.id, 'results'],
    queryFn: () => api.get<{ data: InvestigationResult[] }>(`/api/v1/visits/${v.id}/results`),
    enabled: access.has('result:view'),
  });
  if (!access.has('result:view')) return null;
  const list = results.data?.data ?? [];
  const current = list.filter((r) => r.status === 'final');
  const replaced = list.filter((r) => r.status === 'superseded');
  return (
    <Card
      title="Results"
      actions={
        current.some((r) => r.kind === 'lab') && (
          <Button variant="secondary" onClick={() => void pdf.open(`/api/v1/visits/${v.id}/lab-report`)}>
            Print lab report
          </Button>
        )
      }
    >
      {results.isError && <Alert>{errorMessage(results.error)}</Alert>}
      {pdf.error && <Alert>{pdf.error}</Alert>}
      {!results.data ? (
        <Loading />
      ) : (
        <>
          <ResultList
            results={current}
            empty="No released results yet."
            onChanged={() => qc.invalidateQueries({ queryKey: ['visit', v.id] })}
          />
          {replaced.length > 0 && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-slate-600">
                Replaced versions ({replaced.length})
              </summary>
              <ResultList results={replaced} empty="" onChanged={async () => undefined} />
            </details>
          )}
        </>
      )}
    </Card>
  );
}

/** Patient record: released results across visits. */
export function PatientResults({ patientId }: { patientId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const [kind, setKind] = useState('');
  const results = useQuery({
    queryKey: ['patient', patientId, 'results', kind],
    queryFn: () =>
      api.get<{ data: InvestigationResult[] }>(`/api/v1/patients/${patientId}/results`, {
        kind: kind || undefined,
      }),
  });
  return (
    <Card
      title="Results"
      actions={
        <Select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Lab and radiology</option>
          <option value="lab">Lab</option>
          <option value="radiology">Radiology</option>
        </Select>
      }
    >
      {results.isError && <Alert>{errorMessage(results.error)}</Alert>}
      {!results.data ? (
        <Loading />
      ) : (
        <ResultList
          results={results.data.data}
          empty="No released results."
          onChanged={() => qc.invalidateQueries({ queryKey: ['patient', patientId, 'results'] })}
        />
      )}
    </Card>
  );
}

/** Critical results of the doctor's own orders not yet acknowledged (R12-7). */
export function CriticalResults() {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const list = useQuery({
    queryKey: ['diagnostics', 'critical'],
    queryFn: () => api.get<{ data: InvestigationResult[] }>('/api/v1/results/critical'),
    enabled: access.has('result:view'),
    refetchInterval: 60_000,
  });
  if (!access.has('result:view') || !list.data?.data.length) return null;
  return (
    <div className="mb-4">
      <Card title={`Critical results to acknowledge (${list.data.data.length})`}>
        <ResultList
          results={list.data.data}
          empty=""
          onChanged={() => qc.invalidateQueries({ queryKey: ['diagnostics', 'critical'] })}
          extra={(r) => (
            <Link to="/visits/$id" params={{ id: r.encounterId }} className="ml-2 text-teal-800 underline">
              Open visit
            </Link>
          )}
        />
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- attachments
/** Files attached to an order (external reports, images); stored as patient documents (R12-10). */
export function OrderAttachments({ order }: { order: ServiceOrder }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useQuery({
    queryKey: ['visit', order.encounterId, 'attachments', order.id],
    queryFn: () => api.get<{ data: OrderAttachment[] }>(`/api/v1/orders/${order.id}/attachments`),
  });
  const open = async (a: OrderAttachment) => {
    setError('');
    try {
      const blob = await api.blob(`/api/v1/patients/${a.patientId}/documents/${a.documentId}/content`);
      const url = URL.createObjectURL(new Blob([blob], { type: a.contentType }));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <div className="grid gap-4">
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {!list.data ? (
        <Loading />
      ) : (
        <Grid
          columns={['Title', 'File', 'Added', '']}
          rows={list.data.data.map((a) => [
            a.title,
            <span key="f" className="text-xs">
              {a.fileName} · {Math.ceil(a.sizeBytes / 1024)} KB
            </span>,
            when(a.createdAt),
            a.status === 'active' ? (
              <Button key="o" variant="ghost" onClick={() => void open(a)}>
                Open
              </Button>
            ) : (
              <Badge key="o">Entered in error</Badge>
            ),
          ])}
          empty="No files attached."
        />
      )}
      {access.has('patient_document:create') && (
        <form
          className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!file) return;
            setBusy(true);
            setError('');
            try {
              const form = new FormData();
              form.set('title', title);
              form.set('file', file);
              await api.upload(`/api/v1/orders/${order.id}/attachments`, form);
              setTitle('');
              setFile(null);
              (e.target as HTMLFormElement).reset();
              await qc.invalidateQueries({ queryKey: ['visit', order.encounterId, 'attachments', order.id] });
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Title">
            {(f) => <Input {...f} value={title} onChange={(e) => setTitle(e.target.value)} />}
          </Field>
          <Field label="File (PDF or image, up to 10 MB)">
            {(f) => (
              <input
                id={f.id}
                aria-describedby={f['aria-describedby']}
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                className="block w-full text-sm"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            )}
          </Field>
          <Button type="submit" busy={busy} disabled={!file || !title.trim()}>
            Attach
          </Button>
        </form>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
