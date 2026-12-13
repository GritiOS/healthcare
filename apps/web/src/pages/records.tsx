import type { ChecklistItem, Deficiency, PatientSummary, RecordFile, RecordRequest } from '@hms/contracts';
import { REQUESTER_KINDS } from '@hms/contracts';
import {
  Alert,
  Badge,
  Button,
  Card,
  DescriptionList,
  errorMessage,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  useAccess,
  useApi,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { dateTimeIn } from '../lib/time';
import { BranchPicker, useBranchChoice } from './appointments';
import { ReasonDialog } from './common';
import { DialogForm, useDoctors } from './ipd';
import { PatientPicker } from './patient-picker';

/**
 * Phase 14C (docs/phases/PHASE_14_IPD_NURSING.md §14): medical records — discharged-file review against the
 * branch checklist, deficiencies raised against doctors, the record request and release log, and the doctor's
 * own deficiencies.
 */

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const at = (iso: string | null) => (iso ? dateTimeIn(iso, LOCAL_TZ) : '—');
const FILE_STATUS: Record<RecordFile['status'], [string, Tone]> = {
  pending: ['Not reviewed', 'warning'],
  incomplete: ['Incomplete', 'warning'],
  complete: ['Complete', 'success'],
};
const REQUESTER: Record<(typeof REQUESTER_KINDS)[number], string> = {
  patient: 'Patient',
  relative: 'Relative',
  insurer: 'Insurer / TPA',
  court: 'Court',
  police: 'Police',
  hospital: 'Another hospital',
  other: 'Other',
};

function useInvalidateRecords() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      ['record-files', 'record-file', 'deficiencies', 'record-requests', 'record-checklist'].map((k) =>
        qc.invalidateQueries({ queryKey: [k] }),
      ),
    );
}

type Tab = 'files' | 'deficiencies' | 'requests' | 'checklist';
const TABS: [Tab, string][] = [
  ['files', 'Discharged files'],
  ['deficiencies', 'Deficiencies'],
  ['requests', 'Requests and releases'],
  ['checklist', 'Checklist'],
];

export function MedicalRecordsPage() {
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [tab, setTab] = useState<Tab>('files');
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Medical records"
        description="Review of discharged files, deficiencies, and the log of record requests and releases."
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
          {tab === 'files' && <FilesTab branchId={branchId} />}
          {tab === 'deficiencies' && <DeficienciesTab branchId={branchId} />}
          {tab === 'requests' && <RequestsTab branchId={branchId} />}
          {tab === 'checklist' && <ChecklistTab branchId={branchId} />}
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ files
function FilesTab({ branchId }: { branchId: string }) {
  const api = useApi();
  const [status, setStatus] = useState('all');
  const files = useQuery({
    queryKey: ['record-files', branchId, status],
    queryFn: () =>
      api.get<{ data: Omit<RecordFile, 'items' | 'deficiencies'>[] }>('/api/v1/medical-records/files', {
        branchId,
        status,
      }),
  });
  return (
    <Card
      title="Discharged files"
      actions={
        <Select aria-label="File status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All</option>
          <option value="pending">Not reviewed</option>
          <option value="incomplete">Incomplete</option>
          <option value="complete">Complete</option>
        </Select>
      }
    >
      {files.isError && <Alert>{errorMessage(files.error)}</Alert>}
      {files.isLoading ? (
        <Loading />
      ) : (
        <Table
          rows={files.data?.data ?? []}
          rowKey={(f) => f.admission.id}
          empty="No discharges in the period."
          columns={[
            {
              header: 'Admission',
              cell: (f) => (
                <Link
                  to="/medical-records/$admissionId"
                  params={{ admissionId: f.admission.id }}
                  className="font-mono text-teal-800 hover:underline"
                >
                  {f.admission.number}
                </Link>
              ),
            },
            { header: 'Patient', cell: (f) => `${f.patient.name} (${f.patient.uhid})` },
            { header: 'Discharged', cell: (f) => at(f.admission.dischargedAt) },
            { header: 'Doctor', cell: (f) => f.admission.doctor.name },
            {
              header: 'Summary',
              cell: (f) =>
                f.facts.dischargeSummarySigned ? (
                  <Badge tone="success">Signed</Badge>
                ) : (
                  <Badge tone="danger">Not signed</Badge>
                ),
            },
            { header: 'Open deficiencies', cell: (f) => f.openDeficiencies },
            {
              header: 'Status',
              cell: (f) => <Badge tone={FILE_STATUS[f.status][1]}>{FILE_STATUS[f.status][0]}</Badge>,
            },
          ]}
        />
      )}
    </Card>
  );
}

export function RecordFilePage({ admissionId }: { admissionId: string }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useInvalidateRecords();
  const [dialog, setDialog] = useState<'deficiency' | 'reopen' | null>(null);
  const [actionError, setActionError] = useState('');
  const file = useQuery({
    queryKey: ['record-file', admissionId],
    queryFn: () => api.get<RecordFile>(`/api/v1/medical-records/files/${admissionId}`),
  });
  if (file.isError) return <Alert>{errorMessage(file.error)}</Alert>;
  if (!file.data) return <Loading />;
  const f = file.data;
  const manage = access.has('mrd:manage');
  const opts = f.version === null ? {} : { version: f.version };
  const run = async (fn: () => Promise<unknown>) => {
    setActionError('');
    try {
      await fn();
      await refresh();
    } catch (e) {
      setActionError(errorMessage(e));
    }
  };
  return (
    <>
      <PageHeader
        title={`File ${f.admission.number}`}
        description={`${f.patient.name} (${f.patient.uhid}) · discharged ${at(f.admission.dischargedAt)}`}
        actions={
          manage && (
            <span className="flex flex-wrap gap-2">
              <Link
                to="/admissions/$id"
                params={{ id: f.admission.id }}
                className="rounded-md px-3 py-2 text-sm font-medium text-teal-800 ring-1 ring-slate-300 hover:bg-slate-50"
              >
                Inpatient chart
              </Link>
              {f.status !== 'complete' ? (
                <>
                  <Button variant="secondary" onClick={() => setDialog('deficiency')}>
                    Raise deficiency
                  </Button>
                  <Button
                    onClick={() =>
                      void run(() =>
                        api.post(`/api/v1/medical-records/files/${f.admission.id}/complete`, {}, opts),
                      )
                    }
                  >
                    Mark complete
                  </Button>
                </>
              ) : (
                <Button variant="secondary" onClick={() => setDialog('reopen')}>
                  Reopen
                </Button>
              )}
            </span>
          )
        }
      />
      {actionError && (
        <div className="mb-4">
          <Alert>{actionError}</Alert>
        </div>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        <Badge tone={FILE_STATUS[f.status][1]}>{FILE_STATUS[f.status][0]}</Badge>
        {f.facts.dischargeSummarySigned ? (
          <Badge tone="success">Discharge summary signed</Badge>
        ) : (
          <Badge tone="danger">Discharge summary not signed</Badge>
        )}
        {f.facts.draftDocuments > 0 && <Badge tone="warning">{f.facts.draftDocuments} draft documents</Badge>}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Checklist">
          {f.items.length === 0 ? (
            <p className="text-sm text-slate-600">No checklist items for this branch.</p>
          ) : (
            <ul className="grid gap-2">
              {f.items.map((i) => (
                <li key={i.id} className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    id={`item-${i.id}`}
                    checked={i.checked}
                    disabled={!manage || f.status === 'complete'}
                    onChange={(e) =>
                      void run(() =>
                        api.post(
                          `/api/v1/medical-records/files/${f.admission.id}/check`,
                          { itemId: i.id, checked: e.target.checked },
                          opts,
                        ),
                      )
                    }
                  />
                  <label htmlFor={`item-${i.id}`}>
                    {i.label}
                    {i.checkedAt && (
                      <span className="block text-xs text-slate-500">
                        {at(i.checkedAt)} · {i.checkedBy?.name}
                      </span>
                    )}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="File">
          <DescriptionList
            items={[
              ['Treating doctor', f.admission.doctor.name],
              ['Discharge type', f.admission.dischargeType ?? '—'],
              ['Completed', f.completedAt ? `${at(f.completedAt)} · ${f.completedBy?.name ?? ''}` : '—'],
            ]}
          />
        </Card>
        <Card title="Deficiencies" className="lg:col-span-2">
          <DeficiencyTable rows={f.deficiencies} />
        </Card>
      </div>
      {dialog === 'deficiency' && (
        <RaiseDialog
          admissionId={f.admission.id}
          doctorId={f.admission.doctor.id}
          onClose={() => setDialog(null)}
          onDone={async () => {
            setDialog(null);
            await refresh();
          }}
        />
      )}
      <ReasonDialog
        title={dialog === 'reopen' ? 'Reopen the file' : null}
        action="Reopen"
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/medical-records/files/${f.admission.id}/reopen`, { reason }, opts);
          await refresh();
        }}
      />
    </>
  );
}

function RaiseDialog({
  admissionId,
  doctorId: initial,
  onClose,
  onDone,
}: {
  admissionId: string;
  doctorId: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const doctors = useDoctors();
  const [doctorId, setDoctorId] = useState(initial);
  const [description, setDescription] = useState('');
  return (
    <DialogForm
      title="Raise a deficiency"
      action="Raise"
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/medical-records/files/${admissionId}/deficiencies`, {
          doctorId,
          description,
        });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <Field label="Doctor responsible" error={errors.doctorId}>
            {(p) => (
              <Select {...p} value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
                {(doctors.data?.data ?? []).map((d) => (
                  <option key={d.membershipId} value={d.membershipId}>
                    {d.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="What is missing" error={errors.description}>
            {(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

function DeficiencyTable({ rows, onResolve }: { rows: Deficiency[]; onResolve?: (d: Deficiency) => void }) {
  return (
    <Table
      rows={rows}
      rowKey={(d) => d.id}
      empty="No deficiencies."
      columns={[
        { header: 'Admission', cell: (d) => <span className="font-mono">{d.admission.number}</span> },
        { header: 'Patient', cell: (d) => d.patient.name },
        { header: 'Doctor', cell: (d) => d.doctor.name },
        { header: 'Deficiency', cell: (d) => d.description },
        { header: 'Raised', cell: (d) => at(d.raisedAt) },
        {
          header: 'Age',
          cell: (d) => (
            <Badge tone={d.resolvedAt ? 'neutral' : d.ageDays > 7 ? 'danger' : 'warning'}>
              {d.ageDays} d
            </Badge>
          ),
        },
        {
          header: 'Resolved',
          cell: (d) =>
            d.resolvedAt ? (
              `${at(d.resolvedAt)} · ${d.resolutionNote ?? ''}`
            ) : onResolve ? (
              <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => onResolve(d)}>
                Resolve
              </Button>
            ) : (
              'Open'
            ),
        },
      ]}
    />
  );
}

function DeficienciesTab({ branchId }: { branchId: string }) {
  const api = useApi();
  const [state, setState] = useState('open');
  const rows = useQuery({
    queryKey: ['deficiencies', branchId, state],
    queryFn: () =>
      api.get<{ data: Deficiency[] }>('/api/v1/medical-records/deficiencies', { branchId, state }),
  });
  return (
    <Card
      title="Deficiencies"
      actions={
        <Select aria-label="Deficiency state" value={state} onChange={(e) => setState(e.target.value)}>
          <option value="open">Open</option>
          <option value="resolved">Resolved</option>
          <option value="all">All</option>
        </Select>
      }
    >
      {rows.isError && <Alert>{errorMessage(rows.error)}</Alert>}
      {rows.isLoading ? <Loading /> : <DeficiencyTable rows={rows.data?.data ?? []} />}
    </Card>
  );
}

/** The signed-in doctor's own deficiencies, resolved by the doctor. */
export function MyDeficienciesPage() {
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const api = useApi();
  const refresh = useInvalidateRecords();
  const [resolving, setResolving] = useState<Deficiency | null>(null);
  const rows = useQuery({
    queryKey: ['deficiencies', 'mine', branchId],
    queryFn: () =>
      api.get<{ data: Deficiency[] }>('/api/v1/medical-records/my-deficiencies', { branchId, state: 'all' }),
    enabled: !!branchId,
  });
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="My record deficiencies"
        description="Gaps that medical records found in the files of your discharged patients."
      />
      <div className="mb-4 w-64">
        <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
      </div>
      <Card>
        {rows.isError && <Alert>{errorMessage(rows.error)}</Alert>}
        {rows.isLoading ? (
          <Loading />
        ) : (
          <DeficiencyTable rows={rows.data?.data ?? []} onResolve={setResolving} />
        )}
      </Card>
      <ReasonDialog
        title={resolving ? `Resolve: ${resolving.description}` : null}
        label="What was done"
        action="Resolve"
        onClose={() => setResolving(null)}
        onSubmit={async (note) => {
          await api.post(`/api/v1/medical-records/deficiencies/${resolving!.id}/resolve`, { note });
          await refresh();
        }}
      />
    </>
  );
}

// ------------------------------------------------------------------------------------------------ requests
function RequestsTab({ branchId }: { branchId: string }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useInvalidateRecords();
  const [state, setState] = useState('all');
  const [adding, setAdding] = useState(false);
  const [deciding, setDeciding] = useState<RecordRequest | null>(null);
  const rows = useQuery({
    queryKey: ['record-requests', branchId, state],
    queryFn: () =>
      api.get<{ data: RecordRequest[] }>('/api/v1/medical-records/requests', { branchId, state }),
  });
  const release = access.has('record:release');
  return (
    <Card
      title="Requests and releases"
      actions={
        <>
          <Select aria-label="Request state" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="all">All</option>
            <option value="open">Open</option>
            <option value="released">Released</option>
            <option value="refused">Refused</option>
          </Select>
          {release && (
            <Button variant="secondary" onClick={() => setAdding(true)}>
              Log request
            </Button>
          )}
        </>
      }
    >
      {rows.isError && <Alert>{errorMessage(rows.error)}</Alert>}
      {rows.isLoading ? (
        <Loading />
      ) : (
        <Table
          rows={rows.data?.data ?? []}
          rowKey={(r) => r.id}
          empty="No requests."
          columns={[
            { header: 'Requested', cell: (r) => at(r.requestedAt) },
            { header: 'Patient', cell: (r) => `${r.patient.name} (${r.patient.uhid})` },
            { header: 'Requester', cell: (r) => `${r.requesterName} · ${REQUESTER[r.requesterKind]}` },
            { header: 'Purpose', cell: (r) => r.purpose },
            { header: 'Asked for', cell: (r) => r.itemsRequested },
            {
              header: 'Decision',
              cell: (r) =>
                r.decision ? (
                  <span>
                    <Badge tone={r.decision === 'released' ? 'success' : 'neutral'}>
                      {r.decision === 'released' ? 'Released' : 'Refused'}
                    </Badge>{' '}
                    {r.itemsReleased ?? r.decisionNote ?? ''}
                    <span className="block text-xs text-slate-500">
                      {at(r.decidedAt)} · {r.decidedBy?.name}
                    </span>
                  </span>
                ) : release ? (
                  <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setDeciding(r)}>
                    Decide
                  </Button>
                ) : (
                  'Open'
                ),
            },
          ]}
        />
      )}
      {adding && (
        <RequestDialog
          branchId={branchId}
          onClose={() => setAdding(false)}
          onDone={async () => {
            setAdding(false);
            await refresh();
          }}
        />
      )}
      {deciding && (
        <DecideDialog
          request={deciding}
          onClose={() => setDeciding(null)}
          onDone={async () => {
            setDeciding(null);
            await refresh();
          }}
        />
      )}
    </Card>
  );
}

function RequestDialog({
  branchId,
  onClose,
  onDone,
}: {
  branchId: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [requesterName, setRequesterName] = useState('');
  const [requesterKind, setRequesterKind] = useState<string>('patient');
  const [purpose, setPurpose] = useState('');
  const [items, setItems] = useState('');
  return (
    <DialogForm
      title="Log a record request"
      action="Log request"
      onClose={onClose}
      disabled={!patient}
      onSubmit={async () => {
        await api.post('/api/v1/medical-records/requests', {
          branchId,
          patientId: patient?.id,
          requesterName,
          requesterKind,
          purpose,
          itemsRequested: items,
        });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <PatientPicker selected={patient} onSelect={setPatient} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Requester" error={errors.requesterName}>
              {(p) => (
                <Input {...p} value={requesterName} onChange={(e) => setRequesterName(e.target.value)} />
              )}
            </Field>
            <Field label="Requester is" error={errors.requesterKind}>
              {(p) => (
                <Select {...p} value={requesterKind} onChange={(e) => setRequesterKind(e.target.value)}>
                  {REQUESTER_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {REQUESTER[k]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Purpose" error={errors.purpose}>
              {(p) => <Input {...p} value={purpose} onChange={(e) => setPurpose(e.target.value)} />}
            </Field>
            <Field label="Records asked for" error={errors.itemsRequested}>
              {(p) => <Input {...p} value={items} onChange={(e) => setItems(e.target.value)} />}
            </Field>
          </div>
        </>
      )}
    </DialogForm>
  );
}

function DecideDialog({
  request,
  onClose,
  onDone,
}: {
  request: RecordRequest;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [decision, setDecision] = useState<'released' | 'refused'>('released');
  const [items, setItems] = useState(request.itemsRequested);
  const [note, setNote] = useState('');
  return (
    <DialogForm
      title={`Decide the request from ${request.requesterName}`}
      action="Record decision"
      onClose={onClose}
      onSubmit={async () => {
        await api.post(
          `/api/v1/medical-records/requests/${request.id}/decide`,
          decision === 'released'
            ? { decision, itemsReleased: items, note: note.trim() || undefined }
            : { decision, note },
        );
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <p className="text-sm text-slate-600">The decision is recorded once and cannot be changed.</p>
          <Field label="Decision" error={errors.decision}>
            {(p) => (
              <Select
                {...p}
                value={decision}
                onChange={(e) => setDecision(e.target.value as 'released' | 'refused')}
              >
                <option value="released">Release</option>
                <option value="refused">Refuse</option>
              </Select>
            )}
          </Field>
          {decision === 'released' && (
            <Field label="Records released" error={errors.itemsReleased}>
              {(p) => <Input {...p} value={items} onChange={(e) => setItems(e.target.value)} />}
            </Field>
          )}
          <Field label={decision === 'refused' ? 'Reason' : 'Note (optional)'} error={errors.note}>
            {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ------------------------------------------------------------------------------------------------ checklist
function ChecklistTab({ branchId }: { branchId: string }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useInvalidateRecords();
  const [editing, setEditing] = useState<ChecklistItem | 'new' | null>(null);
  const items = useQuery({
    queryKey: ['record-checklist', branchId],
    queryFn: () => api.get<{ data: ChecklistItem[] }>('/api/v1/medical-records/checklist', { branchId }),
  });
  const manage = access.has('mrd:manage');
  return (
    <Card
      title="Discharged-file checklist"
      actions={
        manage && (
          <Button variant="secondary" onClick={() => setEditing('new')}>
            Add item
          </Button>
        )
      }
    >
      <p className="mb-3 text-sm text-slate-600">
        The hospital&apos;s own list of what a complete file holds. A file is complete when every active item
        is checked, no deficiency is open and the discharge summary is signed.
      </p>
      {items.isError && <Alert>{errorMessage(items.error)}</Alert>}
      {items.isLoading ? (
        <Loading />
      ) : (
        <Table
          rows={items.data?.data ?? []}
          rowKey={(i) => i.id}
          empty="No checklist items."
          columns={[
            { header: 'Order', cell: (i) => i.sortOrder },
            { header: 'Item', cell: (i) => i.label },
            { header: 'Status', cell: (i) => (i.isActive ? 'Active' : 'Inactive') },
            {
              header: '',
              cell: (i) =>
                manage && (
                  <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setEditing(i)}>
                    Edit
                  </Button>
                ),
            },
          ]}
        />
      )}
      {editing && (
        <ItemDialog
          branchId={branchId}
          row={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onDone={async () => {
            setEditing(null);
            await refresh();
          }}
        />
      )}
    </Card>
  );
}

function ItemDialog({
  branchId,
  row,
  onClose,
  onDone,
}: {
  branchId: string;
  row?: ChecklistItem;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [label, setLabel] = useState(row?.label ?? '');
  const [sortOrder, setSortOrder] = useState(String(row?.sortOrder ?? 0));
  const [active, setActive] = useState(row?.isActive ?? true);
  return (
    <DialogForm
      title={row ? 'Edit checklist item' : 'Add checklist item'}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        if (row)
          await api.patch(
            `/api/v1/medical-records/checklist/${row.id}`,
            { label, sortOrder: Number(sortOrder), isActive: active },
            row.version,
          );
        else
          await api.post('/api/v1/medical-records/checklist', {
            branchId,
            label,
            sortOrder: Number(sortOrder),
          });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <Field label="Item" error={errors.label}>
            {(p) => <Input {...p} value={label} onChange={(e) => setLabel(e.target.value)} />}
          </Field>
          <Field label="Order" error={errors.sortOrder}>
            {(p) => (
              <Input
                {...p}
                type="number"
                min={0}
                max={999}
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
              />
            )}
          </Field>
          {row && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active
            </label>
          )}
        </>
      )}
    </DialogForm>
  );
}
