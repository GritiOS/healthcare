import type {
  InvestigationDefinition,
  InvestigationDefinitionBody,
  LabDefinition,
  LabParameter,
  Modality,
  RadiologyDefinition,
  ReferenceRange,
} from '@hms/contracts';
import { LAB_PARAMETER_TYPES, RANGE_SEXES } from '@hms/contracts';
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
  useAccess,
  useApi,
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { BranchPicker, useBranchChoice } from './appointments';
import { Grid } from './prescribing';

/**
 * Investigation definitions and modalities (Phase 12, R12-2, R12-11). Parameters, reference ranges, critical
 * limits and report sections are entered by the organization; the product ships none (D-08). A published
 * version is never changed: edits go into a new draft, and publishing it retires the previous version.
 */

interface ServiceRow {
  id: string;
  code: string;
  name: string;
  kind: 'lab' | 'radiology';
  isActive: boolean;
  published: { id: string; number: number } | null;
  draft: { id: string; number: number } | null;
}

const TYPE_LABEL = { numeric: 'Number', text: 'Text', choice: 'Choice' } as const;
const textarea = 'block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300';
const YEAR = 365.25;
const toYears = (days: number | undefined) =>
  days === undefined ? '' : String(Math.round((days / YEAR) * 100) / 100);
const toDays = (years: string) => (years.trim() === '' ? undefined : Math.round(Number(years) * YEAR));
const num = (s: string) => (s.trim() === '' ? undefined : Number(s));
const str = (s: string) => (s.trim() === '' ? undefined : s.trim());

export function InvestigationsSetupPage() {
  const access = useAccess();
  const [tab, setTab] = useState<'definitions' | 'modalities'>('definitions');
  return (
    <>
      <PageHeader
        title="Investigations setup"
        description="Your organization's test definitions (parameters, ranges, critical limits, report sections) and radiology modalities."
      />
      <div role="tablist" className="mb-4 flex gap-1 border-b border-slate-200">
        {(
          [
            ['definitions', 'Test definitions'],
            ['modalities', 'Modalities'],
          ] as const
        ).map(([key, label]) => (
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
      {tab === 'definitions' ? (
        <Definitions canEdit={access.has('investigation_definition:edit')} />
      ) : (
        <Modalities canEdit={access.has('investigation_definition:edit')} />
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------- definitions
function Definitions({ canEdit }: { canEdit: boolean }) {
  const api = useApi();
  const [kind, setKind] = useState('');
  const [editing, setEditing] = useState<ServiceRow | null>(null);
  const list = useQuery({
    queryKey: ['diagnostics', 'services', kind],
    queryFn: () =>
      api.get<{ data: ServiceRow[] }>('/api/v1/investigation-services', { kind: kind || undefined }),
  });
  return (
    <Card
      title="Lab and radiology services"
      actions={
        <Select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">All</option>
          <option value="lab">Lab</option>
          <option value="radiology">Radiology</option>
        </Select>
      }
    >
      <p className="mb-3 text-sm text-slate-600">
        Services come from the service master. A test without a published definition takes one free-text
        result.
      </p>
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {!list.data ? (
        <Loading />
      ) : (
        <Grid
          columns={['Code', 'Service', 'Kind', 'Published', 'Draft', '']}
          rows={list.data.data.map((s) => [
            <span key="c" className="font-mono text-xs">
              {s.code}
            </span>,
            <span key="n">
              {s.name} {!s.isActive && <Badge>Inactive</Badge>}
            </span>,
            s.kind === 'lab' ? 'Lab' : 'Radiology',
            s.published ? `Version ${s.published.number}` : <Badge tone="warning">None (free text)</Badge>,
            s.draft ? <Badge tone="info">Version {s.draft.number}</Badge> : '—',
            <Button key="e" variant="ghost" onClick={() => setEditing(s)}>
              {canEdit ? (s.draft ? 'Edit draft' : 'Open') : 'View'}
            </Button>,
          ])}
          empty="No lab or radiology services. Add them in the service master."
        />
      )}
      <Dialog
        open={!!editing}
        wide
        title={editing ? `${editing.name} · definition` : ''}
        onClose={() => setEditing(null)}
      >
        {editing && <DefinitionPanel service={editing} canEdit={canEdit} />}
      </Dialog>
    </Card>
  );
}

function DefinitionPanel({ service, canEdit }: { service: ServiceRow; canEdit: boolean }) {
  const api = useApi();
  const qc = useQueryClient();
  const versions = useQuery({
    queryKey: ['diagnostics', 'definitions', service.id],
    queryFn: () =>
      api.get<{ data: InvestigationDefinition[] }>(
        `/api/v1/services/${service.id}/investigation-definitions`,
      ),
  });
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['diagnostics', 'definitions', service.id] }),
      qc.invalidateQueries({ queryKey: ['diagnostics', 'services'] }),
    ]);
  const create = useMutation({
    mutationFn: () => api.post(`/api/v1/services/${service.id}/investigation-definitions`),
    onSuccess: refresh,
  });
  if (versions.isError) return <Alert>{errorMessage(versions.error)}</Alert>;
  if (!versions.data) return <Loading />;
  const draft = versions.data.data.find((d) => d.status === 'draft');
  const published = versions.data.data.find((d) => d.status === 'published');
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-600">
        {published
          ? `Version ${published.number} is in use.`
          : 'No version is published: results are entered as free text.'}{' '}
        {versions.data.data.filter((d) => d.status === 'retired').length > 0 &&
          `${versions.data.data.filter((d) => d.status === 'retired').length} earlier version(s) are kept for results that used them.`}
      </p>
      {draft && canEdit ? (
        <DefinitionEditor key={draft.version} def={draft} onSaved={refresh} />
      ) : (
        <>
          {published && <DefinitionSummary body={published.definition} />}
          {canEdit && (
            <div>
              <Button busy={create.isPending} onClick={() => create.mutate()}>
                {published ? 'Start a new version' : 'Create a definition'}
              </Button>
              <p className="mt-1 text-xs text-slate-500">
                The new draft starts as a copy of the version in use. Results keep the version they were
                entered with.
              </p>
            </div>
          )}
          {create.isError && <Alert>{errorMessage(create.error)}</Alert>}
        </>
      )}
    </div>
  );
}

function DefinitionSummary({ body }: { body: InvestigationDefinitionBody }) {
  if (body.kind === 'radiology')
    return (
      <div className="grid gap-1 text-sm">
        {body.preparation && <p>Preparation: {body.preparation}</p>}
        {body.durationMinutes && <p>Exam length: {body.durationMinutes} minutes</p>}
        <p>Report sections: {body.sections.map((s) => s.label).join(', ')}</p>
      </div>
    );
  return (
    <div className="grid gap-2 text-sm">
      <p>
        Sample: {body.sampleType}
        {body.container ? ` · Container: ${body.container}` : ''}
        {body.method ? ` · Method: ${body.method}` : ''}
      </p>
      <Grid
        columns={['Code', 'Parameter', 'Type', 'Unit', 'Ranges', 'Critical']}
        rows={body.parameters.map((p) => [
          p.code,
          p.name,
          TYPE_LABEL[p.type],
          p.unit ?? '',
          p.ranges.length,
          [p.criticalLow, p.criticalHigh].some((x) => x !== undefined)
            ? `${p.criticalLow ?? '—'} / ${p.criticalHigh ?? '—'}`
            : '—',
        ])}
        empty="No parameters."
      />
    </div>
  );
}

function DefinitionEditor({
  def,
  onSaved,
}: {
  def: InvestigationDefinition;
  onSaved: () => Promise<unknown>;
}) {
  const api = useApi();
  const [body, setBody] = useState<InvestigationDefinitionBody>(def.definition);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const run = async (label: string, publish: boolean) => {
    setBusy(label);
    setErrors({});
    setError('');
    try {
      const saved = await api.put<InvestigationDefinition>(
        `/api/v1/investigation-definitions/${def.id}`,
        { definition: body },
        def.version,
      );
      if (publish)
        await api.post(`/api/v1/investigation-definitions/${def.id}/publish`, undefined, {
          version: saved.version,
        });
      await onSaved();
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setErrors(err.fieldErrors());
    } finally {
      setBusy('');
    }
  };
  const fieldErrors = Object.entries(errors);
  return (
    <div className="grid gap-4">
      <Badge tone="info">Draft version {def.number}</Badge>
      {body.kind === 'lab' ? (
        <LabEditor body={body} onChange={setBody} />
      ) : (
        <RadiologyEditor body={body} onChange={setBody} />
      )}
      {error && (
        <Alert>
          {error}
          {fieldErrors.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {fieldErrors.map(([k, v]) => (
                <li key={k}>
                  {k.replace(/^definition\./, '')}: {v}
                </li>
              ))}
            </ul>
          )}
        </Alert>
      )}
      <div className="flex gap-2">
        <Button variant="secondary" busy={busy === 'save'} onClick={() => void run('save', false)}>
          Save draft
        </Button>
        <Button busy={busy === 'publish'} onClick={() => void run('publish', true)}>
          Publish
        </Button>
      </div>
      <p className="text-xs text-slate-500">
        Publishing makes this version the one used for new results and retires the previous version.
      </p>
    </div>
  );
}

function LabEditor({ body, onChange }: { body: LabDefinition; onChange: (b: LabDefinition) => void }) {
  const setParam = (i: number, p: LabParameter) =>
    onChange({ ...body, parameters: body.parameters.map((x, j) => (j === i ? p : x)) });
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Sample type">
          {(f) => (
            <Input
              {...f}
              value={body.sampleType}
              onChange={(e) => onChange({ ...body, sampleType: e.target.value })}
            />
          )}
        </Field>
        <Field label="Container (optional)">
          {(f) => (
            <Input
              {...f}
              value={body.container ?? ''}
              onChange={(e) => onChange({ ...body, container: str(e.target.value) })}
            />
          )}
        </Field>
        <Field label="Method (optional)">
          {(f) => (
            <Input
              {...f}
              value={body.method ?? ''}
              onChange={(e) => onChange({ ...body, method: str(e.target.value) })}
            />
          )}
        </Field>
      </div>
      {body.parameters.map((p, i) => (
        <ParameterEditor
          key={i}
          index={i}
          param={p}
          onChange={(x) => setParam(i, x)}
          onRemove={
            body.parameters.length > 1
              ? () => onChange({ ...body, parameters: body.parameters.filter((_, j) => j !== i) })
              : undefined
          }
        />
      ))}
      <div>
        <Button
          variant="secondary"
          onClick={() =>
            onChange({
              ...body,
              parameters: [
                ...body.parameters,
                { code: `P${body.parameters.length + 1}`, name: '', type: 'numeric', ranges: [] },
              ],
            })
          }
        >
          Add parameter
        </Button>
      </div>
    </div>
  );
}

function ParameterEditor({
  index,
  param: p,
  onChange,
  onRemove,
}: {
  index: number;
  param: LabParameter;
  onChange: (p: LabParameter) => void;
  onRemove?: () => void;
}) {
  const numeric = p.type === 'numeric';
  const setType = (type: LabParameter['type']) =>
    onChange({
      code: p.code,
      name: p.name,
      type,
      ...(p.unit ? { unit: p.unit } : {}),
      ...(type === 'choice' ? { choices: p.choices ?? ['Positive', 'Negative'] } : {}),
      ranges:
        type === 'numeric'
          ? p.ranges
          : p.ranges.filter((r) => r.text).map((r) => ({ ...r, low: undefined, high: undefined })),
    });
  const setRange = (j: number, r: ReferenceRange) =>
    onChange({ ...p, ranges: p.ranges.map((x, k) => (k === j ? r : x)) });
  return (
    <fieldset className="grid gap-3 rounded-md p-3 ring-1 ring-slate-200">
      <legend className="px-1 text-sm font-semibold text-slate-800">Parameter {index + 1}</legend>
      <div className="grid gap-3 sm:grid-cols-[8rem_1fr_9rem_8rem]">
        <Field label="Code">
          {(f) => (
            <Input
              {...f}
              value={p.code}
              onChange={(e) => onChange({ ...p, code: e.target.value.toUpperCase() })}
            />
          )}
        </Field>
        <Field label="Name">
          {(f) => <Input {...f} value={p.name} onChange={(e) => onChange({ ...p, name: e.target.value })} />}
        </Field>
        <Field label="Type">
          {(f) => (
            <Select {...f} value={p.type} onChange={(e) => setType(e.target.value as LabParameter['type'])}>
              {LAB_PARAMETER_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABEL[t]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Unit">
          {(f) => (
            <Input
              {...f}
              value={p.unit ?? ''}
              onChange={(e) => onChange({ ...p, unit: str(e.target.value) })}
            />
          )}
        </Field>
      </div>
      {p.type === 'choice' && (
        <Field label="Choices (comma-separated)">
          {(f) => (
            <Input
              {...f}
              value={(p.choices ?? []).join(', ')}
              onChange={(e) =>
                onChange({
                  ...p,
                  choices: e.target.value
                    .split(',')
                    .map((c) => c.trim())
                    .filter(Boolean),
                })
              }
            />
          )}
        </Field>
      )}
      {numeric && (
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Decimals">
            {(f) => (
              <Input
                {...f}
                inputMode="numeric"
                value={p.decimals ?? ''}
                onChange={(e) => onChange({ ...p, decimals: num(e.target.value) })}
              />
            )}
          </Field>
          <Field label="Critical low">
            {(f) => (
              <Input
                {...f}
                inputMode="decimal"
                value={p.criticalLow ?? ''}
                onChange={(e) => onChange({ ...p, criticalLow: num(e.target.value) })}
              />
            )}
          </Field>
          <Field label="Critical high">
            {(f) => (
              <Input
                {...f}
                inputMode="decimal"
                value={p.criticalHigh ?? ''}
                onChange={(e) => onChange({ ...p, criticalHigh: num(e.target.value) })}
              />
            )}
          </Field>
          <Field label="Delta check (%)">
            {(f) => (
              <Input
                {...f}
                inputMode="decimal"
                value={p.deltaPercent ?? ''}
                onChange={(e) => onChange({ ...p, deltaPercent: num(e.target.value) })}
              />
            )}
          </Field>
        </div>
      )}
      <div className="grid gap-2">
        <span className="text-sm font-medium text-slate-700">Reference ranges</span>
        {p.ranges.map((r, j) => (
          <div key={j} className="grid items-end gap-2 sm:grid-cols-[7rem_6rem_6rem_6rem_6rem_1fr_auto]">
            <Field label="Sex">
              {(f) => (
                <Select
                  {...f}
                  value={r.sex}
                  onChange={(e) => setRange(j, { ...r, sex: e.target.value as ReferenceRange['sex'] })}
                >
                  {RANGE_SEXES.map((s) => (
                    <option key={s} value={s}>
                      {s === 'any' ? 'Any' : s === 'male' ? 'Male' : 'Female'}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Age from (y)">
              {(f) => (
                <Input
                  {...f}
                  inputMode="decimal"
                  value={toYears(r.ageFromDays)}
                  onChange={(e) => setRange(j, { ...r, ageFromDays: toDays(e.target.value) })}
                />
              )}
            </Field>
            <Field label="Age to (y)">
              {(f) => (
                <Input
                  {...f}
                  inputMode="decimal"
                  value={toYears(r.ageToDays)}
                  onChange={(e) => setRange(j, { ...r, ageToDays: toDays(e.target.value) })}
                />
              )}
            </Field>
            <Field label="Low">
              {(f) => (
                <Input
                  {...f}
                  disabled={!numeric}
                  inputMode="decimal"
                  value={r.low ?? ''}
                  onChange={(e) => setRange(j, { ...r, low: num(e.target.value) })}
                />
              )}
            </Field>
            <Field label="High">
              {(f) => (
                <Input
                  {...f}
                  disabled={!numeric}
                  inputMode="decimal"
                  value={r.high ?? ''}
                  onChange={(e) => setRange(j, { ...r, high: num(e.target.value) })}
                />
              )}
            </Field>
            <Field label="Printed text (optional)">
              {(f) => (
                <Input
                  {...f}
                  value={r.text ?? ''}
                  onChange={(e) => setRange(j, { ...r, text: str(e.target.value) })}
                />
              )}
            </Field>
            <Button
              variant="ghost"
              onClick={() => onChange({ ...p, ranges: p.ranges.filter((_, k) => k !== j) })}
            >
              Remove
            </Button>
          </div>
        ))}
        <div className="flex gap-2">
          <Button
            variant="secondary"
            onClick={() => onChange({ ...p, ranges: [...p.ranges, { sex: 'any' }] as ReferenceRange[] })}
          >
            Add range
          </Button>
          {onRemove && (
            <Button variant="ghost" onClick={onRemove}>
              Remove parameter
            </Button>
          )}
        </div>
      </div>
    </fieldset>
  );
}

function RadiologyEditor({
  body,
  onChange,
}: {
  body: RadiologyDefinition;
  onChange: (b: RadiologyDefinition) => void;
}) {
  const setSection = (i: number, patch: Partial<RadiologyDefinition['sections'][number]>) =>
    onChange({ ...body, sections: body.sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
        <Field label="Patient preparation (emailed with the booking)">
          {(f) => (
            <textarea
              id={f.id}
              aria-describedby={f['aria-describedby']}
              className={textarea}
              rows={2}
              value={body.preparation ?? ''}
              onChange={(e) => onChange({ ...body, preparation: str(e.target.value) })}
            />
          )}
        </Field>
        <Field label="Exam length (min)">
          {(f) => (
            <Input
              {...f}
              inputMode="numeric"
              value={body.durationMinutes ?? ''}
              onChange={(e) => onChange({ ...body, durationMinutes: num(e.target.value) })}
            />
          )}
        </Field>
      </div>
      {body.sections.map((s, i) => (
        <fieldset key={i} className="grid gap-2 rounded-md p-3 ring-1 ring-slate-200">
          <legend className="px-1 text-sm font-semibold text-slate-800">Section {i + 1}</legend>
          <div className="grid gap-2 sm:grid-cols-[10rem_1fr_auto] sm:items-end">
            <Field label="Key">
              {(f) => (
                <Input
                  {...f}
                  value={s.key}
                  onChange={(e) => setSection(i, { key: e.target.value.toLowerCase() })}
                />
              )}
            </Field>
            <Field label="Label">
              {(f) => (
                <Input {...f} value={s.label} onChange={(e) => setSection(i, { label: e.target.value })} />
              )}
            </Field>
            {body.sections.length > 1 && (
              <Button
                variant="ghost"
                onClick={() => onChange({ ...body, sections: body.sections.filter((_, j) => j !== i) })}
              >
                Remove
              </Button>
            )}
          </div>
          <Field label="Starting text (optional)">
            {(f) => (
              <textarea
                id={f.id}
                aria-describedby={f['aria-describedby']}
                className={textarea}
                rows={2}
                value={s.defaultText ?? ''}
                onChange={(e) => setSection(i, { defaultText: str(e.target.value) })}
              />
            )}
          </Field>
        </fieldset>
      ))}
      <div>
        <Button
          variant="secondary"
          onClick={() =>
            onChange({
              ...body,
              sections: [...body.sections, { key: `section_${body.sections.length + 1}`, label: '' }],
            })
          }
        >
          Add section
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- modalities
function Modalities({ canEdit }: { canEdit: boolean }) {
  const api = useApi();
  const qc = useQueryClient();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [editing, setEditing] = useState<Modality | 'new' | null>(null);
  const list = useQuery({
    queryKey: ['diagnostics', 'modalities', branchId],
    queryFn: () => api.get<{ data: Modality[] }>('/api/v1/modalities', { branchId }),
    enabled: !!branchId,
  });
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <Card
      title="Modalities"
      actions={
        canEdit && (
          <Button variant="secondary" disabled={!branchId} onClick={() => setEditing('new')}>
            Add modality
          </Button>
        )
      }
    >
      <div className="mb-4 w-56">
        <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
      </div>
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {!list.data ? (
        <Loading />
      ) : (
        <Grid
          columns={['Code', 'Name', 'Type', 'Slot', 'Status', '']}
          rows={list.data.data.map((m) => [
            <span key="c" className="font-mono text-xs">
              {m.code}
            </span>,
            m.name,
            m.modalityType,
            `${m.slotMinutes} min`,
            m.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>,
            canEdit ? (
              <Button key="e" variant="ghost" onClick={() => setEditing(m)}>
                Edit
              </Button>
            ) : (
              ''
            ),
          ])}
          empty="No modalities in this branch."
        />
      )}
      <Dialog
        open={!!editing}
        title={editing === 'new' ? 'Add modality' : 'Edit modality'}
        onClose={() => setEditing(null)}
      >
        {editing && (
          <ModalityForm
            branchId={branchId}
            modality={editing === 'new' ? null : editing}
            onDone={async () => {
              setEditing(null);
              await qc.invalidateQueries({ queryKey: ['diagnostics', 'modalities'] });
            }}
          />
        )}
      </Dialog>
    </Card>
  );
}

function ModalityForm({
  branchId,
  modality,
  onDone,
}: {
  branchId: string;
  modality: Modality | null;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [code, setCode] = useState(modality?.code ?? '');
  const [name, setName] = useState(modality?.name ?? '');
  const [type, setType] = useState(modality?.modalityType ?? '');
  const [slot, setSlot] = useState(String(modality?.slotMinutes ?? 15));
  const [active, setActive] = useState(modality?.isActive ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const m = useMutation({
    mutationFn: () =>
      modality
        ? api.patch(
            `/api/v1/modalities/${modality.id}`,
            { name, modalityType: type, slotMinutes: Number(slot), isActive: active },
            modality.version,
          )
        : api.post('/api/v1/modalities', {
            branchId,
            code,
            name,
            modalityType: type,
            slotMinutes: Number(slot),
          }),
    onSuccess: onDone,
    onError: (err) => setErrors(err instanceof ApiError ? err.fieldErrors() : {}),
  });
  return (
    <div className="grid gap-4">
      <Field label="Code" error={errors.code}>
        {(f) => (
          <Input
            {...f}
            disabled={!!modality}
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
          />
        )}
      </Field>
      <Field label="Name" error={errors.name}>
        {(f) => <Input {...f} value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
      <Field label="Type (for example X-ray, Ultrasound, CT)" error={errors.modalityType}>
        {(f) => <Input {...f} value={type} onChange={(e) => setType(e.target.value)} />}
      </Field>
      <Field label="Slot length (minutes)" error={errors.slotMinutes}>
        {(f) => <Input {...f} inputMode="numeric" value={slot} onChange={(e) => setSlot(e.target.value)} />}
      </Field>
      {modality && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active
        </label>
      )}
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} onClick={() => m.mutate()}>
          Save
        </Button>
      </div>
    </div>
  );
}
