import type { Appointment, PatientSummary, ScheduleDay, Slot } from '@hms/contracts';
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
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { Page, useBranches } from '../lib/data';
import { addDays, browserToday, dateIn, dateTimeIn, longDate, startOfDay, timeIn } from '../lib/time';
import { PatientPicker } from './patient-picker';

export const APPOINTMENT_STATUS: Record<
  Appointment['status'],
  [string, 'neutral' | 'success' | 'warning' | 'danger' | 'info']
> = {
  requested: ['Requested', 'warning'],
  booked: ['Booked', 'info'],
  checked_in: ['Checked in', 'success'],
  fulfilled: ['Seen', 'success'],
  cancelled: ['Cancelled', 'neutral'],
  no_show: ['No-show', 'danger'],
  rescheduled: ['Rescheduled', 'neutral'],
};
export const SOURCE_LABEL: Record<Appointment['source'], string> = {
  desk: 'Front desk',
  phone: 'Phone',
  online: 'Online',
};

export function AppointmentStatus({ status }: { status: Appointment['status'] }) {
  const [label, tone] = APPOINTMENT_STATUS[status];
  return <Badge tone={tone}>{label}</Badge>;
}

export const whoFor = (a: Appointment) =>
  a.patient ? a.patient.name : a.requester ? `${a.requester.name} (not linked)` : '—';

const fieldErrors = (err: unknown) => (err instanceof ApiError ? err.fieldErrors() : {});

/** Branch picker state shared by the scheduling pages; defaults to the first branch the user can see. */
export function useBranchChoice() {
  const branches = useBranches();
  const list = (branches.data?.data ?? []).filter((b) => b.isActive);
  const [branchId, setBranchId] = useState('');
  useEffect(() => {
    if (!branchId && list[0]) setBranchId(list[0].id);
  }, [branchId, list]);
  return { branches: list, branchId, setBranchId, loading: branches.isLoading, error: branches.error };
}

export function BranchPicker({
  branches,
  value,
  onChange,
}: {
  branches: { id: string; name: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <Field label="Branch">
      {(f) => (
        <Select {...f} value={value} onChange={(e) => onChange(e.target.value)}>
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

export function useScheduleDay(branchId: string, date: string, doctorId?: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['schedule', branchId, date, doctorId ?? 'all'],
    queryFn: () => api.get<ScheduleDay>('/api/v1/schedule/day', { branchId, date, doctorId }),
    enabled: !!branchId && !!date,
  });
}

function useDayAppointments(branchId: string, date: string, tz: string | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: ['appointments', 'day', branchId, date],
    queryFn: () =>
      api.get<Page<Appointment>>('/api/v1/appointments', {
        branchId,
        from: startOfDay(date, tz!).toISOString(),
        to: startOfDay(addDays(date, 1), tz!).toISOString(),
        limit: 200,
      }),
    enabled: !!branchId && !!tz,
  });
}

function invalidateScheduling(qc: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: ['appointments'] }),
    qc.invalidateQueries({ queryKey: ['schedule'] }),
    qc.invalidateQueries({ queryKey: ['queue'] }),
    qc.invalidateQueries({ queryKey: ['waitlist'] }),
  ]);
}

// ------------------------------------------------------------------------------------------------ calendar page
export function AppointmentsPage() {
  const access = useAccess();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [date, setDate] = useState(browserToday());
  const [doctorId, setDoctorId] = useState('');
  const schedule = useScheduleDay(branchId, date);
  const tz = schedule.data?.timeZone;
  const appts = useDayAppointments(branchId, date, tz);
  const [booking, setBooking] = useState<{
    doctorId: string;
    doctorName: string;
    slot: Slot;
    full: boolean;
  } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const canBook = access.has('appointment:book');

  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  if (!branches.length) return <Alert tone="info">You have no branch to schedule for.</Alert>;
  const doctors = (schedule.data?.doctors ?? []).filter((d) => !doctorId || d.doctorId === doctorId);
  const byDoctor = new Map<string, Appointment[]>();
  for (const a of appts.data?.data ?? [])
    byDoctor.set(a.doctor.id, [...(byDoctor.get(a.doctor.id) ?? []), a]);
  return (
    <>
      <PageHeader
        title="Appointments"
        description="Book, move and check in appointments. Times are shown in the branch's time zone."
      />
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          <div className="w-44">
            <Field label="Date">
              {(f) => (
                <Input
                  {...f}
                  type="date"
                  value={date}
                  onChange={(e) => e.target.value && setDate(e.target.value)}
                />
              )}
            </Field>
          </div>
          <div className="w-56">
            <Field label="Doctor">
              {(f) => (
                <Select {...f} value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
                  <option value="">All doctors</option>
                  {(schedule.data?.doctors ?? []).map((d) => (
                    <option key={d.doctorId} value={d.doctorId}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setDate(addDays(date, -1))} aria-label="Previous day">
              ←
            </Button>
            <Button variant="secondary" onClick={() => setDate(tz ? dateIn(new Date(), tz) : browserToday())}>
              Today
            </Button>
            <Button variant="secondary" onClick={() => setDate(addDays(date, 1))} aria-label="Next day">
              →
            </Button>
          </div>
        </div>
      </Card>
      <h2 className="mt-6 mb-3 text-lg font-semibold text-slate-900">{longDate(date)}</h2>
      {schedule.isError && <Alert>{errorMessage(schedule.error)}</Alert>}
      {schedule.data?.holiday && (
        <Alert tone="warning">The branch is closed: {schedule.data.holiday.name}.</Alert>
      )}
      {!schedule.data ? (
        <Loading />
      ) : doctors.length === 0 ? (
        <Alert tone="info">No doctor works at this branch on this day.</Alert>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {doctors.map((d) => {
            const list = byDoctor.get(d.doctorId) ?? [];
            return (
              <Card key={d.doctorId} title={d.name}>
                {d.sessions.map((s) => (
                  <p key={s.startsAt} className="mb-1 text-xs text-slate-500">
                    Session {timeIn(s.startsAt, tz!)}–{timeIn(s.endsAt, tz!)} · overbooked {s.overbooked} of{' '}
                    {s.overbookLimit}
                  </p>
                ))}
                {d.leaves.map((l) => (
                  <p key={l.id} className="mb-1 text-xs text-amber-800">
                    {l.kind === 'leave' ? 'On leave' : 'Blocked'} {timeIn(l.startsAt, tz!)}–
                    {timeIn(l.endsAt, tz!)}: {l.reason}
                  </p>
                ))}
                <ul className="mt-2 divide-y divide-slate-100" aria-label={`Slots of ${d.name}`}>
                  {d.slots.map((slot) => {
                    const here = list.filter(
                      (a) => +new Date(a.startsAt) === +new Date(slot.startsAt) && a.status !== 'rescheduled',
                    );
                    const full = !slot.available && slot.unavailableReason === null;
                    return (
                      <li key={slot.startsAt} className="flex items-center gap-3 py-1.5">
                        <span className="w-20 shrink-0 font-mono text-sm text-slate-700">
                          {timeIn(slot.startsAt, tz!)}
                        </span>
                        <span className="flex flex-1 flex-wrap gap-1.5">
                          {here.map((a) => (
                            <button
                              key={a.id}
                              type="button"
                              onClick={() => setOpenId(a.id)}
                              className="inline-flex items-center gap-1.5 rounded-md bg-slate-50 px-2 py-1 text-left text-sm ring-1 ring-slate-200 hover:bg-teal-50"
                            >
                              <span className="font-medium">{whoFor(a)}</span>
                              <AppointmentStatus status={a.status} />
                              {a.overbooked && <Badge tone="warning">Overbooked</Badge>}
                              {a.token && <Badge tone="success">Token {a.token.number}</Badge>}
                            </button>
                          ))}
                          {slot.unavailableReason === 'leave' && <Badge>Leave</Badge>}
                          {slot.unavailableReason === 'block' && <Badge>Blocked</Badge>}
                        </span>
                        {canBook && slot.unavailableReason === null && (
                          <Button
                            variant={full ? 'ghost' : 'secondary'}
                            className="shrink-0 px-2 py-1 text-xs"
                            onClick={() =>
                              setBooking({ doctorId: d.doctorId, doctorName: d.name, slot, full })
                            }
                          >
                            {full ? 'Overbook' : 'Book'}
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </Card>
            );
          })}
        </div>
      )}
      <RequestsCard branchId={branchId} tz={tz} onOpen={setOpenId} />
      <OnlineBookingLink />
      <Dialog open={!!booking} title="Book appointment" onClose={() => setBooking(null)} wide>
        {booking && tz && (
          <BookForm
            branchId={branchId}
            tz={tz}
            target={booking}
            onDone={(id) => {
              setBooking(null);
              if (id) setOpenId(id);
            }}
          />
        )}
      </Dialog>
      <Dialog open={!!openId} title="Appointment" onClose={() => setOpenId(null)} wide>
        {openId && <AppointmentDetail id={openId} onClose={() => setOpenId(null)} />}
      </Dialog>
    </>
  );
}

/** The organization's public booking page, to share with patients (R8-2). */
function OnlineBookingLink() {
  const api = useApi();
  const [copied, setCopied] = useState(false);
  const link = useQuery({
    queryKey: ['online-booking-link'],
    queryFn: () => api.get<{ url: string; featureEnabled: boolean }>('/api/v1/schedule/online-booking-link'),
    staleTime: Infinity,
  });
  if (!link.data) return null;
  return (
    <div className="mt-6">
      <Card title="Online booking page">
        {link.data.featureEnabled ? (
          <div className="grid gap-2 text-sm text-slate-700">
            <p className="flex flex-wrap items-center gap-2">
              <a
                href={link.data.url}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-teal-700 underline"
              >
                {link.data.url}
              </a>
              <Button
                variant="secondary"
                className="px-2 py-1 text-xs"
                onClick={() => void navigator.clipboard?.writeText(link.data.url).then(() => setCopied(true))}
              >
                {copied ? 'Copied' : 'Copy link'}
              </Button>
            </p>
            <p className="text-slate-600">
              Patients see a branch once “Show this branch on the public online booking page” is on in
              Settings, and a doctor once their profile on the Doctors page allows online booking.
            </p>
          </div>
        ) : (
          <p className="text-sm text-slate-600">Online booking is not included in your current plan.</p>
        )}
      </Card>
    </div>
  );
}

/** Online requests waiting for confirmation (R8-2 with auto-confirm off). */
function RequestsCard({
  branchId,
  tz,
  onOpen,
}: {
  branchId: string;
  tz?: string;
  onOpen: (id: string) => void;
}) {
  const api = useApi();
  const requests = useQuery({
    queryKey: ['appointments', 'requested', branchId],
    queryFn: () => api.get<Page<Appointment>>('/api/v1/appointments', { branchId, status: 'requested' }),
    enabled: !!branchId,
  });
  if (!requests.data?.data.length || !tz) return null;
  return (
    <div className="mt-6">
      <Card title="Online requests to confirm">
        <Table
          rows={requests.data.data}
          rowKey={(a) => a.id}
          columns={[
            { header: 'When', cell: (a) => dateTimeIn(a.startsAt, tz) },
            { header: 'Doctor', cell: (a) => a.doctor.name },
            { header: 'For', cell: (a) => whoFor(a) },
            {
              header: '',
              cell: (a) => (
                <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => onOpen(a.id)}>
                  Open
                </Button>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ book
function BookForm({
  branchId,
  tz,
  target,
  onDone,
}: {
  branchId: string;
  tz: string;
  target: { doctorId: string; doctorName: string; slot: Slot; full: boolean };
  onDone: (createdId?: string) => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const [source, setSource] = useState<'desk' | 'phone'>('desk');
  const [notes, setNotes] = useState('');
  const [overbookReason, setOverbookReason] = useState('');
  const [error, setError] = useState('');
  const book = useMutation({
    mutationFn: () =>
      api.post<Appointment>('/api/v1/appointments', {
        branchId,
        doctorId: target.doctorId,
        patientId: patient!.id,
        startsAt: target.slot.startsAt,
        source,
        notes: notes.trim() || undefined,
        overbook: target.full ? { reason: overbookReason } : undefined,
      }),
    onSuccess: async (a) => {
      await invalidateScheduling(qc);
      onDone(a.id);
    },
    onError: (err) => setError(Object.values(fieldErrors(err))[0] ?? errorMessage(err)),
  });
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">
        <span className="font-medium">{target.doctorName}</span> · {dateTimeIn(target.slot.startsAt, tz)}
      </p>
      {target.full && (
        <Alert tone="warning">
          This slot is full. Overbooking needs a reason and counts against the session's overbooking limit.
        </Alert>
      )}
      <PatientPicker selected={patient} onSelect={setPatient} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Booked by">
          {(f) => (
            <Select {...f} value={source} onChange={(e) => setSource(e.target.value as 'desk' | 'phone')}>
              <option value="desk">Front desk</option>
              <option value="phone">Phone</option>
            </Select>
          )}
        </Field>
        <Field label="Notes (optional, no clinical details)">
          {(f) => <Input {...f} value={notes} onChange={(e) => setNotes(e.target.value)} />}
        </Field>
        {target.full && (
          <Field label="Reason for overbooking">
            {(f) => (
              <Input {...f} value={overbookReason} onChange={(e) => setOverbookReason(e.target.value)} />
            )}
          </Field>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <Button
          busy={book.isPending}
          disabled={!patient || (target.full && overbookReason.trim().length < 3)}
          onClick={() => {
            setError('');
            book.mutate();
          }}
        >
          Book appointment
        </Button>
        <Button variant="secondary" onClick={() => onDone()}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ detail
type Mode = null | 'reschedule' | 'cancel' | 'reject' | 'checkin' | 'link' | 'notes';

export function AppointmentDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const [mode, setMode] = useState<Mode>(null);
  const [error, setError] = useState('');
  const appt = useQuery({
    queryKey: ['appointments', 'one', id],
    queryFn: () => api.get<Appointment>(`/api/v1/appointments/${id}`),
  });
  const schedule = useScheduleDay(
    appt.data?.branch.id ?? '',
    appt.data ? appt.data.startsAt.slice(0, 10) : '',
  );
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) =>
      api.post<Appointment>(`/api/v1/appointments/${id}/${path}`, body ?? {}, {
        version: appt.data!.version,
      }),
    onSuccess: async () => {
      setMode(null);
      setError('');
      await invalidateScheduling(qc);
    },
    onError: (err) => setError(Object.values(fieldErrors(err))[0] ?? errorMessage(err)),
  });
  if (appt.isError) return <Alert>{errorMessage(appt.error)}</Alert>;
  if (!appt.data || !schedule.data) return <Loading />;
  const a = appt.data;
  const tz = schedule.data.timeZone;
  const can = access.has('appointment:book');
  const open = ['requested', 'booked'].includes(a.status);
  const started = new Date(a.startsAt).getTime() <= Date.now();
  const isToday = dateIn(new Date(a.startsAt), tz) === dateIn(new Date(), tz);
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm">{a.number}</span>
        <AppointmentStatus status={a.status} />
        <Badge>{SOURCE_LABEL[a.source]}</Badge>
        {a.overbooked && <Badge tone="warning">Overbooked: {a.overbookReason}</Badge>}
        {a.token && <Badge tone="success">Token {a.token.number}</Badge>}
      </div>
      <DescriptionList
        items={[
          [
            'Patient',
            a.patient ? (
              <Link
                to="/patients/$id"
                params={{ id: a.patient.id }}
                className="text-teal-700 hover:underline"
              >
                {a.patient.uhid} · {a.patient.name}
              </Link>
            ) : (
              'Not linked to a registered patient'
            ),
          ],
          ...(a.requester
            ? ([
                [
                  'Booked online by',
                  `${a.requester.name}${a.requester.birthYear ? `, born ${a.requester.birthYear}` : ''} · ${a.requester.email}${a.requester.mobile ? ` · ${a.requester.mobile}` : ''}`,
                ],
              ] as [string, string][])
            : []),
          ['Doctor', a.doctor.name],
          ['When', dateTimeIn(a.startsAt, tz)],
          ['Branch', a.branch.name],
          ['Notes', a.notes ?? '—'],
          ...(a.cancelReason
            ? ([
                [a.cancelledByPatient ? 'Cancelled by the patient' : 'Cancellation reason', a.cancelReason],
              ] as [string, string][])
            : []),
        ]}
      />
      {a.rescheduledToId && (
        <Alert tone="info">This appointment was moved. The new appointment replaces it.</Alert>
      )}
      {error && <Alert>{error}</Alert>}
      {can && mode === null && (
        <div className="flex flex-wrap gap-2">
          {a.status === 'requested' && (
            <>
              <Button busy={act.isPending} onClick={() => act.mutate({ path: 'confirm' })}>
                Confirm
              </Button>
              <Button variant="secondary" onClick={() => setMode('reject')}>
                Reject
              </Button>
            </>
          )}
          {a.status === 'booked' && isToday && (
            <Button onClick={() => setMode('checkin')} disabled={!a.patient}>
              Check in
            </Button>
          )}
          {a.source === 'online' && !a.patient && ['requested', 'booked', 'no_show'].includes(a.status) && (
            <Button variant="secondary" onClick={() => setMode('link')}>
              Link patient
            </Button>
          )}
          {open && (
            <Button variant="secondary" onClick={() => setMode('reschedule')}>
              Reschedule
            </Button>
          )}
          {['requested', 'booked', 'checked_in', 'no_show'].includes(a.status) && (
            <Button variant="secondary" onClick={() => setMode('notes')}>
              Edit notes
            </Button>
          )}
          {a.status === 'booked' && started && (
            <Button variant="secondary" busy={act.isPending} onClick={() => act.mutate({ path: 'no-show' })}>
              Mark no-show
            </Button>
          )}
          {a.status === 'no_show' && (
            <Button
              variant="secondary"
              busy={act.isPending}
              onClick={() => act.mutate({ path: 'undo-no-show' })}
            >
              Undo no-show
            </Button>
          )}
          {a.status === 'booked' && (
            <Button variant="danger" onClick={() => setMode('cancel')}>
              Cancel appointment
            </Button>
          )}
        </div>
      )}
      {a.status === 'booked' && isToday && !a.patient && (
        <p className="text-sm text-slate-600">
          Link this online booking to a registered patient before check-in.
        </p>
      )}
      {(mode === 'cancel' || mode === 'reject') && (
        <ReasonForm
          action={mode === 'cancel' ? 'Cancel appointment' : 'Reject request'}
          busy={act.isPending}
          onSubmit={(reason) => act.mutate({ path: mode, body: { reason } })}
          onBack={() => setMode(null)}
        />
      )}
      {mode === 'checkin' && (
        <CheckInForm
          busy={act.isPending}
          onSubmit={(priorityReason, visitReason) =>
            act.mutate({
              path: 'check-in',
              body: {
                ...(priorityReason ? { priority: { reason: priorityReason } } : {}),
                ...(visitReason ? { reason: visitReason } : {}),
              },
            })
          }
          onBack={() => setMode(null)}
        />
      )}
      {mode === 'link' && (
        <LinkForm
          appointment={a}
          busy={act.isPending}
          onSubmit={(patientId) => act.mutate({ path: 'link-patient', body: { patientId } })}
          onBack={() => setMode(null)}
        />
      )}
      {mode === 'notes' && <NotesForm appointment={a} onDone={() => setMode(null)} />}
      {mode === 'reschedule' && (
        <RescheduleForm appointment={a} tz={tz} onBack={() => setMode(null)} onDone={onClose} />
      )}
    </div>
  );
}

function ReasonForm({
  action,
  busy,
  onSubmit,
  onBack,
}: {
  action: string;
  busy: boolean;
  onSubmit: (reason: string) => void;
  onBack: () => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <div className="grid gap-3 rounded-md bg-slate-50 p-4">
      <Field label="Reason">
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />}
      </Field>
      <div className="flex gap-2">
        <Button
          variant="danger"
          busy={busy}
          disabled={reason.trim().length < 3}
          onClick={() => onSubmit(reason)}
        >
          {action}
        </Button>
        <Button variant="secondary" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}

function CheckInForm({
  busy,
  onSubmit,
  onBack,
}: {
  busy: boolean;
  onSubmit: (priorityReason?: string, visitReason?: string) => void;
  onBack: () => void;
}) {
  const [priority, setPriority] = useState(false);
  const [reason, setReason] = useState('');
  const [visitReason, setVisitReason] = useState('');
  return (
    <div className="grid gap-3 rounded-md bg-slate-50 p-4">
      <Field label="Reason for visit (optional, shown to the doctor)">
        {(f) => <Input {...f} value={visitReason} onChange={(e) => setVisitReason(e.target.value)} />}
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={priority} onChange={(e) => setPriority(e.target.checked)} />
        Priority (moves to the front of the queue; reason required)
      </label>
      {priority && (
        <Field label="Priority reason">
          {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      )}
      <div className="flex gap-2">
        <Button
          busy={busy}
          disabled={priority && reason.trim().length < 3}
          onClick={() => onSubmit(priority ? reason : undefined, visitReason.trim() || undefined)}
        >
          Check in and issue token
        </Button>
        <Button variant="secondary" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}

function LinkForm({
  appointment: a,
  busy,
  onSubmit,
  onBack,
}: {
  appointment: Appointment;
  busy: boolean;
  onSubmit: (patientId: string) => void;
  onBack: () => void;
}) {
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  return (
    <div className="grid gap-3 rounded-md bg-slate-50 p-4">
      <p className="text-sm text-slate-700">
        Find the patient's record. If they are new,{' '}
        <Link to="/patients/new" className="text-teal-700 underline">
          register them
        </Link>{' '}
        first (the duplicate check runs there), then link.
      </p>
      <PatientPicker
        initialQuery={a.requester?.mobile ?? a.requester?.name ?? ''}
        selected={patient}
        onSelect={setPatient}
      />
      <div className="flex gap-2">
        <Button busy={busy} disabled={!patient} onClick={() => onSubmit(patient!.id)}>
          Link patient
        </Button>
        <Button variant="secondary" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}

function NotesForm({ appointment: a, onDone }: { appointment: Appointment; onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const [notes, setNotes] = useState(a.notes ?? '');
  const save = useMutation({
    mutationFn: () =>
      api.patch(`/api/v1/appointments/${a.id}`, { notes: notes.trim() ? notes.trim() : null }, a.version),
    onSuccess: async () => {
      await invalidateScheduling(qc);
      onDone();
    },
  });
  return (
    <div className="grid gap-3 rounded-md bg-slate-50 p-4">
      <Field label="Notes (no clinical details)">
        {(f) => <Input {...f} value={notes} onChange={(e) => setNotes(e.target.value)} />}
      </Field>
      {save.isError && <Alert>{errorMessage(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button busy={save.isPending} onClick={() => save.mutate()}>
          Save notes
        </Button>
        <Button variant="secondary" onClick={onDone}>
          Back
        </Button>
      </div>
    </div>
  );
}

function RescheduleForm({
  appointment: a,
  tz,
  onBack,
  onDone,
}: {
  appointment: Appointment;
  tz: string;
  onBack: () => void;
  onDone: () => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const [date, setDate] = useState(dateIn(new Date(a.startsAt), tz));
  const [doctorId, setDoctorId] = useState(a.doctor.id);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [overbookReason, setOverbookReason] = useState('');
  const [error, setError] = useState('');
  const day = useScheduleDay(a.branch.id, date);
  const doctor = day.data?.doctors.find((d) => d.doctorId === doctorId);
  const full = !!slot && !slot.available && slot.unavailableReason === null;
  const move = useMutation({
    mutationFn: () =>
      api.post<Appointment>(
        `/api/v1/appointments/${a.id}/reschedule`,
        {
          startsAt: slot!.startsAt,
          doctorId: doctorId !== a.doctor.id ? doctorId : undefined,
          overbook: full ? { reason: overbookReason } : undefined,
        },
        { version: a.version },
      ),
    onSuccess: async () => {
      await invalidateScheduling(qc);
      onDone();
    },
    onError: (err) => setError(Object.values(fieldErrors(err))[0] ?? errorMessage(err)),
  });
  return (
    <div className="grid gap-3 rounded-md bg-slate-50 p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="New date">
          {(f) => (
            <Input
              {...f}
              type="date"
              value={date}
              onChange={(e) => {
                if (e.target.value) setDate(e.target.value);
                setSlot(null);
              }}
            />
          )}
        </Field>
        <Field label="Doctor">
          {(f) => (
            <Select
              {...f}
              value={doctorId}
              onChange={(e) => {
                setDoctorId(e.target.value);
                setSlot(null);
              }}
            >
              {!day.data?.doctors.some((d) => d.doctorId === a.doctor.id) && (
                <option value={a.doctor.id}>{a.doctor.name}</option>
              )}
              {(day.data?.doctors ?? []).map((d) => (
                <option key={d.doctorId} value={d.doctorId}>
                  {d.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {!day.data ? (
        <Loading />
      ) : !doctor ? (
        <p className="text-sm text-slate-600">The doctor does not work at this branch on this day.</p>
      ) : (
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-700">New time</legend>
          <div className="flex flex-wrap gap-1.5">
            {doctor.slots
              .filter((s) => s.unavailableReason === null)
              .map((s) => (
                <button
                  key={s.startsAt}
                  type="button"
                  aria-pressed={slot?.startsAt === s.startsAt}
                  onClick={() => setSlot(s)}
                  className={`rounded-md px-2 py-1 text-sm ring-1 ${
                    slot?.startsAt === s.startsAt
                      ? 'bg-teal-700 text-white ring-teal-700'
                      : s.available
                        ? 'bg-white ring-slate-300 hover:bg-teal-50'
                        : 'bg-slate-100 text-slate-500 ring-slate-200'
                  }`}
                >
                  {timeIn(s.startsAt, tz)}
                  {!s.available && ' (full)'}
                </button>
              ))}
          </div>
        </fieldset>
      )}
      {full && (
        <Field label="Reason for overbooking">
          {(f) => <Input {...f} value={overbookReason} onChange={(e) => setOverbookReason(e.target.value)} />}
        </Field>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <Button
          busy={move.isPending}
          disabled={!slot || (full && overbookReason.trim().length < 3)}
          onClick={() => move.mutate()}
        >
          Move appointment
        </Button>
        <Button variant="secondary" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ patient tab
/** Appointments of one patient (patient record tab). */
export function PatientAppointments({ patientId }: { patientId: string }) {
  const api = useApi();
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['appointments', 'patient', patientId],
    queryFn: () => api.get<Page<Appointment>>('/api/v1/appointments', { patientId, limit: 200 }),
  });
  if (list.isError) return <Alert>{errorMessage(list.error)}</Alert>;
  if (!list.data) return <Loading />;
  const rows = [...list.data.data].sort((x, y) => y.startsAt.localeCompare(x.startsAt));
  const local = (iso: string) =>
    new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  return (
    <Card title="Appointments">
      <Table
        rows={rows}
        rowKey={(a) => a.id}
        empty="No appointments yet."
        columns={[
          { header: 'When', cell: (a) => local(a.startsAt) },
          { header: 'Number', cell: (a) => <span className="font-mono">{a.number}</span> },
          { header: 'Doctor', cell: (a) => a.doctor.name },
          { header: 'Branch', cell: (a) => a.branch.name },
          { header: 'Status', cell: (a) => <AppointmentStatus status={a.status} /> },
          {
            header: '',
            cell: (a) => (
              <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setOpenId(a.id)}>
                Open
              </Button>
            ),
          },
        ]}
      />
      <Dialog open={!!openId} title="Appointment" onClose={() => setOpenId(null)} wide>
        {openId && <AppointmentDetail id={openId} onClose={() => setOpenId(null)} />}
      </Dialog>
    </Card>
  );
}
