import type {
  Visit,
  Admission,
  AdmissionDetail,
  AdmissionRequest,
  Bed,
  BedBoard,
  BedCategory,
  BedStatus,
  Department,
  Doctor,
  DischargeType,
  IpdReport,
  IpdReportKind,
  PatientSummary,
  Ward,
  DischargeClearance,
} from '@hms/contracts';
import { BED_STATUSES, DISCHARGE_TYPES, IPD_REPORTS } from '@hms/contracts';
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
import { Link, useNavigate } from '@tanstack/react-router';
import { FormEvent, ReactNode, useState } from 'react';
import { useDepartments, type MasterOption, type Page } from '../lib/data';
import { addDays, browserToday, dateTimeIn, longDate } from '../lib/time';
import { BranchPicker, useBranchChoice } from './appointments';
import { ReasonDialog } from './common';
import { PatientPicker } from './patient-picker';
import { DischargeShareButton } from './operations';
import { ageText, SEX_LABEL } from './patients';
import { FrequenciesCard, InpatientCare } from './nursing';
import { IssueBillForm } from './billing';
import { VisitInsuranceCard } from './insurance';
import { VisitSurgeriesCard } from './ot';
import { usePdf } from './prescribing';

/**
 * Phase 14A (docs/phases/PHASE_14_IPD_NURSING.md): bed board, admission desk, the inpatient chart, ward set-up and
 * IPD reports. Notes, orders, results and payments stay on the inpatient visit page, which the chart links to.
 */

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const at = (iso: string | null) => (iso ? dateTimeIn(iso, LOCAL_TZ) : '—');

export const BED_STATUS: Record<BedStatus, [string, Tone]> = {
  available: ['Available', 'success'],
  reserved: ['Reserved', 'info'],
  occupied: ['Occupied', 'warning'],
  cleaning: ['Cleaning', 'neutral'],
  blocked: ['Blocked', 'danger'],
};
const BED_TILE: Record<BedStatus, string> = {
  available: 'bg-emerald-50 ring-emerald-300',
  reserved: 'bg-sky-50 ring-sky-300',
  occupied: 'bg-amber-50 ring-amber-300',
  cleaning: 'bg-slate-100 ring-slate-300',
  blocked: 'bg-red-50 ring-red-300',
};
export const ADMISSION_STATUS: Record<Admission['status'], [string, Tone]> = {
  admitted: ['Admitted', 'info'],
  discharge_initiated: ['Discharge initiated', 'warning'],
  discharged: ['Discharged', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};
const DISCHARGE_TYPE: Record<DischargeType, string> = {
  normal: 'Normal',
  on_request: 'On request',
  dama: 'Against medical advice (DAMA/LAMA)',
  referred: 'Referred',
  absconded: 'Absconded',
  death: 'Death',
};

function fieldErrors(err: unknown): Record<string, string> {
  return err instanceof ApiError ? err.fieldErrors() : {};
}

export function useDoctors() {
  const api = useApi();
  return useQuery({
    queryKey: ['doctors', '', ''],
    queryFn: () => api.get<{ data: Doctor[] }>('/api/v1/doctors'),
    staleTime: 30_000,
  });
}

function useBedCategories() {
  const api = useApi();
  return useQuery({
    queryKey: ['bed-categories'],
    queryFn: () => api.get<{ data: BedCategory[] }>('/api/v1/bed-categories'),
  });
}

export function useBoard(branchId: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['bed-board', branchId],
    queryFn: () => api.get<BedBoard>('/api/v1/beds/board', { branchId }),
    enabled: !!branchId,
  });
}

function useInvalidateIpd() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [
        'bed-board',
        'beds',
        'wards',
        'admissions',
        'admission',
        'admission-requests',
        'visit',
        'billing',
        // Discharge stops the medication orders.
        'medication-orders',
        'mar',
      ].map((k) => qc.invalidateQueries({ queryKey: [k] })),
    );
}

// ---------------------------------------------------------------------------------------------------- bed board
export function BedBoardPage() {
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const board = useBoard(branchId);
  const access = useAccess();
  const refresh = useInvalidateIpd();
  const api = useApi();
  const [blocking, setBlocking] = useState<Bed | null>(null);
  const [actionError, setActionError] = useState('');
  const act = useMutation({
    mutationFn: ({ bed, action }: { bed: Bed; action: 'unblock' | 'clean' }) =>
      api.post(`/api/v1/beds/${bed.id}/${action}`, {}, { version: bed.version }),
    onSuccess: refresh,
    onError: (e) => setActionError(errorMessage(e)),
  });
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  const b = board.data;
  return (
    <>
      <PageHeader title="Bed board" description="Every ward of the branch and the state of each bed." />
      <div className="mb-4 flex flex-wrap items-end gap-4">
        <div className="w-64">
          <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
        </div>
        {b && (
          <div className="flex flex-wrap gap-2" aria-label="Bed counts">
            {BED_STATUSES.map((s) => (
              <Badge key={s} tone={BED_STATUS[s][1]}>
                {BED_STATUS[s][0]}: {b.counts[s] ?? 0}
              </Badge>
            ))}
          </div>
        )}
      </div>
      {actionError && (
        <div className="mb-4">
          <Alert>{actionError}</Alert>
        </div>
      )}
      {board.isError && <Alert>{errorMessage(board.error)}</Alert>}
      {board.isLoading && <Loading />}
      {b && b.wards.length === 0 && (
        <Card>
          <p className="text-sm text-slate-600">No wards in this branch. Set them up under Ward set-up.</p>
        </Card>
      )}
      <div className="grid gap-4">
        {b?.wards.map((w) => (
          <Card key={w.id} title={`${w.name} (${w.code})${w.department ? ` · ${w.department.name}` : ''}`}>
            {w.beds.length === 0 ? (
              <p className="text-sm text-slate-600">No beds.</p>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {w.beds.map((bed) => (
                  <li
                    key={bed.id}
                    className={`rounded-md p-3 text-sm ring-1 ${BED_TILE[bed.status]}`}
                    aria-label={`Bed ${bed.code}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">{bed.code}</span>
                      <Badge tone={BED_STATUS[bed.status][1]}>{BED_STATUS[bed.status][0]}</Badge>
                    </div>
                    <div className="text-xs text-slate-600">
                      {bed.category.name}
                      {bed.room ? ` · Room ${bed.room}` : ''}
                    </div>
                    {bed.admission && (
                      <Link
                        to="/admissions/$id"
                        params={{ id: bed.admission.id }}
                        className="mt-1 block font-medium text-teal-800 hover:underline"
                      >
                        {bed.admission.patient.name}{' '}
                        <span className="font-mono text-xs">{bed.admission.number}</span>
                      </Link>
                    )}
                    {bed.blockReason && <div className="mt-1 text-xs text-red-800">{bed.blockReason}</div>}
                    {access.has('bed:housekeeping') && (
                      <div className="mt-2 flex gap-2">
                        {(bed.status === 'available' || bed.status === 'cleaning') && (
                          <Button
                            variant="secondary"
                            className="px-2 py-1 text-xs"
                            onClick={() => setBlocking(bed)}
                          >
                            Block
                          </Button>
                        )}
                        {bed.status === 'blocked' && (
                          <Button
                            variant="secondary"
                            className="px-2 py-1 text-xs"
                            onClick={() => act.mutate({ bed, action: 'unblock' })}
                          >
                            Unblock
                          </Button>
                        )}
                        {bed.status === 'cleaning' && (
                          <Button
                            className="px-2 py-1 text-xs"
                            onClick={() => act.mutate({ bed, action: 'clean' })}
                          >
                            Mark clean
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ))}
      </div>
      <ReasonDialog
        title={blocking ? `Block bed ${blocking.code}` : null}
        action="Block bed"
        onClose={() => setBlocking(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/beds/${blocking!.id}/block`, { reason }, { version: blocking!.version });
          setBlocking(null);
          await refresh();
        }}
      />
    </>
  );
}

// ------------------------------------------------------------------------------------------------ admission desk
export function AdmissionsPage() {
  const api = useApi();
  const access = useAccess();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const refresh = useInvalidateIpd();
  const [admitting, setAdmitting] = useState<{ request?: AdmissionRequest } | null>(null);
  const [cancelling, setCancelling] = useState<AdmissionRequest | null>(null);
  const [status, setStatus] = useState<'open' | Admission['status']>('open');
  const requests = useQuery({
    queryKey: ['admission-requests', branchId],
    queryFn: () => api.get<{ data: AdmissionRequest[] }>('/api/v1/admission-requests', { branchId }),
    enabled: !!branchId,
  });
  const list = useQuery({
    queryKey: ['admissions', branchId, status],
    queryFn: () => api.get<{ data: Admission[] }>('/api/v1/admissions', { branchId, status, limit: 200 }),
    enabled: !!branchId,
  });
  const canAdmit = access.has('admission:manage') && !access.subscriptionReadOnly;
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Admissions"
        description="Admission requests from doctors and the patients currently in the hospital."
        actions={canAdmit && <Button onClick={() => setAdmitting({})}>Admit patient</Button>}
      />
      <div className="mb-4 w-64">
        <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
      </div>
      <div className="grid gap-4">
        <Card title="Admission requests">
          {requests.isError && <Alert>{errorMessage(requests.error)}</Alert>}
          <Table
            rows={requests.data?.data ?? []}
            rowKey={(r) => r.id}
            empty="No pending admission requests."
            columns={[
              {
                header: 'Patient',
                cell: (r) => (
                  <span>
                    {r.patient.name} <span className="font-mono text-xs">{r.patient.uhid}</span>
                  </span>
                ),
              },
              { header: 'Expected', cell: (r) => longDate(r.expectedDate) },
              { header: 'Doctor', cell: (r) => r.doctor.name },
              { header: 'Department', cell: (r) => r.department.name },
              { header: 'Bed category', cell: (r) => r.bedCategory?.name ?? '—' },
              { header: 'Reason', cell: (r) => r.reason },
              {
                header: 'Actions',
                cell: (r) => (
                  <span className="flex gap-2">
                    {canAdmit && (
                      <Button className="px-2 py-1 text-xs" onClick={() => setAdmitting({ request: r })}>
                        Admit
                      </Button>
                    )}
                    {access.has('admission:manage') && (
                      <Button
                        variant="secondary"
                        className="px-2 py-1 text-xs"
                        onClick={() => setCancelling(r)}
                      >
                        Cancel
                      </Button>
                    )}
                  </span>
                ),
              },
            ]}
          />
        </Card>
        <Card
          title="Inpatients"
          actions={
            <Select
              aria-label="Admission status"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
            >
              <option value="open">In hospital</option>
              <option value="discharged">Discharged</option>
              <option value="cancelled">Cancelled</option>
            </Select>
          }
        >
          {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
          <AdmissionTable rows={list.data?.data ?? []} />
        </Card>
      </div>
      {admitting && (
        <AdmitDialog
          branchId={branchId}
          request={admitting.request}
          onClose={() => setAdmitting(null)}
          onDone={async () => {
            setAdmitting(null);
            await refresh();
          }}
        />
      )}
      <ReasonDialog
        title={cancelling ? `Cancel the request for ${cancelling.patient.name}` : null}
        action="Cancel request"
        danger
        onClose={() => setCancelling(null)}
        onSubmit={async (reason) => {
          await api.post(
            `/api/v1/admission-requests/${cancelling!.id}/cancel`,
            { reason },
            { version: cancelling!.version },
          );
          setCancelling(null);
          await refresh();
        }}
      />
    </>
  );
}

function AdmissionTable({ rows }: { rows: Admission[] }) {
  return (
    <Table
      rows={rows}
      rowKey={(a) => a.id}
      empty="No admissions."
      columns={[
        {
          header: 'IP number',
          cell: (a) => (
            <Link
              to="/admissions/$id"
              params={{ id: a.id }}
              className="font-mono text-teal-800 hover:underline"
            >
              {a.number}
            </Link>
          ),
        },
        {
          header: 'Patient',
          cell: (a) => (
            <span>
              {a.patient.name} <span className="font-mono text-xs">{a.patient.uhid}</span>
            </span>
          ),
        },
        { header: 'Bed', cell: (a) => (a.bed ? `${a.bed.ward.code} / ${a.bed.code}` : 'No bed') },
        { header: 'Doctor', cell: (a) => a.doctor.name },
        { header: 'Department', cell: (a) => a.department.name },
        { header: 'Admitted', cell: (a) => at(a.admittedAt) },
        { header: 'Days', cell: (a) => a.lengthOfStayDays },
        {
          header: 'Status',
          cell: (a) => <Badge tone={ADMISSION_STATUS[a.status][1]}>{ADMISSION_STATUS[a.status][0]}</Badge>,
        },
      ]}
    />
  );
}

/** Admit a patient, against a doctor's request or directly (R14-5). */
function AdmitDialog({
  branchId,
  request,
  onClose,
  onDone,
}: {
  branchId: string;
  request?: AdmissionRequest;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const navigate = useNavigate();
  const doctors = useDoctors();
  const departments = useDepartments(branchId);
  const board = useBoard(branchId);
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [doctorId, setDoctorId] = useState(request?.doctor.id ?? '');
  const [departmentId, setDepartmentId] = useState(request?.department.id ?? '');
  const [bedId, setBedId] = useState('');
  const [expected, setExpected] = useState('');
  const [attendant, setAttendant] = useState({ name: '', relation: '', phone: '' });
  const [consent, setConsent] = useState(false);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const free = (board.data?.wards ?? []).flatMap((w) =>
    w.beds.filter((b) => b.status === 'available' && b.isActive).map((b) => ({ ...b, wardName: w.name })),
  );
  const branchDepartments = (departments.data?.data ?? []).filter((d: Department) => d.isActive);
  const activeDoctors = (doctors.data?.data ?? []).filter((d) => d.status === 'active');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError('');
    try {
      const a = await api.post<Admission>('/api/v1/admissions', {
        branchId,
        patientId: request ? request.patient.id : patient?.id,
        requestId: request?.id,
        doctorId,
        departmentId,
        bedId: bedId || undefined,
        expectedDischargeDate: expected || undefined,
        attendant: attendant.name.trim()
          ? {
              name: attendant.name.trim(),
              relation: attendant.relation.trim() || undefined,
              phone: attendant.phone.trim() || undefined,
            }
          : undefined,
        consentObtained: consent,
        reason: reason.trim() || undefined,
      });
      await onDone();
      void navigate({ to: '/admissions/$id', params: { id: a.id } });
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open title={request ? `Admit ${request.patient.name}` : 'Admit patient'} onClose={onClose} wide>
      <form className="grid gap-4" onSubmit={submit}>
        {request ? (
          <p className="text-sm text-slate-700">
            Requested by {request.requestedBy.name} on visit {request.encounter.number}: {request.reason}
            {request.bedCategory ? ` · Preferred bed: ${request.bedCategory.name}` : ''}
          </p>
        ) : (
          <PatientPicker selected={patient} onSelect={setPatient} />
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Treating doctor" error={errors.doctorId}>
            {(p) => (
              <Select
                {...p}
                value={doctorId}
                onChange={(e) => {
                  setDoctorId(e.target.value);
                  const d = activeDoctors.find((x) => x.membershipId === e.target.value);
                  const dep = d?.profile?.departmentIds.find((id) =>
                    branchDepartments.some((b) => b.id === id),
                  );
                  if (dep && !departmentId) setDepartmentId(dep);
                }}
              >
                <option value="">Choose…</option>
                {activeDoctors.map((d) => (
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
                {branchDepartments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field
            label="Bed"
            error={errors.bedId}
            hint="The bed is reserved until the ward receives the patient."
          >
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
          <Field label="Expected discharge date (optional)" error={errors.expectedDischargeDate}>
            {(p) => (
              <Input {...p} type="date" value={expected} onChange={(e) => setExpected(e.target.value)} />
            )}
          </Field>
          <Field label="Attendant name (optional)" error={errors['attendant.name']}>
            {(p) => (
              <Input
                {...p}
                value={attendant.name}
                onChange={(e) => setAttendant({ ...attendant, name: e.target.value })}
              />
            )}
          </Field>
          <Field label="Attendant relation" error={errors['attendant.relation']}>
            {(p) => (
              <Input
                {...p}
                value={attendant.relation}
                onChange={(e) => setAttendant({ ...attendant, relation: e.target.value })}
              />
            )}
          </Field>
          <Field label="Attendant phone" error={errors['attendant.phone']}>
            {(p) => (
              <Input
                {...p}
                value={attendant.phone}
                onChange={(e) => setAttendant({ ...attendant, phone: e.target.value })}
              />
            )}
          </Field>
          <Field label="Reason for admission (optional)" error={errors.reason}>
            {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          The hospital&apos;s admission consent form was signed
        </label>
        {error && <Alert>{error}</Alert>}
        <div>
          <Button type="submit" busy={busy} disabled={!request && !patient}>
            Admit
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A doctor advises admission on an OPD or direct visit (R14-4). */
export function AdviseAdmissionDialog({
  visit,
  open,
  onClose,
  onDone,
}: {
  visit: { id: string; serviceDate: string };
  open: boolean;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const categories = useBedCategories();
  const [expectedDate, setExpectedDate] = useState(visit.serviceDate);
  const [reason, setReason] = useState('');
  const [bedCategoryId, setBedCategoryId] = useState('');
  const [estimateNote, setEstimateNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} title="Advise admission" onClose={onClose}>
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErrors({});
          setError('');
          try {
            await api.post('/api/v1/admission-requests', {
              encounterId: visit.id,
              expectedDate,
              reason: reason.trim(),
              bedCategoryId: bedCategoryId || undefined,
              estimateNote: estimateNote.trim() || undefined,
            });
            await onDone();
          } catch (err) {
            setErrors(fieldErrors(err));
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Expected admission date" error={errors.expectedDate}>
          {(p) => (
            <Input
              {...p}
              type="date"
              value={expectedDate}
              onChange={(e) => setExpectedDate(e.target.value)}
            />
          )}
        </Field>
        <Field label="Reason for admission" error={errors.reason}>
          {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
        <Field label="Preferred bed category (optional)" error={errors.bedCategoryId}>
          {(p) => (
            <Select {...p} value={bedCategoryId} onChange={(e) => setBedCategoryId(e.target.value)}>
              <option value="">No preference</option>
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
        <Field label="Estimate note (optional)" error={errors.estimateNote}>
          {(p) => <Input {...p} value={estimateNote} onChange={(e) => setEstimateNote(e.target.value)} />}
        </Field>
        {error && <Alert>{error}</Alert>}
        <div>
          <Button type="submit" busy={busy} disabled={reason.trim().length < 3}>
            Send to admission desk
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------------------------ inpatient chart
type ChartDialog =
  | 'bed'
  | 'transfer-bed'
  | 'transfer-doctor'
  | 'transfer-department'
  | 'discharge'
  | 'revoke'
  | 'allow-due'
  | 'cancel'
  | 'bill'
  | null;

const CLEARANCE_LABELS: Record<DischargeClearance, string> = {
  summary: 'Discharge summary',
  billing: 'Billing',
  nursing: 'Nursing',
  pharmacy: 'Pharmacy',
};

export function AdmissionPage({ id }: { id: string }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useInvalidateIpd();
  const pdf = usePdf();
  const [dialog, setDialog] = useState<ChartDialog>(null);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const detail = useQuery({
    queryKey: ['admission', id],
    queryFn: () => api.get<AdmissionDetail>(`/api/v1/admissions/${id}`),
  });
  // The bed's own state says whether the ward has received the patient (reserved → occupied).
  const board = useBoard(detail.data?.admission.bed ? detail.data.admission.branchId : '');
  const done = async (message = '') => {
    setDialog(null);
    setActionError('');
    setNotice(message);
    await refresh();
  };
  const run = useMutation({
    mutationFn: async (action: 'receive' | 'complete' | 'bed-charges') => {
      const a = detail.data!.admission;
      if (action === 'receive')
        return api.post(`/api/v1/admissions/${id}/receive`, {}, { version: a.version }).then(() => '');
      if (action === 'complete')
        return api
          .post(`/api/v1/admissions/${id}/discharge/complete`, {}, { version: a.version })
          .then(() => 'The patient is discharged and the bed is sent for cleaning.');
      return api
        .post<{ posted: number }>(`/api/v1/admissions/${id}/bed-charges`, {})
        .then((r) => `${r.posted} bed day${r.posted === 1 ? '' : 's'} posted.`);
    },
    onSuccess: (m) => done(m),
    onError: (e) => {
      setNotice('');
      setActionError(errorMessage(e));
    },
  });
  if (detail.isError) return <Alert>{errorMessage(detail.error)}</Alert>;
  if (!detail.data) return <Loading />;
  const { admission: a, stays, events, billing, clearances } = detail.data;
  const isOpen = a.status === 'admitted' || a.status === 'discharge_initiated';
  const manage = access.has('admission:manage') && isOpen;
  const heldBed = a.bed
    ? board.data?.wards.flatMap((w) => w.beds).find((b) => b.id === a.bed!.id)
    : undefined;
  const awaitingWard = heldBed?.status === 'reserved';
  return (
    <>
      <PageHeader
        title={`Admission ${a.number}`}
        description={`Admitted ${at(a.admittedAt)} · ${a.lengthOfStayDays} day${a.lengthOfStayDays === 1 ? '' : 's'}`}
        actions={
          <span className="flex flex-wrap gap-2">
            <Link
              to="/visits/$id"
              params={{ id: a.encounter.id }}
              className="rounded-md bg-teal-700 px-3 py-2 text-sm font-medium text-white hover:bg-teal-800"
            >
              Notes, orders and payments
            </Link>
            <Button variant="secondary" onClick={() => pdf.open(`/api/v1/admissions/${id}/admission-form`)}>
              Admission form
            </Button>
            <Button variant="secondary" onClick={() => pdf.open(`/api/v1/admissions/${id}/wristband`)}>
              Wristband
            </Button>
          </span>
        }
      />
      {(actionError || pdf.error) && (
        <div className="mb-4">
          <Alert>{actionError || pdf.error}</Alert>
        </div>
      )}
      {notice && (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      )}
      <div className="mb-4 rounded-lg bg-teal-50 p-4 ring-1 ring-teal-200">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            to="/patients/$id"
            params={{ id: a.patient.id }}
            className="text-lg font-semibold text-teal-900 hover:underline"
          >
            {a.patient.name}
          </Link>
          <span className="font-mono text-sm text-slate-700">{a.patient.uhid}</span>
          <span className="text-sm text-slate-700">
            {[
              SEX_LABEL[a.patient.sex] ?? a.patient.sex,
              ageText(a.patient.birthDate, a.patient.birthDateEstimated),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <Badge tone={ADMISSION_STATUS[a.status][1]}>{ADMISSION_STATUS[a.status][0]}</Badge>
          {a.bed && (
            <Badge tone="info">
              Bed {a.bed.ward.code} / {a.bed.code}
              {awaitingWard ? ' (awaiting ward)' : ''}
            </Badge>
          )}
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="grid gap-4 lg:col-span-2">
          <Card
            title="Admission"
            actions={
              manage && (
                <span className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    className="px-2 py-1 text-xs"
                    onClick={() => setDialog('transfer-doctor')}
                  >
                    Change doctor
                  </Button>
                  <Button
                    variant="secondary"
                    className="px-2 py-1 text-xs"
                    onClick={() => setDialog('transfer-department')}
                  >
                    Change department
                  </Button>
                </span>
              )
            }
          >
            <DescriptionList
              items={[
                ['Treating doctor', a.doctor.name],
                ['Department', a.department.name],
                ['Admitting doctor', a.admittingDoctor.name],
                [
                  'Admitted from',
                  a.sourceEncounter ? (
                    <Link
                      key="s"
                      to="/visits/$id"
                      params={{ id: a.sourceEncounter.id }}
                      className="text-teal-800 hover:underline"
                    >
                      Visit {a.sourceEncounter.number}
                    </Link>
                  ) : (
                    'Direct admission'
                  ),
                ],
                ['Expected discharge', a.expectedDischargeDate ? longDate(a.expectedDischargeDate) : '—'],
                [
                  'Attendant',
                  a.attendant
                    ? [a.attendant.name, a.attendant.relation, a.attendant.phone].filter(Boolean).join(' · ')
                    : '—',
                ],
                ['Consent form signed', a.consentObtained ? 'Yes' : 'No'],
                ...(a.dischargedAt ? ([['Discharged', at(a.dischargedAt)]] as [string, ReactNode][]) : []),
                ...(a.cancelReason ? ([['Cancelled because', a.cancelReason]] as [string, ReactNode][]) : []),
              ]}
            />
          </Card>
          <Card
            title="Bed"
            actions={
              isOpen && (
                <span className="flex flex-wrap gap-2">
                  {!a.bed && access.has('admission:manage') && (
                    <Button className="px-2 py-1 text-xs" onClick={() => setDialog('bed')}>
                      Assign bed
                    </Button>
                  )}
                  {a.bed && access.has('admission:manage') && (
                    <Button
                      variant="secondary"
                      className="px-2 py-1 text-xs"
                      onClick={() => setDialog('transfer-bed')}
                    >
                      Transfer bed
                    </Button>
                  )}
                  {awaitingWard && access.has('bed:housekeeping') && (
                    <Button
                      className="px-2 py-1 text-xs"
                      busy={run.isPending}
                      onClick={() => run.mutate('receive')}
                    >
                      Receive in ward
                    </Button>
                  )}
                </span>
              )
            }
          >
            <Table
              rows={stays}
              rowKey={(s) => s.id}
              empty="No bed assigned yet."
              columns={[
                { header: 'Ward', cell: (s) => s.bed.ward.name },
                { header: 'Bed', cell: (s) => s.bed.code },
                { header: 'Category', cell: (s) => s.bed.category.name },
                { header: 'From', cell: (s) => at(s.fromAt) },
                { header: 'To', cell: (s) => (s.toAt ? at(s.toAt) : 'Current') },
              ]}
            />
          </Card>
          <Card title="Timeline">
            <ol className="grid gap-2 text-sm">
              {events.map((e) => (
                <li key={e.id} className="flex flex-wrap gap-x-3">
                  <span className="w-44 text-slate-500">{at(e.at)}</span>
                  <span className="font-medium">{e.summary}</span>
                  {e.by && <span className="text-slate-600">by {e.by.name}</span>}
                  {e.reason && <span className="text-slate-600">— {e.reason}</span>}
                </li>
              ))}
            </ol>
          </Card>
        </div>
        <div className="grid content-start gap-4">
          <Card
            title="Billing"
            actions={
              isOpen && (
                <span className="flex flex-wrap gap-2">
                  {access.has('charge:create') && (
                    <Button
                      variant="secondary"
                      className="px-2 py-1 text-xs"
                      busy={run.isPending && run.variables === 'bed-charges'}
                      onClick={() => run.mutate('bed-charges')}
                    >
                      Post bed charges
                    </Button>
                  )}
                  {access.has('bill:create') && (
                    <Button className="px-2 py-1 text-xs" onClick={() => setDialog('bill')}>
                      Issue bill
                    </Button>
                  )}
                </span>
              )
            }
          >
            <DescriptionList
              items={[
                ['Not yet billed', formatMoney(billing.unbilledMinor)],
                ['Billed', formatMoney(billing.billedMinor)],
                ['Paid', formatMoney(billing.paidMinor)],
                ['Balance due', formatMoney(billing.balanceMinor)],
                ['Deposit available', formatMoney(billing.depositMinor)],
                ['Bed days charged', String(billing.bedDays)],
              ]}
            />
            <p className="mt-3 text-xs text-slate-500">
              Issuing a bill first posts the bed days to date. Deposits are received on Cash &amp; deposits.
            </p>
          </Card>
          {access.has('ot:view') && (
            <VisitSurgeriesCard
              visitId={a.encounter.id}
              branchId={a.branchId}
              open={a.status === 'admitted' || a.status === 'discharge_initiated'}
            />
          )}
          {access.has('insurance:view') && <VisitInsuranceCard visitId={a.encounter.id} />}
          <Card
            title="Discharge"
            actions={
              <span className="flex flex-wrap gap-2">
                {a.status === 'admitted' && access.has('discharge:initiate') && (
                  <Button className="px-2 py-1 text-xs" onClick={() => setDialog('discharge')}>
                    Initiate discharge
                  </Button>
                )}
                {a.status === 'discharge_initiated' && access.has('discharge:initiate') && (
                  <Button
                    variant="secondary"
                    className="px-2 py-1 text-xs"
                    onClick={() => setDialog('revoke')}
                  >
                    Revoke
                  </Button>
                )}
              </span>
            }
          >
            {a.discharge ? (
              <DescriptionList
                items={[
                  ['Type', DISCHARGE_TYPE[a.discharge.type]],
                  ['Initiated', `${at(a.discharge.initiatedAt)} by ${a.discharge.initiatedBy.name}`],
                  ...(a.discharge.expectedAt
                    ? ([['Expected', at(a.discharge.expectedAt)]] as [string, ReactNode][])
                    : []),
                  ...(a.discharge.referredTo
                    ? ([['Referred to', a.discharge.referredTo]] as [string, ReactNode][])
                    : []),
                  ...(a.discharge.damaAcknowledged !== null
                    ? ([['Acknowledgement signed', a.discharge.damaAcknowledged ? 'Yes' : 'No']] as [
                        string,
                        ReactNode,
                      ][])
                    : []),
                  ...(a.discharge.deathAt
                    ? ([['Time of death', at(a.discharge.deathAt)]] as [string, ReactNode][])
                    : []),
                  ...(a.discharge.note ? ([['Note', a.discharge.note]] as [string, ReactNode][]) : []),
                  ...(a.dueAllowed
                    ? ([
                        [
                          'Due allowed',
                          `${formatMoney(a.dueAllowed.amountMinor)} by ${a.dueAllowed.by.name} — ${a.dueAllowed.reason}`,
                        ],
                      ] as [string, ReactNode][])
                    : []),
                ]}
              />
            ) : (
              <p className="text-sm text-slate-600">
                {isOpen ? 'The treating doctor initiates the discharge.' : 'No discharge in progress.'}
              </p>
            )}
            {a.status === 'discharge_initiated' && (
              <div className="mt-4 grid gap-3">
                <h3 className="text-sm font-semibold text-slate-900">Clearances</h3>
                <ul className="grid gap-1 text-sm" aria-label="Clearances">
                  {clearances.map((c) => (
                    <li key={c.key} className="flex items-center gap-2">
                      <Badge tone={c.met ? 'success' : 'warning'}>{c.met ? 'Cleared' : 'Pending'}</Badge>
                      <span>{CLEARANCE_LABELS[c.key]}</span>
                      <span className="text-slate-600">— {c.detail}</span>
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap gap-2">
                  {access.has('admission:manage') && (
                    <Button
                      busy={run.isPending && run.variables === 'complete'}
                      disabled={!clearances.every((c) => c.met)}
                      onClick={() => run.mutate('complete')}
                    >
                      Complete discharge
                    </Button>
                  )}
                  {access.has('discharge:allow_due') && (
                    <Button variant="secondary" onClick={() => setDialog('allow-due')}>
                      Allow due
                    </Button>
                  )}
                </div>
              </div>
            )}
            {(a.status === 'discharge_initiated' || a.status === 'discharged') && (
              <div className="mt-4">
                <Button
                  variant="secondary"
                  className="px-2 py-1 text-xs"
                  onClick={() => pdf.open(`/api/v1/admissions/${id}/discharge-summary`)}
                >
                  Print discharge summary
                </Button>
                <span className="ml-2">
                  <DischargeShareButton admissionId={id} />
                </span>
              </div>
            )}
          </Card>
          {manage && a.status === 'admitted' && (
            <Card>
              <Button variant="secondary" onClick={() => setDialog('cancel')}>
                Cancel admission
              </Button>
              <p className="mt-2 text-xs text-slate-500">
                Only for an admission made in error, before any care was recorded or billed.
              </p>
            </Card>
          )}
        </div>
      </div>
      <div className="mt-4 grid gap-4">
        <InpatientCare admission={a} />
      </div>
      {(dialog === 'bed' || dialog === 'transfer-bed') && (
        <BedDialog
          admission={a}
          transfer={dialog === 'transfer-bed'}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      )}
      {dialog === 'transfer-doctor' && (
        <TransferCareDialog admission={a} kind="doctor" onClose={() => setDialog(null)} onDone={done} />
      )}
      {dialog === 'transfer-department' && (
        <TransferCareDialog admission={a} kind="department" onClose={() => setDialog(null)} onDone={done} />
      )}
      {dialog === 'discharge' && (
        <InitiateDischargeDialog admission={a} onClose={() => setDialog(null)} onDone={done} />
      )}
      {dialog === 'allow-due' && (
        <AllowDueDialog admission={a} onClose={() => setDialog(null)} onDone={done} />
      )}
      <ReasonDialog
        title={dialog === 'revoke' ? 'Revoke the discharge' : null}
        action="Revoke discharge"
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/admissions/${id}/discharge/revoke`, { reason }, { version: a.version });
          await done();
        }}
      />
      {dialog === 'bill' && (
        <AdmissionBillDialog
          admissionId={id}
          encounterId={a.encounter.id}
          onClose={() => setDialog(null)}
          onDone={(number) => done(`Bill ${number} issued. Take payment on the visit page.`)}
        />
      )}
      <ReasonDialog
        title={dialog === 'cancel' ? 'Cancel this admission' : null}
        action="Cancel admission"
        danger
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/admissions/${id}/cancel`, { reason }, { version: a.version });
          await done('The admission is cancelled.');
        }}
      />
    </>
  );
}

/** Interim or final bill of an admission: bed days to date are posted first; payer share as on any visit. */
function AdmissionBillDialog({
  admissionId,
  encounterId,
  onClose,
  onDone,
}: {
  admissionId: string;
  encounterId: string;
  onClose: () => void;
  onDone: (number: string) => void;
}) {
  const api = useApi();
  const visit = useQuery({
    queryKey: ['visit', encounterId],
    queryFn: () => api.get<Visit>(`/api/v1/visits/${encounterId}`),
  });
  return (
    <Dialog open title="Issue bill" onClose={onClose}>
      {visit.isError ? (
        <Alert>{errorMessage(visit.error)}</Alert>
      ) : !visit.data ? (
        <Loading />
      ) : (
        <IssueBillForm
          visit={visit.data}
          unbilledMinor={null}
          path={`/api/v1/admissions/${admissionId}/bills`}
          onDone={(b) => onDone(b.number)}
        />
      )}
    </Dialog>
  );
}

export function DialogForm({
  title,
  onClose,
  onSubmit,
  action,
  disabled,
  children,
}: {
  title: string;
  onClose: () => void;
  onSubmit: () => Promise<unknown>;
  action: string;
  disabled?: boolean;
  children: (errors: Record<string, string>) => ReactNode;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open title={title} onClose={onClose}>
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErrors({});
          setError('');
          try {
            await onSubmit();
          } catch (err) {
            setErrors(fieldErrors(err));
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {children(errors)}
        {error && <Alert>{error}</Alert>}
        <div>
          <Button type="submit" busy={busy} disabled={disabled}>
            {action}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function BedDialog({
  admission: a,
  transfer,
  onClose,
  onDone,
}: {
  admission: Admission;
  transfer: boolean;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const board = useBoard(a.branchId);
  const [bedId, setBedId] = useState('');
  const [reason, setReason] = useState('');
  const free = (board.data?.wards ?? []).flatMap((w) =>
    w.beds.filter((b) => b.status === 'available' && b.isActive).map((b) => ({ ...b, wardName: w.name })),
  );
  return (
    <DialogForm
      title={transfer ? 'Transfer to another bed' : 'Assign a bed'}
      action={transfer ? 'Transfer' : 'Assign bed'}
      disabled={!bedId || (transfer && reason.trim().length < 3)}
      onClose={onClose}
      onSubmit={async () => {
        if (transfer)
          await api.post(
            `/api/v1/admissions/${a.id}/transfer-bed`,
            { bedId, reason },
            { version: a.version },
          );
        else await api.post(`/api/v1/admissions/${a.id}/bed`, { bedId }, { version: a.version });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <Field label="Bed" error={errors.bedId}>
            {(p) => (
              <Select {...p} value={bedId} onChange={(e) => setBedId(e.target.value)}>
                <option value="">Choose a free bed…</option>
                {free.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.wardName} / {b.code} — {b.category.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {transfer && (
            <Field label="Reason" error={errors.reason}>
              {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
            </Field>
          )}
        </>
      )}
    </DialogForm>
  );
}

function TransferCareDialog({
  admission: a,
  kind,
  onClose,
  onDone,
}: {
  admission: Admission;
  kind: 'doctor' | 'department';
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const doctors = useDoctors();
  const departments = useDepartments(a.branchId);
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const options =
    kind === 'doctor'
      ? (doctors.data?.data ?? [])
          .filter((d) => d.status === 'active' && d.membershipId !== a.doctor.id)
          .map((d) => ({ id: d.membershipId, name: d.name }))
      : (departments.data?.data ?? []).filter((d) => d.isActive && d.id !== a.department.id);
  return (
    <DialogForm
      title={kind === 'doctor' ? 'Change the treating doctor' : 'Change the department'}
      action="Save"
      disabled={!value || reason.trim().length < 3}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(
          `/api/v1/admissions/${a.id}/transfer-${kind}`,
          kind === 'doctor' ? { doctorId: value, reason } : { departmentId: value, reason },
          { version: a.version },
        );
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <Field label={kind === 'doctor' ? 'Doctor' : 'Department'} error={errors[`${kind}Id`]}>
            {(p) => (
              <Select {...p} value={value} onChange={(e) => setValue(e.target.value)}>
                <option value="">Choose…</option>
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Reason" error={errors.reason}>
            {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

/** Local `YYYY-MM-DDTHH:MM` from a datetime-local input, as an ISO instant. */
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : undefined);

function InitiateDischargeDialog({
  admission: a,
  onClose,
  onDone,
}: {
  admission: Admission;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [type, setType] = useState<DischargeType>('normal');
  const [expectedAt, setExpectedAt] = useState('');
  const [referredTo, setReferredTo] = useState('');
  const [ack, setAck] = useState<'' | 'yes' | 'no'>('');
  const [deathAt, setDeathAt] = useState('');
  const [note, setNote] = useState('');
  return (
    <DialogForm
      title="Initiate discharge"
      action="Initiate discharge"
      onClose={onClose}
      onSubmit={async () => {
        await api.post(
          `/api/v1/admissions/${a.id}/discharge/initiate`,
          {
            type,
            expectedAt: fromLocal(expectedAt),
            referredTo: type === 'referred' ? referredTo.trim() || undefined : undefined,
            damaAcknowledged: type === 'dama' && ack ? ack === 'yes' : undefined,
            deathAt: type === 'death' ? fromLocal(deathAt) : undefined,
            note: note.trim() || undefined,
          },
          { version: a.version },
        );
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <Field label="Discharge type" error={errors.type}>
            {(p) => (
              <Select {...p} value={type} onChange={(e) => setType(e.target.value as DischargeType)}>
                {DISCHARGE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {DISCHARGE_TYPE[t]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Expected discharge time (optional)" error={errors.expectedAt}>
            {(p) => (
              <Input
                {...p}
                type="datetime-local"
                value={expectedAt}
                onChange={(e) => setExpectedAt(e.target.value)}
              />
            )}
          </Field>
          {type === 'referred' && (
            <Field label="Referred to" error={errors.referredTo}>
              {(p) => <Input {...p} value={referredTo} onChange={(e) => setReferredTo(e.target.value)} />}
            </Field>
          )}
          {type === 'dama' && (
            <Field label="Was the hospital's acknowledgement signed?" error={errors.damaAcknowledged}>
              {(p) => (
                <Select {...p} value={ack} onChange={(e) => setAck(e.target.value as typeof ack)}>
                  <option value="">Choose…</option>
                  <option value="yes">Yes, signed</option>
                  <option value="no">No, refused to sign</option>
                </Select>
              )}
            </Field>
          )}
          {type === 'death' && (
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
          <Field label="Note (optional)" error={errors.note}>
            {(p) => <Input {...p} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

function AllowDueDialog({
  admission: a,
  onClose,
  onDone,
}: {
  admission: Admission;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const minor = toMinor(amount);
  return (
    <DialogForm
      title="Allow discharge with a balance due"
      action="Allow due"
      disabled={!(minor > 0) || reason.trim().length < 3}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(
          `/api/v1/admissions/${a.id}/discharge/allow-due`,
          { amountMinor: minor, reason },
          { version: a.version },
        );
        await onDone();
      }}
    >
      {(errors) => (
        <>
          <Field label="Amount that may stay due (₹)" error={errors.amountMinor}>
            {(p) => (
              <Input {...p} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            )}
          </Field>
          <Field label="Reason" error={errors.reason}>
            {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ---------------------------------------------------------------------------------------------------- ward set-up
interface ServiceOption extends MasterOption {
  kind?: string;
}

export function WardSetupPage() {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const categories = useBedCategories();
  const departments = useDepartments(branchId);
  const services = useQuery({
    queryKey: ['masters', 'services', 'options'],
    queryFn: () => api.get<Page<ServiceOption>>('/api/v1/masters/services', { limit: 500 }),
  });
  const wards = useQuery({
    queryKey: ['wards', branchId],
    queryFn: () => api.get<{ data: Ward[] }>('/api/v1/wards', { branchId }),
    enabled: !!branchId,
  });
  const beds = useQuery({
    queryKey: ['beds', branchId],
    queryFn: () => api.get<{ data: Bed[] }>('/api/v1/beds', { branchId }),
    enabled: !!branchId,
  });
  const [dialog, setDialog] = useState<
    { kind: 'category'; row?: BedCategory } | { kind: 'ward'; row?: Ward } | { kind: 'bed'; row?: Bed } | null
  >(null);
  const refresh = async () => {
    setDialog(null);
    await Promise.all(
      ['bed-categories', 'wards', 'beds', 'bed-board'].map((k) => qc.invalidateQueries({ queryKey: [k] })),
    );
  };
  const editCategories = access.has('master:edit');
  const editWards = access.has('ward:manage');
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  const bedServices = (services.data?.data ?? []).filter((s) => s.kind === 'bed' && s.isActive);
  return (
    <>
      <PageHeader
        title="Ward set-up"
        description="Bed categories (each priced by a bed service and its tariff), wards and beds."
      />
      <div className="mb-4 w-64">
        <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
      </div>
      <div className="grid gap-4">
        <Card
          title="Bed categories"
          actions={
            editCategories && (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'category' })}>
                Add category
              </Button>
            )
          }
        >
          <Table
            rows={categories.data?.data ?? []}
            rowKey={(c) => c.id}
            empty="No bed categories. Add a service of kind “bed” with a tariff first."
            columns={[
              { header: 'Code', cell: (c) => <span className="font-mono">{c.code}</span> },
              { header: 'Name', cell: (c) => c.name },
              { header: 'Bed service', cell: (c) => `${c.service.name} (${c.service.code})` },
              { header: 'Status', cell: (c) => (c.isActive ? 'Active' : 'Inactive') },
              {
                header: '',
                cell: (c) =>
                  editCategories && (
                    <Button
                      variant="ghost"
                      className="px-2 py-1 text-xs"
                      onClick={() => setDialog({ kind: 'category', row: c })}
                    >
                      Edit
                    </Button>
                  ),
              },
            ]}
          />
        </Card>
        <Card
          title="Wards"
          actions={
            editWards && (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'ward' })}>
                Add ward
              </Button>
            )
          }
        >
          <Table
            rows={wards.data?.data ?? []}
            rowKey={(w) => w.id}
            empty="No wards in this branch."
            columns={[
              { header: 'Code', cell: (w) => <span className="font-mono">{w.code}</span> },
              { header: 'Name', cell: (w) => w.name },
              { header: 'Kind', cell: (w) => (w.kind === 'emergency' ? 'Emergency bays' : 'Inpatient') },
              { header: 'Department', cell: (w) => w.department?.name ?? '—' },
              { header: 'Beds', cell: (w) => w.beds },
              { header: 'Status', cell: (w) => (w.isActive ? 'Active' : 'Closed') },
              {
                header: '',
                cell: (w) =>
                  editWards && (
                    <Button
                      variant="ghost"
                      className="px-2 py-1 text-xs"
                      onClick={() => setDialog({ kind: 'ward', row: w })}
                    >
                      Edit
                    </Button>
                  ),
              },
            ]}
          />
        </Card>
        <Card
          title="Beds"
          actions={
            editWards && (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'bed' })}>
                Add bed
              </Button>
            )
          }
        >
          <Table
            rows={beds.data?.data ?? []}
            rowKey={(b) => b.id}
            empty="No beds in this branch."
            columns={[
              { header: 'Ward', cell: (b) => b.ward.name },
              { header: 'Bed', cell: (b) => <span className="font-mono">{b.code}</span> },
              { header: 'Room', cell: (b) => b.room ?? '—' },
              { header: 'Category', cell: (b) => b.category.name },
              {
                header: 'Status',
                cell: (b) =>
                  b.isActive ? (
                    <Badge tone={BED_STATUS[b.status][1]}>{BED_STATUS[b.status][0]}</Badge>
                  ) : (
                    'Inactive'
                  ),
              },
              {
                header: '',
                cell: (b) =>
                  editWards && (
                    <Button
                      variant="ghost"
                      className="px-2 py-1 text-xs"
                      onClick={() => setDialog({ kind: 'bed', row: b })}
                    >
                      Edit
                    </Button>
                  ),
              },
            ]}
          />
        </Card>
        <FrequenciesCard />
      </div>
      {dialog?.kind === 'category' && (
        <CategoryDialog
          row={dialog.row}
          services={bedServices}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      )}
      {dialog?.kind === 'ward' && (
        <WardDialog
          row={dialog.row}
          branchId={branchId}
          departments={(departments.data?.data ?? []).filter((d) => d.isActive)}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      )}
      {dialog?.kind === 'bed' && (
        <BedSetupDialog
          row={dialog.row}
          wards={(wards.data?.data ?? []).filter((w) => w.isActive)}
          categories={(categories.data?.data ?? []).filter((c) => c.isActive)}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      )}
    </>
  );
}

function ActiveToggle({
  value,
  onChange,
  label,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

function CategoryDialog({
  row,
  services,
  onClose,
  onDone,
}: {
  row?: BedCategory;
  services: ServiceOption[];
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [code, setCode] = useState(row?.code ?? '');
  const [name, setName] = useState(row?.name ?? '');
  const [serviceId, setServiceId] = useState(row?.service.id ?? '');
  const [active, setActive] = useState(row?.isActive ?? true);
  return (
    <DialogForm
      title={row ? `Edit ${row.name}` : 'Add bed category'}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        if (row)
          await api.patch(
            `/api/v1/bed-categories/${row.id}`,
            { name, serviceId, isActive: active },
            row.version,
          );
        else await api.post('/api/v1/bed-categories', { code, name, serviceId });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          {!row && (
            <Field label="Code" error={errors.code}>
              {(p) => <Input {...p} value={code} onChange={(e) => setCode(e.target.value)} />}
            </Field>
          )}
          <Field label="Name" error={errors.name}>
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          <Field label="Bed service (priced by its tariff)" error={errors.serviceId}>
            {(p) => (
              <Select {...p} value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
                <option value="">Choose…</option>
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {row && <ActiveToggle value={active} onChange={setActive} label="Active" />}
        </>
      )}
    </DialogForm>
  );
}

function WardDialog({
  row,
  branchId,
  departments,
  onClose,
  onDone,
}: {
  row?: Ward;
  branchId: string;
  departments: Department[];
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [code, setCode] = useState(row?.code ?? '');
  const [name, setName] = useState(row?.name ?? '');
  const [departmentId, setDepartmentId] = useState(row?.department?.id ?? '');
  const [kind, setKind] = useState<Ward['kind']>(row?.kind ?? 'inpatient');
  const [active, setActive] = useState(row?.isActive ?? true);
  return (
    <DialogForm
      title={row ? `Edit ${row.name}` : 'Add ward'}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        if (row)
          await api.patch(
            `/api/v1/wards/${row.id}`,
            { name, departmentId: departmentId || null, isActive: active },
            row.version,
          );
        else
          await api.post('/api/v1/wards', {
            branchId,
            code,
            name,
            kind,
            departmentId: departmentId || undefined,
          });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          {!row && (
            <Field label="Code" error={errors.code}>
              {(p) => <Input {...p} value={code} onChange={(e) => setCode(e.target.value)} />}
            </Field>
          )}
          <Field label="Name" error={errors.name}>
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          {!row && (
            <Field
              label="Kind"
              error={errors.kind}
              hint="Emergency bays are used by the emergency department and are not offered for admission."
            >
              {(p) => (
                <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as Ward['kind'])}>
                  <option value="inpatient">Inpatient ward</option>
                  <option value="emergency">Emergency bays</option>
                </Select>
              )}
            </Field>
          )}
          <Field
            label="Department (optional)"
            error={errors.departmentId}
            hint="Department-scoped staff, such as nurses, see the wards of their department."
          >
            {(p) => (
              <Select {...p} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                <option value="">None</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {row && <ActiveToggle value={active} onChange={setActive} label="Open" />}
        </>
      )}
    </DialogForm>
  );
}

function BedSetupDialog({
  row,
  wards,
  categories,
  onClose,
  onDone,
}: {
  row?: Bed;
  wards: Ward[];
  categories: BedCategory[];
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [wardId, setWardId] = useState(row?.ward.id ?? '');
  const [code, setCode] = useState(row?.code ?? '');
  const [room, setRoom] = useState(row?.room ?? '');
  const [categoryId, setCategoryId] = useState(row?.category.id ?? '');
  const [active, setActive] = useState(row?.isActive ?? true);
  return (
    <DialogForm
      title={row ? `Edit bed ${row.code}` : 'Add bed'}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        if (row)
          await api.patch(
            `/api/v1/beds/${row.id}`,
            { room: room.trim() || null, categoryId, isActive: active },
            row.version,
          );
        else await api.post('/api/v1/beds', { wardId, code, room: room.trim() || undefined, categoryId });
        await onDone();
      }}
    >
      {(errors) => (
        <>
          {!row && (
            <>
              <Field label="Ward" error={errors.wardId}>
                {(p) => (
                  <Select {...p} value={wardId} onChange={(e) => setWardId(e.target.value)}>
                    <option value="">Choose…</option>
                    {wards.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Bed code" error={errors.code}>
                {(p) => <Input {...p} value={code} onChange={(e) => setCode(e.target.value)} />}
              </Field>
            </>
          )}
          <Field label="Room (optional)" error={errors.room}>
            {(p) => <Input {...p} value={room} onChange={(e) => setRoom(e.target.value)} />}
          </Field>
          <Field label="Category" error={errors.categoryId}>
            {(p) => (
              <Select {...p} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">Choose…</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {row && <ActiveToggle value={active} onChange={setActive} label="Active" />}
        </>
      )}
    </DialogForm>
  );
}

// ---------------------------------------------------------------------------------------------------- reports
const REPORT_LABEL: Record<IpdReportKind, string> = {
  census: 'Census (current inpatients)',
  movement: 'Admissions and discharges',
  occupancy: 'Bed occupancy',
  length_of_stay: 'Length of stay',
};

export function IpdReportsPage() {
  const api = useApi();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [kind, setKind] = useState<IpdReportKind>('census');
  const [to, setTo] = useState(browserToday());
  const [from, setFrom] = useState(addDays(browserToday(), -29));
  const [downloadError, setDownloadError] = useState('');
  const report = useQuery({
    queryKey: ['ipd-report', kind, branchId, from, to],
    queryFn: () => api.get<IpdReport>(`/api/v1/admissions/reports/${kind}`, { branchId, from, to }),
    enabled: !!branchId,
  });
  const download = async () => {
    setDownloadError('');
    try {
      const qs = new URLSearchParams({ branchId, from, to, format: 'csv' });
      const blob = await api.blob(`/api/v1/admissions/reports/${kind}?${qs}`);
      const url = URL.createObjectURL(new Blob([blob], { type: 'text/csv' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `ipd-${kind}-${from}-to-${to}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setDownloadError(errorMessage(err));
    }
  };
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  const r = report.data;
  const cell = (v: string | number | null, type: string) =>
    v === null ? '—' : type === 'percent' ? `${v}%` : type === 'date' ? longDate(String(v)) : String(v);
  return (
    <>
      <PageHeader
        title="IPD reports"
        description="Computed from admission and bed records when you run them."
      />
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          <Field label="Report">
            {(p) => (
              <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as IpdReportKind)}>
                {IPD_REPORTS.map((k) => (
                  <option key={k} value={k}>
                    {REPORT_LABEL[k]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {kind !== 'census' && (
            <>
              <Field label="From">
                {(p) => <Input {...p} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}
              </Field>
              <Field label="To">
                {(p) => <Input {...p} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}
              </Field>
            </>
          )}
          <Button variant="secondary" onClick={download}>
            Download CSV
          </Button>
        </div>
        {downloadError && (
          <div className="mt-3">
            <Alert>{downloadError}</Alert>
          </div>
        )}
      </Card>
      <div className="mt-4">
        <Card title={r?.title}>
          {report.isError && <Alert>{errorMessage(report.error)}</Alert>}
          {report.isLoading && <Loading />}
          {r && (
            <>
              <Table
                rows={r.rows.map((row, i) => ({ ...row, __i: i }))}
                rowKey={(row) => String(row.__i)}
                empty="No rows for this period."
                columns={r.columns.map((c) => ({
                  header: c.label,
                  cell: (row: Record<string, string | number | null>) => cell(row[c.key] ?? null, c.type),
                }))}
              />
              {r.totals && (
                <p className="mt-3 text-sm text-slate-700">
                  {Object.entries(r.totals)
                    .map(([k, v]) => `${r.columns.find((c) => c.key === k)?.label ?? k}: ${v}`)
                    .join(' · ')}
                </p>
              )}
            </>
          )}
        </Card>
      </div>
    </>
  );
}
