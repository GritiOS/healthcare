import type { Appointment, Doctor, Leave, PatientSummary, WaitlistEntry } from '@hms/contracts';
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
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Page, useDepartments } from '../lib/data';
import { addDays, browserToday, dateTimeIn, zonedInstant } from '../lib/time';
import { AppointmentStatus, BranchPicker, useBranchChoice, useScheduleDay, whoFor } from './appointments';
import { PatientPicker } from './patient-picker';

/** Prescribers of the organization; falls back to the doctors working at the branch today. */
function useDoctorOptions(branchId: string) {
  const api = useApi();
  const access = useAccess();
  const all = useQuery({
    queryKey: ['doctors', 'options'],
    queryFn: () => api.get<{ data: Doctor[] }>('/api/v1/doctors'),
    enabled: access.has('master:view'),
  });
  const today = useScheduleDay(access.has('master:view') ? '' : branchId, browserToday());
  if (all.data) return all.data.data.map((d) => ({ id: d.membershipId, name: d.name }));
  return (today.data?.doctors ?? []).map((d) => ({ id: d.doctorId, name: d.name }));
}

// ------------------------------------------------------------------------------------------------ doctor leave
export function DoctorLeavePage() {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const { branches, branchId, setBranchId, loading } = useBranchChoice();
  const tz = useScheduleDay(branchId, browserToday()).data?.timeZone;
  const doctors = useDoctorOptions(branchId);
  const [adding, setAdding] = useState(false);
  const [affected, setAffected] = useState<Appointment[] | null>(null);
  const leaves = useQuery({
    queryKey: ['leaves', branchId],
    queryFn: () =>
      api.get<{ data: Leave[] }>('/api/v1/doctor-leaves', {
        branchId,
        from: new Date(Date.now() - 86_400_000).toISOString(),
      }),
    enabled: !!branchId,
  });
  const cancel = useMutation({
    mutationFn: (l: Leave) => api.post(`/api/v1/doctor-leaves/${l.id}/cancel`, {}, { version: l.version }),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['leaves'] }),
        qc.invalidateQueries({ queryKey: ['schedule'] }),
      ]),
  });
  const canEdit = access.has('schedule:edit');
  if (loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Doctor leave"
        description="Leave and blocked time close the doctor's slots. Existing appointments are listed so you can move them; nothing is cancelled automatically."
        actions={canEdit && <Button onClick={() => setAdding(true)}>Add leave or block</Button>}
      />
      <Card>
        <div className="mb-4 w-56">
          <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
        </div>
        {cancel.isError && <Alert>{errorMessage(cancel.error)}</Alert>}
        {!leaves.data || !tz ? (
          <Loading />
        ) : (
          <Table
            rows={leaves.data.data}
            rowKey={(l) => l.id}
            empty="No current or upcoming leave."
            columns={[
              { header: 'Doctor', cell: (l) => l.doctor.name },
              { header: 'Type', cell: (l) => (l.kind === 'leave' ? 'Leave' : 'Blocked time') },
              { header: 'From', cell: (l) => dateTimeIn(l.startsAt, tz) },
              { header: 'To', cell: (l) => dateTimeIn(l.endsAt, tz) },
              { header: 'Where', cell: (l) => l.branch?.name ?? 'All branches' },
              { header: 'Reason', cell: (l) => l.reason },
              {
                header: '',
                cell: (l) =>
                  canEdit && (
                    <Button
                      variant="secondary"
                      className="px-2 py-1 text-xs"
                      onClick={() => cancel.mutate(l)}
                    >
                      Cancel leave
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Card>
      <Dialog open={adding} title="Add leave or blocked time" onClose={() => setAdding(false)}>
        {adding && tz && (
          <LeaveForm
            branchId={branchId}
            tz={tz}
            doctors={doctors}
            onDone={(list) => {
              setAdding(false);
              if (list?.length) setAffected(list);
            }}
          />
        )}
      </Dialog>
      <Dialog open={!!affected} title="Appointments inside the leave" onClose={() => setAffected(null)} wide>
        {affected && tz && (
          <div className="grid gap-3">
            <Alert tone="warning">
              These appointments were not cancelled. Open each one on the Appointments page to move or cancel
              it.
            </Alert>
            <Table
              rows={affected}
              rowKey={(a) => a.id}
              columns={[
                { header: 'When', cell: (a) => dateTimeIn(a.startsAt, tz) },
                { header: 'For', cell: (a) => whoFor(a) },
                { header: 'Number', cell: (a) => a.number },
                { header: 'Status', cell: (a) => <AppointmentStatus status={a.status} /> },
              ]}
            />
            <div>
              <Link to="/appointments" className="text-sm font-medium text-teal-700 underline">
                Go to appointments
              </Link>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}

function LeaveForm({
  branchId,
  tz,
  doctors,
  onDone,
}: {
  branchId: string;
  tz: string;
  doctors: { id: string; name: string }[];
  onDone: (affected?: Appointment[]) => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const today = browserToday();
  const [v, setV] = useState({
    doctorId: doctors[0]?.id ?? '',
    kind: 'leave' as 'leave' | 'block',
    everywhere: true,
    fromDate: today,
    fromTime: '00:00',
    toDate: today,
    toTime: '23:59',
    reason: '',
  });
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));
  const save = useMutation({
    mutationFn: () =>
      api.post<{ leave: Leave; affected: Appointment[] }>('/api/v1/doctor-leaves', {
        doctorId: v.doctorId,
        branchId: v.everywhere ? undefined : branchId,
        kind: v.kind,
        startsAt: zonedInstant(v.fromDate, v.fromTime, tz).toISOString(),
        endsAt: zonedInstant(v.toDate, v.toTime, tz).toISOString(),
        reason: v.reason,
      }),
    onSuccess: async (r) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['leaves'] }),
        qc.invalidateQueries({ queryKey: ['schedule'] }),
      ]);
      onDone(r.affected);
    },
  });
  return (
    <div className="grid gap-4">
      <Field label="Doctor">
        {(f) => (
          <Select {...f} value={v.doctorId} onChange={(e) => set({ doctorId: e.target.value })}>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Type">
        {(f) => (
          <Select {...f} value={v.kind} onChange={(e) => set({ kind: e.target.value as 'leave' | 'block' })}>
            <option value="leave">Leave</option>
            <option value="block">Blocked time (meeting, ward round…)</option>
          </Select>
        )}
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={v.everywhere}
          onChange={(e) => set({ everywhere: e.target.checked })}
        />
        At every branch where the doctor works
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="From date">
          {(f) => (
            <Input
              {...f}
              type="date"
              value={v.fromDate}
              onChange={(e) => set({ fromDate: e.target.value })}
            />
          )}
        </Field>
        <Field label="From time">
          {(f) => (
            <Input
              {...f}
              type="time"
              value={v.fromTime}
              onChange={(e) => set({ fromTime: e.target.value })}
            />
          )}
        </Field>
        <Field label="To date">
          {(f) => (
            <Input {...f} type="date" value={v.toDate} onChange={(e) => set({ toDate: e.target.value })} />
          )}
        </Field>
        <Field label="To time">
          {(f) => (
            <Input {...f} type="time" value={v.toTime} onChange={(e) => set({ toTime: e.target.value })} />
          )}
        </Field>
      </div>
      <Field label="Reason">
        {(f) => <Input {...f} value={v.reason} onChange={(e) => set({ reason: e.target.value })} />}
      </Field>
      {save.isError && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button
          busy={save.isPending}
          disabled={!v.doctorId || v.reason.trim().length < 3}
          onClick={() => save.mutate()}
        >
          Save
        </Button>
        <Button variant="secondary" onClick={() => onDone()}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ waitlist
export function WaitlistPage() {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const { branches, branchId, setBranchId, loading } = useBranchChoice();
  const [status, setStatus] = useState<'waiting' | 'booked' | 'cancelled'>('waiting');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<WaitlistEntry | null>(null);
  const [reason, setReason] = useState('');
  const list = useQuery({
    queryKey: ['waitlist', branchId, status],
    queryFn: () => api.get<{ data: WaitlistEntry[] }>('/api/v1/waitlist', { branchId, status }),
    enabled: !!branchId,
  });
  const remove = useMutation({
    mutationFn: () =>
      api.post(`/api/v1/waitlist/${removing!.id}/cancel`, { reason }, { version: removing!.version }),
    onSuccess: async () => {
      setRemoving(null);
      setReason('');
      await qc.invalidateQueries({ queryKey: ['waitlist'] });
    },
  });
  const canBook = access.has('appointment:book');
  if (loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Waitlist"
        description="Patients who want an earlier slot. When a slot frees up, book it from the Appointments page; the entry closes when you book."
        actions={canBook && <Button onClick={() => setAdding(true)}>Add to waitlist</Button>}
      />
      <Card>
        <div className="mb-4 flex flex-wrap gap-3">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          <div className="w-44">
            <Field label="Show">
              {(f) => (
                <Select {...f} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
                  <option value="waiting">Waiting</option>
                  <option value="booked">Booked</option>
                  <option value="cancelled">Removed</option>
                </Select>
              )}
            </Field>
          </div>
        </div>
        {!list.data ? (
          <Loading />
        ) : (
          <Table
            rows={list.data.data}
            rowKey={(w) => w.id}
            empty="Nobody is waiting."
            columns={[
              {
                header: 'Patient',
                cell: (w) => (
                  <Link
                    to="/patients/$id"
                    params={{ id: w.patient.id }}
                    className="text-teal-700 hover:underline"
                  >
                    {w.patient.name}
                  </Link>
                ),
              },
              { header: 'Mobile', cell: (w) => w.patient.mobile ?? '—' },
              { header: 'Doctor or department', cell: (w) => w.doctor?.name ?? w.department?.name ?? '—' },
              { header: 'Dates', cell: (w) => `${w.earliestDate} to ${w.latestDate}` },
              { header: 'Notes', cell: (w) => w.notes ?? w.closeReason ?? '—' },
              {
                header: '',
                cell: (w) =>
                  canBook &&
                  w.status === 'waiting' && (
                    <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setRemoving(w)}>
                      Remove
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Card>
      <Dialog open={adding} title="Add to waitlist" onClose={() => setAdding(false)} wide>
        {adding && <WaitlistForm branchId={branchId} onDone={() => setAdding(false)} />}
      </Dialog>
      <Dialog open={!!removing} title="Remove from waitlist" onClose={() => setRemoving(null)}>
        <div className="grid gap-3">
          <Field label="Reason">
            {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          {remove.isError && <Alert>{errorMessage(remove.error)}</Alert>}
          <div className="flex gap-2">
            <Button
              variant="danger"
              busy={remove.isPending}
              disabled={reason.trim().length < 3}
              onClick={() => remove.mutate()}
            >
              Remove
            </Button>
            <Button variant="secondary" onClick={() => setRemoving(null)}>
              Cancel
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

function WaitlistForm({ branchId, onDone }: { branchId: string; onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const doctors = useDoctorOptions(branchId);
  const departments = useDepartments(branchId);
  const today = browserToday();
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [target, setTarget] = useState('');
  const [earliestDate, setEarliest] = useState(today);
  const [latestDate, setLatest] = useState(addDays(today, 7));
  const [notes, setNotes] = useState('');
  const save = useMutation({
    mutationFn: () => {
      const [kind, id] = target.split(':');
      return api.post('/api/v1/waitlist', {
        branchId,
        patientId: patient!.id,
        doctorId: kind === 'doctor' ? id : undefined,
        departmentId: kind === 'department' ? id : undefined,
        earliestDate,
        latestDate,
        notes: notes.trim() || undefined,
      });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['waitlist'] });
      onDone();
    },
  });
  return (
    <div className="grid gap-4">
      <PatientPicker selected={patient} onSelect={setPatient} />
      <Field label="Doctor or department">
        {(f) => (
          <Select {...f} value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Choose…</option>
            <optgroup label="Doctors">
              {doctors.map((d) => (
                <option key={d.id} value={`doctor:${d.id}`}>
                  {d.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Departments (any doctor)">
              {(departments.data?.data ?? []).map((d) => (
                <option key={d.id} value={`department:${d.id}`}>
                  {d.name}
                </option>
              ))}
            </optgroup>
          </Select>
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Earliest date">
          {(f) => (
            <Input {...f} type="date" value={earliestDate} onChange={(e) => setEarliest(e.target.value)} />
          )}
        </Field>
        <Field label="Latest date">
          {(f) => <Input {...f} type="date" value={latestDate} onChange={(e) => setLatest(e.target.value)} />}
        </Field>
      </div>
      <Field label="Notes (optional)">
        {(f) => <Input {...f} value={notes} onChange={(e) => setNotes(e.target.value)} />}
      </Field>
      {save.isError && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button busy={save.isPending} disabled={!patient || !target} onClick={() => save.mutate()}>
          Add to waitlist
        </Button>
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ notifications
interface NotificationEntry {
  id: string;
  channel: string;
  template: string;
  recipient: string;
  scheduledFor: string;
  status: 'pending' | 'sent' | 'failed' | 'skipped' | 'cancelled';
  skipReason: string | null;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
}

const TEMPLATE_LABEL: Record<string, string> = {
  'appointment.booked': 'Appointment booked',
  'appointment.requested': 'Online request received',
  'appointment.confirmed': 'Appointment confirmed',
  'appointment.rescheduled': 'Appointment moved',
  'appointment.cancelled': 'Appointment cancelled',
  'appointment.reminder': 'Reminder',
};
const SKIP_LABEL: Record<string, string> = {
  channel_not_configured: 'Channel not set up yet',
  quota_exhausted: 'Monthly email allowance used up',
  no_longer_applies: 'No longer applies',
};
const NOTIFICATION_TONE = {
  pending: 'info',
  sent: 'success',
  failed: 'danger',
  skipped: 'warning',
  cancelled: 'neutral',
} as const;

/** Delivery log: what was sent to patients, with masked addresses (R8-5, R8-6). */
export function NotificationsPage() {
  const api = useApi();
  const [status, setStatus] = useState('');
  const log = useInfiniteQuery({
    queryKey: ['notifications', status],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<Page<NotificationEntry>>('/api/v1/notifications', {
        status: status || undefined,
        cursor: pageParam,
      }),
    getNextPageParam: (last) => last.page.nextCursor ?? undefined,
  });
  const local = (iso: string) =>
    new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  return (
    <>
      <PageHeader
        title="Patient messages"
        description="Appointment emails sent to patients. SMS and WhatsApp will be added later; until then those messages are recorded as skipped."
      />
      <Card>
        <div className="mb-4 w-44">
          <Field label="Status">
            {(f) => (
              <Select {...f} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All</option>
                <option value="pending">Pending</option>
                <option value="sent">Sent</option>
                <option value="failed">Failed</option>
                <option value="skipped">Skipped</option>
                <option value="cancelled">Cancelled</option>
              </Select>
            )}
          </Field>
        </div>
        {log.isError && <Alert>{errorMessage(log.error)}</Alert>}
        {!log.data ? (
          <Loading />
        ) : (
          <>
            <Table
              rows={log.data.pages.flatMap((p) => p.data)}
              rowKey={(n) => n.id}
              empty="No messages yet."
              columns={[
                { header: 'Due', cell: (n) => local(n.scheduledFor) },
                { header: 'Message', cell: (n) => TEMPLATE_LABEL[n.template] ?? n.template },
                { header: 'Channel', cell: (n) => n.channel.toUpperCase() },
                { header: 'To', cell: (n) => <span className="font-mono text-xs">{n.recipient}</span> },
                {
                  header: 'Status',
                  cell: (n) => (
                    <span className="flex flex-wrap gap-1">
                      <Badge tone={NOTIFICATION_TONE[n.status]}>{n.status}</Badge>
                      {n.skipReason && (
                        <span className="text-xs text-slate-600">
                          {SKIP_LABEL[n.skipReason] ?? n.skipReason}
                        </span>
                      )}
                      {n.status === 'failed' && n.lastError && (
                        <span className="text-xs text-red-700">{n.lastError}</span>
                      )}
                    </span>
                  ),
                },
                { header: 'Sent', cell: (n) => (n.sentAt ? local(n.sentAt) : '—') },
              ]}
            />
            {log.hasNextPage && (
              <div className="mt-3">
                <Button
                  variant="secondary"
                  busy={log.isFetchingNextPage}
                  onClick={() => void log.fetchNextPage()}
                >
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}
