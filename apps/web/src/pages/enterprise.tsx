import type {
  ConfigCopyPreview,
  ConfigPart,
  OrganizationExport,
  RecordAccess,
  RetentionDue,
  SensitiveRule,
  SensitiveRuleKind,
  SsoConnection,
} from '@hms/contracts';
import { CONFIG_PARTS, HOSPITAL_CONFIG_PARTS } from '@hms/contracts';
import {
  Alert,
  ApiError,
  Badge,
  Button,
  Card,
  Dialog,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  errorMessage,
  useAccess,
  useApi,
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useBranches, useDepartments, useHospitals } from '../lib/data';

/** Phase 16B screens: SSO, sensitive records and break-glass, privacy review, retention, export, configuration copy. */

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const fmtDate = (d: string) =>
  new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  });
const problemCode = (err: unknown) =>
  err instanceof ApiError ? (err.problem.code as string | undefined) : undefined;
export const isArchived = (err: unknown) => problemCode(err) === 'archived';

function ReasonDialog({
  open,
  title,
  intro,
  submitLabel,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  intro: string;
  submitLabel: string;
  onClose: () => void;
  onSubmit: (reason: string) => Promise<unknown>;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setReason('');
      setError('');
    }
  }, [open]);
  return (
    <Dialog open={open} onClose={onClose} title={title}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            await onSubmit(reason);
            onClose();
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="text-sm text-slate-600">{intro}</p>
        {error && <Alert>{error}</Alert>}
        <Field
          label="Reason"
          hint="At least 5 characters. It is recorded and reviewed by the privacy officer."
        >
          {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />}
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy} disabled={reason.trim().length < 5}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------------------------ break-glass
/** R16-22: a sensitive record outside the caller's treating team, with the break-glass action (EN-02). */
export function RestrictedRecord({ patientId, compact }: { patientId: string; compact?: boolean }) {
  const api = useApi();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  return (
    <div
      className={
        compact
          ? 'text-sm text-slate-600'
          : 'rounded-md bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200'
      }
    >
      <span className="font-medium">Restricted record.</span> It is sensitive and you are not on the treating
      team.{' '}
      <button type="button" className="font-medium text-teal-700 underline" onClick={() => setOpen(true)}>
        Declare a reason to view
      </button>
      <ReasonDialog
        open={open}
        title="Open restricted records (break-glass)"
        intro="You can read this patient's sensitive records for one hour. Your name, the time and your reason are recorded."
        submitLabel="Open records"
        onClose={() => setOpen(false)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/patients/${patientId}/break-glass`, { reason });
          await qc.invalidateQueries();
        }}
      />
    </div>
  );
}

/** R16-23: an archived patient opens after a declared reason (audited). */
export function ArchivedRecordNotice({ patientId }: { patientId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  return (
    <Card title="Archived record">
      <p className="text-sm text-slate-600">
        This patient's records are past their retention period and archived. They are kept in full and can be
        opened for a reason, which is recorded.
      </p>
      <div className="mt-3">
        <Button onClick={() => setOpen(true)}>Declare a reason to open</Button>
      </div>
      <ReasonDialog
        open={open}
        title="Open an archived record"
        intro="You can open this record for 24 hours."
        submitLabel="Open record"
        onClose={() => setOpen(false)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/patients/${patientId}/archived-access`, { reason });
          await qc.invalidateQueries();
        }}
      />
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ single sign-on
/** R16-20: the organization's OpenID Connect connection and its password sign-in policy. */
export function SsoSettingsPage() {
  const api = useApi();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['sso-connection'],
    queryFn: () =>
      api.get<{ connection: SsoConnection | null; redirectUri: string }>('/api/v1/sso-connection'),
  });
  const c = q.data?.connection;
  const [form, setForm] = useState({
    issuer: '',
    clientId: '',
    clientSecret: '',
    domains: '',
    passwordSignIn: true,
    isEnabled: true,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (c)
      setForm({
        issuer: c.issuer,
        clientId: c.clientId,
        clientSecret: '',
        domains: c.domains.join(', '),
        passwordSignIn: c.passwordSignIn,
        isEnabled: c.isEnabled,
      });
  }, [c]);
  const save = useMutation({
    mutationFn: () =>
      api.request('/api/v1/sso-connection', {
        method: 'PUT',
        body: {
          issuer: form.issuer.trim(),
          clientId: form.clientId.trim(),
          ...(form.clientSecret && { clientSecret: form.clientSecret }),
          domains: form.domains.split(/[\s,;]+/).filter(Boolean),
          passwordSignIn: form.passwordSignIn,
          isEnabled: form.isEnabled,
        },
      }),
    onSuccess: async () => {
      setErrors({});
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['sso-connection'] });
    },
    onError: (err) => {
      setSaved(false);
      setErrors(err instanceof ApiError ? err.fieldErrors() : {});
    },
  });
  if (q.error)
    return (
      <>
        <PageHeader title="Single sign-on" />
        <Alert tone="info">
          {problemCode(q.error) === undefined &&
          q.error instanceof ApiError &&
          q.error.problem.type.endsWith('entitlement-required')
            ? 'Single sign-on is part of the Enterprise plan.'
            : errorMessage(q.error)}
        </Alert>
      </>
    );
  if (q.isLoading) return <Loading />;
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const domainError = Object.entries(errors).find(([k]) => k.startsWith('domains'))?.[1];
  return (
    <>
      <PageHeader
        title="Single sign-on"
        description="Staff sign in with your organization's identity provider (OpenID Connect). Accounts and roles stay here: only invited staff can sign in."
      />
      {saved && <Alert tone="success">Saved.</Alert>}
      {save.error && !Object.keys(errors).length && <Alert>{errorMessage(save.error)}</Alert>}
      <Card title="Identity provider">
        <form
          className="grid max-w-2xl gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field label="Redirect address to register at the provider">
            {(f) => <Input {...f} readOnly value={q.data!.redirectUri} />}
          </Field>
          <Field
            label="Issuer URL"
            error={errors.issuer}
            hint="For example https://login.microsoftonline.com/<tenant>/v2.0"
          >
            {(f) => <Input {...f} value={form.issuer} onChange={set('issuer')} />}
          </Field>
          <Field label="Client ID" error={errors.clientId}>
            {(f) => <Input {...f} value={form.clientId} onChange={set('clientId')} />}
          </Field>
          <Field
            label="Client secret"
            error={errors.clientSecret}
            hint={c?.hasSecret ? 'Saved. Leave empty to keep it.' : 'Stored encrypted; never shown again.'}
          >
            {(f) => (
              <Input
                {...f}
                type="password"
                autoComplete="new-password"
                value={form.clientSecret}
                onChange={set('clientSecret')}
              />
            )}
          </Field>
          <Field
            label="Email domains"
            error={domainError}
            hint="Separated by commas, for example lakeview.in, lakeviewhealth.com"
          >
            {(f) => <Input {...f} value={form.domains} onChange={set('domains')} />}
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.isEnabled}
              onChange={(e) => setForm((f) => ({ ...f, isEnabled: e.target.checked }))}
            />
            Single sign-on is on
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={!form.passwordSignIn}
              onChange={(e) => setForm((f) => ({ ...f, passwordSignIn: !e.target.checked }))}
            />
            Require single sign-on (owners may still use their password)
          </label>
          <div>
            <Button type="submit" busy={save.isPending}>
              Save
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ sensitive records
const KIND_LABEL: Record<SensitiveRuleKind, string> = {
  department: 'Department',
  template: 'Clinical template',
  diagnosis_code: 'Diagnosis code',
};

/** R16-22: which records are restricted to the treating team. */
export function SensitiveRecordsPage() {
  const api = useApi();
  const qc = useQueryClient();
  const departments = useDepartments();
  const templates = useQuery({
    queryKey: ['clinical-templates-all'],
    queryFn: () =>
      api.get<{ data: { id: string; name: string; code: string }[] }>('/api/v1/clinical-templates', {
        limit: 200,
      }),
  });
  const rules = useQuery({
    queryKey: ['sensitive-rules'],
    queryFn: () => api.get<{ data: SensitiveRule[] }>('/api/v1/sensitive-rules'),
  });
  const [kind, setKind] = useState<SensitiveRuleKind>('department');
  const [target, setTarget] = useState('');
  const [label, setLabel] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const add = useMutation({
    mutationFn: () =>
      api.post('/api/v1/sensitive-rules', {
        kind,
        label,
        ...(kind === 'department' && { departmentId: target }),
        ...(kind === 'template' && { templateId: target }),
        ...(kind === 'diagnosis_code' && { codePrefix: target }),
      }),
    onSuccess: async () => {
      setTarget('');
      setLabel('');
      setErrors({});
      await qc.invalidateQueries({ queryKey: ['sensitive-rules'] });
    },
    onError: (err) => setErrors(err instanceof ApiError ? err.fieldErrors() : {}),
  });
  const toggle = useMutation({
    mutationFn: (r: SensitiveRule) =>
      api.request(`/api/v1/sensitive-rules/${r.id}`, {
        method: 'PATCH',
        body: { isActive: !r.isActive },
        version: r.version,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sensitive-rules'] }),
  });
  if (rules.error) return <Alert>{errorMessage(rules.error)}</Alert>;
  if (rules.isLoading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Sensitive records"
        description="Records of visits in these departments or with these diagnoses, and documents written with these templates, are hidden from staff outside the treating team unless they declare a reason (break-glass)."
      />
      <Card title="Mark as sensitive">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <div className="w-48">
            <Field label="Kind">
              {(f) => (
                <Select
                  {...f}
                  value={kind}
                  onChange={(e) => {
                    setKind(e.target.value as SensitiveRuleKind);
                    setTarget('');
                  }}
                >
                  {(Object.keys(KIND_LABEL) as SensitiveRuleKind[]).map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL[k]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="w-64">
            {kind === 'diagnosis_code' ? (
              <Field
                label="Code or start of code"
                error={errors.codePrefix}
                hint="For example B20 (HIV disease) or F (mental disorders)"
              >
                {(f) => (
                  <Input {...f} value={target} onChange={(e) => setTarget(e.target.value.toUpperCase())} />
                )}
              </Field>
            ) : (
              <Field label={KIND_LABEL[kind]} error={errors.departmentId ?? errors.templateId}>
                {(f) => (
                  <Select {...f} value={target} onChange={(e) => setTarget(e.target.value)}>
                    <option value="">Choose…</option>
                    {(kind === 'department'
                      ? (departments.data?.data ?? [])
                      : (templates.data?.data ?? [])
                    ).map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
          </div>
          <div className="w-64">
            <Field label="Label" error={errors.label}>
              {(f) => <Input {...f} value={label} onChange={(e) => setLabel(e.target.value)} />}
            </Field>
          </div>
          <Button type="submit" busy={add.isPending} disabled={!target || label.trim().length < 2}>
            Add
          </Button>
        </form>
        {add.error && !Object.keys(errors).length && (
          <div className="mt-3">
            <Alert>{errorMessage(add.error)}</Alert>
          </div>
        )}
      </Card>
      <Card title="Sensitive">
        <Table
          rows={rules.data?.data ?? []}
          rowKey={(r) => r.id}
          empty="Nothing is marked sensitive."
          columns={[
            { header: 'Label', cell: (r) => r.label },
            { header: 'Kind', cell: (r) => KIND_LABEL[r.kind] },
            { header: 'What', cell: (r) => r.department?.name ?? r.template?.name ?? r.codePrefix },
            {
              header: 'Status',
              cell: (r) => (
                <Badge tone={r.isActive ? 'success' : 'neutral'}>{r.isActive ? 'On' : 'Off'}</Badge>
              ),
            },
            {
              header: '',
              cell: (r) => (
                <Button variant="ghost" onClick={() => toggle.mutate(r)}>
                  {r.isActive ? 'Switch off' : 'Switch on'}
                </Button>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ privacy review
/** R16-22: every break-glass and archived-record access, reviewed once by the privacy officer. */
export function RecordAccessPage() {
  const api = useApi();
  const qc = useQueryClient();
  const [reviewed, setReviewed] = useState<'no' | 'yes' | 'all'>('no');
  const list = useQuery({
    queryKey: ['record-access', reviewed],
    queryFn: () => api.get<{ data: RecordAccess[] }>('/api/v1/record-access', { reviewed }),
  });
  const review = useMutation({
    mutationFn: (v: { id: string; outcome: 'appropriate' | 'inappropriate' }) =>
      api.post(`/api/v1/record-access/${v.id}/review`, { outcome: v.outcome }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['record-access'] }),
  });
  return (
    <>
      <PageHeader
        title="Record access review"
        description="Break-glass and archived-record access with the reasons given."
      />
      <Card
        actions={
          <Select
            aria-label="Show"
            value={reviewed}
            onChange={(e) => setReviewed(e.target.value as typeof reviewed)}
          >
            <option value="no">To review</option>
            <option value="yes">Reviewed</option>
            <option value="all">All</option>
          </Select>
        }
      >
        {list.error && <Alert>{errorMessage(list.error)}</Alert>}
        {review.error && <Alert>{errorMessage(review.error)}</Alert>}
        {list.isLoading ? (
          <Loading />
        ) : (
          <Table
            rows={list.data?.data ?? []}
            rowKey={(r) => r.id}
            empty="Nothing to review."
            columns={[
              { header: 'When', cell: (r) => fmtTime(r.grantedAt) },
              { header: 'Who', cell: (r) => r.member.name },
              { header: 'Patient', cell: (r) => `${r.patient.name} (${r.patient.uhid})` },
              {
                header: 'Kind',
                cell: (r) => (r.purpose === 'break_glass' ? 'Break-glass' : 'Archived record'),
              },
              { header: 'Reason', cell: (r) => r.reason },
              {
                header: 'Review',
                cell: (r) =>
                  r.review ? (
                    <Badge tone={r.review.outcome === 'appropriate' ? 'success' : 'danger'}>
                      {r.review.outcome === 'appropriate' ? 'Appropriate' : 'Inappropriate'} ·{' '}
                      {r.review.reviewer.name}
                    </Badge>
                  ) : (
                    <div className="flex gap-1">
                      <Button
                        variant="ghost"
                        onClick={() => review.mutate({ id: r.id, outcome: 'appropriate' })}
                      >
                        Appropriate
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => review.mutate({ id: r.id, outcome: 'inappropriate' })}
                      >
                        Inappropriate
                      </Button>
                    </div>
                  ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ retention
const RETENTION_KIND: Record<string, string> = {
  outpatient: 'Outpatient',
  inpatient: 'Inpatient',
  medico_legal: 'Medico-legal',
};

/** R16-23: records past their retention period, archiving and restoring (nothing is deleted). */
export function RetentionPage() {
  const api = useApi();
  const qc = useQueryClient();
  const due = useQuery({
    queryKey: ['retention-due'],
    queryFn: () => api.get<RetentionDue>('/api/v1/retention/due'),
  });
  const archived = useQuery({
    queryKey: ['retention-archived'],
    queryFn: () =>
      api.get<{
        data: { patientId: string; uhid: string; name: string; archivedAt: string; reason: string }[];
      }>('/api/v1/retention/archived'),
  });
  const [chosen, setChosen] = useState<string[]>([]);
  const [archiving, setArchiving] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['retention-due'] });
    await qc.invalidateQueries({ queryKey: ['retention-archived'] });
  };
  if (due.error) return <Alert>{errorMessage(due.error)}</Alert>;
  if (due.isLoading) return <Loading />;
  const p = due.data!.periods;
  const years = (n: number) => (n ? `${n} ${n === 1 ? 'year' : 'years'}` : 'no limit');
  const rows = due.data!.data;
  return (
    <>
      <PageHeader
        title="Retention"
        description="Records past the retention periods your organization set are listed for archiving. Archiving takes them out of everyday lists; nothing is deleted. Records on legal hold are never archived."
      />
      {notice && <Alert tone="success">{notice}</Alert>}
      <Card title="Retention periods">
        <p className="text-sm text-slate-600">
          Outpatients: {years(p.outpatientYears)} · Inpatients: {years(p.inpatientYears)} · Medico-legal
          cases: {years(p.medicoLegalYears)}, counted from the last visit. Change them under Settings
          (retention).
        </p>
      </Card>
      <Card
        title="Past their period"
        actions={
          <Button disabled={!chosen.length} onClick={() => setArchiving(true)}>
            Archive {chosen.length || ''}
          </Button>
        }
      >
        <Table
          rows={rows}
          rowKey={(r) => r.patientId}
          empty="No records are past their retention period."
          columns={[
            {
              header: '',
              cell: (r) =>
                r.legalHold ? null : (
                  <input
                    type="checkbox"
                    aria-label={`Choose ${r.uhid}`}
                    checked={chosen.includes(r.patientId)}
                    onChange={(e) =>
                      setChosen((c) =>
                        e.target.checked ? [...c, r.patientId] : c.filter((x) => x !== r.patientId),
                      )
                    }
                  />
                ),
            },
            { header: 'UHID', cell: (r) => r.uhid },
            { header: 'Patient', cell: (r) => r.name },
            { header: 'Kind', cell: (r) => RETENTION_KIND[r.kind] },
            { header: 'Last visit', cell: (r) => fmtDate(r.lastActivity) },
            { header: 'Due since', cell: (r) => fmtDate(r.dueSince) },
            { header: '', cell: (r) => (r.legalHold ? <Badge tone="warning">Legal hold</Badge> : null) },
          ]}
        />
      </Card>
      <Card title="Archived">
        <Table
          rows={archived.data?.data ?? []}
          rowKey={(r) => r.patientId}
          empty="No archived records."
          columns={[
            { header: 'UHID', cell: (r) => r.uhid },
            { header: 'Patient', cell: (r) => r.name },
            { header: 'Archived', cell: (r) => fmtTime(r.archivedAt) },
            { header: 'Reason', cell: (r) => r.reason },
            {
              header: '',
              cell: (r) => (
                <Button variant="ghost" onClick={() => setRestoring(r.patientId)}>
                  Restore
                </Button>
              ),
            },
          ]}
        />
      </Card>
      <ReasonDialog
        open={archiving}
        title="Archive records"
        intro={`${chosen.length} patient record${chosen.length === 1 ? '' : 's'} will leave everyday lists. They can be opened with a reason or restored.`}
        submitLabel="Archive"
        onClose={() => setArchiving(false)}
        onSubmit={async (reason) => {
          const r = await api.post<{ archived: string[]; skipped: unknown[] }>('/api/v1/retention/archive', {
            patientIds: chosen,
            reason,
          });
          setChosen([]);
          setNotice(`Archived ${r.archived.length}; skipped ${r.skipped.length}.`);
          await refresh();
        }}
      />
      <ReasonDialog
        open={!!restoring}
        title="Restore a record"
        intro="The record returns to everyday use."
        submitLabel="Restore"
        onClose={() => setRestoring(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/retention/archived/${restoring}/restore`, { reason });
          setNotice('Restored.');
          await refresh();
        }}
      />
    </>
  );
}

// ------------------------------------------------------------------------------------------------ organization export
/** R16-24: the owner's export of the organization's data. */
export function DataExportPage() {
  const api = useApi();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['org-exports'],
    queryFn: () => api.get<{ data: OrganizationExport[] }>('/api/v1/organization/exports'),
  });
  const [downloadError, setDownloadError] = useState('');
  const make = useMutation({
    mutationFn: () => api.post<OrganizationExport>('/api/v1/organization/exports', {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['org-exports'] }),
  });
  const download = async (x: OrganizationExport) => {
    setDownloadError('');
    try {
      const blob = await api.blob(`/api/v1/organization/exports/${x.id}/file`);
      const url = URL.createObjectURL(new Blob([blob], { type: 'application/zip' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = x.fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setDownloadError(errorMessage(err));
    }
  };
  return (
    <>
      <PageHeader
        title="Data export"
        description="Patients, visits, the index of clinical documents, bills and payments as CSV files in a ZIP. Each export can be downloaded for 24 hours."
        actions={
          <Button busy={make.isPending} onClick={() => make.mutate()}>
            Export now
          </Button>
        }
      />
      {(make.error || downloadError) && (
        <Alert>{make.error ? errorMessage(make.error) : downloadError}</Alert>
      )}
      <Card>
        {list.isLoading ? (
          <Loading />
        ) : (
          <Table
            rows={list.data?.data ?? []}
            rowKey={(x) => x.id}
            empty="No exports yet."
            columns={[
              { header: 'Made', cell: (x) => fmtTime(x.createdAt) },
              {
                header: 'Contents',
                cell: (x) =>
                  Object.entries(x.counts)
                    .map(([k, v]) => `${v} ${k}`)
                    .join(', '),
              },
              { header: 'Size', cell: (x) => `${(x.sizeBytes / 1024).toFixed(1)} KB` },
              {
                header: 'Available until',
                cell: (x) => (x.expired ? <Badge tone="neutral">Expired</Badge> : fmtTime(x.expiresAt)),
              },
              {
                header: '',
                cell: (x) =>
                  x.expired ? null : (
                    <Button variant="ghost" onClick={() => void download(x)}>
                      Download
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Card>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ configuration copy
const PART_LABEL: Record<ConfigPart, string> = {
  settings: 'Settings',
  tariffs: 'Tariffs',
  departments: 'Departments',
  hours: 'Opening hours',
  holidays: 'Holidays (upcoming)',
  shifts: 'Shifts',
};

/** R16-21: settings, tariffs and branch set-up copied to another hospital or branch, previewed first. */
export function ConfigurationCopyPage() {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const hospitals = useHospitals();
  const branches = useBranches();
  const [sourceType, setSourceType] = useState<'hospital' | 'branch'>('branch');
  const [sourceId, setSourceId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [parts, setParts] = useState<ConfigPart[]>(['departments', 'hours', 'shifts']);
  const [preview, setPreview] = useState<ConfigCopyPreview | null>(null);
  const [notice, setNotice] = useState('');
  const history = useQuery({
    queryKey: ['configuration-copies'],
    queryFn: () =>
      api.get<{
        data: {
          id: string;
          source: { name: string };
          target: { name: string };
          parts: ConfigPart[];
          copiedBy: { name: string };
          copiedAt: string;
        }[];
      }>('/api/v1/configuration-copies'),
  });
  const options =
    sourceType === 'hospital'
      ? (hospitals.data?.data ?? [])
      : (branches.data?.data ?? []).filter((b) => b.isActive);
  const allowed = sourceType === 'hospital' ? HOSPITAL_CONFIG_PARTS : CONFIG_PARTS;
  const input = { sourceType, sourceId, targetId, parts: parts.filter((p) => allowed.includes(p)) };
  const run = useMutation({
    mutationFn: (apply: boolean) =>
      apply
        ? api.post<ConfigCopyPreview>('/api/v1/configuration-copies', input)
        : api.post<ConfigCopyPreview>('/api/v1/configuration-copies/preview', input),
    onSuccess: async (r, apply) => {
      setPreview(r);
      if (apply) {
        const total = r.parts.reduce((s, p) => s + p.add + p.change, 0);
        setNotice(`Copied: ${total} item${total === 1 ? '' : 's'} added or changed.`);
        await qc.invalidateQueries();
      } else setNotice('');
    },
  });
  if (!access.has('configuration:copy')) return <Alert>You cannot copy configuration.</Alert>;
  return (
    <>
      <PageHeader
        title="Copy configuration"
        description="Set up a new hospital or branch from an existing one. Services, templates, leave types and pay components are shared across the organization already."
      />
      {notice && <Alert tone="success">{notice}</Alert>}
      {run.error && <Alert>{errorMessage(run.error)}</Alert>}
      <Card>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Copy between">
            {(f) => (
              <Select
                {...f}
                value={sourceType}
                onChange={(e) => {
                  setSourceType(e.target.value as 'hospital' | 'branch');
                  setSourceId('');
                  setTargetId('');
                  setPreview(null);
                }}
              >
                <option value="branch">Branches</option>
                <option value="hospital">Hospitals</option>
              </Select>
            )}
          </Field>
          <Field label="From">
            {(f) => (
              <Select
                {...f}
                value={sourceId}
                onChange={(e) => {
                  setSourceId(e.target.value);
                  setPreview(null);
                }}
              >
                <option value="">Choose…</option>
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="To">
            {(f) => (
              <Select
                {...f}
                value={targetId}
                onChange={(e) => {
                  setTargetId(e.target.value);
                  setPreview(null);
                }}
              >
                <option value="">Choose…</option>
                {options
                  .filter((o) => o.id !== sourceId)
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        </div>
        <fieldset className="mt-4">
          <legend className="text-sm font-medium text-slate-700">What to copy</legend>
          <div className="mt-2 flex flex-wrap gap-4">
            {allowed.map((p) => (
              <label key={p} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={parts.includes(p)}
                  onChange={(e) => {
                    setParts((x) => (e.target.checked ? [...x, p] : x.filter((y) => y !== p)));
                    setPreview(null);
                  }}
                />
                {PART_LABEL[p]}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="mt-4 flex gap-2">
          <Button
            variant="secondary"
            disabled={!sourceId || !targetId || !input.parts.length}
            busy={run.isPending && !run.variables}
            onClick={() => run.mutate(false)}
          >
            Preview
          </Button>
          <Button
            disabled={!preview}
            busy={run.isPending && !!run.variables}
            onClick={() => run.mutate(true)}
          >
            Copy
          </Button>
        </div>
      </Card>
      {preview && (
        <Card title="Preview">
          {preview.parts.map((p) => (
            <div key={p.part} className="mb-4">
              <h3 className="text-sm font-semibold text-slate-900">
                {PART_LABEL[p.part]}: {p.add} to add, {p.change} to change, {p.same} already the same
              </h3>
              <ul className="mt-1 list-inside list-disc text-sm text-slate-600">
                {p.items
                  .filter((i) => i.action !== 'same')
                  .map((i) => (
                    <li key={i.key}>
                      {i.action === 'add' ? 'Add' : 'Change'}: {i.label}
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </Card>
      )}
      <Card title="Copies made">
        <Table
          rows={history.data?.data ?? []}
          rowKey={(c) => c.id}
          empty="No copies yet."
          columns={[
            { header: 'When', cell: (c) => fmtTime(c.copiedAt) },
            { header: 'From', cell: (c) => c.source.name },
            { header: 'To', cell: (c) => c.target.name },
            { header: 'What', cell: (c) => c.parts.map((p) => PART_LABEL[p]).join(', ') },
            { header: 'By', cell: (c) => c.copiedBy.name },
          ]}
        />
      </Card>
    </>
  );
}
