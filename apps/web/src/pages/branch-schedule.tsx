import { putBranchHoursSchema } from '@hms/contracts';
import { Alert, ApiError, Button, Card, errorMessage, Input, Loading, Table, useApi } from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { WEEKDAYS } from './doctors';

interface Session {
  weekday: number;
  opensAt: string;
  closesAt: string;
}

/** Weekly working hours and holidays of a branch (doctor availability must fit inside them). */
export function BranchScheduleCards({ branchId, canEdit }: { branchId: string; canEdit: boolean }) {
  return (
    <>
      <HoursCard branchId={branchId} canEdit={canEdit} />
      <HolidaysCard branchId={branchId} canEdit={canEdit} />
    </>
  );
}

function HoursCard({ branchId, canEdit }: { branchId: string; canEdit: boolean }) {
  const api = useApi();
  const hours = useQuery({
    queryKey: ['branch-hours', branchId],
    queryFn: () => api.get<{ sessions: Session[] }>(`/api/v1/branches/${branchId}/hours`),
  });
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!hours.data)
    return (
      <Card title="Working hours">
        {hours.isError ? <Alert>{errorMessage(hours.error)}</Alert> : <Loading />}
      </Card>
    );
  const list = sessions ?? hours.data.sessions;
  const change = (next: Session[]) => {
    setSaved(false);
    setSessions(next);
  };
  const save = async () => {
    const parsed = putBranchHoursSchema.safeParse({ sessions: list });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the times.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.put(`/api/v1/branches/${branchId}/hours`, parsed.data);
      await hours.refetch();
      setSessions(null);
      setSaved(true);
    } catch (err) {
      setError(
        err instanceof ApiError && err.problem.errors?.length
          ? err.problem.errors[0]!.message
          : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card
      title="Working hours"
      actions={
        canEdit && (
          <Button busy={busy} disabled={!sessions} onClick={() => void save()}>
            Save hours
          </Button>
        )
      }
    >
      <div className="space-y-3">
        {error && <Alert>{error}</Alert>}
        {saved && <Alert tone="success">Working hours saved.</Alert>}
        <p className="text-sm text-slate-600">
          Add more than one session for a day to close for lunch. Days without a session are closed.
        </p>
        <ul className="divide-y divide-slate-100">
          {WEEKDAYS.map((day, i) => {
            const weekday = i + 1;
            const rows = list.map((s, idx) => ({ s, idx })).filter((x) => x.s.weekday === weekday);
            return (
              <li key={day} className="flex flex-wrap items-center gap-3 py-2">
                <span className="w-28 text-sm font-medium text-slate-800">{day}</span>
                {rows.length === 0 && <span className="text-sm text-slate-500">Closed</span>}
                {rows.map(({ s, idx }) => (
                  <span key={idx} className="inline-flex items-center gap-1">
                    <Input
                      aria-label={`${day} opens`}
                      type="time"
                      className="w-28"
                      value={s.opensAt}
                      disabled={!canEdit}
                      onChange={(e) =>
                        change(list.map((x, j) => (j === idx ? { ...x, opensAt: e.target.value } : x)))
                      }
                    />
                    –
                    <Input
                      aria-label={`${day} closes`}
                      type="time"
                      className="w-28"
                      value={s.closesAt}
                      disabled={!canEdit}
                      onChange={(e) =>
                        change(list.map((x, j) => (j === idx ? { ...x, closesAt: e.target.value } : x)))
                      }
                    />
                    {canEdit && (
                      <Button
                        variant="ghost"
                        aria-label={`Remove ${day} session`}
                        onClick={() => change(list.filter((_, j) => j !== idx))}
                      >
                        ×
                      </Button>
                    )}
                  </span>
                ))}
                {canEdit && (
                  <Button
                    variant="ghost"
                    onClick={() => change([...list, { weekday, opensAt: '09:00', closesAt: '17:00' }])}
                  >
                    Add session
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Card>
  );
}

function HolidaysCard({ branchId, canEdit }: { branchId: string; canEdit: boolean }) {
  const api = useApi();
  const qc = useQueryClient();
  const [year, setYear] = useState(new Date().getFullYear());
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const holidays = useQuery({
    queryKey: ['holidays', branchId, year],
    queryFn: () =>
      api.get<{ data: { id: string; date: string; name: string }[] }>(
        `/api/v1/branches/${branchId}/holidays`,
        { year },
      ),
  });
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['holidays', branchId] });
    } catch (err) {
      setError(
        err instanceof ApiError && err.problem.errors?.length
          ? err.problem.errors[0]!.message
          : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card
      title="Holidays"
      actions={
        <span className="flex items-center gap-1">
          <Button variant="ghost" aria-label="Previous year" onClick={() => setYear(year - 1)}>
            ‹
          </Button>
          <span className="text-sm font-medium">{year}</span>
          <Button variant="ghost" aria-label="Next year" onClick={() => setYear(year + 1)}>
            ›
          </Button>
        </span>
      }
    >
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {!holidays.data ? (
          <Loading />
        ) : (
          <Table
            rows={holidays.data.data}
            rowKey={(h) => h.id}
            empty={`No holidays in ${year}.`}
            columns={[
              { header: 'Date', cell: (h) => new Date(`${h.date}T00:00:00`).toDateString() },
              { header: 'Name', cell: (h) => h.name },
              ...(canEdit
                ? [
                    {
                      header: 'Actions',
                      cell: (h: { id: string }) => (
                        <Button
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void run(() => api.del(`/api/v1/branches/holidays/${h.id}`))}
                        >
                          Remove
                        </Button>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
        {canEdit && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await api.post(`/api/v1/branches/${branchId}/holidays`, { date, name });
                setDate('');
                setName('');
              });
            }}
          >
            <label className="text-sm">
              <span className="mb-1 block font-medium text-slate-700">Date</span>
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="flex-1 text-sm">
              <span className="mb-1 block font-medium text-slate-700">Holiday name</span>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <Button type="submit" busy={busy} disabled={!date || name.trim().length < 2}>
              Add holiday
            </Button>
          </form>
        )}
      </div>
    </Card>
  );
}
