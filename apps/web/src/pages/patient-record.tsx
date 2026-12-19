import {
  ALLERGY_CATEGORIES,
  BLOOD_GROUPS,
  ClinicalSummary,
  DOCUMENT_CATEGORIES,
  HISTORY_CATEGORIES,
  IDENTIFIER_TYPES,
  MARITAL_STATUSES,
  Patient,
  PatientDocument,
  PatientSummary,
  PrivacyNotice,
  SummaryKind,
  updatePatientSchema,
} from '@hms/contracts';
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
  useAuth,
} from '@hms/ui';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ReactNode, useState } from 'react';
import { optionLabel, useBranches, useMasterOptions } from '../lib/data';
import { PatientVisits } from './visits';
import { PatientClinical } from './clinical';
import { PatientResults } from './diagnostics';
import { PatientOrders, PatientPrescriptions } from './prescribing';
import { PatientAppointments } from './appointments';
import { ageText, IDENTIFIER_LABEL, patientLine, SEX_LABEL } from './patients';
import { ReasonDialog } from './common';
import { usePayers } from './insurance';
import { ArchivedRecordNotice, isArchived } from './enterprise';
import { AbdmPanel, FhirExportButton } from './interop';

type Tab =
  | 'overview'
  | 'appointments'
  | 'visits'
  | 'clinical'
  | 'prescriptions'
  | 'orders'
  | 'results'
  | 'summary'
  | 'documents'
  | 'consent'
  | 'abdm'
  | 'timeline';
const TABS: [Tab, string, string?][] = [
  ['overview', 'Overview'],
  ['appointments', 'Appointments'],
  ['visits', 'Visits'],
  ['clinical', 'Clinical record', 'clinical_document:view'],
  ['prescriptions', 'Prescriptions', 'prescription:view'],
  ['orders', 'Orders', 'order:view'],
  ['results', 'Results', 'result:view'],
  ['summary', 'Clinical summary'],
  ['documents', 'Documents'],
  ['consent', 'Privacy consent'],
  ['abdm', 'ABDM'],
  ['timeline', 'Timeline'],
];
const fieldErrors = (err: unknown) => (err instanceof ApiError ? err.fieldErrors() : {});
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replaceAll('_', ' ');
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

function usePatient(id: string) {
  const api = useApi();
  // Each load is logged as a PHI access (PT-11); avoid background refetching.
  return useQuery({
    queryKey: ['patient', id],
    queryFn: () => api.get<Patient>(`/api/v1/patients/${id}`),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
}

/** Active branches where the user holds a permission; the patient's registration branch first. */
function useWorkBranches(permission: string, preferred?: string) {
  const access = useAccess();
  const { me } = useAuth();
  const branches = useBranches();
  const list = (branches.data?.data ?? []).filter(
    (b) =>
      b.isActive &&
      access.can(permission, {
        organizationId: me!.workplace!.tenantId!,
        hospitalId: b.hospitalId,
        branchId: b.id,
      }),
  );
  return list.sort((a, b) =>
    a.id === preferred ? -1 : b.id === preferred ? 1 : a.name.localeCompare(b.name),
  );
}

function BranchSelect({
  branches,
  value,
  onChange,
  error,
}: {
  branches: { id: string; name: string }[];
  value: string;
  onChange: (v: string) => void;
  error?: string;
}) {
  return (
    <Field label="Branch" error={error}>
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

/** Asks for a reason (entered in error, deactivation, unmerge). */

export function PatientRecordPage({ id }: { id: string }) {
  const access = useAccess();
  const patient = usePatient(id);
  const [tab, setTab] = useState<Tab>('overview');
  const [editing, setEditing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [hold, setHold] = useState<'place' | 'release' | null>(null);
  const api = useApi();
  const qc = useQueryClient();
  if (patient.isError)
    return isArchived(patient.error) ? (
      <ArchivedRecordNotice patientId={id} />
    ) : (
      <Alert>{errorMessage(patient.error)}</Alert>
    );
  if (!patient.data) return <Loading />;
  const p = patient.data;
  const readOnly = p.status === 'merged';
  return (
    <>
      <PageHeader
        title={p.name}
        description={`${p.uhid} · ${patientLine(p)}${p.mobile ? ` · ${p.mobile}` : ''}`}
        actions={
          <>
            <FhirExportButton patientId={p.id} uhid={p.uhid} />
            {!readOnly && (
              <>
                {access.has('patient:edit') && (
                  <Button variant="secondary" onClick={() => setEditing(true)}>
                    Edit details
                  </Button>
                )}
                {access.has('patient:merge') && (
                  <Button variant="secondary" onClick={() => setMerging(true)}>
                    Merge duplicate
                  </Button>
                )}
                {access.has('mrd:manage') && (
                  <Button variant="secondary" onClick={() => setHold(p.legalHold ? 'release' : 'place')}>
                    {p.legalHold ? 'Release legal hold' : 'Place legal hold'}
                  </Button>
                )}
              </>
            )}
          </>
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        {p.isUnknown && <Badge tone="warning">Unidentified — complete the details when known</Badge>}
        {p.allergyStatus === 'has_allergies' && <Badge tone="danger">Allergies recorded</Badge>}
        {p.allergyStatus === 'none_known' && <Badge tone="success">No known allergies</Badge>}
        {p.allergyStatus === 'unknown' && <Badge>Allergy status not recorded</Badge>}
        {p.legalHold && <Badge tone="danger">Legal hold: {p.legalHold.reason}</Badge>}
      </div>
      {readOnly && p.mergedInto && (
        <div className="mb-4">
          <Alert tone="info">
            This record was merged into{' '}
            <Link to="/patients/$id" params={{ id: p.mergedInto.id }} className="font-medium underline">
              {p.mergedInto.uhid} · {p.mergedInto.name}
            </Link>
            . It is kept read-only; make changes on the surviving record.
          </Alert>
        </div>
      )}
      <div role="tablist" className="mb-4 flex flex-wrap gap-1 border-b border-slate-200">
        {TABS.filter(([, , perm]) => !perm || access.has(perm)).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            type="button"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${
              tab === key
                ? 'border-teal-700 text-teal-800'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === 'overview' && <OverviewTab patient={p} readOnly={readOnly} />}
        {tab === 'appointments' && <PatientAppointments patientId={p.id} />}
        {tab === 'visits' && <PatientVisits patientId={p.id} />}
        {tab === 'clinical' && <PatientClinical patientId={p.id} />}
        {tab === 'prescriptions' && <PatientPrescriptions patientId={p.id} />}
        {tab === 'orders' && <PatientOrders patientId={p.id} />}
        {tab === 'results' && <PatientResults patientId={p.id} />}
        {tab === 'summary' && <SummaryTab patient={p} readOnly={readOnly} />}
        {tab === 'documents' && <DocumentsTab patient={p} readOnly={readOnly} />}
        {tab === 'consent' && <ConsentTab patient={p} readOnly={readOnly} />}
        {tab === 'abdm' && <AbdmPanel patient={p} readOnly={readOnly} />}
        {tab === 'timeline' && <TimelineTab patientId={p.id} />}
      </div>
      <Dialog open={editing} wide title="Edit patient details" onClose={() => setEditing(false)}>
        {editing && <EditPatientForm patient={p} onDone={() => setEditing(false)} />}
      </Dialog>
      <Dialog open={merging} wide title="Merge a duplicate record" onClose={() => setMerging(false)}>
        {merging && <MergeForm patient={p} onDone={() => setMerging(false)} />}
      </Dialog>
      <ReasonDialog
        title={hold === 'place' ? 'Place a legal hold' : hold === 'release' ? 'Release the legal hold' : null}
        action={hold === 'place' ? 'Place hold' : 'Release hold'}
        onClose={() => setHold(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/patients/${p.id}/legal-hold${hold === 'release' ? '/release' : ''}`, {
            reason,
          });
          await qc.invalidateQueries({ queryKey: ['patient', p.id] });
        }}
      />
    </>
  );
}

// ------------------------------------------------------------------------------------------------------ overview
function OverviewTab({ patient: p, readOnly }: { patient: Patient; readOnly: boolean }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const branches = useBranches();
  const categories = useMasterOptions('patient-categories');
  const canEdit = access.has('patient:edit') && !readOnly;
  const [adding, setAdding] = useState<'identifier' | 'contact' | 'coverage' | null>(null);
  const [deactivate, setDeactivate] = useState<{ id: string; label: string } | null>(null);
  const merges = useQuery({
    queryKey: ['patient', p.id, 'merges'],
    queryFn: () =>
      api.get<{
        data: {
          id: string;
          survivor: { id: string; uhid: string; name: string };
          merged: { id: string; uhid: string; name: string };
          reason: string;
          status: string;
          createdAt: string;
          unmergeReason: string | null;
        }[];
      }>(`/api/v1/patients/${p.id}/merges`),
  });
  const [unmerge, setUnmerge] = useState<string | null>(null);
  const update = (next: Patient) => qc.setQueryData(['patient', p.id], next);
  const a = p.address;
  const address = a
    ? [a.line1, a.line2, a.city, a.district, a.state, a.postalCode].filter(Boolean).join(', ')
    : '';
  const category = categories.data?.data.find((c) => c.id === p.categoryId);
  return (
    <div className="grid gap-6">
      <Card title="Demographics">
        <DescriptionList
          items={[
            ['UHID', <span className="font-mono">{p.uhid}</span>],
            ['Sex', SEX_LABEL[p.sex]],
            [
              'Birth date',
              p.birthDate
                ? `${p.birthDate}${p.birthDateEstimated ? ' (estimated)' : ''} · ${ageText(p.birthDate, p.birthDateEstimated)}`
                : '—',
            ],
            ['Mobile', p.mobile ?? '—'],
            ['Alternate mobile', p.alternateMobile ?? '—'],
            ['Email', p.email ?? '—'],
            [
              'Appointment emails',
              p.communicationOptOuts.includes('email') ? 'Opted out' : p.email ? 'Sent' : 'No email address',
            ],
            ['Address', address || '—'],
            ['Blood group', p.bloodGroup ?? '—'],
            ['Marital status', p.maritalStatus ? titleCase(p.maritalStatus) : '—'],
            ['Occupation', p.occupation ?? '—'],
            ['Preferred language', p.preferredLanguage ?? '—'],
            ['Category', category ? optionLabel(category) : 'Default'],
            ['Registered at', branches.data?.data.find((b) => b.id === p.registrationBranchId)?.name ?? '—'],
            ['Registered on', when(p.createdAt)],
          ]}
        />
      </Card>
      <Card
        title="Identifiers"
        actions={
          canEdit && (
            <Button variant="secondary" onClick={() => setAdding('identifier')}>
              Add identifier
            </Button>
          )
        }
      >
        <Table
          rows={p.identifiers}
          rowKey={(i) => i.id}
          empty="No identifiers recorded."
          columns={[
            {
              header: 'Type',
              cell: (i) => (i.type === 'other' ? (i.label ?? 'Other') : IDENTIFIER_LABEL[i.type]),
            },
            { header: 'Number', cell: (i) => <span className="font-mono">{i.value}</span> },
            {
              header: 'Status',
              cell: (i) => (i.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>),
            },
            {
              header: '',
              cell: (i) =>
                canEdit &&
                i.isActive && (
                  <Button
                    variant="ghost"
                    onClick={() => setDeactivate({ id: i.id, label: IDENTIFIER_LABEL[i.type]! })}
                  >
                    Deactivate
                  </Button>
                ),
            },
          ]}
        />
      </Card>
      <Card
        title="Contacts and related persons"
        actions={
          canEdit && (
            <Button variant="secondary" onClick={() => setAdding('contact')}>
              Add contact
            </Button>
          )
        }
      >
        <Table
          rows={p.contacts}
          rowKey={(c) => c.id}
          empty="No contacts recorded."
          columns={[
            { header: 'Name', cell: (c) => c.name },
            { header: 'Relationship', cell: (c) => c.relationship },
            { header: 'Mobile', cell: (c) => c.mobile ?? '—' },
            {
              header: 'Role',
              cell: (c) => (
                <span className="flex gap-1">
                  {c.isEmergency && <Badge tone="info">Emergency</Badge>}
                  {c.isGuardian && <Badge tone="info">Guardian</Badge>}
                  {!c.isActive && <Badge>Inactive</Badge>}
                </span>
              ),
            },
            {
              header: '',
              cell: (c) =>
                canEdit &&
                c.isActive && (
                  <Button
                    variant="ghost"
                    onClick={async () =>
                      update(
                        await api.patch<Patient>(
                          `/api/v1/patients/${p.id}/contacts/${c.id}`,
                          { isActive: false },
                          c.version,
                        ),
                      )
                    }
                  >
                    Remove
                  </Button>
                ),
            },
          ]}
        />
      </Card>
      <Card
        title="Insurance coverage"
        actions={
          canEdit && (
            <Button variant="secondary" onClick={() => setAdding('coverage')}>
              Add coverage
            </Button>
          )
        }
      >
        <Table
          rows={p.coverages}
          rowKey={(c) => c.id}
          empty="No coverage recorded."
          columns={[
            { header: 'Payer', cell: (c) => c.payer?.name ?? c.payerName },
            { header: 'Policy', cell: (c) => c.policyNumber ?? '—' },
            { header: 'Member ID', cell: (c) => c.memberId ?? '—' },
            { header: 'Valid', cell: (c) => `${c.validFrom ?? '…'} – ${c.validTo ?? '…'}` },
            {
              header: '',
              cell: (c) =>
                c.isActive ? (
                  canEdit && (
                    <Button
                      variant="ghost"
                      onClick={async () =>
                        update(
                          await api.patch<Patient>(
                            `/api/v1/patients/${p.id}/coverages/${c.id}`,
                            { isActive: false },
                            c.version,
                          ),
                        )
                      }
                    >
                      End
                    </Button>
                  )
                ) : (
                  <Badge>Inactive</Badge>
                ),
            },
          ]}
        />
      </Card>
      {!!merges.data?.data.length && (
        <Card title="Merges">
          <Table
            rows={merges.data.data}
            rowKey={(m) => m.id}
            columns={[
              { header: 'Date', cell: (m) => when(m.createdAt) },
              {
                header: 'Merged record',
                cell: (m) => (
                  <Link
                    to="/patients/$id"
                    params={{ id: m.merged.id }}
                    className="font-mono text-teal-700 hover:underline"
                  >
                    {m.merged.uhid}
                  </Link>
                ),
              },
              {
                header: 'Kept record',
                cell: (m) => (
                  <Link
                    to="/patients/$id"
                    params={{ id: m.survivor.id }}
                    className="font-mono text-teal-700 hover:underline"
                  >
                    {m.survivor.uhid}
                  </Link>
                ),
              },
              { header: 'Reason', cell: (m) => m.reason },
              {
                header: 'Status',
                cell: (m) =>
                  m.status === 'merged' ? (
                    access.has('patient:merge') ? (
                      <Button variant="ghost" onClick={() => setUnmerge(m.id)}>
                        Undo merge
                      </Button>
                    ) : (
                      <Badge tone="info">Merged</Badge>
                    )
                  ) : (
                    <Badge>Undone: {m.unmergeReason}</Badge>
                  ),
              },
            ]}
          />
        </Card>
      )}
      <Dialog open={!!adding} title={adding ? `Add ${adding}` : ''} onClose={() => setAdding(null)}>
        {adding && (
          <AddChildForm kind={adding} patientId={p.id} onDone={(next) => (update(next), setAdding(null))} />
        )}
      </Dialog>
      <ReasonDialog
        title={deactivate ? `Deactivate ${deactivate.label}` : null}
        action="Deactivate"
        onClose={() => setDeactivate(null)}
        onSubmit={async (reason) =>
          update(
            await api.post<Patient>(`/api/v1/patients/${p.id}/identifiers/${deactivate!.id}/deactivate`, {
              reason,
            }),
          )
        }
      />
      <ReasonDialog
        title={unmerge ? 'Undo merge' : null}
        action="Undo merge"
        danger
        onClose={() => setUnmerge(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/patient-merges/${unmerge}/unmerge`, { reason });
          await qc.invalidateQueries({ queryKey: ['patient'] });
        }}
      />
    </div>
  );
}

function AddChildForm({
  kind,
  patientId,
  onDone,
}: {
  kind: 'identifier' | 'contact' | 'coverage';
  patientId: string;
  onDone: (p: Patient) => void;
}) {
  const api = useApi();
  const [v, setV] = useState<Record<string, string | boolean>>({
    type: 'abha_number',
    isEmergency: false,
    isGuardian: false,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const text = (key: string, label: string, type = 'text', hint?: string) => (
    <Field label={label} error={errors[key]} hint={hint}>
      {(f) => (
        <Input
          {...f}
          type={type}
          value={(v[key] as string) ?? ''}
          onChange={(e) => setV({ ...v, [key]: e.target.value })}
        />
      )}
    </Field>
  );
  const clean = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== ''));
  const path = { identifier: 'identifiers', contact: 'contacts', coverage: 'coverages' }[kind];
  const payers = usePayers(kind === 'coverage');
  return (
    <form
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErrors({});
        setError('');
        try {
          const body =
            kind === 'identifier'
              ? { type: clean.type, value: clean.value, label: clean.label }
              : kind === 'contact'
                ? clean
                : {
                    payerId: clean.payerId,
                    payerName: clean.payerId ? undefined : clean.payerName,
                    planName: clean.planName,
                    policyNumber: clean.policyNumber,
                    memberId: clean.memberId,
                    validFrom: clean.validFrom,
                    validTo: clean.validTo,
                  };
          onDone(await api.post<Patient>(`/api/v1/patients/${patientId}/${path}`, body));
        } catch (err) {
          const fe = fieldErrors(err);
          setErrors(fe);
          if (!Object.keys(fe).length) setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Alert>{error}</Alert>}
      {kind === 'identifier' && (
        <>
          <Field label="Type" error={errors.type}>
            {(f) => (
              <Select {...f} value={v.type as string} onChange={(e) => setV({ ...v, type: e.target.value })}>
                {IDENTIFIER_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {IDENTIFIER_LABEL[t]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {v.type === 'other' && text('label', 'Name of the ID')}
          {text('value', 'Number', 'text', 'Aadhaar numbers are not stored.')}
        </>
      )}
      {kind === 'contact' && (
        <>
          {text('name', 'Name')}
          {text('relationship', 'Relationship')}
          {text('mobile', 'Mobile', 'tel')}
          <div className="flex gap-6 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={!!v.isEmergency}
                onChange={(e) => setV({ ...v, isEmergency: e.target.checked })}
              />
              Emergency contact
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={!!v.isGuardian}
                onChange={(e) => setV({ ...v, isGuardian: e.target.checked })}
              />
              Guardian
            </label>
          </div>
        </>
      )}
      {kind === 'coverage' && (
        <>
          {(payers.data?.data.length ?? 0) > 0 && (
            <Field label="Payer" error={errors.payerId}>
              {(f) => (
                <Select
                  {...f}
                  value={(v.payerId as string) ?? ''}
                  onChange={(e) => setV({ ...v, payerId: e.target.value })}
                >
                  <option value="">Not in the payer list</option>
                  {payers
                    .data!.data.filter((p) => p.isActive && p.kind !== 'tpa')
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
          )}
          {!v.payerId && text('payerName', 'Insurer or scheme')}
          {text('planName', 'Plan')}
          {text('policyNumber', 'Policy number')}
          {text('memberId', 'Member ID')}
          <div className="grid grid-cols-2 gap-3">
            {text('validFrom', 'Valid from', 'date')}
            {text('validTo', 'Valid to', 'date')}
          </div>
        </>
      )}
      <div>
        <Button type="submit" busy={busy}>
          Add
        </Button>
      </div>
    </form>
  );
}

function EditPatientForm({ patient: p, onDone }: { patient: Patient; onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const categories = useMasterOptions('patient-categories');
  const [v, setV] = useState({
    name: p.name,
    sex: p.sex as string,
    birthMode: p.birthDateEstimated ? 'age' : 'date',
    birthDate: p.birthDate ?? '',
    ageYears: '',
    mobile: p.mobile ?? '',
    alternateMobile: p.alternateMobile ?? '',
    email: p.email ?? '',
    line1: p.address?.line1 ?? '',
    city: p.address?.city ?? '',
    state: p.address?.state ?? '',
    postalCode: p.address?.postalCode ?? '',
    bloodGroup: p.bloodGroup ?? '',
    maritalStatus: p.maritalStatus ?? '',
    occupation: p.occupation ?? '',
    preferredLanguage: p.preferredLanguage ?? '',
    categoryId: p.categoryId ?? '',
    identified: false,
    emailOptOut: p.communicationOptOuts.includes('email'),
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const opt = (s: string) => (s ? s : null);
  const submit = async () => {
    const body: Record<string, unknown> = {
      name: v.name,
      sex: v.sex,
      mobile: opt(v.mobile),
      alternateMobile: opt(v.alternateMobile),
      email: opt(v.email),
      address:
        v.line1 || v.city || v.state || v.postalCode
          ? {
              line1: v.line1 || undefined,
              city: v.city || undefined,
              state: v.state || undefined,
              postalCode: v.postalCode || undefined,
            }
          : null,
      bloodGroup: opt(v.bloodGroup),
      maritalStatus: opt(v.maritalStatus),
      occupation: opt(v.occupation),
      preferredLanguage: opt(v.preferredLanguage),
      categoryId: opt(v.categoryId),
      communicationOptOuts: [
        ...p.communicationOptOuts.filter((c) => c !== 'email'),
        ...(v.emailOptOut ? (['email'] as const) : []),
      ],
    };
    if (v.birthMode === 'age' && v.ageYears !== '') body.ageYears = Number(v.ageYears);
    else if (v.birthMode === 'date' && v.birthDate && v.birthDate !== p.birthDate)
      body.birthDate = v.birthDate;
    if (p.isUnknown && v.identified) body.isUnknown = false;
    const parsed = updatePatientSchema.safeParse(body);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), i.message])));
      return;
    }
    setBusy(true);
    setErrors({});
    setError('');
    try {
      qc.setQueryData(
        ['patient', p.id],
        await api.patch<Patient>(`/api/v1/patients/${p.id}`, parsed.data, p.version),
      );
      void qc.invalidateQueries({ queryKey: ['patient', p.id, 'timeline'] });
      onDone();
    } catch (err) {
      const fe = fieldErrors(err);
      setErrors(fe);
      if (!Object.keys(fe).length) setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const text = (key: keyof typeof v, label: string, type = 'text') => (
    <Field label={label} error={errors[key] ?? errors[`address.${key}`]}>
      {(f) => (
        <Input
          {...f}
          type={type}
          value={v[key] as string}
          onChange={(e) => setV({ ...v, [key]: e.target.value })}
        />
      )}
    </Field>
  );
  const select = (
    key: keyof typeof v,
    label: string,
    options: [string, string][],
    blank = 'Not recorded',
  ) => (
    <Field label={label} error={errors[key]}>
      {(f) => (
        <Select {...f} value={v[key] as string} onChange={(e) => setV({ ...v, [key]: e.target.value })}>
          {blank && <option value="">{blank}</option>}
          {options.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {error && <Alert>{error}</Alert>}
      {p.isUnknown && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={v.identified}
            onChange={(e) => setV({ ...v, identified: e.target.checked })}
          />
          The patient is now identified (enter the real name and birth date or age)
        </label>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {text('name', 'Full name')}
        {select('sex', 'Sex', Object.entries(SEX_LABEL), '')}
        {select(
          'birthMode',
          'Birth',
          [
            ['date', 'Date of birth'],
            ['age', 'Age (estimated)'],
          ],
          '',
        )}
        {v.birthMode === 'date'
          ? text('birthDate', 'Date of birth', 'date')
          : text('ageYears', 'Age in years', 'number')}
        {text('mobile', 'Mobile', 'tel')}
        {text('alternateMobile', 'Alternate mobile', 'tel')}
        {text('email', 'Email', 'email')}
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input
            type="checkbox"
            checked={v.emailOptOut}
            onChange={(e) => setV({ ...v, emailOptOut: e.target.checked })}
          />
          Do not send appointment emails
        </label>
        {text('line1', 'Address')}
        {text('city', 'City / village')}
        {text('state', 'State')}
        {text('postalCode', 'PIN code')}
        {select(
          'bloodGroup',
          'Blood group',
          BLOOD_GROUPS.map((g) => [g, g]),
        )}
        {select(
          'maritalStatus',
          'Marital status',
          MARITAL_STATUSES.map((m) => [m, titleCase(m)]),
        )}
        {text('occupation', 'Occupation')}
        {text('preferredLanguage', 'Preferred language')}
        {select(
          'categoryId',
          'Patient category',
          (categories.data?.data ?? [])
            .filter((c) => c.isActive || c.id === v.categoryId)
            .map((c) => [c.id, optionLabel(c)]),
          'Default',
        )}
      </div>
      <div>
        <Button type="submit" busy={busy}>
          Save
        </Button>
      </div>
    </form>
  );
}

function MergeForm({ patient: p, onDone }: { patient: Patient; onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const [query, setQuery] = useState('');
  const [other, setOther] = useState<PatientSummary | null>(null);
  const [keepThis, setKeepThis] = useState(true);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const search = useMutation({
    mutationFn: () => api.post<{ data: PatientSummary[] }>('/api/v1/patients/search', { query }),
  });
  const merge = useMutation({
    mutationFn: () =>
      api.post('/api/v1/patient-merges', {
        survivorId: keepThis ? p.id : other!.id,
        mergedId: keepThis ? other!.id : p.id,
        reason,
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['patient'] });
      onDone();
    },
    onError: (err) => setError(fieldErrors(err).reason ?? errorMessage(err)),
  });
  return (
    <div className="grid gap-4">
      <Alert tone="info">
        Merging moves every record of the duplicate (identifiers, contacts, summary, documents, consent) to
        the record you keep. The duplicate stays as a read-only pointer and its UHID still finds the kept
        record. A merge can be undone.
      </Alert>
      <form
        className="flex items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim().length >= 2) search.mutate();
        }}
      >
        <div className="flex-1">
          <Field label="Find the duplicate (UHID, mobile or name)">
            {(f) => <Input {...f} value={query} onChange={(e) => setQuery(e.target.value)} />}
          </Field>
        </div>
        <Button type="submit" variant="secondary" busy={search.isPending}>
          Search
        </Button>
      </form>
      {search.data && (
        <ul className="divide-y divide-slate-200 rounded-md ring-1 ring-slate-200">
          {search.data.data
            .filter((x) => x.id !== p.id)
            .map((x) => (
              <li key={x.id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                  <input
                    type="radio"
                    name="other"
                    checked={other?.id === x.id}
                    onChange={() => setOther(x)}
                  />
                  <span className="font-mono">{x.uhid}</span>
                  <span className="font-medium">{x.name}</span>
                  <span className="text-slate-600">{patientLine(x)}</span>
                  {x.mobile && <span className="text-slate-600">{x.mobile}</span>}
                </label>
              </li>
            ))}
        </ul>
      )}
      {other && (
        <>
          <fieldset className="grid gap-2 text-sm">
            <legend className="mb-1 font-medium text-slate-700">Which record should be kept?</legend>
            <label className="flex items-center gap-2">
              <input type="radio" checked={keepThis} onChange={() => setKeepThis(true)} />
              Keep {p.uhid} ({p.name}); merge {other.uhid} into it
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={!keepThis} onChange={() => setKeepThis(false)} />
              Keep {other.uhid} ({other.name}); merge {p.uhid} into it
            </label>
          </fieldset>
          <Field label="Reason" error={error}>
            {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          <div>
            <Button
              variant="danger"
              busy={merge.isPending}
              disabled={reason.trim().length < 3}
              onClick={() => merge.mutate()}
            >
              Merge records
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ clinical summary
const STATUS_ACTIONS: Record<SummaryKind, [string, string]> = {
  allergies: ['inactive', 'Mark inactive'],
  medications: ['stopped', 'Mark stopped'],
  history: ['resolved', 'Mark resolved'],
};

function SummaryTab({ patient: p, readOnly }: { patient: Patient; readOnly: boolean }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const canEdit = access.has('patient_summary:edit') && !readOnly;
  const [showErrored, setShowErrored] = useState(false);
  const [adding, setAdding] = useState<SummaryKind | null>(null);
  const [inError, setInError] = useState<{ kind: SummaryKind; id: string } | null>(null);
  const key = ['patient', p.id, 'summary', showErrored];
  const summary = useQuery({
    queryKey: key,
    queryFn: () =>
      api.get<ClinicalSummary>(`/api/v1/patients/${p.id}/summary`, { includeErrored: showErrored }),
  });
  const refresh = async (next?: ClinicalSummary) => {
    if (next) qc.setQueryData(key, next);
    await qc.invalidateQueries({ queryKey: ['patient', p.id] });
  };
  if (summary.isError) return <Alert>{errorMessage(summary.error)}</Alert>;
  if (!summary.data) return <Loading />;
  const s = summary.data;
  const activeAllergies = s.allergies.some((a) => a.status === 'active');
  const statusButton = (status: 'unknown' | 'none_known', label: string) =>
    canEdit &&
    !activeAllergies &&
    s.allergyStatus !== status && (
      <Button
        variant="secondary"
        onClick={async () =>
          refresh(
            await api.put<ClinicalSummary>(
              `/api/v1/patients/${p.id}/summary/allergy-status`,
              { allergyStatus: status },
              s.version,
            ),
          )
        }
      >
        {label}
      </Button>
    );
  const actions = (kind: SummaryKind, e: { id: string; status: string; version: number }) =>
    canEdit &&
    e.status !== 'entered_in_error' && (
      <div className="flex gap-1">
        {e.status === 'active' && (
          <Button
            variant="ghost"
            onClick={async () =>
              refresh(
                await api.patch<ClinicalSummary>(
                  `/api/v1/patients/${p.id}/summary/${kind}/${e.id}`,
                  { status: STATUS_ACTIONS[kind][0] },
                  e.version,
                ),
              )
            }
          >
            {STATUS_ACTIONS[kind][1]}
          </Button>
        )}
        <Button variant="ghost" onClick={() => setInError({ kind, id: e.id })}>
          Entered in error
        </Button>
      </div>
    );
  const status = (st: string, reason: string | null) =>
    st === 'entered_in_error' ? (
      <Badge tone="danger">Entered in error: {reason}</Badge>
    ) : st === 'active' ? (
      <Badge tone="success">Active</Badge>
    ) : (
      <Badge>{titleCase(st)}</Badge>
    );
  const addButton = (kind: SummaryKind, label: string) =>
    canEdit && (
      <Button variant="secondary" onClick={() => setAdding(kind)}>
        {label}
      </Button>
    );
  return (
    <div className="grid gap-6">
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={showErrored} onChange={(e) => setShowErrored(e.target.checked)} />
        Show entries marked entered in error
      </label>
      <Card
        title={
          <span className="flex items-center gap-3">
            Allergies
            {s.allergyStatus === 'has_allergies' ? (
              <Badge tone="danger">Has allergies</Badge>
            ) : s.allergyStatus === 'none_known' ? (
              <Badge tone="success">No known allergies</Badge>
            ) : (
              <Badge>Not recorded</Badge>
            )}
          </span>
        }
        actions={
          <>
            {statusButton('none_known', 'No known allergies')}
            {statusButton('unknown', 'Status unknown')}
            {addButton('allergies', 'Add allergy')}
          </>
        }
      >
        <Table
          rows={s.allergies}
          rowKey={(a) => a.id}
          empty="No allergies recorded."
          columns={[
            { header: 'Substance', cell: (a) => <span className="font-medium">{a.substance}</span> },
            { header: 'Category', cell: (a) => titleCase(a.category) },
            { header: 'Reaction', cell: (a) => a.reaction ?? '—' },
            { header: 'Severity', cell: (a) => (a.severity ? titleCase(a.severity) : '—') },
            { header: 'Status', cell: (a) => status(a.status, a.errorReason) },
            { header: '', cell: (a) => actions('allergies', a) },
          ]}
        />
      </Card>
      <Card title="Current medications" actions={addButton('medications', 'Add medication')}>
        <Table
          rows={s.medications}
          rowKey={(m) => m.id}
          empty="No medications recorded."
          columns={[
            { header: 'Medicine', cell: (m) => <span className="font-medium">{m.name}</span> },
            {
              header: 'Dose',
              cell: (m) => [m.dose, m.frequency, m.route].filter(Boolean).join(' · ') || '—',
            },
            { header: 'Since', cell: (m) => m.startedOn ?? '—' },
            { header: 'Status', cell: (m) => status(m.status, m.errorReason) },
            { header: '', cell: (m) => actions('medications', m) },
          ]}
        />
      </Card>
      <Card title="History" actions={addButton('history', 'Add history')}>
        <Table
          rows={s.history}
          rowKey={(h) => h.id}
          empty="No history recorded."
          columns={[
            { header: 'Type', cell: (h) => titleCase(h.category) },
            { header: 'Description', cell: (h) => h.description },
            { header: 'Since', cell: (h) => h.onset ?? '—' },
            { header: 'Status', cell: (h) => status(h.status, h.errorReason) },
            { header: '', cell: (h) => actions('history', h) },
          ]}
        />
      </Card>
      <Dialog
        open={!!adding}
        title={
          adding
            ? `Add ${{ allergies: 'allergy', medications: 'medication', history: 'history' }[adding]}`
            : ''
        }
        onClose={() => setAdding(null)}
      >
        {adding && (
          <SummaryEntryForm
            kind={adding}
            patientId={p.id}
            onDone={async (next) => {
              await refresh(next);
              setAdding(null);
            }}
          />
        )}
      </Dialog>
      <ReasonDialog
        title={inError ? 'Mark entered in error' : null}
        action="Mark entered in error"
        danger
        onClose={() => setInError(null)}
        onSubmit={async (reason) =>
          refresh(
            await api.post<ClinicalSummary>(
              `/api/v1/patients/${p.id}/summary/${inError!.kind}/${inError!.id}/entered-in-error`,
              { reason },
            ),
          )
        }
      />
    </div>
  );
}

function SummaryEntryForm({
  kind,
  patientId,
  onDone,
}: {
  kind: SummaryKind;
  patientId: string;
  onDone: (s: ClinicalSummary) => void;
}) {
  const api = useApi();
  const medicines = useMasterOptions('medicines', kind !== 'history');
  const [v, setV] = useState<Record<string, string>>(
    kind === 'allergies' ? { category: 'medication' } : kind === 'history' ? { category: 'medical' } : {},
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const text = (key: string, label: string, type = 'text', hint?: string) => (
    <Field label={label} error={errors[key]} hint={hint}>
      {(f) => (
        <Input
          {...f}
          type={type}
          value={v[key] ?? ''}
          onChange={(e) => setV({ ...v, [key]: e.target.value })}
        />
      )}
    </Field>
  );
  const select = (key: string, label: string, options: readonly string[]) => (
    <Field label={label} error={errors[key]}>
      {(f) => (
        <Select {...f} value={v[key] ?? ''} onChange={(e) => setV({ ...v, [key]: e.target.value })}>
          {options.map((o) => (
            <option key={o} value={o}>
              {o ? titleCase(o) : 'Not recorded'}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
  const medicinePicker = (
    <Field label="From the medicine list (optional)" error={errors.medicineId}>
      {(f) => (
        <Select
          {...f}
          value={v.medicineId ?? ''}
          onChange={(e) => {
            const m = medicines.data?.data.find((x) => x.id === e.target.value);
            setV({
              ...v,
              medicineId: e.target.value,
              ...(m ? { [kind === 'allergies' ? 'substance' : 'name']: optionLabel(m) } : {}),
            });
          }}
        >
          <option value="">Free text</option>
          {medicines.data?.data
            .filter((m) => m.isActive)
            .map((m) => (
              <option key={m.id} value={m.id}>
                {optionLabel(m)}
              </option>
            ))}
        </Select>
      )}
    </Field>
  );
  return (
    <form
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErrors({});
        setError('');
        try {
          const body = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== ''));
          onDone(await api.post<ClinicalSummary>(`/api/v1/patients/${patientId}/summary/${kind}`, body));
        } catch (err) {
          const fe = fieldErrors(err);
          setErrors(fe);
          if (!Object.keys(fe).length) setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Alert>{error}</Alert>}
      {kind === 'allergies' && (
        <>
          {select('category', 'Category', ALLERGY_CATEGORIES)}
          {v.category === 'medication' && medicinePicker}
          {text('substance', 'Substance')}
          {text('reaction', 'Reaction')}
          {select('severity', 'Severity', ['', 'mild', 'moderate', 'severe'])}
        </>
      )}
      {kind === 'medications' && (
        <>
          {medicinePicker}
          {text('name', 'Medicine')}
          <div className="grid grid-cols-3 gap-3">
            {text('dose', 'Dose')}
            {text('frequency', 'Frequency')}
            {text('route', 'Route')}
          </div>
          {text('startedOn', 'Started on', 'date')}
        </>
      )}
      {kind === 'history' && (
        <>
          {select('category', 'Type', HISTORY_CATEGORIES)}
          {text('description', 'Description')}
          {text('onset', 'Since', 'text', 'For example “2015” or “childhood”.')}
        </>
      )}
      {text('note', 'Note')}
      <div>
        <Button type="submit" busy={busy}>
          Add
        </Button>
      </div>
    </form>
  );
}

// ------------------------------------------------------------------------------------------------------- documents
function DocumentsTab({ patient: p, readOnly }: { patient: Patient; readOnly: boolean }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const { me } = useAuth();
  const branches = useWorkBranches('patient_document:create', p.registrationBranchId);
  const canUpload = access.has('patient_document:create') && !readOnly && branches.length > 0;
  const [showErrored, setShowErrored] = useState(false);
  const [inError, setInError] = useState<string | null>(null);
  const [viewError, setViewError] = useState('');
  const docs = useQuery({
    queryKey: ['patient', p.id, 'documents', showErrored],
    queryFn: () =>
      api.get<{ data: PatientDocument[] }>(`/api/v1/patients/${p.id}/documents`, {
        includeErrored: showErrored,
      }),
  });
  const view = async (d: PatientDocument) => {
    setViewError('');
    try {
      const blob = await api.blob(`/api/v1/patients/${p.id}/documents/${d.id}/content`);
      const url = URL.createObjectURL(new Blob([blob], { type: d.contentType }));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setViewError(errorMessage(err));
    }
  };
  return (
    <div className="grid gap-6">
      {canUpload && (
        <UploadForm
          patientId={p.id}
          branches={branches}
          onDone={() => void qc.invalidateQueries({ queryKey: ['patient', p.id, 'documents'] })}
        />
      )}
      <Card
        title="Documents"
        actions={
          <label className="flex items-center gap-2 text-sm font-normal text-slate-700">
            <input type="checkbox" checked={showErrored} onChange={(e) => setShowErrored(e.target.checked)} />
            Show entered in error
          </label>
        }
      >
        {viewError && <Alert>{viewError}</Alert>}
        {docs.isError ? (
          <Alert>{errorMessage(docs.error)}</Alert>
        ) : !docs.data ? (
          <Loading />
        ) : (
          <Table
            rows={docs.data.data}
            rowKey={(d) => d.id}
            empty="No documents."
            columns={[
              { header: 'Title', cell: (d) => <span className="font-medium">{d.title}</span> },
              { header: 'Category', cell: (d) => titleCase(d.category) },
              { header: 'Date', cell: (d) => d.documentDate ?? when(d.createdAt) },
              {
                header: 'File',
                cell: (d) => `${d.fileName} · ${Math.max(1, Math.round(d.sizeBytes / 1024))} KB`,
              },
              {
                header: '',
                cell: (d) => (
                  <div className="flex items-center gap-1">
                    {d.status === 'entered_in_error' && (
                      <Badge tone="danger">Entered in error: {d.errorReason}</Badge>
                    )}
                    <Button variant="ghost" onClick={() => void view(d)}>
                      View
                    </Button>
                    {d.status === 'active' &&
                      !readOnly &&
                      (d.createdBy === me?.workplace?.membershipId || access.has('patient:merge')) && (
                        <Button variant="ghost" onClick={() => setInError(d.id)}>
                          Entered in error
                        </Button>
                      )}
                  </div>
                ),
              },
            ]}
          />
        )}
      </Card>
      <ReasonDialog
        title={inError ? 'Mark document entered in error' : null}
        action="Mark entered in error"
        danger
        onClose={() => setInError(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/patients/${p.id}/documents/${inError}/entered-in-error`, { reason });
          await qc.invalidateQueries({ queryKey: ['patient', p.id, 'documents'] });
        }}
      />
    </div>
  );
}

function UploadForm({
  patientId,
  branches,
  onDone,
}: {
  patientId: string;
  branches: { id: string; name: string }[];
  onDone: () => void;
}) {
  const api = useApi();
  const [v, setV] = useState({
    branchId: branches[0]?.id ?? '',
    category: 'prior_record',
    title: '',
    documentDate: '',
  });
  const [file, setFile] = useState<File | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<ReactNode>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Card title="Upload a document">
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErrors({});
          setNotice(null);
          try {
            const form = new FormData();
            form.set('branchId', v.branchId);
            form.set('category', v.category);
            form.set('title', v.title);
            if (v.documentDate) form.set('documentDate', v.documentDate);
            if (file) form.set('file', file);
            const doc = await api.upload<PatientDocument>(`/api/v1/patients/${patientId}/documents`, form);
            setNotice(
              doc.storageWarning ? (
                <Alert tone="warning">Uploaded. Your organization has used over 90% of its storage.</Alert>
              ) : (
                <Alert tone="success">Uploaded.</Alert>
              ),
            );
            setV({ ...v, title: '', documentDate: '' });
            setFile(null);
            setInputKey((k) => k + 1);
            onDone();
          } catch (err) {
            const fe = fieldErrors(err);
            setErrors(fe);
            if (!Object.keys(fe).length) setNotice(<Alert>{errorMessage(err)}</Alert>);
          } finally {
            setBusy(false);
          }
        }}
      >
        {notice && <div className="sm:col-span-2">{notice}</div>}
        <Field label="File" hint="PDF, JPEG, PNG or WebP, up to 10 MB." error={errors.file}>
          {(f) => (
            <input
              id={f.id}
              aria-describedby={f['aria-describedby']}
              aria-invalid={f.invalid || undefined}
              key={inputKey}
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              className="block w-full text-sm"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          )}
        </Field>
        <Field label="Title" error={errors.title}>
          {(f) => <Input {...f} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}
        </Field>
        <Field label="Category" error={errors.category}>
          {(f) => (
            <Select {...f} value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>
              {DOCUMENT_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {titleCase(c)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Document date" error={errors.documentDate}>
          {(f) => (
            <Input
              {...f}
              type="date"
              value={v.documentDate}
              onChange={(e) => setV({ ...v, documentDate: e.target.value })}
            />
          )}
        </Field>
        {branches.length > 1 && (
          <BranchSelect
            branches={branches}
            value={v.branchId}
            onChange={(branchId) => setV({ ...v, branchId })}
            error={errors.branchId}
          />
        )}
        <div className="sm:col-span-2">
          <Button type="submit" busy={busy} disabled={!file || !v.title.trim()}>
            Upload
          </Button>
        </div>
      </form>
    </Card>
  );
}

// --------------------------------------------------------------------------------------------------------- consent
interface Consent {
  id: string;
  noticeNumber: number;
  decision: string;
  givenBy: string;
  givenByName: string | null;
  method: string;
  branchId: string;
  recordedAt: string;
}

function ConsentTab({ patient: p, readOnly }: { patient: Patient; readOnly: boolean }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const allBranches = useBranches();
  const branches = useWorkBranches('patient:edit', p.registrationBranchId);
  const notice = useQuery({
    queryKey: ['privacy-notice', 'current'],
    queryFn: () => api.get<{ notice: PrivacyNotice | null }>('/api/v1/privacy-notices/current'),
  });
  const consents = useQuery({
    queryKey: ['patient', p.id, 'consents'],
    queryFn: () => api.get<{ current: Consent | null; data: Consent[] }>(`/api/v1/patients/${p.id}/consents`),
  });
  const [v, setV] = useState({
    decision: 'accepted',
    method: 'verbal',
    givenBy: 'patient',
    givenByName: '',
    branchId: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showText, setShowText] = useState(false);
  const n = notice.data?.notice;
  const branchId = v.branchId || branches[0]?.id || '';
  const canRecord = access.has('patient:edit') && !readOnly && !!n && branches.length > 0;
  const current = consents.data?.current;
  return (
    <div className="grid gap-6">
      <Card title="Current decision">
        {!current ? (
          <p className="text-sm text-slate-600">
            No decision recorded. Treatment never depends on this answer.
          </p>
        ) : (
          <p className="text-sm">
            <Badge tone={current.decision === 'accepted' ? 'success' : 'warning'}>
              {titleCase(current.decision)}
            </Badge>{' '}
            privacy notice version {current.noticeNumber} on {when(current.recordedAt)} (
            {titleCase(current.method)}
            {current.givenBy !== 'patient' ? `, by ${current.givenBy} ${current.givenByName ?? ''}` : ''})
          </p>
        )}
      </Card>
      {!n ? (
        <Alert tone="info">
          Your organization has not published a privacy notice yet.{' '}
          {access.has('privacy_notice:edit')
            ? 'Write one under Privacy notice in the menu.'
            : 'Ask an administrator to publish one.'}
        </Alert>
      ) : (
        canRecord && (
          <Card title={`Record the patient’s answer · notice version ${n.number}`}>
            <div className="mb-4">
              <Button variant="ghost" onClick={() => setShowText(!showText)}>
                {showText ? 'Hide notice' : `Show “${n.title}”`}
              </Button>
              {showText && (
                <div className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 text-sm">
                  {n.body}
                </div>
              )}
            </div>
            <form
              className="grid gap-4 sm:grid-cols-2"
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setErrors({});
                setError('');
                try {
                  await api.post(`/api/v1/patients/${p.id}/consents`, {
                    privacyNoticeId: n.id,
                    branchId,
                    decision: v.decision,
                    method: v.method,
                    givenBy: v.givenBy,
                    givenByName: v.givenByName || undefined,
                  });
                  await qc.invalidateQueries({ queryKey: ['patient', p.id, 'consents'] });
                } catch (err) {
                  const fe = fieldErrors(err);
                  setErrors(fe);
                  if (!Object.keys(fe).length) setError(errorMessage(err));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {error && (
                <div className="sm:col-span-2">
                  <Alert>{error}</Alert>
                </div>
              )}
              <Field label="Decision" error={errors.decision}>
                {(f) => (
                  <Select
                    {...f}
                    value={v.decision}
                    onChange={(e) => setV({ ...v, decision: e.target.value })}
                  >
                    <option value="accepted">Accepted</option>
                    <option value="declined">Declined</option>
                    <option value="withdrawn">Withdrawn</option>
                  </Select>
                )}
              </Field>
              <Field label="How" error={errors.method}>
                {(f) => (
                  <Select {...f} value={v.method} onChange={(e) => setV({ ...v, method: e.target.value })}>
                    <option value="verbal">Verbal</option>
                    <option value="signed_paper">Signed paper form</option>
                    <option value="electronic">Electronic</option>
                  </Select>
                )}
              </Field>
              <Field label="Answered by" error={errors.givenBy}>
                {(f) => (
                  <Select {...f} value={v.givenBy} onChange={(e) => setV({ ...v, givenBy: e.target.value })}>
                    <option value="patient">Patient</option>
                    <option value="guardian">Guardian</option>
                    <option value="representative">Representative</option>
                  </Select>
                )}
              </Field>
              {v.givenBy !== 'patient' && (
                <Field label="Their name" error={errors.givenByName}>
                  {(f) => (
                    <Input
                      {...f}
                      value={v.givenByName}
                      onChange={(e) => setV({ ...v, givenByName: e.target.value })}
                    />
                  )}
                </Field>
              )}
              {branches.length > 1 && (
                <BranchSelect
                  branches={branches}
                  value={branchId}
                  onChange={(id) => setV({ ...v, branchId: id })}
                  error={errors.branchId}
                />
              )}
              <div className="sm:col-span-2">
                <Button type="submit" busy={busy}>
                  Record answer
                </Button>
              </div>
            </form>
          </Card>
        )
      )}
      <Card title="History">
        {!consents.data ? (
          <Loading />
        ) : (
          <Table
            rows={consents.data.data}
            rowKey={(c) => c.id}
            empty="Nothing recorded."
            columns={[
              { header: 'Recorded', cell: (c) => when(c.recordedAt) },
              { header: 'Decision', cell: (c) => titleCase(c.decision) },
              { header: 'Notice', cell: (c) => `Version ${c.noticeNumber}` },
              { header: 'How', cell: (c) => titleCase(c.method) },
              {
                header: 'By',
                cell: (c) =>
                  c.givenBy === 'patient' ? 'Patient' : `${titleCase(c.givenBy)} · ${c.givenByName ?? ''}`,
              },
              {
                header: 'Branch',
                cell: (c) => allBranches.data?.data.find((b) => b.id === c.branchId)?.name ?? '—',
              },
            ]}
          />
        )}
      </Card>
    </div>
  );
}

// -------------------------------------------------------------------------------------------------------- timeline
const ACTION_LABEL: Record<string, string> = {
  'patient.registered': 'Registered',
  'patient.updated': 'Details changed',
  'patient.identified': 'Identified (unknown patient completed)',
  'patient.identifier_added': 'Identifier added',
  'patient.identifier_deactivated': 'Identifier deactivated',
  'patient.contact_added': 'Contact added',
  'patient.contact_updated': 'Contact changed',
  'patient.coverage_added': 'Coverage added',
  'patient.coverage_updated': 'Coverage changed',
  'patient.allergy_status_changed': 'Allergy status changed',
  'patient.allergy_added': 'Allergy recorded',
  'patient.allergy_updated': 'Allergy corrected',
  'patient.allergy_entered_in_error': 'Allergy marked entered in error',
  'patient.medication_added': 'Medication recorded',
  'patient.medication_updated': 'Medication changed',
  'patient.medication_entered_in_error': 'Medication marked entered in error',
  'patient.history_added': 'History recorded',
  'patient.history_updated': 'History changed',
  'patient.history_entered_in_error': 'History marked entered in error',
  'patient.document_uploaded': 'Document uploaded',
  'patient.document_entered_in_error': 'Document marked entered in error',
  'patient.consent_recorded': 'Privacy notice answer recorded',
  'patient.merged_in': 'Duplicate merged into this record',
  'patient.merged_into': 'Merged into another record',
  'patient.unmerged': 'Merge undone',
  'appointment.booked': 'Appointment booked',
  'appointment.requested': 'Appointment requested online',
  'appointment.confirmed': 'Appointment confirmed',
  'appointment.rejected': 'Online request rejected',
  'appointment.rescheduled': 'Appointment moved',
  'appointment.cancelled': 'Appointment cancelled',
  'appointment.updated': 'Appointment notes changed',
  'appointment.patient_linked': 'Online booking linked to this record',
  'appointment.checked_in': 'Checked in',
  'appointment.no_show': 'Did not attend',
  'appointment.no_show_undone': 'No-show undone',
  'queue.token_issued': 'Token issued',
  'queue.called': 'Called in',
  'queue.completed': 'Seen',
  'queue.left': 'Left the queue',
  'queue.returned': 'Returned to the queue',
  'waitlist.added': 'Added to the waitlist',
  'waitlist.cancelled': 'Removed from the waitlist',
  'appointment.fulfilled': 'Appointment completed',
  'queue.transferred': 'Moved to another doctor’s queue',
  'encounter.created': 'Visit opened',
  'encounter.started': 'Consultation started',
  'encounter.on_hold': 'Consultation on hold',
  'encounter.resumed': 'Consultation resumed',
  'encounter.finished': 'Visit completed',
  'encounter.cancelled': 'Visit cancelled',
  'encounter.entered_in_error': 'Visit marked entered in error',
  'encounter.reassigned': 'Visit moved to another doctor',
  'encounter.referred': 'Referred to another doctor',
  'encounter.updated': 'Reason for visit changed',
  'charge.posted': 'Charge added',
  'charge.cancelled': 'Charge cancelled',
  'bill.issued': 'Bill issued',
  'bill.cancelled': 'Bill cancelled',
  'payment.received': 'Payment received',
  'payment.voided': 'Payment voided',
  'clinical_document.created': 'Clinical note started',
  'clinical_document.signed': 'Clinical record signed',
  'clinical_document.amended': 'Signed clinical record amended',
  'clinical_document.addendum_added': 'Addendum added',
  'clinical_document.discarded': 'Draft note discarded',
  'clinical_document.entered_in_error': 'Clinical record marked entered in error',
  'clinical_document.listed': 'Visit clinical record viewed',
  'clinical_document.viewed': 'Clinical record opened',
  'patient.chart_viewed': 'Clinical record viewed',
  'service_order.created': 'Investigation or procedure ordered',
  'service_order.cancelled': 'Order cancelled',
  'prescription.printed': 'Prescription printed',
  'prescription.shared': 'Prescription emailed',
  'prescription.listed': 'Prescription viewed',
};

interface TimelinePage {
  data: {
    id: string;
    occurredAt: string;
    action: string;
    actorLabel: string | null;
    reason: string | null;
    patientId: string | null;
  }[];
  page: { nextCursor: string | null };
}

function TimelineTab({ patientId }: { patientId: string }) {
  const api = useApi();
  const timeline = useInfiniteQuery({
    queryKey: ['patient', patientId, 'timeline'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<TimelinePage>(`/api/v1/patients/${patientId}/timeline`, { cursor: pageParam }),
    getNextPageParam: (last) => last.page.nextCursor ?? undefined,
  });
  if (timeline.isError) return <Alert>{errorMessage(timeline.error)}</Alert>;
  if (!timeline.data) return <Loading />;
  const events = timeline.data.pages.flatMap((p) => p.data);
  return (
    <Card
      title="Timeline"
      actions={
        <span className="text-xs text-slate-500">
          Consultations and clinical notes appear here from the OPD phase.
        </span>
      }
    >
      <ol className="relative ml-2 border-l border-slate-200">
        {events.map((e) => (
          <li key={e.id} className="mb-4 ml-4">
            <span className="absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full bg-teal-600" aria-hidden />
            <p className="text-sm font-medium text-slate-900">
              {ACTION_LABEL[e.action] ?? titleCase(e.action.replace('patient.', ''))}
              {e.patientId !== patientId && <Badge tone="info">from merged record</Badge>}
            </p>
            <p className="text-xs text-slate-500">
              {when(e.occurredAt)} · {e.actorLabel ?? 'System'}
              {e.reason ? ` · Reason: ${e.reason}` : ''}
            </p>
          </li>
        ))}
      </ol>
      {timeline.hasNextPage && (
        <Button
          variant="secondary"
          busy={timeline.isFetchingNextPage}
          onClick={() => void timeline.fetchNextPage()}
        >
          Load more
        </Button>
      )}
    </Card>
  );
}
