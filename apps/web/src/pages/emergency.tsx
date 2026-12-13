import type {
  Department,
  Disposition,
  EmergencyBoard,
  EmergencyCase,
  EmergencyDetail,
  EmergencyStatus,
  PatientSummary,
  TriageCategory,
} from '@hms/contracts';
import { ARRIVAL_MODES, DISPOSITIONS } from '@hms/contracts';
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
import { Link, useNavigate } from '@tanstack/react-router';
import { ReactNode, useState } from 'react';
import { useDepartments } from '../lib/data';
import { dateTimeIn } from '../lib/time';
import { BranchPicker, useBranchChoice } from './appointments';
import { ReasonDialog } from './common';
import { DialogForm, useBoard, useDoctors } from './ipd';
import { PatientPicker } from './patient-picker';

/**
 * Phase 14C (docs/phases/PHASE_14_IPD_NURSING.md §11–§13): emergency board, the emergency case and the triage
 * scale. Notes, orders and results are written on the emergency visit page, which the case links to.
 */

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const at = (iso: string | null) => (iso ? dateTimeIn(iso, LOCAL_TZ) : '—');
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : undefined);

export const ARRIVAL_LABEL: Record<(typeof ARRIVAL_MODES)[number], string> = {
  walk_in: 'Walk-in',
  ambulance: 'Ambulance',
  police: 'Brought by police',
  referred: 'Referred',
  other: 'Other',
};
export const EMERGENCY_STATUS: Record<EmergencyStatus, [string, Tone]> = {
  waiting: ['Waiting for triage', 'warning'],
  triaged: ['Triaged', 'info'],
  under_treatment: ['Under treatment', 'info'],
  awaiting_disposition: ['Awaiting disposition', 'warning'],
  disposed: ['Disposed', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};
export const DISPOSITION_LABEL: Record<Disposition, string> = {
  admitted: 'Admitted',
  referred: 'Referred out',
  discharged: 'Discharged home',
  death: 'Death',
  lama: 'Left against medical advice',
};
const duration = (minutes: number) =>
  minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;

function useInvalidateEmergency() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [
        'emergency-board',
        'emergency-cases',
        'emergency-case',
        'bed-board',
        'beds',
        'admissions',
        'visit',
      ].map((k) => qc.invalidateQueries({ queryKey: [k] })),
    );
}

function useCategories() {
  const api = useApi();
  return useQuery({
    queryKey: ['triage-categories'],
    queryFn: () => api.get<{ data: TriageCategory[] }>('/api/v1/triage-categories'),
    staleTime: 60_000,
  });
}

export function TriageChip({ triage }: { triage: EmergencyCase['triage'] }) {
  if (!triage) return <Badge tone="warning">Not triaged</Badge>;
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium">
      <span
        className="inline-block h-3 w-3 rounded-full ring-1 ring-slate-300"
        style={{ backgroundColor: triage.category.colour }}
        aria-hidden
      />
      {triage.category.name}
    </span>
  );
}

// ------------------------------------------------------------------------------------------------ board
export function EmergencyBoardPage() {
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const api = useApi();
  const access = useAccess();
  const [registering, setRegistering] = useState(false);
  const board = useQuery({
    queryKey: ['emergency-board', branchId],
    queryFn: () => api.get<EmergencyBoard>('/api/v1/emergency/board', { branchId }),
    enabled: !!branchId,
    refetchInterval: 60_000,
  });
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  const b = board.data;
  return (
    <>
      <PageHeader
        title="Emergency"
        description="Open emergency cases by triage and time of arrival, and the emergency bays."
        actions={
          access.has('emergency:register') && (
            <Button onClick={() => setRegistering(true)}>Register emergency patient</Button>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <div className="w-64">
          <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
        </div>
        {b && (
          <div className="flex flex-wrap gap-2" aria-label="Case counts">
            {(['waiting', 'triaged', 'under_treatment', 'awaiting_disposition'] as const).map((s) => (
              <Badge key={s} tone={EMERGENCY_STATUS[s][1]}>
                {EMERGENCY_STATUS[s][0]}: {b.counts[s] ?? 0}
              </Badge>
            ))}
          </div>
        )}
      </div>
      {board.isError && <Alert>{errorMessage(board.error)}</Alert>}
      {board.isLoading && <Loading />}
      {b && (
        <div className="grid gap-4">
          <Card title="Patients in the emergency department">
            <Table
              rows={b.cases}
              rowKey={(c) => c.id}
              empty="No patients in the emergency department."
              columns={[
                { header: 'Triage', cell: (c) => <TriageChip triage={c.triage} /> },
                {
                  header: 'Patient',
                  cell: (c) => (
                    <Link
                      to="/emergency/$id"
                      params={{ id: c.id }}
                      className="font-medium text-teal-800 hover:underline"
                    >
                      {c.patient.name}
                    </Link>
                  ),
                },
                { header: 'Complaint', cell: (c) => c.complaint },
                {
                  header: 'Waiting',
                  cell: (c) => (
                    <span className="flex flex-wrap items-center gap-1">
                      {duration(c.minutesSinceArrival)}
                      {c.overTarget && <Badge tone="danger">Over target</Badge>}
                    </span>
                  ),
                },
                {
                  header: 'Status',
                  cell: (c) => (
                    <span className="flex flex-wrap gap-1">
                      <Badge tone={EMERGENCY_STATUS[c.status][1]}>{EMERGENCY_STATUS[c.status][0]}</Badge>
                      {c.isMlc && <Badge tone="danger">MLC</Badge>}
                    </span>
                  ),
                },
                { header: 'Bay', cell: (c) => c.bay?.code ?? '—' },
                { header: 'Doctor', cell: (c) => c.doctor?.name ?? '—' },
              ]}
            />
          </Card>
          <Card title="Bays">
            {b.bays.length === 0 ? (
              <p className="text-sm text-slate-600">
                No emergency bays. Add a ward of kind “Emergency bays” under Ward set-up.
              </p>
            ) : (
              <ul className="flex flex-wrap gap-2" aria-label="Bays">
                {b.bays.map((bay) => {
                  const c = b.cases.find((x) => x.id === bay.caseId);
                  return (
                    <li
                      key={bay.id}
                      className="min-w-28 rounded-md bg-slate-50 p-2 text-sm ring-1 ring-slate-200"
                      aria-label={`Bay ${bay.code}`}
                    >
                      <div className="font-semibold">{bay.code}</div>
                      <div className="text-xs text-slate-600">{c ? c.patient.name : bay.status}</div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      )}
      {registering && <RegisterDialog branchId={branchId} onClose={() => setRegistering(false)} />}
    </>
  );
}

function RegisterDialog({ branchId, onClose }: { branchId: string; onClose: () => void }) {
  const api = useApi();
  const navigate = useNavigate();
  const refresh = useInvalidateEmergency();
  const categories = useCategories();
  const [known, setKnown] = useState(true);
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [sex, setSex] = useState('unknown');
  const [age, setAge] = useState('');
  const [description, setDescription] = useState('');
  const [arrivalMode, setArrivalMode] = useState<string>('walk_in');
  const [broughtBy, setBroughtBy] = useState('');
  const [complaint, setComplaint] = useState('');
  const [categoryId, setCategoryId] = useState('');
  return (
    <DialogForm
      title="Register emergency patient"
      action="Register"
      onClose={onClose}
      disabled={known && !patient}
      onSubmit={async () => {
        const c = await api.post<EmergencyCase>('/api/v1/emergency/cases', {
          branchId,
          ...(known
            ? { patientId: patient?.id }
            : {
                unknown: {
                  sex,
                  approximateAge: age ? Number(age) : undefined,
                  description: description.trim() || undefined,
                },
              }),
          arrivalMode,
          broughtBy: broughtBy.trim() || undefined,
          complaint,
          triageCategoryId: categoryId || undefined,
        });
        await refresh();
        onClose();
        void navigate({ to: '/emergency/$id', params: { id: c.id } });
      }}
    >
      {(errors) => (
        <>
          <fieldset className="flex gap-4 text-sm">
            <legend className="sr-only">Patient</legend>
            <label className="flex items-center gap-2">
              <input type="radio" checked={known} onChange={() => setKnown(true)} /> Known patient
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={!known} onChange={() => setKnown(false)} /> Unknown patient
            </label>
          </fieldset>
          {known ? (
            <PatientPicker selected={patient} onSelect={setPatient} />
          ) : (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Sex" error={errors['unknown.sex']}>
                {(p) => (
                  <Select {...p} value={sex} onChange={(e) => setSex(e.target.value)}>
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="other">Other</option>
                    <option value="unknown">Not known</option>
                  </Select>
                )}
              </Field>
              <Field label="Apparent age (years)" error={errors['unknown.approximateAge']}>
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    min={0}
                    max={120}
                    value={age}
                    onChange={(e) => setAge(e.target.value)}
                  />
                )}
              </Field>
              <Field
                label="Distinguishing note"
                error={errors['unknown.description']}
                hint="Added to the temporary name, e.g. “red shirt”."
              >
                {(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} />}
              </Field>
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Arrival" error={errors.arrivalMode}>
              {(p) => (
                <Select {...p} value={arrivalMode} onChange={(e) => setArrivalMode(e.target.value)}>
                  {ARRIVAL_MODES.map((m) => (
                    <option key={m} value={m}>
                      {ARRIVAL_LABEL[m]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Brought by (optional)" error={errors.broughtBy}>
              {(p) => <Input {...p} value={broughtBy} onChange={(e) => setBroughtBy(e.target.value)} />}
            </Field>
            <Field label="Presenting complaint" error={errors.complaint}>
              {(p) => <Input {...p} value={complaint} onChange={(e) => setComplaint(e.target.value)} />}
            </Field>
            <Field label="Triage (optional)" error={errors.triageCategoryId}>
              {(p) => (
                <Select {...p} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">Later</option>
                  {(categories.data?.data ?? [])
                    .filter((c) => c.isActive)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
          </div>
        </>
      )}
    </DialogForm>
  );
}

// ------------------------------------------------------------------------------------------------ case
type CaseDialog = 'triage' | 'bay' | 'doctor' | 'mlc' | 'amend-mlc' | 'dispose' | 'cancel' | null;

export function EmergencyCasePage({ id }: { id: string }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useInvalidateEmergency();
  const [dialog, setDialog] = useState<CaseDialog>(null);
  const [actionError, setActionError] = useState('');
  const detail = useQuery({
    queryKey: ['emergency-case', id],
    queryFn: () => api.get<EmergencyDetail>(`/api/v1/emergency/cases/${id}`),
    refetchOnWindowFocus: false,
  });
  if (detail.isError) return <Alert>{errorMessage(detail.error)}</Alert>;
  if (!detail.data) return <Loading />;
  const c = detail.data.case;
  const open = !['disposed', 'cancelled'].includes(c.status);
  const done = async () => {
    setDialog(null);
    await refresh();
  };
  const moveTo = async (status: 'under_treatment' | 'awaiting_disposition') => {
    setActionError('');
    try {
      await api.post(`/api/v1/emergency/cases/${c.id}/status`, { status }, { version: c.version });
      await refresh();
    } catch (e) {
      setActionError(errorMessage(e));
    }
  };
  return (
    <>
      <PageHeader
        title={`${c.patient.name} · Emergency ${c.number}`}
        description={`${c.patient.uhid} · arrived ${at(c.arrivedAt)} (${ARRIVAL_LABEL[c.arrivalMode]})`}
        actions={
          <span className="flex flex-wrap gap-2">
            <Link
              to="/visits/$id"
              params={{ id: c.encounterId }}
              className="rounded-md bg-teal-700 px-3 py-2 text-sm font-medium text-white hover:bg-teal-800"
            >
              Notes and orders
            </Link>
            {open && access.has('triage:record') && (
              <Button variant="secondary" onClick={() => setDialog('triage')}>
                {c.triage ? 'Re-triage' : 'Triage'}
              </Button>
            )}
            {open && access.has('emergency:register') && (
              <>
                <Button variant="secondary" onClick={() => setDialog('bay')}>
                  {c.bay ? 'Change bay' : 'Assign bay'}
                </Button>
                <Button variant="secondary" onClick={() => setDialog('doctor')}>
                  {c.doctor ? 'Change doctor' : 'Assign doctor'}
                </Button>
              </>
            )}
            {open && access.has('triage:record') && c.status === 'under_treatment' && (
              <Button variant="secondary" onClick={() => void moveTo('awaiting_disposition')}>
                Ready for disposition
              </Button>
            )}
            {c.status !== 'cancelled' && access.has('mlc:record') && (
              <Button variant="secondary" onClick={() => setDialog(c.isMlc ? 'amend-mlc' : 'mlc')}>
                {c.isMlc ? 'Amend MLC details' : 'Mark medico-legal'}
              </Button>
            )}
            {open && access.has('emergency:dispose') && (
              <>
                <Button onClick={() => setDialog('dispose')}>Disposition</Button>
                <Button variant="secondary" onClick={() => setDialog('cancel')}>
                  Registered in error
                </Button>
              </>
            )}
          </span>
        }
      />
      {actionError && (
        <div className="mb-4">
          <Alert>{actionError}</Alert>
        </div>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        <Badge tone={EMERGENCY_STATUS[c.status][1]}>{EMERGENCY_STATUS[c.status][0]}</Badge>
        {c.patient.isUnknown && (
          <Badge tone="warning">Unidentified — merge with the real record when known</Badge>
        )}
        {c.isMlc && <Badge tone="danger">Medico-legal case</Badge>}
        {c.overTarget && <Badge tone="danger">Over the triage target</Badge>}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Case">
          <DescriptionList
            items={[
              ['Triage', <TriageChip key="t" triage={c.triage} />],
              ['Complaint', c.complaint],
              ['Brought by', c.broughtBy ?? '—'],
              ['Time in department', duration(c.minutesSinceArrival)],
              ['Bay', c.bay ? `${c.bay.ward} / ${c.bay.code}` : '—'],
              ['Doctor', c.doctor?.name ?? '—'],
              [
                'Patient record',
                <Link
                  key="p"
                  to="/patients/$id"
                  params={{ id: c.patient.id }}
                  className="text-teal-800 underline"
                >
                  {c.patient.uhid}
                </Link>,
              ],
            ]}
          />
        </Card>
        {c.disposition && (
          <Card title="Disposition">
            <DescriptionList
              items={[
                ['Outcome', DISPOSITION_LABEL[c.disposition.kind]],
                ['When', at(c.disposition.at)],
                ['By', c.disposition.by?.name ?? '—'],
                ...(c.disposition.referredTo
                  ? [['Referred to', c.disposition.referredTo] as [string, string]]
                  : []),
                ...(c.disposition.deathAt
                  ? [['Time of death', at(c.disposition.deathAt)] as [string, string]]
                  : []),
                ...(c.disposition.admission
                  ? [
                      [
                        'Admission',
                        <Link
                          key="a"
                          to="/admissions/$id"
                          params={{ id: c.disposition.admission.id }}
                          className="text-teal-800 underline"
                        >
                          {c.disposition.admission.number}
                        </Link>,
                      ] as [string, ReactNode],
                    ]
                  : []),
                ['Note', c.disposition.note ?? '—'],
              ]}
            />
          </Card>
        )}
        {c.cancelReason && (
          <Card title="Cancelled">
            <p className="text-sm">{c.cancelReason}</p>
          </Card>
        )}
        {c.isMlc && (
          <Card title="Medico-legal details">
            {c.mlc ? (
              <DescriptionList
                items={[
                  ['MLC number', c.mlc.mlcNumber ?? '—'],
                  ['Police station', c.mlc.policeStation ?? '—'],
                  ['Police informed', at(c.mlc.policeIntimatedAt)],
                  ['Officer', c.mlc.policeOfficer ?? '—'],
                  ['Note', c.mlc.note ?? '—'],
                  ['Marked', `${at(c.mlc.markedAt)} by ${c.mlc.markedBy?.name ?? '—'}`],
                ]}
              />
            ) : (
              <p className="text-sm text-slate-600">
                The details of a medico-legal case are shown only to staff with medico-legal access.
              </p>
            )}
          </Card>
        )}
        <Card title="History" className="lg:col-span-2">
          <Table
            rows={detail.data.events}
            rowKey={(e) => e.id}
            columns={[
              { header: 'When', cell: (e) => at(e.at) },
              { header: 'What', cell: (e) => e.summary },
              { header: 'Reason', cell: (e) => e.reason ?? '' },
              { header: 'By', cell: (e) => e.by?.name ?? 'System' },
            ]}
          />
        </Card>
      </div>
      {dialog === 'triage' && <TriageDialog c={c} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'bay' && <BayDialog c={c} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'doctor' && <DoctorDialog c={c} onClose={() => setDialog(null)} onDone={done} />}
      {(dialog === 'mlc' || dialog === 'amend-mlc') && (
        <MlcDialog c={c} amend={dialog === 'amend-mlc'} onClose={() => setDialog(null)} onDone={done} />
      )}
      {dialog === 'dispose' && <DisposeDialog c={c} onClose={() => setDialog(null)} onDone={done} />}
      <ReasonDialog
        title={dialog === 'cancel' ? 'Cancel a case registered in error' : null}
        action="Cancel case"
        danger
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/emergency/cases/${c.id}/cancel`, { reason }, { version: c.version });
          await refresh();
        }}
      />
    </>
  );
}

interface CaseDialogProps {
  c: EmergencyCase;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}

function TriageDialog({ c, onClose, onDone }: CaseDialogProps) {
  const api = useApi();
  const categories = useCategories();
  const [categoryId, setCategoryId] = useState(c.triage?.category.id ?? '');
  const [note, setNote] = useState('');
  return (
    <DialogForm
      title={c.triage ? 'Re-triage' : 'Triage'}
      action="Save triage"
      onClose={onClose}
      onSubmit={async () => {
        await api.post(
          `/api/v1/emergency/cases/${c.id}/triage`,
          { categoryId, note: note.trim() || undefined },
          { version: c.version },
        );
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <Field label="Triage category" error={errors.categoryId}>
            {(p) => (
              <Select {...p} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">Choose…</option>
                {(categories.data?.data ?? [])
                  .filter((x) => x.isActive)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name} (seen within {x.targetMinutes} min)
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label="Note (optional)" error={errors.note}>
            {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

function BayDialog({ c, onClose, onDone }: CaseDialogProps) {
  const api = useApi();
  const board = useQuery({
    queryKey: ['emergency-board', c.branchId],
    queryFn: () => api.get<EmergencyBoard>('/api/v1/emergency/board', { branchId: c.branchId }),
  });
  const [bayId, setBayId] = useState('');
  const free = (board.data?.bays ?? []).filter((b) => b.status === 'available');
  return (
    <DialogForm
      title={c.bay ? `Move from bay ${c.bay.code}` : 'Assign a bay'}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        await api.post(
          `/api/v1/emergency/cases/${c.id}/bay`,
          { bayId: bayId || null },
          { version: c.version },
        );
        await onDone();
      }}
    >
      {(errors) => (
        <Field label="Bay" error={errors.bayId} hint="The bay left goes to cleaning.">
          {(p) => (
            <Select {...p} value={bayId} onChange={(e) => setBayId(e.target.value)}>
              <option value="">{c.bay ? 'Leave the bay' : 'Choose…'}</option>
              {free.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.ward} / {b.code}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </DialogForm>
  );
}

function DoctorDialog({ c, onClose, onDone }: CaseDialogProps) {
  const api = useApi();
  const doctors = useDoctors();
  const [doctorId, setDoctorId] = useState(c.doctor?.id ?? '');
  return (
    <DialogForm
      title="Doctor taking the case"
      action="Assign"
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/emergency/cases/${c.id}/doctor`, { doctorId }, { version: c.version });
        await onDone();
      }}
    >
      {(errors) => (
        <Field label="Doctor" error={errors.doctorId}>
          {(p) => (
            <Select {...p} value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
              <option value="">Choose…</option>
              {(doctors.data?.data ?? [])
                .filter((d) => d.status === 'active')
                .map((d) => (
                  <option key={d.membershipId} value={d.membershipId}>
                    {d.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
      )}
    </DialogForm>
  );
}

const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

function MlcDialog({ c, amend, onClose, onDone }: CaseDialogProps & { amend: boolean }) {
  const api = useApi();
  const m = c.mlc;
  const [mlcNumber, setMlcNumber] = useState(m?.mlcNumber ?? '');
  const [policeStation, setPoliceStation] = useState(m?.policeStation ?? '');
  const [intimated, setIntimated] = useState(toLocalInput(m?.policeIntimatedAt));
  const [officer, setOfficer] = useState(m?.policeOfficer ?? '');
  const [note, setNote] = useState(m?.note ?? '');
  const [reason, setReason] = useState('');
  return (
    <DialogForm
      title={amend ? 'Amend medico-legal details' : 'Mark as medico-legal case'}
      action={amend ? 'Save amendment' : 'Mark MLC'}
      onClose={onClose}
      onSubmit={async () => {
        if (amend) {
          const body: Record<string, string | null> = { reason };
          const put = (k: string, now: string, was: string | null | undefined) => {
            if (now.trim() !== (was ?? '')) body[k] = now.trim() || null;
          };
          put('mlcNumber', mlcNumber, m?.mlcNumber);
          put('policeStation', policeStation, m?.policeStation);
          put('policeOfficer', officer, m?.policeOfficer);
          put('note', note, m?.note);
          if (intimated !== toLocalInput(m?.policeIntimatedAt))
            body.policeIntimatedAt = fromLocal(intimated) ?? null;
          await api.patch(`/api/v1/emergency/cases/${c.id}/mlc`, body, c.version);
        } else
          await api.post(
            `/api/v1/emergency/cases/${c.id}/mlc`,
            {
              mlcNumber: mlcNumber.trim() || undefined,
              policeStation: policeStation.trim() || undefined,
              policeIntimatedAt: fromLocal(intimated),
              policeOfficer: officer.trim() || undefined,
              note: note.trim() || undefined,
            },
            { version: c.version },
          );
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <p className="text-sm text-slate-600">
            Record the details as required by the hospital&apos;s own medico-legal procedure. The statutory
            forms are not generated here.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="MLC number" error={errors.mlcNumber}>
              {(p) => <Input {...p} value={mlcNumber} onChange={(e) => setMlcNumber(e.target.value)} />}
            </Field>
            <Field label="Police station" error={errors.policeStation}>
              {(p) => (
                <Input {...p} value={policeStation} onChange={(e) => setPoliceStation(e.target.value)} />
              )}
            </Field>
            <Field label="Police informed at" error={errors.policeIntimatedAt}>
              {(p) => (
                <Input
                  {...p}
                  type="datetime-local"
                  value={intimated}
                  onChange={(e) => setIntimated(e.target.value)}
                />
              )}
            </Field>
            <Field label="Officer" error={errors.policeOfficer}>
              {(p) => <Input {...p} value={officer} onChange={(e) => setOfficer(e.target.value)} />}
            </Field>
          </div>
          <Field label="Note" error={errors.note}>
            {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          {amend && (
            <Field label="Reason for the amendment" error={errors.reason}>
              {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
            </Field>
          )}
        </>
      )}
    </DialogForm>
  );
}

function DisposeDialog({ c, onClose, onDone }: CaseDialogProps) {
  const api = useApi();
  const navigate = useNavigate();
  const doctors = useDoctors();
  const departments = useDepartments(c.branchId);
  const board = useBoard(c.branchId);
  const [kind, setKind] = useState<Disposition>('discharged');
  const [doctorId, setDoctorId] = useState(c.doctor?.id ?? '');
  const [departmentId, setDepartmentId] = useState('');
  const [bedId, setBedId] = useState('');
  const [consent, setConsent] = useState(false);
  const [referredTo, setReferredTo] = useState('');
  const [deathAt, setDeathAt] = useState('');
  const [lama, setLama] = useState(false);
  const [note, setNote] = useState('');
  const free = (board.data?.wards ?? []).flatMap((w) =>
    w.beds.filter((b) => b.status === 'available' && b.isActive).map((b) => ({ ...b, wardName: w.name })),
  );
  return (
    <DialogForm
      title={`Disposition of ${c.patient.name}`}
      action="Record disposition"
      onClose={onClose}
      onSubmit={async () => {
        const base = { disposition: kind, note: note.trim() || undefined };
        const body =
          kind === 'admitted'
            ? { ...base, doctorId, departmentId, bedId: bedId || undefined, consentObtained: consent }
            : kind === 'referred'
              ? { ...base, referredTo }
              : kind === 'death'
                ? { ...base, deathAt: fromLocal(deathAt) }
                : kind === 'lama'
                  ? { ...base, lamaAcknowledged: lama || undefined }
                  : base;
        const after = await api.post<EmergencyCase>(`/api/v1/emergency/cases/${c.id}/dispose`, body, {
          version: c.version,
        });
        await onDone();
        if (after.disposition?.admission)
          void navigate({ to: '/admissions/$id', params: { id: after.disposition.admission.id } });
      }}
    >
      {(errors) => (
        <>
          <Field label="Outcome" error={errors.disposition}>
            {(p) => (
              <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as Disposition)}>
                {DISPOSITIONS.map((d) => (
                  <option key={d} value={d}>
                    {DISPOSITION_LABEL[d]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {kind === 'admitted' && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Treating doctor" error={errors.doctorId}>
                {(p) => (
                  <Select {...p} value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
                    <option value="">Choose…</option>
                    {(doctors.data?.data ?? [])
                      .filter((d) => d.status === 'active')
                      .map((d) => (
                        <option key={d.membershipId} value={d.membershipId}>
                          {d.name}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <Field label="Department" error={errors.departmentId}>
                {(p) => (
                  <Select {...p} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                    <option value="">Choose…</option>
                    {(departments.data?.data ?? [])
                      .filter((d: Department) => d.isActive)
                      .map((d: Department) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <Field label="Bed" error={errors.bedId}>
                {(p) => (
                  <Select {...p} value={bedId} onChange={(e) => setBedId(e.target.value)}>
                    <option value="">Assign later</option>
                    {free.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.wardName} / {b.code} — {b.category.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <label className="flex items-center gap-2 self-end text-sm">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                The hospital&apos;s admission consent form was signed
              </label>
            </div>
          )}
          {kind === 'referred' && (
            <Field label="Referred to" error={errors.referredTo}>
              {(p) => <Input {...p} value={referredTo} onChange={(e) => setReferredTo(e.target.value)} />}
            </Field>
          )}
          {kind === 'death' && (
            <Field label="Time of death" error={errors.deathAt}>
              {(p) => (
                <Input
                  {...p}
                  type="datetime-local"
                  value={deathAt}
                  onChange={(e) => setDeathAt(e.target.value)}
                />
              )}
            </Field>
          )}
          {kind === 'lama' && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={lama} onChange={(e) => setLama(e.target.checked)} />
              The patient or attendant signed the hospital&apos;s own LAMA form
            </label>
          )}
          <Field label="Note (optional)" error={errors.note}>
            {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ------------------------------------------------------------------------------------------------ triage set-up
export function TriageSetupPage() {
  const access = useAccess();
  const categories = useCategories();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<TriageCategory | 'new' | null>(null);
  const canEdit = access.organizationWide('triage:configure');
  if (categories.isError) return <Alert>{errorMessage(categories.error)}</Alert>;
  if (!categories.data) return <Loading />;
  return (
    <>
      <PageHeader
        title="Triage scale"
        description="The hospital’s own triage categories: board order and the minutes within which a patient should be seen. No scale is supplied."
        actions={canEdit && <Button onClick={() => setEditing('new')}>Add category</Button>}
      />
      <Card>
        <Table
          rows={categories.data.data}
          rowKey={(c) => c.id}
          empty="No triage categories yet."
          columns={[
            {
              header: 'Category',
              cell: (c) => <TriageChip triage={{ category: c, at: '' }} />,
            },
            { header: 'Code', cell: (c) => <span className="font-mono">{c.code}</span> },
            { header: 'Order', cell: (c) => c.sortOrder },
            { header: 'Seen within', cell: (c) => `${c.targetMinutes} min` },
            { header: 'Status', cell: (c) => (c.isActive ? 'Active' : 'Inactive') },
            {
              header: '',
              cell: (c) =>
                canEdit && (
                  <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setEditing(c)}>
                    Edit
                  </Button>
                ),
            },
          ]}
        />
      </Card>
      {editing && (
        <CategoryDialog
          row={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onDone={async () => {
            setEditing(null);
            await qc.invalidateQueries({ queryKey: ['triage-categories'] });
          }}
        />
      )}
    </>
  );
}

function CategoryDialog({
  row,
  onClose,
  onDone,
}: {
  row?: TriageCategory;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [code, setCode] = useState(row?.code ?? '');
  const [name, setName] = useState(row?.name ?? '');
  const [colour, setColour] = useState(row?.colour ?? '#D32F2F');
  const [sortOrder, setSortOrder] = useState(String(row?.sortOrder ?? 0));
  const [target, setTarget] = useState(String(row?.targetMinutes ?? 0));
  const [active, setActive] = useState(row?.isActive ?? true);
  return (
    <DialogForm
      title={row ? `Edit ${row.name}` : 'Add triage category'}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        const body = {
          name,
          colour,
          sortOrder: Number(sortOrder),
          targetMinutes: Number(target),
        };
        if (row)
          await api.patch(`/api/v1/triage-categories/${row.id}`, { ...body, isActive: active }, row.version);
        else await api.post('/api/v1/triage-categories', { ...body, code });
        await onDone();
      }}
    >
      {(errors) => (
        <div className="grid gap-4 sm:grid-cols-2">
          {!row && (
            <Field label="Code" error={errors.code}>
              {(p) => <Input {...p} value={code} onChange={(e) => setCode(e.target.value)} />}
            </Field>
          )}
          <Field label="Name" error={errors.name}>
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label="Colour" error={errors.colour}>
            {(p) => <Input {...p} type="color" value={colour} onChange={(e) => setColour(e.target.value)} />}
          </Field>
          <Field label="Board order (0 first)" error={errors.sortOrder}>
            {(p) => (
              <Input
                {...p}
                type="number"
                min={0}
                max={99}
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
              />
            )}
          </Field>
          <Field label="To be seen within (minutes)" error={errors.targetMinutes}>
            {(p) => (
              <Input
                {...p}
                type="number"
                min={0}
                max={1440}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              />
            )}
          </Field>
          {row && (
            <label className="flex items-center gap-2 self-end text-sm">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active
            </label>
          )}
        </div>
      )}
    </DialogForm>
  );
}
