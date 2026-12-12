import { Doctor, putAvailabilitySchema, putDoctorProfileSchema } from '@hms/contracts';
import {
  Alert,
  ApiError,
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
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { optionLabel, useBranches, useDepartments, useMasterOptions } from '../lib/data';

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Problem field errors as a flat map (e.g. `rows.0.startsAt`). */
function fieldErrors(err: unknown): Record<string, string> {
  return err instanceof ApiError ? err.fieldErrors() : {};
}

export function DoctorsPage() {
  const api = useApi();
  const access = useAccess();
  const [search, setSearch] = useState('');
  const [specialtyId, setSpecialtyId] = useState('');
  const [profile, setProfile] = useState<Doctor | null>(null);
  const [availability, setAvailability] = useState<Doctor | null>(null);
  const specialties = useMasterOptions('specialties');
  const departments = useDepartments();
  const doctors = useQuery({
    queryKey: ['doctors', search, specialtyId],
    queryFn: () =>
      api.get<{ data: Doctor[] }>('/api/v1/doctors', {
        search: search || undefined,
        specialtyId: specialtyId || undefined,
      }),
  });
  const specialtyName = (id: string | null) => {
    const s = specialties.data?.data.find((x) => x.id === id);
    return s ? optionLabel(s) : '—';
  };
  const deptName = (id: string) => departments.data?.data.find((d) => d.id === id)?.name ?? '—';
  return (
    <>
      <PageHeader
        title="Doctors"
        description="Staff marked as prescribers. Mark a user as a prescriber on the Users page to list them here."
      />
      <Card>
        <div className="mb-4 grid max-w-2xl gap-4 sm:grid-cols-2">
          <Field label="Search">
            {(p) => <Input {...p} type="search" value={search} onChange={(e) => setSearch(e.target.value)} />}
          </Field>
          <Field label="Specialty">
            {(p) => (
              <Select {...p} value={specialtyId} onChange={(e) => setSpecialtyId(e.target.value)}>
                <option value="">All specialties</option>
                {specialties.data?.data.map((s) => (
                  <option key={s.id} value={s.id}>
                    {optionLabel(s)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {doctors.isError ? (
          <Alert>{errorMessage(doctors.error)}</Alert>
        ) : !doctors.data ? (
          <Loading />
        ) : (
          <Table
            rows={doctors.data.data}
            rowKey={(d) => d.membershipId}
            empty="No prescribers yet."
            columns={[
              {
                header: 'Name',
                cell: (d) => (
                  <Link
                    to="/users/$id"
                    params={{ id: d.membershipId }}
                    className="font-medium text-teal-700 hover:underline"
                  >
                    {d.name}
                  </Link>
                ),
              },
              {
                header: 'Registration',
                cell: (d) =>
                  d.profile?.registrationNumber ? (
                    `${d.profile.registrationNumber} · ${d.profile.registrationCouncil ?? ''}`
                  ) : (
                    <Badge tone="warning">Missing</Badge>
                  ),
              },
              { header: 'Specialty', cell: (d) => specialtyName(d.profile?.primarySpecialtyId ?? null) },
              {
                header: 'Departments',
                cell: (d) => d.profile?.departmentIds.map(deptName).join(', ') || '—',
              },
              {
                header: 'Actions',
                cell: (d) => (
                  <div className="flex gap-2">
                    {access.has('user:edit') && (
                      <Button variant="ghost" onClick={() => setProfile(d)}>
                        Profile
                      </Button>
                    )}
                    <Button variant="ghost" onClick={() => setAvailability(d)}>
                      Availability
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        )}
      </Card>
      <Dialog
        open={!!profile}
        wide
        title={`Doctor profile · ${profile?.name ?? ''}`}
        onClose={() => setProfile(null)}
      >
        {profile && <ProfileForm doctor={profile} onDone={() => setProfile(null)} />}
      </Dialog>
      <Dialog
        open={!!availability}
        wide
        title={`Weekly availability · ${availability?.name ?? ''}`}
        onClose={() => setAvailability(null)}
      >
        {availability && <AvailabilityEditor doctor={availability} onDone={() => setAvailability(null)} />}
      </Dialog>
    </>
  );
}

function ProfileForm({ doctor, onDone }: { doctor: Doctor; onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const specialties = useMasterOptions('specialties');
  const departments = useDepartments();
  const branches = useBranches();
  const p = doctor.profile;
  const [v, setV] = useState({
    registrationCouncil: p?.registrationCouncil ?? '',
    registrationNumber: p?.registrationNumber ?? '',
    qualifications: p?.qualifications ?? '',
    primarySpecialtyId: p?.primarySpecialtyId ?? '',
    specialtyIds: p?.specialtyIds ?? [],
    departmentIds: p?.departmentIds ?? [],
    consultationMinutes: String(p?.consultationMinutes ?? 15),
    onlineBooking: p?.onlineBooking ?? false,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const toggle = (key: 'specialtyIds' | 'departmentIds', id: string) =>
    setV((x) => ({ ...x, [key]: x[key].includes(id) ? x[key].filter((i) => i !== id) : [...x[key], id] }));
  const branchName = (id: string) => branches.data?.data.find((b) => b.id === id)?.name ?? '';
  const submit = async () => {
    const parsed = putDoctorProfileSchema.safeParse({
      registrationCouncil: v.registrationCouncil || undefined,
      registrationNumber: v.registrationNumber || undefined,
      qualifications: v.qualifications || undefined,
      primarySpecialtyId: v.primarySpecialtyId || undefined,
      specialtyIds: v.specialtyIds,
      departmentIds: v.departmentIds,
      consultationMinutes: Number(v.consultationMinutes),
      onlineBooking: v.onlineBooking,
    });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setBusy(true);
    setErrors({});
    setError('');
    try {
      await api.put(`/api/v1/doctors/${doctor.membershipId}/profile`, parsed.data, p?.version);
      await qc.invalidateQueries({ queryKey: ['doctors'] });
      onDone();
    } catch (err) {
      const fe = fieldErrors(err);
      setErrors(Object.fromEntries(Object.entries(fe).map(([k, m]) => [k.split('.')[0]!, m])));
      if (!Object.keys(fe).length) setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Registration council" error={errors.registrationCouncil}>
          {(f) => (
            <Input
              {...f}
              value={v.registrationCouncil}
              onChange={(e) => setV({ ...v, registrationCouncil: e.target.value })}
            />
          )}
        </Field>
        <Field label="Registration number" error={errors.registrationNumber}>
          {(f) => (
            <Input
              {...f}
              value={v.registrationNumber}
              onChange={(e) => setV({ ...v, registrationNumber: e.target.value })}
            />
          )}
        </Field>
        <Field label="Qualifications" hint="For example MBBS, MD (Medicine)." error={errors.qualifications}>
          {(f) => (
            <Input
              {...f}
              value={v.qualifications}
              onChange={(e) => setV({ ...v, qualifications: e.target.value })}
            />
          )}
        </Field>
        <Field label="Consultation length (minutes)" error={errors.consultationMinutes}>
          {(f) => (
            <Input
              {...f}
              type="number"
              value={v.consultationMinutes}
              onChange={(e) => setV({ ...v, consultationMinutes: e.target.value })}
            />
          )}
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            checked={v.onlineBooking}
            onChange={(e) => setV({ ...v, onlineBooking: e.target.checked })}
          />
          Patients can book this doctor on the online booking page (where the branch has turned it on)
        </label>
        <Field label="Primary specialty" error={errors.primarySpecialtyId}>
          {(f) => (
            <Select
              {...f}
              value={v.primarySpecialtyId}
              onChange={(e) => setV({ ...v, primarySpecialtyId: e.target.value })}
            >
              <option value="">None</option>
              {specialties.data?.data
                .filter((s) => s.isActive || s.id === v.primarySpecialtyId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {optionLabel(s)}
                  </option>
                ))}
            </Select>
          )}
        </Field>
      </div>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-slate-700">Other specialties</legend>
        <div className="flex flex-wrap gap-3">
          {specialties.data?.data
            .filter((s) => s.isActive && s.id !== v.primarySpecialtyId)
            .map((s) => (
              <label key={s.id} className="inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={v.specialtyIds.includes(s.id)}
                  onChange={() => toggle('specialtyIds', s.id)}
                />
                {s.name}
              </label>
            ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-slate-700">Departments</legend>
        {errors.departmentIds && <p className="text-sm text-red-700">{errors.departmentIds}</p>}
        <div className="flex flex-wrap gap-3">
          {departments.data?.data
            .filter((d) => d.isActive || v.departmentIds.includes(d.id))
            .map((d) => (
              <label key={d.id} className="inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={v.departmentIds.includes(d.id)}
                  onChange={() => toggle('departmentIds', d.id)}
                />
                {d.name} <span className="text-slate-500">· {branchName(d.branchId)}</span>
              </label>
            ))}
        </div>
      </fieldset>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={busy}>
          Save profile
        </Button>
      </div>
    </form>
  );
}

interface AvailabilityRow {
  branchId: string;
  weekday: number;
  startsAt: string;
  endsAt: string;
  slotMinutes: number;
  validFrom: string;
  validTo?: string | null;
}

function AvailabilityEditor({ doctor, onDone }: { doctor: Doctor; onDone: () => void }) {
  const api = useApi();
  const access = useAccess();
  const branches = useBranches();
  const current = useQuery({
    queryKey: ['availability', doctor.membershipId],
    queryFn: () =>
      api.get<{ rows: AvailabilityRow[] }>(`/api/v1/doctors/${doctor.membershipId}/availability`),
  });
  const [rows, setRows] = useState<AvailabilityRow[] | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!current.data || !branches.data) return <Loading />;
  const list = rows ?? current.data.rows.map((r) => ({ ...r, validTo: r.validTo ?? undefined }));
  const canEdit = access.has('schedule:edit');
  const today = new Date().toISOString().slice(0, 10);
  const update = (i: number, patch: Partial<AvailabilityRow>) => {
    setSaved(false);
    setRows(list.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };
  const save = async () => {
    const body = { rows: list.map((r) => ({ ...r, validTo: r.validTo || undefined })) };
    const parsed = putAvailabilitySchema.safeParse(body);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), i.message])));
      return;
    }
    setBusy(true);
    setErrors({});
    setError('');
    try {
      await api.put(`/api/v1/doctors/${doctor.membershipId}/availability`, parsed.data);
      await current.refetch();
      setRows(null);
      setSaved(true);
    } catch (err) {
      const fe = fieldErrors(err);
      setErrors(fe);
      setError(Object.keys(fe).length ? 'Some rows need attention.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const rowError = (i: number) =>
    Object.entries(errors)
      .filter(([k]) => k.startsWith(`rows.${i}.`))
      .map(([, m]) => m)
      .join(' ');
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">
        Each period must sit inside the branch&apos;s working hours and must not overlap another period of
        this doctor on the same day, in any branch. Appointment slots are built from these periods.
      </p>
      {error && <Alert>{error}</Alert>}
      {saved && <Alert tone="success">Availability saved.</Alert>}
      {list.length === 0 && <p className="text-sm text-slate-600">No availability yet.</p>}
      <div className="space-y-3">
        {list.map((r, i) => (
          <div key={i} className="rounded-md p-3 ring-1 ring-slate-200">
            <div className="grid gap-3 sm:grid-cols-6">
              <Select
                aria-label={`Row ${i + 1} branch`}
                value={r.branchId}
                disabled={!canEdit}
                onChange={(e) => update(i, { branchId: e.target.value })}
              >
                {branches.data.data.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
              <Select
                aria-label={`Row ${i + 1} day`}
                value={r.weekday}
                disabled={!canEdit}
                onChange={(e) => update(i, { weekday: Number(e.target.value) })}
              >
                {WEEKDAYS.map((d, n) => (
                  <option key={d} value={n + 1}>
                    {d}
                  </option>
                ))}
              </Select>
              <Input
                aria-label={`Row ${i + 1} from`}
                type="time"
                value={r.startsAt}
                disabled={!canEdit}
                onChange={(e) => update(i, { startsAt: e.target.value })}
              />
              <Input
                aria-label={`Row ${i + 1} to`}
                type="time"
                value={r.endsAt}
                disabled={!canEdit}
                onChange={(e) => update(i, { endsAt: e.target.value })}
              />
              <Input
                aria-label={`Row ${i + 1} slot minutes`}
                type="number"
                value={r.slotMinutes}
                disabled={!canEdit}
                onChange={(e) => update(i, { slotMinutes: Number(e.target.value) })}
              />
              {canEdit && (
                <Button variant="ghost" onClick={() => setRows(list.filter((_, j) => j !== i))}>
                  Remove
                </Button>
              )}
            </div>
            <div className="mt-2 grid gap-3 sm:grid-cols-6">
              <label className="text-xs text-slate-600 sm:col-span-2">
                Valid from
                <Input
                  type="date"
                  value={r.validFrom}
                  disabled={!canEdit}
                  onChange={(e) => update(i, { validFrom: e.target.value })}
                />
              </label>
              <label className="text-xs text-slate-600 sm:col-span-2">
                Valid until (optional)
                <Input
                  type="date"
                  value={r.validTo ?? ''}
                  disabled={!canEdit}
                  onChange={(e) => update(i, { validTo: e.target.value })}
                />
              </label>
            </div>
            {rowError(i) && <p className="mt-2 text-sm text-red-700">{rowError(i)}</p>}
          </div>
        ))}
      </div>
      <div className="flex justify-between gap-2">
        {canEdit ? (
          <Button
            variant="secondary"
            onClick={() =>
              setRows([
                ...list,
                {
                  branchId: branches.data.data[0]?.id ?? '',
                  weekday: 1,
                  startsAt: '09:00',
                  endsAt: '13:00',
                  slotMinutes: 15,
                  validFrom: today,
                },
              ])
            }
          >
            Add period
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onDone}>
            Close
          </Button>
          {canEdit && (
            <Button busy={busy} disabled={!rows} onClick={() => void save()}>
              Save availability
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
