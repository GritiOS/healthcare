import {
  ClinicalTemplate,
  createClinicalTemplateSchema,
  TemplateDefinition,
  templateDefinitionSchema,
  TemplateField,
  templateFieldTypeSchema,
  templateKindSchema,
} from '@hms/contracts';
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
  StatusBadge,
  Table,
  useAccess,
  useApi,
  useAuth,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { optionLabel, useDepartments, useMasterOptions } from '../lib/data';
import { ActiveToggle } from './status-actions';

const humanize = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const statusTone = { draft: 'warning', published: 'success', retired: 'neutral' } as const;

export function TemplatesPage() {
  const api = useApi();
  const access = useAccess();
  const [open, setOpen] = useState(false);
  const templates = useQuery({
    queryKey: ['clinical-templates'],
    queryFn: () => api.get<{ data: ClinicalTemplate[] }>('/api/v1/clinical-templates'),
  });
  const departments = useDepartments();
  const deptName = (id: string | null) =>
    id ? (departments.data?.data.find((d) => d.id === id)?.name ?? '—') : 'Whole organization';
  return (
    <>
      <PageHeader
        title="Clinical templates"
        description="Forms doctors and nurses fill in. The product ships no clinical content: your clinicians design these."
        actions={
          access.has('clinical_template:edit') && <Button onClick={() => setOpen(true)}>Add template</Button>
        }
      />
      <Card>
        {!templates.data ? (
          <Loading />
        ) : (
          <Table
            rows={templates.data.data}
            rowKey={(t) => t.id}
            empty="No templates yet."
            columns={[
              { header: 'Code', cell: (t) => <span className="font-mono">{t.code}</span> },
              {
                header: 'Name',
                cell: (t) => (
                  <Link
                    to="/clinical-templates/$id"
                    params={{ id: t.id }}
                    className="font-medium text-teal-700 hover:underline"
                  >
                    {t.name}
                  </Link>
                ),
              },
              { header: 'Kind', cell: (t) => humanize(t.kind) },
              { header: 'Used by', cell: (t) => deptName(t.departmentId) },
              {
                header: 'Versions',
                cell: (t) => (
                  <div className="flex flex-wrap gap-1">
                    {t.versions.slice(0, 3).map((v) => (
                      <Badge key={v.id} tone={statusTone[v.status]}>
                        v{v.number} {v.status}
                      </Badge>
                    ))}
                  </div>
                ),
              },
              { header: 'Status', cell: (t) => <StatusBadge active={t.isActive} /> },
            ]}
          />
        )}
      </Card>
      <Dialog open={open} title="Add template" onClose={() => setOpen(false)}>
        <CreateTemplateForm onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function CreateTemplateForm({ onDone }: { onDone: () => void }) {
  const api = useApi();
  const access = useAccess();
  const { me } = useAuth();
  const navigate = useNavigate();
  const specialties = useMasterOptions('specialties');
  const departments = useDepartments();
  const tenantId = me!.workplace!.tenantId!;
  const orgWide = access.organizationWide('clinical_template:edit');
  const editableDepts = (departments.data?.data ?? []).filter(
    (d) =>
      d.isActive &&
      access.can('clinical_template:edit', {
        organizationId: tenantId,
        branchId: d.branchId,
        departmentId: d.id,
      }),
  );
  const [v, setV] = useState({ code: '', name: '', kind: 'examination', specialtyId: '', departmentId: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const deptValue = v.departmentId || (orgWide ? '' : (editableDepts[0]?.id ?? ''));
  const submit = async () => {
    const parsed = createClinicalTemplateSchema.safeParse({
      ...v,
      specialtyId: v.specialtyId || undefined,
      departmentId: deptValue || undefined,
    });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setBusy(true);
    try {
      const t = await api.post<ClinicalTemplate>('/api/v1/clinical-templates', parsed.data);
      onDone();
      void navigate({ to: '/clinical-templates/$id', params: { id: t.id } });
    } catch (err) {
      if (err instanceof ApiError) {
        const fe = err.fieldErrors();
        if (typeof err.problem.field === 'string') fe[err.problem.field] = err.problem.detail ?? '';
        setErrors(fe);
        if (!Object.keys(fe).length) setError(errorMessage(err));
      } else setError(errorMessage(err));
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
        <Field label="Code" hint="Cannot be changed later." error={errors.code}>
          {(p) => <Input {...p} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} />}
        </Field>
        <Field label="Name" error={errors.name}>
          {(p) => <Input {...p} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
        </Field>
        <Field label="Kind" error={errors.kind}>
          {(p) => (
            <Select {...p} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>
              {templateKindSchema.options.map((k) => (
                <option key={k} value={k}>
                  {humanize(k)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Specialty (optional)" error={errors.specialtyId}>
          {(p) => (
            <Select
              {...p}
              value={v.specialtyId}
              onChange={(e) => setV({ ...v, specialtyId: e.target.value })}
            >
              <option value="">Any</option>
              {specialties.data?.data
                .filter((s) => s.isActive)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {optionLabel(s)}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field label="Department" error={errors.departmentId}>
          {(p) => (
            <Select {...p} value={deptValue} onChange={(e) => setV({ ...v, departmentId: e.target.value })}>
              {orgWide && <option value="">Whole organization</option>}
              {editableDepts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={busy}>
          Add template
        </Button>
      </div>
    </form>
  );
}

const slug = (s: string, taken: string[]) => {
  const base = (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'item'
  )
    .replace(/^[^a-z]+/, 'f_')
    .slice(0, 36);
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}_${n}`;
  return id;
};

export function TemplateDetailPage({ id }: { id: string }) {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const template = useQuery({
    queryKey: ['clinical-template', id],
    queryFn: () => api.get<ClinicalTemplate>(`/api/v1/clinical-templates/${id}`),
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [definition, setDefinition] = useState<TemplateDefinition | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  if (template.isError) return <Alert>Template not found.</Alert>;
  if (!template.data) return <Loading />;
  const t = template.data;
  const canEdit = t.departmentId
    ? access.has('clinical_template:edit') // the API checks the department scope
    : access.organizationWide('clinical_template:edit');
  const version = t.versions.find((v) => v.id === selected) ?? t.versions[0]!;
  const draft = t.versions.find((v) => v.status === 'draft');
  const editable = canEdit && version.status === 'draft';
  const def = editable && definition ? definition : version.definition;
  const dirty = editable && definition !== null;
  const refresh = async (next?: ClinicalTemplate) => {
    if (next) qc.setQueryData(['clinical-template', id], next);
    else await template.refetch();
    void qc.invalidateQueries({ queryKey: ['clinical-templates'] });
  };
  const run = async (fn: () => Promise<ClinicalTemplate | void>, done?: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const next = await fn();
      setDefinition(null);
      setErrors({});
      await refresh(next ?? undefined);
      if (done) setNotice(done);
    } catch (err) {
      if (err instanceof ApiError && err.problem.errors?.length) {
        setErrors(err.fieldErrors());
        setError('Some fields need attention.');
      } else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const edit = (fn: (d: TemplateDefinition) => TemplateDefinition) => setDefinition(fn(structuredClone(def)));
  const save = () => {
    const parsed = templateDefinitionSchema.safeParse(def);
    if (!parsed.success) {
      setErrors(
        Object.fromEntries(parsed.error.issues.map((i) => [['definition', ...i.path].join('.'), i.message])),
      );
      setError('Some fields need attention.');
      return;
    }
    void run(
      () =>
        api.put<ClinicalTemplate>(
          `/api/v1/template-versions/${version.id}`,
          { definition: parsed.data },
          version.version,
        ),
      'Draft saved.',
    );
  };
  const err = (path: string) => errors[`definition.${path}`];
  return (
    <>
      <PageHeader
        title={t.name}
        description={`${humanize(t.kind)} · ${t.code}`}
        actions={
          canEdit && (
            <>
              {!draft && (
                <Button
                  variant="secondary"
                  busy={busy}
                  onClick={() =>
                    void run(
                      () => api.post(`/api/v1/clinical-templates/${t.id}/drafts`),
                      'New draft started from the published version.',
                    )
                  }
                >
                  New draft
                </Button>
              )}
              <ActiveToggle
                path={`/api/v1/clinical-templates/${t.id}`}
                active={t.isActive}
                version={t.version}
                noun="template"
                onDone={() => void refresh()}
              />
            </>
          )
        }
      />
      {error && <Alert>{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      <div className="mt-4 grid gap-6 xl:grid-cols-2">
        <Card
          title={
            <span className="flex items-center gap-2">
              Version
              <Select
                aria-label="Version"
                value={version.id}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setDefinition(null);
                }}
              >
                {t.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.number} · {v.status}
                  </option>
                ))}
              </Select>
            </span>
          }
          actions={
            editable && (
              <>
                <Button variant="secondary" busy={busy} disabled={!dirty} onClick={save}>
                  Save draft
                </Button>
                <Button
                  busy={busy}
                  disabled={dirty}
                  onClick={() =>
                    void run(
                      () =>
                        api.post<ClinicalTemplate>(
                          `/api/v1/template-versions/${version.id}/publish`,
                          {},
                          { version: version.version },
                        ),
                      `Version ${version.number} published.`,
                    )
                  }
                >
                  Publish
                </Button>
              </>
            )
          }
        >
          {!editable && (
            <p className="mb-4 text-sm text-slate-600">
              {version.status === 'draft'
                ? 'You can view this draft.'
                : 'Published versions never change. Start a new draft to make changes; records keep the version they used.'}
            </p>
          )}
          <div className="space-y-6">
            {def.sections.map((s, si) => (
              <fieldset
                key={si}
                className="space-y-3 rounded-md p-3 ring-1 ring-slate-200"
                disabled={!editable}
              >
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <Field label={`Section ${si + 1} title`} error={err(`sections.${si}.title`)}>
                      {(p) => (
                        <Input
                          {...p}
                          value={s.title}
                          onChange={(e) => edit((d) => ((d.sections[si]!.title = e.target.value), d))}
                        />
                      )}
                    </Field>
                  </div>
                  {editable && (
                    <Button variant="ghost" onClick={() => edit((d) => (d.sections.splice(si, 1), d))}>
                      Remove section
                    </Button>
                  )}
                </div>
                {s.fields.map((f, fi) => (
                  <FieldEditor
                    key={fi}
                    field={f}
                    editable={editable}
                    error={(k) => err(`sections.${si}.fields.${fi}.${k}`)}
                    onChange={(next) => edit((d) => ((d.sections[si]!.fields[fi] = next), d))}
                    onRemove={() => edit((d) => (d.sections[si]!.fields.splice(fi, 1), d))}
                  />
                ))}
                {editable && (
                  <Button
                    variant="secondary"
                    onClick={() =>
                      edit((d) => {
                        const ids = d.sections[si]!.fields.map((x) => x.id);
                        d.sections[si]!.fields.push({
                          id: slug('field', ids),
                          label: '',
                          type: 'text',
                          required: false,
                        });
                        return d;
                      })
                    }
                  >
                    Add field
                  </Button>
                )}
              </fieldset>
            ))}
            {editable && (
              <Button
                variant="secondary"
                onClick={() =>
                  edit((d) => {
                    d.sections.push({
                      id: slug(
                        'section',
                        d.sections.map((x) => x.id),
                      ),
                      title: '',
                      fields: [],
                    });
                    return d;
                  })
                }
              >
                Add section
              </Button>
            )}
          </div>
        </Card>
        <Card title="Preview">
          <TemplatePreview definition={def} />
        </Card>
      </div>
    </>
  );
}

function FieldEditor({
  field,
  editable,
  error,
  onChange,
  onRemove,
}: {
  field: TemplateField;
  editable: boolean;
  error: (key: string) => string | undefined;
  onChange: (f: TemplateField) => void;
  onRemove: () => void;
}) {
  const set = (patch: Partial<TemplateField>) => onChange({ ...field, ...patch });
  const isList = field.type === 'select' || field.type === 'multiselect';
  return (
    <div className="grid gap-3 rounded-md bg-slate-50 p-3 sm:grid-cols-6">
      <div className="sm:col-span-3">
        <Field label="Label" error={error('label')}>
          {(p) => <Input {...p} value={field.label} onChange={(e) => set({ label: e.target.value })} />}
        </Field>
      </div>
      <div className="sm:col-span-2">
        <Field label="Type">
          {(p) => (
            <Select
              {...p}
              value={field.type}
              onChange={(e) => set({ type: e.target.value as TemplateField['type'] })}
            >
              {templateFieldTypeSchema.options.map((o) => (
                <option key={o} value={o}>
                  {humanize(o)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <label className="flex items-end gap-2 pb-2 text-sm">
        <input
          type="checkbox"
          checked={field.required ?? false}
          onChange={(e) => set({ required: e.target.checked })}
        />
        Required
      </label>
      {isList && (
        <div className="sm:col-span-6">
          <Field label="Options (one per line)" error={error('options')}>
            {(p) => (
              <textarea
                id={p.id}
                aria-describedby={p['aria-describedby']}
                className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
                rows={3}
                value={(field.options ?? []).join('\n')}
                onChange={(e) => set({ options: e.target.value.split('\n') })}
              />
            )}
          </Field>
        </div>
      )}
      {field.type === 'number' && (
        <>
          <div className="sm:col-span-2">
            <Field label="Unit">
              {(p) => (
                <Input
                  {...p}
                  value={field.unit ?? ''}
                  onChange={(e) => set({ unit: e.target.value || undefined })}
                />
              )}
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field label="Minimum">
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  value={field.min ?? ''}
                  onChange={(e) => set({ min: e.target.value === '' ? undefined : Number(e.target.value) })}
                />
              )}
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field label="Maximum" error={error('max')}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  value={field.max ?? ''}
                  onChange={(e) => set({ max: e.target.value === '' ? undefined : Number(e.target.value) })}
                />
              )}
            </Field>
          </div>
        </>
      )}
      <div className="sm:col-span-5">
        <Field label="Help text (optional)">
          {(p) => (
            <Input
              {...p}
              value={field.help ?? ''}
              onChange={(e) => set({ help: e.target.value || undefined })}
            />
          )}
        </Field>
      </div>
      {editable && (
        <div className="flex items-end">
          <Button variant="ghost" onClick={onRemove}>
            Remove
          </Button>
        </div>
      )}
    </div>
  );
}

/** Renders a definition as the form clinicians will see (Phase 09 reuses it for data entry). */
export function TemplatePreview({ definition }: { definition: TemplateDefinition }) {
  if (!definition.sections.length)
    return <p className="text-sm text-slate-600">Add a section to see the form.</p>;
  return (
    <form className="space-y-6" aria-label="Template preview" onSubmit={(e) => e.preventDefault()}>
      {definition.sections.map((s, si) => (
        <fieldset key={si} className="space-y-3">
          <legend className="text-base font-semibold text-slate-900">{s.title || 'Untitled section'}</legend>
          {s.fields.map((f, fi) => (
            <PreviewField key={fi} field={f} />
          ))}
        </fieldset>
      ))}
    </form>
  );
}

function PreviewField({ field }: { field: TemplateField }) {
  const label = `${field.label || 'Untitled field'}${field.required ? ' *' : ''}${field.unit ? ` (${field.unit})` : ''}`;
  if (field.type === 'checkbox')
    return (
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" /> {label}
      </label>
    );
  if (field.type === 'multiselect')
    return (
      <fieldset>
        <legend className="text-sm font-medium text-slate-700">{label}</legend>
        <div className="mt-1 flex flex-wrap gap-3">
          {(field.options ?? []).filter(Boolean).map((o) => (
            <label key={o} className="inline-flex items-center gap-2 text-sm">
              <input type="checkbox" /> {o}
            </label>
          ))}
        </div>
      </fieldset>
    );
  return (
    <Field label={label} hint={field.help}>
      {(p) =>
        field.type === 'textarea' ? (
          <textarea
            id={p.id}
            aria-describedby={p['aria-describedby']}
            rows={3}
            className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
          />
        ) : field.type === 'select' ? (
          <Select {...p} defaultValue="">
            <option value="">Choose…</option>
            {(field.options ?? []).filter(Boolean).map((o) => (
              <option key={o}>{o}</option>
            ))}
          </Select>
        ) : (
          <Input
            {...p}
            type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}
            min={field.min}
            max={field.max}
          />
        )
      }
    </Field>
  );
}
