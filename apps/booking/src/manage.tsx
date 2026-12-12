import type { PublicAppointment } from '@hms/contracts';
import { Alert, Button, Field, Input, Loading } from '@hms/ui';
import { useEffect, useState } from 'react';
import { bookingApi, errorText } from './api';
import { formatWhen } from './booking';
import { Frame } from './frame';

const STATUS: Record<string, string> = {
  requested: 'Waiting for the clinic to confirm',
  booked: 'Booked',
  checked_in: 'Checked in',
  fulfilled: 'Completed',
  cancelled: 'Cancelled',
  no_show: 'Missed',
  rescheduled: 'Moved by the clinic',
};

/** View or cancel an online booking with the link from the email (token in the URL fragment, R8-3). */
export function ManagePage() {
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('t') ?? '');
  const [appt, setAppt] = useState<PublicAppointment | null>(null);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Keep the token out of the address bar and browser history once read.
    if (window.location.hash) history.replaceState(null, '', window.location.pathname);
    if (!token) {
      setError('This link is not complete. Open the link from your booking email.');
      return;
    }
    bookingApi
      .view(token)
      .then(setAppt)
      .catch((err) => setError(errorText(err)));
  }, [token]);

  return (
    <Frame title="Your appointment">
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {!appt && !error && <Loading />}
      {appt && (
        <div className="grid gap-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-500">Status</dt>
            <dd className="font-medium">{STATUS[appt.status] ?? appt.status}</dd>
            <dt className="text-slate-500">Number</dt>
            <dd className="font-mono">{appt.number}</dd>
            <dt className="text-slate-500">Patient</dt>
            <dd>{appt.name}</dd>
            <dt className="text-slate-500">When</dt>
            <dd>{formatWhen(appt.startsAt, appt.timeZone)}</dd>
            <dt className="text-slate-500">Doctor</dt>
            <dd>{appt.doctorName}</dd>
            <dt className="text-slate-500">Where</dt>
            <dd>
              {appt.organizationName} · {appt.branchName}
              {appt.branchAddress ? `, ${appt.branchAddress}` : ''}
            </dd>
          </dl>
          {appt.canCancel && !confirming && (
            <div>
              <Button variant="danger" onClick={() => setConfirming(true)}>
                Cancel this appointment
              </Button>
            </div>
          )}
          {confirming && (
            <form
              className="grid gap-3 rounded-md bg-slate-50 p-4"
              onSubmit={(e) => {
                e.preventDefault();
                setBusy(true);
                setError('');
                bookingApi
                  .cancel(token, reason.trim() || undefined)
                  .then((a) => {
                    setAppt(a);
                    setConfirming(false);
                  })
                  .catch((err) => setError(errorText(err)))
                  .finally(() => setBusy(false));
              }}
            >
              <Field label="Reason (optional)">
                {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
              </Field>
              <div className="flex gap-2">
                <Button type="submit" variant="danger" busy={busy}>
                  Yes, cancel it
                </Button>
                <Button variant="secondary" onClick={() => setConfirming(false)}>
                  Keep it
                </Button>
              </div>
            </form>
          )}
          {!appt.canCancel && ['requested', 'booked'].includes(appt.status) && (
            <p className="text-sm text-slate-600">
              It is too close to the appointment to cancel online. To change it, please call the clinic.
            </p>
          )}
          {['requested', 'booked'].includes(appt.status) && (
            <p className="text-sm text-slate-600">
              To move the appointment to another time, please call the clinic.
            </p>
          )}
        </div>
      )}
    </Frame>
  );
}
