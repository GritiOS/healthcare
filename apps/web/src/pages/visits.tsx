import type { BillingStatus, ClinicalSummary, PatientSummary, Visit, VisitType } from '@hms/contracts';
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
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  useAccess,
  useApi,
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import type { Page } from '../lib/data';
import { addDays, browserToday, longDate, timeIn } from '../lib/time';
import { BranchPicker, useBranchChoice, useScheduleDay } from './appointments';
import { VisitBillingCard } from './billing';
import { VisitInsuranceCard } from './insurance';
import { VisitSurgeriesCard } from './ot';
import { PatientPicker } from './patient-picker';
import { VisitClinical } from './clinical';
import { CriticalResults } from './diagnostics';
import { AdviseAdmissionDialog } from './ipd';

interface VisitList {
  date: string | null;
  data: Visit[];
}

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

export const VISIT_STATUS: Record<Visit['status'], [string, Tone]> = {
  arrived: ['Waiting for doctor', 'info'],
  in_progress: ['In consultation', 'warning'],
  on_hold: ['On hold', 'warning'],
  finished: ['Finished', 'success'],
  cancelled: ['Cancelled', 'neutral'],
  entered_in_error: ['Entered in error', 'danger'],
};

export const BILLING_STATUS: Record<BillingStatus, [string, Tone]> = {
  none: ['No charges', 'neutral'],
  unbilled: ['Not billed', 'warning'],
  billed: ['Billed, unpaid', 'warning'],
  partially_paid: ['Part paid', 'info'],
  paid: ['Paid', 'success'],
};

/** The visit doctor's name, or the referring doctor for a direct (tests-only) visit. */
export const doctorName = (v: { doctor: { name: string } | null; referringDoctor?: string | null }) =>
  v.doctor?.name ?? (v.referringDoctor ? `Referred by ${v.referringDoctor}` : 'Direct visit');

const SOURCE: Record<Visit['source'], string> = {
  appointment: 'Appointment',
  walk_in: 'Walk-in',
  referral: 'Referral',
  direct: 'Direct (tests)',
  admission: 'Admission',
  emergency: 'Emergency',
};

export function VisitStatus({ status, direct }: { status: Visit['status']; direct?: boolean }) {
  // A direct visit has no doctor to wait for (R13-8).
  const label = direct && status === 'arrived' ? 'Open' : VISIT_STATUS[status][0];
  return <Badge tone={VISIT_STATUS[status][1]}>{label}</Badge>;
}

export function BillingBadge({ status }: { status: BillingStatus }) {
  return <Badge tone={BILLING_STATUS[status][1]}>{BILLING_STATUS[status][0]}</Badge>;
}

/** Active visit types (they decide the consultation fee through their service, R9-3). */
export function useVisitTypes() {
  const api = useApi();
  return useQuery({
    queryKey: ['masters', 'visit-types', 'active'],
    queryFn: async () =>
      (await api.get<Page<VisitType>>('/api/v1/masters/visit-types', { isActive: 'true', limit: 500 })).data,
    staleTime: 60_000,
  });
}

function ageText(birthDate: string | null, estimated: boolean) {
  if (!birthDate) return null;
  const b = new Date(`${birthDate}T00:00:00Z`);
  const now = new Date();
  let years = now.getUTCFullYear() - b.getUTCFullYear();
  if (
    now.getUTCMonth() < b.getUTCMonth() ||
    (now.getUTCMonth() === b.getUTCMonth() && now.getUTCDate() < b.getUTCDate())
  )
    years -= 1;
  return `${estimated ? '~' : ''}${years} y`;
}

const SEX: Record<string, string> = { male: 'Male', female: 'Female', other: 'Other', unknown: 'Unknown' };

function VisitLink({ v, label }: { v: { id: string; number: string }; label?: string }) {
  return (
    <Link to="/visits/$id" params={{ id: v.id }} className="text-teal-700 hover:underline">
      {label ?? v.number}
    </Link>
  );
}

// ------------------------------------------------------------------------------------------------ desk list
/** Front-desk list of a branch's visits for a day, with billing status (R9-1). */
/** Opens a direct visit: tests or procedures without a staff doctor or token (R13-8). */
function DirectVisitForm({ branchId, onClose }: { branchId: string; onClose: () => void }) {
  const api = useApi();
  const navigate = useNavigate();
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [referringDoctor, setReferringDoctor] = useState('');
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () =>
      api.post<Visit>('/api/v1/visits/direct', {
        branchId,
        patientId: patient!.id,
        referringDoctor: referringDoctor.trim() || undefined,
        reason: reason.trim() || undefined,
      }),
    onSuccess: (v) => {
      onClose();
      void navigate({ to: '/visits/$id', params: { id: v.id } });
    },
  });
  return (
    <div className="grid gap-4">
      <Alert tone="info">
        For a patient who comes only for tests or a procedure. No doctor or token is assigned; orders are
        placed by you and the referring doctor is printed on reports.
      </Alert>
      <PatientPicker selected={patient} onSelect={setPatient} />
      <Field label="Referring doctor (optional)">
        {(f) => <Input {...f} value={referringDoctor} onChange={(e) => setReferringDoctor(e.target.value)} />}
      </Field>
      <Field label="Reason (optional)">
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!patient} onClick={() => m.mutate()}>
          Open visit
        </Button>
      </div>
    </div>
  );
}

export function VisitsPage() {
  const api = useApi();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [date, setDate] = useState('');
  const [status, setStatus] = useState('');
  const [earlier, setEarlier] = useState(false);
  const [direct, setDirect] = useState(false);
  const access = useAccess();
  const visits = useQuery({
    queryKey: ['visits', branchId, date, status],
    queryFn: () =>
      api.get<VisitList>('/api/v1/visits', {
        branchId,
        date: date || undefined,
        status: status || undefined,
      }),
    enabled: !!branchId && !earlier,
    refetchInterval: 20_000,
  });
  const open = useQuery({
    queryKey: ['visits', 'open', branchId],
    queryFn: () => api.get<VisitList>('/api/v1/visits/open', { branchId }),
    enabled: !!branchId,
  });
  const schedule = useScheduleDay(branchId, visits.data?.date ?? browserToday());
  const tz = schedule.data?.timeZone;
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  const list = earlier ? open : visits;
  const openCount = open.data?.data.length ?? 0;
  return (
    <>
      <PageHeader
        title="Visits"
        description="Out-patient visits. A visit opens when a patient checks in or joins the queue as a walk-in."
        actions={
          access.has('encounter:manage') &&
          branchId && <Button onClick={() => setDirect(true)}>Direct visit (tests)</Button>
        }
      />
      <Dialog open={direct} title="Direct visit for tests or procedures" onClose={() => setDirect(false)}>
        {direct && <DirectVisitForm branchId={branchId} onClose={() => setDirect(false)} />}
      </Dialog>
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          {!earlier && (
            <>
              <div className="w-44">
                <Field label="Date">
                  {(f) => (
                    <Input
                      {...f}
                      type="date"
                      value={date || visits.data?.date || ''}
                      onChange={(e) => setDate(e.target.value)}
                    />
                  )}
                </Field>
              </div>
              <div className="w-48">
                <Field label="Status">
                  {(f) => (
                    <Select {...f} value={status} onChange={(e) => setStatus(e.target.value)}>
                      <option value="">All</option>
                      {Object.entries(VISIT_STATUS).map(([k, [label]]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
            </>
          )}
          <Button variant="secondary" onClick={() => setEarlier(!earlier)}>
            {earlier ? 'Back to the day list' : `Open from earlier days (${openCount})`}
          </Button>
        </div>
      </Card>
      <div className="mt-4">
        {earlier && (
          <div className="mb-3">
            <Alert tone="info">
              Visits not finished on their day. Unseen visits close automatically at the end of the day when
              the branch setting is on; visits that were started stay open until the doctor completes them.
            </Alert>
          </div>
        )}
        {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
        {!list.data ? (
          <Loading />
        ) : (
          <Card>
            <Table
              rows={list.data.data}
              rowKey={(v) => v.id}
              empty="No visits."
              columns={[
                { header: 'Visit', cell: (v) => <VisitLink v={v} /> },
                {
                  header: earlier ? 'Date' : 'Arrived',
                  cell: (v) => (earlier ? v.serviceDate : tz ? timeIn(v.arrivedAt, tz) : '—'),
                },
                { header: 'Token', cell: (v) => v.token ?? '—' },
                {
                  header: 'Patient',
                  cell: (v) => (
                    <Link
                      to="/patients/$id"
                      params={{ id: v.patient.id }}
                      className="text-teal-700 hover:underline"
                    >
                      {v.patient.name}
                    </Link>
                  ),
                },
                { header: 'Doctor', cell: (v) => doctorName(v) },
                {
                  header: 'Type',
                  cell: (v) => (
                    <span className="flex flex-wrap gap-1">
                      {SOURCE[v.source]}
                      {v.category === 'follow_up' && <Badge tone="info">Free follow-up</Badge>}
                    </span>
                  ),
                },
                {
                  header: 'Status',
                  cell: (v) => <VisitStatus status={v.status} direct={v.type === 'direct'} />,
                },
                { header: 'Billing', cell: (v) => <BillingBadge status={v.billingStatus} /> },
              ]}
            />
          </Card>
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ worklist
/** The signed-in doctor's patients for the day (OP-02). */
export function WorklistPage() {
  const api = useApi();
  const qc = useQueryClient();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const list = useQuery({
    queryKey: ['visits', 'worklist', branchId],
    queryFn: () => api.get<VisitList>('/api/v1/visits/worklist', { branchId }),
    enabled: !!branchId,
    refetchInterval: 15_000,
  });
  const [actionError, setActionError] = useState('');
  const act = useMutation({
    mutationFn: (v: Visit) =>
      api.post<Visit>(`/api/v1/visits/${v.id}/${v.status === 'on_hold' ? 'resume' : 'start'}`, undefined, {
        version: v.version,
      }),
    onSuccess: async () => {
      setActionError('');
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['visits'] }),
        qc.invalidateQueries({ queryKey: ['visit'] }),
        qc.invalidateQueries({ queryKey: ['queue'] }),
      ]);
    },
    onError: (err) => setActionError(errorMessage(err)),
  });
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  const rows = list.data?.data ?? [];
  const waiting = rows.filter((v) => v.status === 'arrived').length;
  return (
    <>
      <PageHeader
        title="My patients"
        description={
          list.data?.date
            ? `${longDate(list.data.date)} · ${waiting} waiting`
            : 'Your visits for today, in order of arrival.'
        }
      />
      <CriticalResults />
      <Card>
        <div className="w-56">
          <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
        </div>
      </Card>
      <div className="mt-4">
        {actionError && <Alert>{actionError}</Alert>}
        {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
        {!list.data ? (
          <Loading />
        ) : (
          <Card>
            <Table
              rows={rows}
              rowKey={(v) => v.id}
              empty="No patients for you today at this branch."
              columns={[
                {
                  header: 'Token',
                  cell: (v) => <span className="font-mono text-lg font-semibold">{v.token ?? '—'}</span>,
                },
                {
                  header: 'Patient',
                  cell: (v) => (
                    <span>
                      {v.patient.name}{' '}
                      <span className="text-xs text-slate-500">
                        {[
                          SEX[v.patient.sex] ?? v.patient.sex,
                          ageText(v.patient.birthDate, v.patient.birthDateEstimated),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                  ),
                },
                {
                  header: 'Visit',
                  cell: (v) => (
                    <span className="flex flex-wrap gap-1">
                      {v.visitType?.name ?? SOURCE[v.source]}
                      {v.category === 'follow_up' && <Badge tone="info">Follow-up</Badge>}
                      {v.referredFrom && <Badge>Referred by {v.referredFrom.doctor.name}</Badge>}
                    </span>
                  ),
                },
                { header: 'Reason', cell: (v) => v.reason ?? '—' },
                {
                  header: 'Status',
                  cell: (v) => <VisitStatus status={v.status} direct={v.type === 'direct'} />,
                },
                {
                  header: 'Actions',
                  cell: (v) => (
                    <span className="flex gap-1">
                      {(v.status === 'arrived' || v.status === 'on_hold') && (
                        <Button
                          className="px-2 py-1 text-xs"
                          busy={act.isPending && act.variables?.id === v.id}
                          onClick={() => act.mutate(v)}
                        >
                          {v.status === 'arrived' ? 'Start' : 'Resume'}
                        </Button>
                      )}
                      <Link
                        to="/visits/$id"
                        params={{ id: v.id }}
                        className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
                      >
                        Open
                      </Link>
                    </span>
                  ),
                },
              ]}
            />
          </Card>
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ workspace
type DialogKind =
  'hold' | 'complete' | 'refer' | 'cancel' | 'entered-in-error' | 'reassign' | 'reason' | 'admission' | null;

/** One visit: patient banner, consultation actions for its doctor, desk actions and billing. */
export function VisitPage({ id }: { id: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [actionError, setActionError] = useState('');
  const visit = useQuery({
    queryKey: ['visit', id],
    queryFn: () => api.get<Visit>(`/api/v1/visits/${id}`),
  });
  const v = visit.data;
  const summary = useQuery({
    queryKey: ['patient', v?.patient.id, 'summary', false],
    queryFn: () => api.get<ClinicalSummary>(`/api/v1/patients/${v!.patient.id}/summary`),
    enabled: !!v && access.has('patient:view'),
  });
  const history = useQuery({
    queryKey: ['visits', 'patient', v?.patient.id],
    queryFn: () => api.get<VisitList>('/api/v1/visits', { patientId: v!.patient.id, limit: 20 }),
    enabled: !!v,
  });
  const schedule = useScheduleDay(v?.branchId ?? '', v?.serviceDate ?? '');
  const tz = schedule.data?.timeZone;
  const refresh = async () => {
    setActionError('');
    setDialog(null);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['visit'] }),
      qc.invalidateQueries({ queryKey: ['visits'] }),
      qc.invalidateQueries({ queryKey: ['queue'] }),
      qc.invalidateQueries({ queryKey: ['billing'] }),
    ]);
  };
  const simple = useMutation({
    mutationFn: (action: 'start' | 'resume' | 'close-direct') =>
      api.post<Visit>(`/api/v1/visits/${id}/${action}`, undefined, { version: v!.version }),
    onSuccess: refresh,
    onError: (err) => setActionError(errorMessage(err)),
  });
  const inpatient = v?.type === 'ipd';
  // An emergency visit is run from its emergency case (Phase 14C).
  const emergency = v?.type === 'emergency';
  const erCase = useQuery({
    queryKey: ['emergency-cases', 'visit', id],
    queryFn: () =>
      api.get<{ data: { id: string; number: string }[] }>('/api/v1/emergency/cases', {
        branchId: v!.branchId,
        status: 'all',
        encounterId: id,
      }),
    enabled: emergency && access.has('emergency:view'),
  });
  const admission = useQuery({
    queryKey: ['admissions', 'visit', id],
    queryFn: () =>
      api.get<{ data: { id: string; number: string }[] }>('/api/v1/admissions', { encounterId: id }),
    enabled: inpatient && access.has('ipd:view'),
  });
  if (visit.isError) return <Alert>{errorMessage(visit.error)}</Alert>;
  if (!v) return <Loading />;
  // An inpatient visit is run from the inpatient chart: admission, transfers and discharge (Phase 14).
  const conduct = !inpatient && !emergency && v.isMine && access.has('consultation:conduct');
  const manage = !inpatient && !emergency && access.has('encounter:manage');
  const open = v.status === 'arrived' || v.status === 'in_progress' || v.status === 'on_hold';
  const admissionRow = admission.data?.data[0];
  const caseRow = erCase.data?.data[0];
  const actions = (
    <span className="flex flex-wrap gap-2">
      {caseRow && (
        <Link
          to="/emergency/$id"
          params={{ id: caseRow.id }}
          className="rounded-md bg-teal-700 px-3 py-2 text-sm font-medium text-white hover:bg-teal-800"
        >
          Emergency case
        </Link>
      )}
      {admissionRow && (
        <Link
          to="/admissions/$id"
          params={{ id: admissionRow.id }}
          className="rounded-md bg-teal-700 px-3 py-2 text-sm font-medium text-white hover:bg-teal-800"
        >
          Inpatient chart {admissionRow.number}
        </Link>
      )}
      {!inpatient && !emergency && open && v.status !== 'arrived' && access.has('admission:request') && (
        <Button variant="secondary" onClick={() => setDialog('admission')}>
          Advise admission
        </Button>
      )}
      {conduct && v.status === 'arrived' && (
        <Button busy={simple.isPending} onClick={() => simple.mutate('start')}>
          Start consultation
        </Button>
      )}
      {conduct && v.status === 'on_hold' && (
        <Button busy={simple.isPending} onClick={() => simple.mutate('resume')}>
          Resume
        </Button>
      )}
      {conduct && v.status === 'in_progress' && (
        <>
          <Button onClick={() => setDialog('complete')}>Complete visit</Button>
          <Button variant="secondary" onClick={() => setDialog('hold')}>
            Put on hold
          </Button>
        </>
      )}
      {conduct && ['in_progress', 'on_hold', 'finished'].includes(v.status) && (
        <Button variant="secondary" onClick={() => setDialog('refer')}>
          Refer
        </Button>
      )}
      {manage && v.type === 'direct' && v.status === 'arrived' && (
        <Button busy={simple.isPending} onClick={() => simple.mutate('close-direct')}>
          Close visit
        </Button>
      )}
      {manage && v.type === 'opd' && v.status === 'arrived' && (
        <Button variant="secondary" onClick={() => setDialog('reassign')}>
          Move to another doctor
        </Button>
      )}
      {manage && open && (
        <>
          <Button variant="secondary" onClick={() => setDialog('cancel')}>
            Cancel visit
          </Button>
          <Button variant="secondary" onClick={() => setDialog('entered-in-error')}>
            Entered in error
          </Button>
        </>
      )}
    </span>
  );
  const allergies = summary.data?.allergies.filter((a) => a.status === 'active') ?? [];
  return (
    <>
      <PageHeader
        title={`Visit ${v.number}`}
        description={`${v.branchName} · ${longDate(v.serviceDate)}`}
        actions={actions}
      />
      {actionError && (
        <div className="mb-4">
          <Alert>{actionError}</Alert>
        </div>
      )}
      <div className="mb-4 rounded-lg bg-teal-50 p-4 ring-1 ring-teal-200">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            to="/patients/$id"
            params={{ id: v.patient.id }}
            className="text-lg font-semibold text-teal-900 hover:underline"
          >
            {v.patient.name}
          </Link>
          <span className="font-mono text-sm text-slate-700">{v.patient.uhid}</span>
          <span className="text-sm text-slate-700">
            {[SEX[v.patient.sex] ?? v.patient.sex, ageText(v.patient.birthDate, v.patient.birthDateEstimated)]
              .filter(Boolean)
              .join(' · ')}
          </span>
          {v.token !== null && <Badge tone="info">Token {v.token}</Badge>}
          <VisitStatus status={v.status} direct={v.type === 'direct'} />
        </div>
        <div className="mt-2 text-sm">
          {summary.data?.allergyStatus === 'has_allergies' && allergies.length > 0 ? (
            <span className="font-medium text-red-800">
              Allergies:{' '}
              {allergies.map((a) => `${a.substance}${a.severity ? ` (${a.severity})` : ''}`).join(', ')}
            </span>
          ) : summary.data?.allergyStatus === 'none_known' ? (
            <span className="text-slate-700">No known allergies</span>
          ) : summary.data ? (
            <span className="font-medium text-amber-800">Allergy status not recorded</span>
          ) : null}
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="grid gap-4 lg:col-span-2">
          <Card
            title="Visit"
            actions={
              open &&
              !inpatient && (
                <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setDialog('reason')}>
                  Edit reason
                </Button>
              )
            }
          >
            <DescriptionList
              items={[
                ['Doctor', doctorName(v)],
                ['Department', v.department?.name ?? '—'],
                ['Visit type', v.visitType?.name ?? '—'],
                [
                  'Source',
                  v.appointmentNumber ? `${SOURCE[v.source]} ${v.appointmentNumber}` : SOURCE[v.source],
                ],
                [
                  'Category',
                  v.freeFollowUpOf ? (
                    <span>
                      Free follow-up of <VisitLink v={v.freeFollowUpOf} />
                    </span>
                  ) : v.category === 'follow_up' ? (
                    'Follow-up'
                  ) : (
                    'New'
                  ),
                ],
                ['Reason for visit', v.reason ?? '—'],
                ['Arrived', tz ? timeIn(v.arrivedAt, tz) : '—'],
                ['Started', v.startedAt && tz ? timeIn(v.startedAt, tz) : '—'],
                ['Finished', v.finishedAt && tz ? timeIn(v.finishedAt, tz) : '—'],
                ...(v.holdReason && v.status === 'on_hold'
                  ? ([['On hold because', v.holdReason]] as [string, string][])
                  : []),
                ...(v.referredFrom
                  ? ([
                      [
                        'Referred from',
                        <span key="r">
                          <VisitLink v={v.referredFrom} /> by {v.referredFrom.doctor.name}
                          {v.referralNote ? ` — “${v.referralNote}”` : ''}
                        </span>,
                      ],
                    ] as [string, React.ReactNode][])
                  : []),
                ...(v.status === 'finished'
                  ? ([
                      [
                        'Follow-up',
                        v.followUp === 'date' && v.followUpDate
                          ? `${longDate(v.followUpDate)}${v.followUpAdvice ? ` — ${v.followUpAdvice}` : ''}`
                          : 'None',
                      ],
                    ] as [string, string][])
                  : []),
                ...(v.endReason ? ([['Closed because', v.endReason]] as [string, string][]) : []),
              ]}
            />
            {v.referrals.length > 0 && (
              <div className="mt-4">
                <h3 className="mb-1 text-sm font-semibold text-slate-900">Referrals from this visit</h3>
                <ul className="text-sm">
                  {v.referrals.map((r) => (
                    <li key={r.id}>
                      <VisitLink v={r} /> to {r.doctor.name} —{' '}
                      {VISIT_STATUS[r.status as Visit['status']]?.[0] ?? r.status}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>
          <VisitClinical visit={v} />
          {access.has('ot:view') && (
            <VisitSurgeriesCard
              visitId={v.id}
              branchId={v.branchId}
              open={['arrived', 'in_progress', 'on_hold'].includes(v.status)}
            />
          )}
          {access.has('insurance:view') && <VisitInsuranceCard visitId={v.id} />}
          {access.has('bill:view') && <VisitBillingCard visit={v} />}
        </div>
        <Card title="Previous visits">
          {!history.data ? (
            <Loading />
          ) : (
            <ul className="grid gap-2 text-sm">
              {history.data.data
                .filter((h) => h.id !== v.id)
                .map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <VisitLink v={h} /> · {h.serviceDate}
                      <span className="block text-xs text-slate-500">{doctorName(h)}</span>
                    </span>
                    <VisitStatus status={h.status} />
                  </li>
                ))}
              {history.data.data.length <= 1 && <li className="text-slate-500">No earlier visits.</li>}
            </ul>
          )}
        </Card>
      </div>
      <Dialog open={dialog === 'hold'} title="Put the visit on hold" onClose={() => setDialog(null)}>
        {dialog === 'hold' && (
          <ReasonForm
            label="Why is the visit on hold? (for example, waiting for a test)"
            submit="Put on hold"
            onSubmit={(reason) => api.post(`/api/v1/visits/${id}/hold`, { reason }, { version: v.version })}
            onDone={refresh}
          />
        )}
      </Dialog>
      <Dialog open={dialog === 'cancel'} title="Cancel the visit" onClose={() => setDialog(null)}>
        {dialog === 'cancel' && (
          <ReasonForm
            label="Reason (for example, the patient left before being seen)"
            submit="Cancel visit"
            note="Unbilled charges are cancelled. A visit with a bill cannot be cancelled until the bill is cancelled."
            onSubmit={(reason) => api.post(`/api/v1/visits/${id}/cancel`, { reason }, { version: v.version })}
            onDone={refresh}
          />
        )}
      </Dialog>
      <Dialog
        open={dialog === 'entered-in-error'}
        title="Mark as entered in error"
        onClose={() => setDialog(null)}
      >
        {dialog === 'entered-in-error' && (
          <ReasonForm
            label="What was wrong (for example, opened for the wrong patient)"
            submit="Mark as entered in error"
            note="The visit stays in the record, marked as an error. Unbilled charges are cancelled."
            onSubmit={(reason) =>
              api.post(`/api/v1/visits/${id}/entered-in-error`, { reason }, { version: v.version })
            }
            onDone={refresh}
          />
        )}
      </Dialog>
      <Dialog open={dialog === 'reason'} title="Reason for visit" onClose={() => setDialog(null)}>
        {dialog === 'reason' && <ReasonEdit visit={v} onDone={refresh} />}
      </Dialog>
      {dialog === 'admission' && (
        <AdviseAdmissionDialog
          visit={v}
          open
          onClose={() => setDialog(null)}
          onDone={async () => {
            await refresh();
            setActionError('');
          }}
        />
      )}
      <Dialog open={dialog === 'complete'} title="Complete the visit" onClose={() => setDialog(null)}>
        {dialog === 'complete' && <CompleteForm visit={v} onDone={refresh} />}
      </Dialog>
      <Dialog
        open={dialog === 'refer'}
        title="Refer to another doctor today"
        onClose={() => setDialog(null)}
        wide
      >
        {dialog === 'refer' && <ReferForm visit={v} onDone={refresh} />}
      </Dialog>
      <Dialog open={dialog === 'reassign'} title="Move to another doctor" onClose={() => setDialog(null)}>
        {dialog === 'reassign' && <ReassignForm visit={v} onDone={refresh} />}
      </Dialog>
    </>
  );
}

function ReasonForm({
  label,
  submit,
  note,
  onSubmit,
  onDone,
}: {
  label: string;
  submit: string;
  note?: string;
  onSubmit: (reason: string) => Promise<unknown>;
  onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const m = useMutation({ mutationFn: () => onSubmit(reason.trim()), onSuccess: onDone });
  return (
    <div className="grid gap-4">
      {note && <Alert tone="info">{note}</Alert>}
      <Field label={label}>
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={reason.trim().length < 3} onClick={() => m.mutate()}>
          {submit}
        </Button>
      </div>
    </div>
  );
}

function ReasonEdit({ visit, onDone }: { visit: Visit; onDone: () => void }) {
  const api = useApi();
  const [reason, setReason] = useState(visit.reason ?? '');
  const m = useMutation({
    mutationFn: () =>
      api.patch(`/api/v1/visits/${visit.id}`, { reason: reason.trim() || null }, visit.version),
    onSuccess: onDone,
  });
  return (
    <div className="grid gap-4">
      <Field label="Reason for visit">
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} onClick={() => m.mutate()}>
          Save
        </Button>
      </div>
    </div>
  );
}

function CompleteForm({ visit, onDone }: { visit: Visit; onDone: () => void }) {
  const api = useApi();
  const [kind, setKind] = useState<'none' | 'date'>('none');
  const [days, setDays] = useState('7');
  const [date, setDate] = useState(addDays(visit.serviceDate, 7));
  const [advice, setAdvice] = useState('');
  // R10-8: unsigned notes stay drafts; completing then needs a reason.
  const [drafts, setDrafts] = useState(0);
  const [draftsReason, setDraftsReason] = useState('');
  const m = useMutation({
    mutationFn: () =>
      api.post(
        `/api/v1/visits/${visit.id}/complete`,
        {
          followUp: kind === 'none' ? { kind } : { kind, date, advice: advice.trim() || undefined },
          draftsReason: drafts ? draftsReason.trim() : undefined,
        },
        { version: visit.version },
      ),
    onSuccess: onDone,
    onError: (err) => {
      if (err instanceof ApiError && err.problem.code === 'drafts_open')
        setDrafts(Number(err.problem.drafts) || 1);
    },
  });
  const draftsAsked = m.error instanceof ApiError && m.error.problem.code === 'drafts_open';
  return (
    <div className="grid gap-4">
      <Field label="Follow-up">
        {(f) => (
          <Select {...f} value={kind} onChange={(e) => setKind(e.target.value as 'none' | 'date')}>
            <option value="none">No follow-up needed</option>
            <option value="date">Review on a date</option>
          </Select>
        )}
      </Field>
      {kind === 'date' && (
        <>
          <div className="flex items-end gap-3">
            <div className="w-28">
              <Field label="After days">
                {(f) => (
                  <Input
                    {...f}
                    type="number"
                    min={1}
                    value={days}
                    onChange={(e) => {
                      setDays(e.target.value);
                      const n = Number(e.target.value);
                      if (n >= 1) setDate(addDays(visit.serviceDate, n));
                    }}
                  />
                )}
              </Field>
            </div>
            <div className="w-44">
              <Field label="Date">
                {(f) => <Input {...f} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}
              </Field>
            </div>
          </div>
          <Field label="Advice for the patient (optional)">
            {(f) => <Input {...f} value={advice} onChange={(e) => setAdvice(e.target.value)} />}
          </Field>
        </>
      )}
      {drafts > 0 && (
        <>
          <Alert tone="warning">
            {drafts === 1 ? 'A note is' : `${drafts} notes are`} not signed yet. Sign{' '}
            {drafts === 1 ? 'it' : 'them'} first, or give a reason to complete the visit now; unsigned notes
            stay drafts until signed.
          </Alert>
          <Field label="Reason for completing with unsigned notes">
            {(f) => <Input {...f} value={draftsReason} onChange={(e) => setDraftsReason(e.target.value)} />}
          </Field>
        </>
      )}
      {m.isError && !draftsAsked && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button
          busy={m.isPending}
          disabled={(kind === 'date' && !date) || (drafts > 0 && draftsReason.trim().length < 3)}
          onClick={() => m.mutate()}
        >
          Complete visit
        </Button>
      </div>
    </div>
  );
}

function ReferForm({ visit, onDone }: { visit: Visit; onDone: () => void }) {
  const api = useApi();
  const doctors = useScheduleDay(visit.branchId, visit.serviceDate);
  const visitTypes = useVisitTypes();
  const others = (doctors.data?.doctors ?? []).filter((d) => d.doctorId !== visit.doctor?.id);
  const [doctorId, setDoctorId] = useState('');
  const [visitTypeId, setVisitTypeId] = useState('');
  const [note, setNote] = useState('');
  const m = useMutation({
    mutationFn: () =>
      api.post<Visit>(`/api/v1/visits/${visit.id}/refer`, {
        doctorId: doctorId || others[0]?.doctorId,
        visitTypeId: visitTypeId || undefined,
        note: note.trim(),
      }),
    onSuccess: onDone,
  });
  if (doctors.isLoading) return <Loading />;
  if (!others.length) return <Alert tone="info">No other doctor works at this branch today.</Alert>;
  return (
    <div className="grid gap-4">
      <Alert tone="info">
        The patient gets a new linked visit and a token in the other doctor’s queue (D-07).
      </Alert>
      <Field label="Doctor">
        {(f) => (
          <Select
            {...f}
            value={doctorId || others[0]!.doctorId}
            onChange={(e) => setDoctorId(e.target.value)}
          >
            {others.map((d) => (
              <option key={d.doctorId} value={d.doctorId}>
                {d.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Visit type (sets the consultation fee)">
        {(f) => (
          <Select {...f} value={visitTypeId} onChange={(e) => setVisitTypeId(e.target.value)}>
            <option value="">No visit type (no fee)</option>
            {(visitTypes.data ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Referral note for the doctor">
        {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!note.trim()} onClick={() => m.mutate()}>
          Refer
        </Button>
      </div>
    </div>
  );
}

function ReassignForm({ visit, onDone }: { visit: Visit; onDone: () => void }) {
  const api = useApi();
  const doctors = useScheduleDay(visit.branchId, visit.serviceDate);
  const others = (doctors.data?.doctors ?? []).filter((d) => d.doctorId !== visit.doctor?.id);
  const [doctorId, setDoctorId] = useState('');
  const m = useMutation({
    mutationFn: () =>
      api.post(
        `/api/v1/visits/${visit.id}/reassign`,
        { doctorId: doctorId || others[0]?.doctorId },
        { version: visit.version },
      ),
    onSuccess: onDone,
  });
  if (doctors.isLoading) return <Loading />;
  if (!others.length) return <Alert tone="info">No other doctor works at this branch today.</Alert>;
  return (
    <div className="grid gap-4">
      <Alert tone="info">The patient gets a new token in the other doctor’s queue.</Alert>
      <Field label="Doctor">
        {(f) => (
          <Select
            {...f}
            value={doctorId || others[0]!.doctorId}
            onChange={(e) => setDoctorId(e.target.value)}
          >
            {others.map((d) => (
              <option key={d.doctorId} value={d.doctorId}>
                {d.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} onClick={() => m.mutate()}>
          Move
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ patient tab
/** Visits tab of the patient record. */
export function PatientVisits({ patientId }: { patientId: string }) {
  const api = useApi();
  const list = useQuery({
    queryKey: ['visits', 'patient', patientId],
    queryFn: () => api.get<VisitList>('/api/v1/visits', { patientId, limit: 100 }),
  });
  if (list.isError) return <Alert>{errorMessage(list.error)}</Alert>;
  if (!list.data) return <Loading />;
  return (
    <Card>
      <Table
        rows={list.data.data}
        rowKey={(v) => v.id}
        empty="No visits yet."
        columns={[
          { header: 'Visit', cell: (v) => <VisitLink v={v} /> },
          { header: 'Date', cell: (v) => v.serviceDate },
          { header: 'Branch', cell: (v) => v.branchName },
          { header: 'Doctor', cell: (v) => doctorName(v) },
          { header: 'Reason', cell: (v) => v.reason ?? '—' },
          { header: 'Status', cell: (v) => <VisitStatus status={v.status} direct={v.type === 'direct'} /> },
          { header: 'Billing', cell: (v) => <BillingBadge status={v.billingStatus} /> },
        ]}
      />
    </Card>
  );
}
