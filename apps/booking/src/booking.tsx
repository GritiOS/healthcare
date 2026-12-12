import type { PublicAppointment, PublicBookingInfo } from '@hms/contracts';
import { Alert, Button, Field, Input, Loading, Select } from '@hms/ui';
import { useEffect, useState } from 'react';
import { BookingError, bookingApi, errorText } from './api';
import { Frame } from './frame';

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const plusDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const formatTime = (iso: string, tz: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso),
  );
export const formatWhen = (iso: string, tz: string) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: tz,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));

type Step = 'choose' | 'details' | 'code' | 'done';

export function BookingPage({ slug }: { slug: string }) {
  const [info, setInfo] = useState<PublicBookingInfo | null>(null);
  const [loadError, setLoadError] = useState('');
  const [step, setStep] = useState<Step>('choose');
  const [branchId, setBranchId] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [date, setDate] = useState(todayLocal());
  const [slots, setSlots] = useState<{
    timeZone: string;
    slots: { startsAt: string; available: boolean }[];
  } | null>(null);
  const [slot, setSlot] = useState('');
  const [person, setPerson] = useState({
    name: '',
    sex: '',
    birthYear: '',
    mobile: '',
    email: '',
    notes: '',
  });
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PublicAppointment | null>(null);

  useEffect(() => {
    bookingApi
      .info(slug)
      .then((i) => {
        setInfo(i);
        if (i.branches.length === 1) setBranchId(i.branches[0]!.id);
      })
      .catch((err) => setLoadError(errorText(err)));
  }, [slug]);

  const branch = info?.branches.find((b) => b.id === branchId);
  const doctors = (info?.doctors ?? []).filter((d) => d.branchIds.includes(branchId));

  useEffect(() => {
    setSlots(null);
    setSlot('');
    if (!branchId || !doctorId || !date) return;
    let live = true;
    bookingApi
      .slots(slug, { branchId, doctorId, date })
      .then((s) => live && setSlots(s))
      .catch((err) => live && setError(errorText(err)));
    return () => {
      live = false;
    };
  }, [slug, branchId, doctorId, date]);

  if (loadError) return <Frame title="Book an appointment">{<Alert>{loadError}</Alert>}</Frame>;
  if (!info) return <Frame title="Book an appointment">{<Loading />}</Frame>;
  if (!info.branches.length || !info.doctors.length)
    return (
      <Frame title={info.organization.name}>
        <Alert tone="info">Online booking is not open at the moment. Please call the clinic.</Alert>
      </Frame>
    );
  const tz = slots?.timeZone ?? 'Asia/Kolkata';
  const doctor = info.doctors.find((d) => d.id === doctorId);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setFields({});
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
      if (err instanceof BookingError) setFields(err.fields);
    } finally {
      setBusy(false);
    }
  };
  const birthYear = Number(person.birthYear);
  const detailsOk =
    person.name.trim().length >= 2 &&
    !!person.sex &&
    birthYear >= 1900 &&
    birthYear <= new Date().getFullYear() &&
    /^\S+@\S+\.\S+$/.test(person.email);

  return (
    <Frame title={`Book an appointment · ${info.organization.name}`}>
      <ol className="mb-6 flex gap-2 text-xs font-medium text-slate-500" aria-label="Steps">
        {(['choose', 'details', 'code', 'done'] as Step[]).map((s, i) => (
          <li
            key={s}
            className={step === s ? 'text-teal-700' : ''}
            aria-current={step === s ? 'step' : undefined}
          >
            {i + 1}. {['Time', 'Your details', 'Verify email', 'Done'][i]}
          </li>
        ))}
      </ol>
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}

      {step === 'choose' && (
        <div className="grid gap-4">
          {info.branches.length > 1 && (
            <Field label="Clinic">
              {(f) => (
                <Select
                  {...f}
                  value={branchId}
                  onChange={(e) => {
                    setBranchId(e.target.value);
                    setDoctorId('');
                  }}
                >
                  <option value="">Choose a clinic</option>
                  {info.branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.hospitalName}, {b.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          {branch?.address && <p className="text-sm text-slate-600">{branch.address}</p>}
          {branchId && (
            <Field label="Doctor">
              {(f) => (
                <Select {...f} value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
                  <option value="">Choose a doctor</option>
                  {doctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                      {d.specialties.length ? ` — ${d.specialties.join(', ')}` : ''}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          {doctorId && (
            <Field label="Date">
              {(f) => (
                <Input
                  {...f}
                  type="date"
                  value={date}
                  min={todayLocal()}
                  max={plusDays(todayLocal(), branch?.maxDaysAhead ?? 30)}
                  onChange={(e) => e.target.value && setDate(e.target.value)}
                />
              )}
            </Field>
          )}
          {doctorId &&
            (!slots ? (
              <Loading />
            ) : slots.slots.every((s) => !s.available) ? (
              <p className="text-sm text-slate-600">No free times on this day. Try another date.</p>
            ) : (
              <fieldset>
                <legend className="mb-2 text-sm font-medium text-slate-700">Time</legend>
                <div className="flex flex-wrap gap-2">
                  {slots.slots
                    .filter((s) => s.available)
                    .map((s) => (
                      <button
                        key={s.startsAt}
                        type="button"
                        aria-pressed={slot === s.startsAt}
                        onClick={() => setSlot(s.startsAt)}
                        className={`rounded-md px-3 py-1.5 text-sm ring-1 ${
                          slot === s.startsAt
                            ? 'bg-teal-700 text-white ring-teal-700'
                            : 'bg-white ring-slate-300 hover:bg-teal-50'
                        }`}
                      >
                        {formatTime(s.startsAt, slots.timeZone)}
                      </button>
                    ))}
                </div>
              </fieldset>
            ))}
          <div>
            <Button disabled={!slot} onClick={() => setStep('details')}>
              Continue
            </Button>
          </div>
        </div>
      )}

      {step === 'details' && (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await bookingApi.requestCode(slug, person.email.trim());
              setStep('code');
            });
          }}
        >
          <p className="text-sm text-slate-700">
            {doctor?.name} · {formatWhen(slot, tz)}
          </p>
          <Field label="Patient's full name" error={fields.name}>
            {(f) => (
              <Input
                {...f}
                autoComplete="name"
                value={person.name}
                onChange={(e) => setPerson({ ...person, name: e.target.value })}
              />
            )}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Sex" error={fields.sex}>
              {(f) => (
                <Select
                  {...f}
                  value={person.sex}
                  onChange={(e) => setPerson({ ...person, sex: e.target.value })}
                >
                  <option value="">Choose</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                  <option value="other">Other</option>
                </Select>
              )}
            </Field>
            <Field label="Year of birth" error={fields.birthYear}>
              {(f) => (
                <Input
                  {...f}
                  inputMode="numeric"
                  value={person.birthYear}
                  onChange={(e) =>
                    setPerson({ ...person, birthYear: e.target.value.replace(/\D/g, '').slice(0, 4) })
                  }
                />
              )}
            </Field>
            <Field label="Mobile (optional)" error={fields.mobile}>
              {(f) => (
                <Input
                  {...f}
                  type="tel"
                  autoComplete="tel"
                  value={person.mobile}
                  onChange={(e) => setPerson({ ...person, mobile: e.target.value })}
                />
              )}
            </Field>
            <Field
              label="Email"
              hint="We send a code to check it, then the booking details."
              error={fields.email}
            >
              {(f) => (
                <Input
                  {...f}
                  type="email"
                  autoComplete="email"
                  value={person.email}
                  onChange={(e) => setPerson({ ...person, email: e.target.value })}
                />
              )}
            </Field>
          </div>
          <Field
            label="Anything the clinic should know to arrange the visit? (optional)"
            error={fields.notes}
          >
            {(f) => (
              <Input
                {...f}
                value={person.notes}
                onChange={(e) => setPerson({ ...person, notes: e.target.value })}
              />
            )}
          </Field>
          <p className="text-xs text-slate-500">
            The clinic uses these details only to arrange this appointment. Please do not write medical
            details here.
          </p>
          <div className="flex gap-2">
            <Button type="submit" busy={busy} disabled={!detailsOk}>
              Send code
            </Button>
            <Button variant="secondary" onClick={() => setStep('choose')}>
              Back
            </Button>
          </div>
        </form>
      )}

      {step === 'code' && (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const { bookingToken } = await bookingApi.verifyCode(slug, person.email.trim(), code.trim());
              try {
                const booked = await bookingApi.book(slug, {
                  bookingToken,
                  branchId,
                  doctorId,
                  startsAt: slot,
                  name: person.name.trim(),
                  sex: person.sex,
                  birthYear,
                  mobile: person.mobile.trim() || undefined,
                  notes: person.notes.trim() || undefined,
                });
                setResult(booked);
                setStep('done');
              } catch (err) {
                // The slot may have gone meanwhile: choose another one (the email stays verified for this visit).
                if (err instanceof BookingError && (err.code === 'slot_full' || err.status === 422))
                  setStep('choose');
                throw err;
              }
            });
          }}
        >
          <p className="text-sm text-slate-700">
            We sent a 6-digit code to <span className="font-medium">{person.email}</span>. It is valid for 10
            minutes.
          </p>
          <Field label="Code" error={fields.code}>
            {(f) => (
              <Input
                {...f}
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              />
            )}
          </Field>
          <div className="flex gap-2">
            <Button type="submit" busy={busy} disabled={code.length !== 6}>
              Confirm booking
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void run(() => bookingApi.requestCode(slug, person.email.trim()))}
            >
              Send a new code
            </Button>
          </div>
        </form>
      )}

      {step === 'done' && result && (
        <div className="grid gap-3">
          <Alert tone="success">
            {result.status === 'booked'
              ? 'Your appointment is booked.'
              : 'Your request has been sent. The clinic will confirm it by email.'}
          </Alert>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-500">Number</dt>
            <dd className="font-mono">{result.number}</dd>
            <dt className="text-slate-500">When</dt>
            <dd>{formatWhen(result.startsAt, result.timeZone)}</dd>
            <dt className="text-slate-500">Doctor</dt>
            <dd>{result.doctorName}</dd>
            <dt className="text-slate-500">Where</dt>
            <dd>
              {result.branchName}
              {result.branchAddress ? `, ${result.branchAddress}` : ''}
            </dd>
          </dl>
          <p className="text-sm text-slate-600">
            We emailed you the details with a link to view or cancel the booking. At the clinic, the front
            desk will register you or find your existing record.
          </p>
        </div>
      )}
    </Frame>
  );
}
