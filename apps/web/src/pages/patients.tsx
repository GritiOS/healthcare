import {
  BLOOD_GROUPS,
  DuplicateCandidate,
  IDENTIFIER_TYPES,
  Patient,
  PatientSummary,
  registerPatientSchema,
} from '@hms/contracts';
import {
  Alert,
  ApiError,
  Badge,
  Button,
  Card,
  errorMessage,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  useAccess,
  useApi,
  useAuth,
} from '@hms/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { optionLabel, useBranches, useMasterOptions } from '../lib/data';

export const SEX_LABEL: Record<string, string> = {
  male: 'Male',
  female: 'Female',
  other: 'Other',
  unknown: 'Unknown',
};
export const IDENTIFIER_LABEL: Record<string, string> = {
  abha_number: 'ABHA number',
  abha_address: 'ABHA address',
  passport: 'Passport',
  voter_id: 'Voter ID',
  driving_licence: 'Driving licence',
  pan: 'PAN',
  other: 'Other',
};

/** Age is always computed from the birth date, never stored (PT-03). Estimated dates show "about". */
export function ageText(birthDate: string | null, estimated: boolean, today = new Date()): string {
  if (!birthDate) return 'Age unknown';
  const b = new Date(`${birthDate}T00:00:00`);
  let months = (today.getFullYear() - b.getFullYear()) * 12 + today.getMonth() - b.getMonth();
  if (today.getDate() < b.getDate()) months -= 1;
  const text =
    months < 1
      ? `${Math.max(0, Math.floor((today.getTime() - b.getTime()) / 86_400_000))} d`
      : months < 24
        ? `${months} mo`
        : `${Math.floor(months / 12)} y`;
  return estimated ? `about ${text}` : text;
}

export const patientLine = (p: Pick<PatientSummary, 'sex' | 'birthDate' | 'birthDateEstimated'>) =>
  `${SEX_LABEL[p.sex]} · ${ageText(p.birthDate, p.birthDateEstimated)}`;

type SearchHit = PatientSummary & { matchedBy: string; matchedUhid: string | null };
const MATCH_LABEL: Record<string, string> = {
  uhid: 'UHID',
  merged_uhid: 'Merged UHID',
  mobile: 'Mobile',
  identifier: 'Identifier',
  name: 'Name',
};

export function PatientsPage() {
  const api = useApi();
  const access = useAccess();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const search = useMutation({
    mutationFn: (q: string) => api.post<{ data: SearchHit[] }>('/api/v1/patients/search', { query: q }),
  });
  return (
    <>
      <PageHeader
        title="Patients"
        description="Find a patient by UHID, mobile number, ABHA or other ID, or name. One record per person across the organization."
        actions={
          access.has('patient:create') && (
            <Button onClick={() => void navigate({ to: '/patients/new' })}>Register patient</Button>
          )
        }
      />
      <Card>
        <form
          className="mb-4 flex max-w-2xl items-end gap-3"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim().length >= 2) search.mutate(query.trim());
          }}
        >
          <div className="flex-1">
            <Field label="UHID, mobile, ID or name">
              {(p) => (
                <Input
                  {...p}
                  type="search"
                  autoComplete="off"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              )}
            </Field>
          </div>
          <Button type="submit" busy={search.isPending}>
            Search
          </Button>
        </form>
        {search.isError && <Alert>{errorMessage(search.error)}</Alert>}
        {search.data && (
          <Table
            rows={search.data.data}
            rowKey={(p) => p.id}
            empty="No patient found. Check the spelling or search by mobile number."
            columns={[
              {
                header: 'UHID',
                cell: (p) => (
                  <Link
                    to="/patients/$id"
                    params={{ id: p.id }}
                    className="font-mono text-teal-700 hover:underline"
                  >
                    {p.uhid}
                  </Link>
                ),
              },
              {
                header: 'Name',
                cell: (p) => (
                  <span className="font-medium">
                    {p.name} {p.isUnknown && <Badge tone="warning">Unidentified</Badge>}
                  </span>
                ),
              },
              { header: 'Sex · age', cell: patientLine },
              { header: 'Mobile', cell: (p) => p.mobile ?? '—' },
              {
                header: 'Matched by',
                cell: (p) =>
                  p.matchedBy === 'merged_uhid' ? (
                    <Badge tone="info">Merged UHID {p.matchedUhid}</Badge>
                  ) : (
                    MATCH_LABEL[p.matchedBy]
                  ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}

/** Likely duplicates, as a warning list with links to the existing records. */
export function DuplicateList({ candidates }: { candidates: DuplicateCandidate[] }) {
  const reasons: Record<string, string> = {
    identifier: 'same ID',
    mobile: 'same mobile',
    name: 'similar name',
    birth_year: 'similar age',
    sex: 'same sex',
  };
  return (
    <ul className="mt-2 divide-y divide-amber-200">
      {candidates.map((c) => (
        <li key={c.patient.id} className="flex flex-wrap items-center gap-x-3 py-1.5">
          <Link
            to="/patients/$id"
            params={{ id: c.patient.id }}
            target="_blank"
            className="font-mono text-teal-800 underline"
          >
            {c.patient.uhid}
          </Link>
          <span className="font-medium">{c.patient.name}</span>
          <span className="text-slate-700">{patientLine(c.patient)}</span>
          {c.patient.mobile && <span className="text-slate-700">{c.patient.mobile}</span>}
          <span className="text-xs text-amber-900">{c.reasons.map((r) => reasons[r]).join(', ')}</span>
        </li>
      ))}
    </ul>
  );
}

const empty = {
  branchId: '',
  name: '',
  sex: '',
  birthMode: 'date' as 'date' | 'age',
  birthDate: '',
  ageYears: '',
  ageMonths: '',
  mobile: '',
  alternateMobile: '',
  email: '',
  line1: '',
  city: '',
  state: '',
  postalCode: '',
  bloodGroup: '',
  categoryId: '',
  isUnknown: false,
  identifierType: '',
  identifierValue: '',
  contactName: '',
  contactRelationship: '',
  contactMobile: '',
};

export function RegisterPatientPage() {
  const api = useApi();
  const navigate = useNavigate();
  const access = useAccess();
  const { me } = useAuth();
  const branches = useBranches();
  const categories = useMasterOptions('patient-categories');
  const [v, setV] = useState(empty);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const set = (patch: Partial<typeof empty>) => setV((x) => ({ ...x, ...patch }));
  const usable = (branches.data?.data ?? []).filter(
    (b) =>
      b.isActive &&
      access.can('patient:create', {
        organizationId: me!.workplace!.tenantId!,
        hospitalId: b.hospitalId,
        branchId: b.id,
      }),
  );
  useEffect(() => {
    if (!v.branchId && usable[0]) set({ branchId: usable[0].id });
  }, [usable, v.branchId]);

  // Duplicate warnings while typing (PT-03); a POST body keeps the details out of URLs.
  const [probe, setProbe] = useState<Record<string, unknown> | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      const hasName = v.name.trim().length >= 3;
      const mobile = v.mobile.replace(/\D/g, '').length >= 10 ? v.mobile : undefined;
      const identifiers =
        v.identifierType && v.identifierValue.trim()
          ? [{ type: v.identifierType, value: v.identifierValue.trim() }]
          : [];
      if (v.isUnknown || (!hasName && !mobile && !identifiers.length)) return setProbe(null);
      setProbe({
        name: hasName ? v.name.trim() : undefined,
        sex: v.sex || undefined,
        birthDate: v.birthMode === 'date' && v.birthDate ? v.birthDate : undefined,
        ageYears: v.birthMode === 'age' && v.ageYears ? Number(v.ageYears) : undefined,
        mobile,
        identifiers,
      });
    }, 400);
    return () => clearTimeout(t);
  }, [v]);
  const duplicates = useQuery({
    queryKey: ['patients', 'duplicates', probe],
    queryFn: () => api.post<{ data: DuplicateCandidate[] }>('/api/v1/patients/duplicate-check', probe),
    enabled: !!probe,
    retry: false,
  });
  const candidates = probe ? (duplicates.data?.data ?? []) : [];
  useEffect(() => setConfirmed(false), [candidates.length]);

  const submit = async () => {
    const body = {
      branchId: v.branchId,
      name: v.name,
      sex: v.sex || undefined,
      isUnknown: v.isUnknown,
      birthDate: v.birthMode === 'date' && v.birthDate ? v.birthDate : undefined,
      ageYears: v.birthMode === 'age' && v.ageYears !== '' ? Number(v.ageYears) : undefined,
      ageMonths: v.birthMode === 'age' && v.ageMonths !== '' ? Number(v.ageMonths) : undefined,
      mobile: v.mobile || undefined,
      alternateMobile: v.alternateMobile || undefined,
      email: v.email || undefined,
      address:
        v.line1 || v.city || v.state || v.postalCode
          ? {
              line1: v.line1 || undefined,
              city: v.city || undefined,
              state: v.state || undefined,
              postalCode: v.postalCode || undefined,
            }
          : undefined,
      bloodGroup: v.bloodGroup || undefined,
      categoryId: v.categoryId || undefined,
      identifiers:
        v.identifierType && v.identifierValue ? [{ type: v.identifierType, value: v.identifierValue }] : [],
      contacts: v.contactName
        ? [
            {
              name: v.contactName,
              relationship: v.contactRelationship,
              mobile: v.contactMobile || undefined,
              isEmergency: true,
            },
          ]
        : [],
      confirmNotDuplicate: confirmed,
    };
    const parsed = registerPatientSchema.safeParse(body);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), i.message])));
      return;
    }
    setBusy(true);
    setErrors({});
    setError('');
    try {
      const p = await api.post<Patient>('/api/v1/patients', parsed.data);
      void navigate({ to: '/patients/$id', params: { id: p.id } });
    } catch (err) {
      if (err instanceof ApiError && err.problem.code === 'possible_duplicate') {
        setError(
          'Possible duplicates were found. Check the list below; if this is a different person, confirm and register again.',
        );
        await duplicates.refetch();
      } else {
        const fe = err instanceof ApiError ? err.fieldErrors() : {};
        setErrors(fe);
        if (!Object.keys(fe).length) setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  if (!branches.data) return <Loading />;
  const e = (k: string) => errors[k];
  return (
    <>
      <PageHeader
        title="Register patient"
        description="Name, sex and birth date or age are required. Use “unidentified patient” when the person cannot be identified yet."
      />
      <form
        className="grid gap-6"
        onSubmit={(ev) => {
          ev.preventDefault();
          void submit();
        }}
      >
        {error && <Alert>{error}</Alert>}
        {candidates.length > 0 && (
          <Alert tone="warning">
            <p className="font-medium">Possible existing records ({candidates.length})</p>
            <DuplicateList candidates={candidates} />
            <label className="mt-3 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={confirmed} onChange={(ev) => setConfirmed(ev.target.checked)} />
              I checked these records — this is a different person
            </label>
          </Alert>
        )}
        <Card title="Identity">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Registering branch" error={e('branchId')}>
              {(f) => (
                <Select {...f} value={v.branchId} onChange={(ev) => set({ branchId: ev.target.value })}>
                  {usable.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input
                type="checkbox"
                checked={v.isUnknown}
                onChange={(ev) => set({ isUnknown: ev.target.checked })}
              />
              Unidentified patient (temporary name)
            </label>
            <Field
              label={v.isUnknown ? 'Temporary name' : 'Full name'}
              error={e('name')}
              hint={v.isUnknown ? 'For example “Unknown male, ward 3”.' : undefined}
            >
              {(f) => (
                <Input
                  {...f}
                  autoComplete="off"
                  value={v.name}
                  onChange={(ev) => set({ name: ev.target.value })}
                />
              )}
            </Field>
            <Field label="Sex" error={e('sex')}>
              {(f) => (
                <Select {...f} value={v.sex} onChange={(ev) => set({ sex: ev.target.value })}>
                  <option value="">Choose…</option>
                  {Object.entries(SEX_LABEL).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <fieldset className="sm:col-span-2">
              <legend className="mb-1 text-sm font-medium text-slate-700">Birth</legend>
              <div className="flex gap-4 text-sm">
                <label className="flex items-center gap-1">
                  <input
                    type="radio"
                    checked={v.birthMode === 'date'}
                    onChange={() => set({ birthMode: 'date' })}
                  />
                  Exact date
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="radio"
                    checked={v.birthMode === 'age'}
                    onChange={() => set({ birthMode: 'age' })}
                  />
                  Age (estimated)
                </label>
              </div>
            </fieldset>
            {v.birthMode === 'date' ? (
              <Field label="Date of birth" error={e('birthDate')}>
                {(f) => (
                  <Input
                    {...f}
                    type="date"
                    value={v.birthDate}
                    onChange={(ev) => set({ birthDate: ev.target.value })}
                  />
                )}
              </Field>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Years" error={e('ageYears') ?? e('birthDate')}>
                  {(f) => (
                    <Input
                      {...f}
                      type="number"
                      min={0}
                      value={v.ageYears}
                      onChange={(ev) => set({ ageYears: ev.target.value })}
                    />
                  )}
                </Field>
                <Field label="Months" error={e('ageMonths')}>
                  {(f) => (
                    <Input
                      {...f}
                      type="number"
                      min={0}
                      max={11}
                      value={v.ageMonths}
                      onChange={(ev) => set({ ageMonths: ev.target.value })}
                    />
                  )}
                </Field>
              </div>
            )}
            <Field label="Patient category" error={e('categoryId')}>
              {(f) => (
                <Select {...f} value={v.categoryId} onChange={(ev) => set({ categoryId: ev.target.value })}>
                  <option value="">Default</option>
                  {categories.data?.data
                    .filter((c) => c.isActive)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {optionLabel(c)}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
            <Field label="Blood group" error={e('bloodGroup')}>
              {(f) => (
                <Select {...f} value={v.bloodGroup} onChange={(ev) => set({ bloodGroup: ev.target.value })}>
                  <option value="">Not known</option>
                  {BLOOD_GROUPS.map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        </Card>
        <Card title="Contact">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Mobile" hint="10-digit Indian mobile or +country code." error={e('mobile')}>
              {(f) => (
                <Input
                  {...f}
                  type="tel"
                  value={v.mobile}
                  onChange={(ev) => set({ mobile: ev.target.value })}
                />
              )}
            </Field>
            <Field label="Alternate mobile" error={e('alternateMobile')}>
              {(f) => (
                <Input
                  {...f}
                  type="tel"
                  value={v.alternateMobile}
                  onChange={(ev) => set({ alternateMobile: ev.target.value })}
                />
              )}
            </Field>
            <Field label="Email" error={e('email')}>
              {(f) => (
                <Input
                  {...f}
                  type="email"
                  value={v.email}
                  onChange={(ev) => set({ email: ev.target.value })}
                />
              )}
            </Field>
            <Field label="Address" error={e('address.line1')}>
              {(f) => <Input {...f} value={v.line1} onChange={(ev) => set({ line1: ev.target.value })} />}
            </Field>
            <Field label="City / village" error={e('address.city')}>
              {(f) => <Input {...f} value={v.city} onChange={(ev) => set({ city: ev.target.value })} />}
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="State" error={e('address.state')}>
                {(f) => <Input {...f} value={v.state} onChange={(ev) => set({ state: ev.target.value })} />}
              </Field>
              <Field label="PIN code" error={e('address.postalCode')}>
                {(f) => (
                  <Input
                    {...f}
                    value={v.postalCode}
                    onChange={(ev) => set({ postalCode: ev.target.value })}
                  />
                )}
              </Field>
            </div>
          </div>
        </Card>
        <Card title="ID and emergency contact (optional)">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="ID type" hint="Aadhaar numbers are not stored." error={e('identifiers.0.type')}>
              {(f) => (
                <Select
                  {...f}
                  value={v.identifierType}
                  onChange={(ev) => set({ identifierType: ev.target.value })}
                >
                  <option value="">None</option>
                  {IDENTIFIER_TYPES.filter((t) => t !== 'other').map((t) => (
                    <option key={t} value={t}>
                      {IDENTIFIER_LABEL[t]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="ID number" error={e('identifiers.0.value')}>
              {(f) => (
                <Input
                  {...f}
                  autoComplete="off"
                  value={v.identifierValue}
                  onChange={(ev) => set({ identifierValue: ev.target.value })}
                />
              )}
            </Field>
            <div />
            <Field label="Emergency contact name" error={e('contacts.0.name')}>
              {(f) => (
                <Input
                  {...f}
                  value={v.contactName}
                  onChange={(ev) => set({ contactName: ev.target.value })}
                />
              )}
            </Field>
            <Field label="Relationship" error={e('contacts.0.relationship')}>
              {(f) => (
                <Input
                  {...f}
                  value={v.contactRelationship}
                  onChange={(ev) => set({ contactRelationship: ev.target.value })}
                />
              )}
            </Field>
            <Field label="Contact mobile" error={e('contacts.0.mobile')}>
              {(f) => (
                <Input
                  {...f}
                  type="tel"
                  value={v.contactMobile}
                  onChange={(ev) => set({ contactMobile: ev.target.value })}
                />
              )}
            </Field>
          </div>
        </Card>
        <div className="flex gap-3">
          <Button type="submit" busy={busy} disabled={candidates.length > 0 && !confirmed}>
            Register
          </Button>
          <Button variant="secondary" onClick={() => void navigate({ to: '/patients' })}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
