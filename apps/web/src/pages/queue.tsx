import type { PatientSummary, QueueEntry } from '@hms/contracts';
import {
  Alert,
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
  Table,
  useAccess,
  useApi,
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { browserToday, timeIn } from '../lib/time';
import { BranchPicker, useBranchChoice, useScheduleDay } from './appointments';
import { PatientPicker } from './patient-picker';
import { useVisitTypes } from './visits';

interface QueueResponse {
  date: string;
  order: 'arrival' | 'appointments_first';
  data: QueueEntry[];
}

const STATUS: Record<QueueEntry['status'], [string, 'neutral' | 'success' | 'warning' | 'info']> = {
  waiting: ['Waiting', 'info'],
  called: ['Called', 'warning'],
  completed: ['Seen', 'success'],
  left: ['Left', 'neutral'],
  transferred: ['Moved to another doctor', 'neutral'],
};

const SOURCE: Record<QueueEntry['source'], string> = {
  appointment: 'Appointment',
  walk_in: 'Walk-in',
  referral: 'Referral',
  transfer: 'Moved from another doctor',
};

/** Today's tokens per doctor (R8-4). Each token has a visit (Phase 09); the waiting-room board is /queue-display. */
export function QueuePage() {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [doctorId, setDoctorId] = useState('');
  const [walkIn, setWalkIn] = useState(false);
  const [actionError, setActionError] = useState('');
  const queue = useQuery({
    queryKey: ['queue', branchId, doctorId],
    queryFn: () => api.get<QueueResponse>('/api/v1/queue', { branchId, doctorId: doctorId || undefined }),
    enabled: !!branchId,
    refetchInterval: 15_000,
  });
  const doctors = useScheduleDay(branchId, queue.data?.date ?? browserToday());
  const tz = doctors.data?.timeZone;
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: string }) =>
      api.post<QueueEntry>(`/api/v1/queue/${id}/${action}`),
    onSuccess: async () => {
      setActionError('');
      await qc.invalidateQueries({ queryKey: ['queue'] });
      await qc.invalidateQueries({ queryKey: ['appointments'] });
      await qc.invalidateQueries({ queryKey: ['visit'] });
    },
    onError: (err) => setActionError(errorMessage(err)),
  });
  const canManage = access.has('queue:manage');
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  const rows = [...(queue.data?.data ?? [])].sort((a, b) => {
    const pa = a.position ?? Number.MAX_SAFE_INTEGER;
    const pb = b.position ?? Number.MAX_SAFE_INTEGER;
    return pa !== pb ? pa - pb : a.token - b.token;
  });
  return (
    <>
      <PageHeader
        title="Queue"
        description="Tokens for today, per doctor. Checked-in appointments and walk-ins join the queue here."
        actions={
          <span className="flex gap-2">
            {access.has('encounter:view') && branchId && (
              <a
                href={`/queue-display?branchId=${branchId}`}
                target="_blank"
                rel="noreferrer"
                className="rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
              >
                Open display board
              </a>
            )}
            {canManage && (
              <Button onClick={() => setWalkIn(true)} disabled={!branchId}>
                Add walk-in
              </Button>
            )}
          </span>
        }
      />
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          <div className="w-56">
            <Field label="Doctor">
              {(f) => (
                <Select {...f} value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
                  <option value="">All doctors</option>
                  {(doctors.data?.doctors ?? []).map((d) => (
                    <option key={d.doctorId} value={d.doctorId}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          {queue.data && (
            <p className="pb-2 text-sm text-slate-600">
              Order: {queue.data.order === 'arrival' ? 'by arrival' : 'appointments first, then walk-ins'};
              priority patients go first.
            </p>
          )}
        </div>
      </Card>
      <div className="mt-4">
        {actionError && <Alert>{actionError}</Alert>}
        {queue.isError && <Alert>{errorMessage(queue.error)}</Alert>}
        {!queue.data ? (
          <Loading />
        ) : (
          <Card>
            <Table
              rows={rows}
              rowKey={(e) => e.id}
              empty="Nobody is in the queue yet."
              columns={[
                { header: 'Position', cell: (e) => e.position ?? '—' },
                {
                  header: 'Token',
                  cell: (e) => <span className="font-mono text-lg font-semibold">{e.token}</span>,
                },
                {
                  header: 'Patient',
                  cell: (e) => (
                    <Link
                      to="/patients/$id"
                      params={{ id: e.patient.id }}
                      className="text-teal-700 hover:underline"
                    >
                      {e.patient.name}
                    </Link>
                  ),
                },
                {
                  header: 'Visit',
                  cell: (e) =>
                    e.encounterId ? (
                      <Link
                        to="/visits/$id"
                        params={{ id: e.encounterId }}
                        className="text-teal-700 hover:underline"
                      >
                        Open
                      </Link>
                    ) : (
                      '—'
                    ),
                },
                { header: 'Doctor', cell: (e) => e.doctor.name },
                {
                  header: 'Type',
                  cell: (e) =>
                    e.appointmentStartsAt && tz
                      ? `Appointment ${timeIn(e.appointmentStartsAt, tz)}`
                      : SOURCE[e.source],
                },
                {
                  header: 'Status',
                  cell: (e) => (
                    <span className="flex flex-wrap gap-1">
                      <Badge tone={STATUS[e.status][1]}>{STATUS[e.status][0]}</Badge>
                      {e.priority && <Badge tone="danger">Priority: {e.priorityReason}</Badge>}
                      {e.callCount > 1 && <Badge>Called {e.callCount}×</Badge>}
                    </span>
                  ),
                },
                {
                  header: 'Actions',
                  cell: (e) =>
                    canManage && (
                      <span className="flex flex-wrap gap-1">
                        {(e.status === 'waiting' || e.status === 'called') && (
                          <QueueButton
                            label={e.status === 'called' ? 'Call again' : 'Call'}
                            onClick={() => act.mutate({ id: e.id, action: 'call' })}
                          />
                        )}
                        {e.status === 'called' && !e.encounterId && (
                          <QueueButton
                            label="Seen"
                            onClick={() => act.mutate({ id: e.id, action: 'complete' })}
                          />
                        )}
                        {(e.status === 'waiting' || e.status === 'called') && (
                          <QueueButton
                            label="Left"
                            onClick={() => act.mutate({ id: e.id, action: 'left' })}
                          />
                        )}
                        {e.status === 'left' && (
                          <QueueButton
                            label="Returned"
                            onClick={() => act.mutate({ id: e.id, action: 'return' })}
                          />
                        )}
                      </span>
                    ),
                },
              ]}
            />
          </Card>
        )}
      </div>
      <Dialog open={walkIn} title="Add walk-in" onClose={() => setWalkIn(false)} wide>
        {walkIn && (
          <WalkInForm
            branchId={branchId}
            doctors={(doctors.data?.doctors ?? []).map((d) => ({ id: d.doctorId, name: d.name }))}
            onDone={() => setWalkIn(false)}
          />
        )}
      </Dialog>
    </>
  );
}

function QueueButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="secondary" className="px-2 py-1 text-xs" onClick={onClick}>
      {label}
    </Button>
  );
}

function WalkInForm({
  branchId,
  doctors,
  onDone,
}: {
  branchId: string;
  doctors: { id: string; name: string }[];
  onDone: () => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const [chosenDoctor, setDoctorId] = useState('');
  // The doctor list can arrive after the dialog opens: default to the first doctor until one is chosen.
  const doctorId = chosenDoctor || doctors[0]?.id || '';
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [priority, setPriority] = useState(false);
  const [reason, setReason] = useState('');
  const [visitReason, setVisitReason] = useState('');
  const visitTypes = useVisitTypes();
  const [visitTypeId, setVisitTypeId] = useState('');
  const add = useMutation({
    mutationFn: () =>
      api.post<QueueEntry>('/api/v1/queue/walk-in', {
        branchId,
        doctorId,
        patientId: patient!.id,
        priority: priority ? { reason } : undefined,
        visitTypeId: visitTypeId || undefined,
        reason: visitReason.trim() || undefined,
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['queue'] });
      onDone();
    },
  });
  if (!doctors.length) return <Alert tone="info">No doctor works at this branch today.</Alert>;
  return (
    <div className="grid gap-4">
      <Field label="Doctor">
        {(f) => (
          <Select {...f} value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <PatientPicker selected={patient} onSelect={setPatient} />
      <Field label="Visit type (sets the consultation fee)">
        {(f) => (
          <Select {...f} value={visitTypeId} onChange={(e) => setVisitTypeId(e.target.value)}>
            <option value="">No visit type (no fee)</option>
            {(visitTypes.data ?? []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Reason for visit (optional, shown to the doctor)">
        {(f) => <Input {...f} value={visitReason} onChange={(e) => setVisitReason(e.target.value)} />}
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={priority} onChange={(e) => setPriority(e.target.checked)} />
        Priority (reason required)
      </label>
      {priority && (
        <Field label="Priority reason">
          {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      )}
      {add.isError && <Alert>{errorMessage(add.error)}</Alert>}
      <div className="flex gap-2">
        <Button
          busy={add.isPending}
          disabled={!patient || !doctorId || (priority && reason.trim().length < 3)}
          onClick={() => add.mutate()}
        >
          Issue token
        </Button>
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
