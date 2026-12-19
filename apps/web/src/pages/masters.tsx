import {
  dosageFormSchema,
  drugScheduleSchema,
  MASTER_SCHEMAS,
  MasterResource,
  routeSchema,
  serviceKindSchema,
  visitCategorySchema,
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
} from '@hms/ui';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ReactNode, useState } from 'react';
import type { z } from 'zod';
import { MasterOption, optionLabel, Page, useMasterOptions } from '../lib/data';
import { CodePicker, CodeRef, codeRefLabel } from './code-picker';
import { ImportDialog } from './imports';
import { ActiveToggle } from './status-actions';
import { TariffsDialog } from './tariffs';

type Row = Record<string, unknown> & { id: string; isActive: boolean; version: number };

type FieldDef = {
  name: string;
  label: string;
  hint?: string;
  /** Set once at creation (codes, kinds, identity of a medicine). */
  fixed?: boolean;
  optional?: boolean;
} & (
  | { kind: 'text' | 'number' }
  | { kind: 'enum'; options: readonly string[] }
  | { kind: 'ref'; resource: MasterResource }
  | { kind: 'code'; system: 'icd10' | 'drug_reference' }
);

interface MasterDef {
  title: string;
  noun: string;
  description: string;
  fields: FieldDef[];
  columns: (lookup: (resource: MasterResource, id: unknown) => string) => [string, (r: Row) => ReactNode][];
  importable?: 'services' | 'medicines';
}

const humanize = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const code = (r: Row) => <span className="font-mono">{String(r.code)}</span>;
const codeName: FieldDef[] = [
  { name: 'code', label: 'Code', kind: 'text', fixed: true, hint: 'Cannot be changed later.' },
  { name: 'name', label: 'Name', kind: 'text' },
];
const codeNameColumns = (): [string, (r: Row) => ReactNode][] => [
  ['Code', code],
  ['Name', (r) => String(r.name)],
];

export const MASTERS: Record<MasterResource, MasterDef> = {
  specialties: {
    title: 'Specialties',
    noun: 'specialty',
    description: 'Clinical specialties used for doctors, departments and templates.',
    fields: codeName,
    columns: codeNameColumns,
  },
  'service-categories': {
    title: 'Service categories',
    noun: 'service category',
    description: 'Groups services on bills and reports.',
    fields: codeName,
    columns: codeNameColumns,
  },
  'patient-categories': {
    title: 'Patient categories',
    noun: 'patient category',
    description: 'Categories such as staff or senior citizen that can have their own prices.',
    fields: codeName,
    columns: codeNameColumns,
  },
  'tax-codes': {
    title: 'Tax codes',
    noun: 'tax code',
    description: 'GST rates with SAC/HSN codes. Your accountant confirms the correct rates.',
    fields: [
      ...codeName,
      { name: 'rateBp', label: 'Rate (%)', kind: 'number', hint: 'For example 18 or 2.5.' },
      { name: 'sacHsn', label: 'SAC/HSN code', kind: 'text', optional: true },
    ],
    columns: () => [
      ['Code', code],
      ['Name', (r) => String(r.name)],
      ['Rate', (r) => `${Number(r.rateBp) / 100}%`],
      ['SAC/HSN', (r) => (r.sacHsn as string) ?? '—'],
    ],
  },
  services: {
    title: 'Services',
    noun: 'service',
    description:
      'Everything that can be ordered or billed: consultations, procedures, tests, beds, packages.',
    importable: 'services',
    fields: [
      ...codeName,
      { name: 'kind', label: 'Kind', kind: 'enum', options: serviceKindSchema.options, fixed: true },
      { name: 'categoryId', label: 'Category', kind: 'ref', resource: 'service-categories' },
      { name: 'taxCodeId', label: 'Tax code', kind: 'ref', resource: 'tax-codes', optional: true },
      { name: 'unit', label: 'Unit', kind: 'text', optional: true, hint: 'each, day, hour…' },
      { name: 'sampleType', label: 'Sample type (lab)', kind: 'text', optional: true },
      { name: 'modality', label: 'Modality (radiology)', kind: 'text', optional: true },
      { name: 'resultUnit', label: 'Result unit (lab)', kind: 'text', optional: true },
      { name: 'referenceRange', label: 'Reference range (lab)', kind: 'text', optional: true },
      { name: 'turnaroundHours', label: 'Turnaround (hours)', kind: 'number', optional: true },
    ],
    columns: (lookup) => [
      ['Code', code],
      ['Name', (r) => String(r.name)],
      ['Kind', (r) => humanize(String(r.kind))],
      ['Category', (r) => lookup('service-categories', r.categoryId)],
      ['Tax', (r) => (r.taxCodeId ? lookup('tax-codes', r.taxCodeId) : '—')],
    ],
  },
  'visit-types': {
    title: 'Visit types',
    noun: 'visit type',
    description: 'Kinds of visits with their default length and the service billed for them.',
    fields: [
      ...codeName,
      { name: 'category', label: 'Category', kind: 'enum', options: visitCategorySchema.options },
      { name: 'defaultMinutes', label: 'Default length (minutes)', kind: 'number' },
      { name: 'followUpDays', label: 'Free follow-up within (days)', kind: 'number', optional: true },
      { name: 'serviceId', label: 'Billed service', kind: 'ref', resource: 'services', optional: true },
    ],
    columns: (lookup) => [
      ['Code', code],
      ['Name', (r) => String(r.name)],
      ['Category', (r) => humanize(String(r.category))],
      ['Minutes', (r) => String(r.defaultMinutes)],
      ['Service', (r) => (r.serviceId ? lookup('services', r.serviceId) : '—')],
    ],
  },
  medicines: {
    title: 'Medicines',
    noun: 'medicine',
    description: 'The formulary used for prescriptions. Stock and batches come with the pharmacy module.',
    importable: 'medicines',
    fields: [
      { name: 'genericName', label: 'Generic name', kind: 'text', fixed: true },
      { name: 'brandName', label: 'Brand name', kind: 'text', optional: true },
      {
        name: 'dosageForm',
        label: 'Dosage form',
        kind: 'enum',
        options: dosageFormSchema.options,
        fixed: true,
      },
      {
        name: 'strength',
        label: 'Strength',
        kind: 'text',
        optional: true,
        fixed: true,
        hint: 'For example 500 mg.',
      },
      { name: 'route', label: 'Route', kind: 'enum', options: routeSchema.options, optional: true },
      { name: 'manufacturer', label: 'Manufacturer', kind: 'text', optional: true },
      {
        name: 'barcode',
        label: 'Barcode (GTIN/EAN)',
        kind: 'text',
        optional: true,
        hint: 'Scanned at the pharmacy counter and in stores.',
      },
      { name: 'schedule', label: 'Drug schedule', kind: 'enum', options: drugScheduleSchema.options },
      { name: 'taxCodeId', label: 'Tax code', kind: 'ref', resource: 'tax-codes', optional: true },
      {
        name: 'reference',
        label: 'Drug reference code',
        kind: 'code',
        system: 'drug_reference',
        optional: true,
      },
    ],
    columns: () => [
      ['Generic name', (r) => String(r.genericName)],
      ['Brand', (r) => (r.brandName as string) ?? '—'],
      ['Form', (r) => humanize(String(r.dosageForm))],
      ['Strength', (r) => (r.strength as string) ?? '—'],
      ['Schedule', (r) => (r.schedule === 'none' ? '—' : String(r.schedule))],
      ['Reference', (r) => codeRefLabel(r.reference as CodeRef | null)],
    ],
  },
  'diagnosis-terms': {
    title: 'Diagnosis terms',
    noun: 'diagnosis term',
    description: 'Diagnoses doctors pick from, optionally linked to an ICD-10 code.',
    fields: [
      { name: 'display', label: 'Term', kind: 'text', fixed: true },
      { name: 'reference', label: 'ICD-10 code', kind: 'code', system: 'icd10', optional: true },
    ],
    columns: () => [
      ['Term', (r) => String(r.display)],
      ['ICD-10', (r) => codeRefLabel(r.reference as CodeRef | null)],
    ],
  },
};

const GROUPS: { title: string; items: MasterResource[] }[] = [
  { title: 'Clinical', items: ['specialties', 'visit-types', 'diagnosis-terms', 'medicines'] },
  { title: 'Billing', items: ['services', 'service-categories', 'tax-codes', 'patient-categories'] },
];

/** Hub of master data with links to every list. */
export function MasterDataPage() {
  const access = useAccess();
  return (
    <>
      <PageHeader
        title="Master data"
        description="Lists shared by the whole organization. Entries in use are deactivated, never deleted."
      />
      <div className="grid gap-6 lg:grid-cols-2">
        {GROUPS.map((g) => (
          <Card key={g.title} title={g.title}>
            <ul className="divide-y divide-slate-100">
              {g.items.map((r) => (
                <li key={r} className="py-3">
                  <Link
                    to="/masters/$resource"
                    params={{ resource: r }}
                    className="font-medium text-teal-700 hover:underline"
                  >
                    {MASTERS[r].title}
                  </Link>
                  <p className="text-sm text-slate-600">{MASTERS[r].description}</p>
                </li>
              ))}
              {g.title === 'Clinical' && (
                <>
                  <li className="py-3">
                    <Link to="/doctors" className="font-medium text-teal-700 hover:underline">
                      Doctors
                    </Link>
                    <p className="text-sm text-slate-600">
                      Registration, specialties, departments and weekly availability.
                    </p>
                  </li>
                  <li className="py-3">
                    <Link to="/clinical-templates" className="font-medium text-teal-700 hover:underline">
                      Clinical templates
                    </Link>
                    <p className="text-sm text-slate-600">
                      Forms for history, examination and notes, with versions.
                    </p>
                  </li>
                </>
              )}
            </ul>
          </Card>
        ))}
      </div>
      {!access.organizationWide('master:edit') && (
        <p className="mt-4 text-sm text-slate-600">
          You can view these lists. Changes need an organization administrator.
        </p>
      )}
    </>
  );
}

function useLookup(def: MasterDef) {
  const refs = [...new Set(def.fields.flatMap((f) => (f.kind === 'ref' ? [f.resource] : [])))];
  const queries = {
    'service-categories': useMasterOptions('service-categories', refs.includes('service-categories')),
    'tax-codes': useMasterOptions('tax-codes', refs.includes('tax-codes')),
    services: useMasterOptions('services', refs.includes('services')),
  } as Partial<Record<MasterResource, ReturnType<typeof useMasterOptions>>>;
  const options = (resource: MasterResource): MasterOption[] => queries[resource]?.data?.data ?? [];
  const lookup = (resource: MasterResource, id: unknown) => {
    const o = options(resource).find((x) => x.id === id);
    return o ? optionLabel(o) : '—';
  };
  return { options, lookup };
}

export function MasterListPage({ resource }: { resource: MasterResource }) {
  const def = MASTERS[resource];
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'' | 'true' | 'false'>('true');
  const [editing, setEditing] = useState<Row | 'new' | null>(null);
  const [prices, setPrices] = useState<Row | null>(null);
  const [importing, setImporting] = useState(false);
  const list = useQuery({
    queryKey: ['masters', resource, search, status],
    queryFn: () =>
      api.get<Page<Row>>(`/api/v1/masters/${resource}`, {
        search: search || undefined,
        isActive: status || undefined,
        limit: 500,
      }),
    placeholderData: keepPreviousData,
  });
  const { lookup } = useLookup(def);
  const canEdit = access.organizationWide('master:edit');
  const canPrice = access.has('tariff:edit') || access.has('master:view');
  const refresh = () => void qc.invalidateQueries({ queryKey: ['masters', resource] });
  if (!def) return <Alert>Unknown list.</Alert>;
  return (
    <>
      <PageHeader
        title={def.title}
        description={def.description}
        actions={
          canEdit && (
            <>
              {def.importable && (
                <Button variant="secondary" onClick={() => setImporting(true)}>
                  Import CSV
                </Button>
              )}
              <Button onClick={() => setEditing('new')}>Add {def.noun}</Button>
            </>
          )
        }
      />
      <Card>
        <div className="mb-4 grid max-w-2xl gap-4 sm:grid-cols-2">
          <Field label="Search">
            {(p) => <Input {...p} type="search" value={search} onChange={(e) => setSearch(e.target.value)} />}
          </Field>
          <Field label="Status">
            {(p) => (
              <Select {...p} value={status} onChange={(e) => setStatus(e.target.value as never)}>
                <option value="true">Active</option>
                <option value="false">Inactive</option>
                <option value="">All</option>
              </Select>
            )}
          </Field>
        </div>
        {list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : !list.data ? (
          <Loading />
        ) : (
          <Table
            rows={list.data.data}
            rowKey={(r) => r.id}
            empty={`No ${def.title.toLowerCase()} yet.`}
            columns={[
              ...def.columns(lookup).map(([header, cell]) => ({ header, cell })),
              { header: 'Status', cell: (r: Row) => <StatusBadge active={r.isActive} /> },
              {
                header: 'Actions',
                cell: (r: Row) => (
                  <div className="flex flex-wrap gap-2">
                    {resource === 'services' && canPrice && (
                      <Button variant="ghost" onClick={() => setPrices(r)}>
                        Prices
                      </Button>
                    )}
                    {canEdit && (
                      <Button variant="ghost" onClick={() => setEditing(r)}>
                        Edit
                      </Button>
                    )}
                  </div>
                ),
              },
            ]}
          />
        )}
      </Card>
      <Dialog
        open={editing !== null}
        wide
        title={editing === 'new' ? `Add ${def.noun}` : `Edit ${def.noun}`}
        onClose={() => setEditing(null)}
      >
        {editing !== null && (
          <MasterForm
            resource={resource}
            row={editing === 'new' ? null : editing}
            onDone={() => {
              setEditing(null);
              refresh();
            }}
          />
        )}
      </Dialog>
      {prices && <TariffsDialog service={prices as never} onClose={() => setPrices(null)} />}
      {def.importable && (
        <ImportDialog
          kind={def.importable}
          open={importing}
          onClose={() => setImporting(false)}
          onDone={refresh}
        />
      )}
    </>
  );
}

function toInput(f: FieldDef, v: unknown): string {
  if (v === null || v === undefined) return '';
  if (f.name === 'rateBp') return String(Number(v) / 100);
  return String(v);
}

function fromInput(f: FieldDef, v: string, mode: 'create' | 'update'): unknown {
  if (v.trim() === '') return f.optional ? (mode === 'update' ? null : undefined) : '';
  if (f.name === 'rateBp') return Math.round(Number(v) * 100);
  if (f.kind === 'number') return Number(v);
  return v;
}

function MasterForm({
  resource,
  row,
  onDone,
}: {
  resource: MasterResource;
  row: Row | null;
  onDone: () => void;
}) {
  const def = MASTERS[resource];
  const api = useApi();
  const { options } = useLookup(def);
  const mode = row ? 'update' : 'create';
  const fields = def.fields.filter((f) => mode === 'create' || !f.fixed);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      def.fields
        .filter((f) => f.kind !== 'code')
        .map((f) => [
          f.name,
          row
            ? toInput(f, row[f.name])
            : f.kind === 'enum' && !f.optional
              ? f.name === 'schedule'
                ? 'none'
                : f.options[0]!
              : '',
        ]),
    ),
  );
  const [refs, setRefs] = useState<Record<string, CodeRef | null>>(() =>
    Object.fromEntries(
      def.fields.filter((f) => f.kind === 'code').map((f) => [f.name, (row?.[f.name] as CodeRef) ?? null]),
    ),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const body: Record<string, unknown> = {};
    for (const f of fields) {
      if (f.kind === 'code') {
        const ref = refs[f.name];
        const before = (row?.[f.name] as CodeRef | null) ?? null;
        if (mode === 'create' && ref) body[f.name] = { versionId: ref.versionId, code: ref.code };
        if (mode === 'update' && (ref?.code !== before?.code || ref?.versionId !== before?.versionId))
          body[f.name] = ref ? { versionId: ref.versionId, code: ref.code } : null;
        continue;
      }
      const v = fromInput(f, values[f.name] ?? '', mode);
      if (mode === 'update' && v === (row![f.name] ?? null)) continue;
      if (v !== undefined) body[f.name] = v;
    }
    if (mode === 'update' && Object.keys(body).length === 0) return onDone();
    const schema = (
      mode === 'create' ? MASTER_SCHEMAS[resource].create : MASTER_SCHEMAS[resource].update
    ) as z.ZodType;
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0] ?? ''), i.message])));
      return;
    }
    setBusy(true);
    setError('');
    setErrors({});
    try {
      if (row) await api.patch(`/api/v1/masters/${resource}/${row.id}`, parsed.data, row.version);
      else await api.post(`/api/v1/masters/${resource}`, parsed.data);
      onDone();
    } catch (err) {
      if (err instanceof ApiError) {
        const fe = err.fieldErrors();
        const field = typeof err.problem.field === 'string' ? err.problem.field : null;
        if (field) fe[field] = err.problem.detail ?? 'Already in use.';
        setErrors(Object.fromEntries(Object.entries(fe).map(([k, v]) => [k.split('.')[0]!, v])));
        setError(Object.keys(fe).length ? '' : errorMessage(err));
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
        {fields.map((f) => (
          <Field
            key={f.name}
            label={f.optional ? `${f.label} (optional)` : f.label}
            hint={f.hint}
            error={errors[f.name]}
          >
            {(p) =>
              f.kind === 'code' ? (
                <CodePicker
                  {...p}
                  system={f.system}
                  value={refs[f.name] ?? null}
                  onChange={(v) => setRefs((r) => ({ ...r, [f.name]: v }))}
                />
              ) : f.kind === 'enum' || f.kind === 'ref' ? (
                <Select
                  {...p}
                  value={values[f.name]}
                  onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                >
                  {(f.optional || f.kind === 'ref') && (
                    <option value="">{f.optional ? 'None' : 'Choose…'}</option>
                  )}
                  {f.kind === 'enum'
                    ? f.options.map((o) => (
                        <option key={o} value={o}>
                          {o.length <= 2 ? o : humanize(o)}
                        </option>
                      ))
                    : options(f.resource)
                        .filter((o) => o.isActive || o.id === values[f.name])
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {optionLabel(o)}
                            {o.isActive ? '' : ' (inactive)'}
                          </option>
                        ))}
                </Select>
              ) : (
                <Input
                  {...p}
                  type={f.kind === 'number' ? 'number' : 'text'}
                  step={f.name === 'rateBp' ? '0.01' : undefined}
                  value={values[f.name]}
                  onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                />
              )
            }
          </Field>
        ))}
      </div>
      {row && (
        <div className="flex items-center gap-3 border-t border-slate-200 pt-4">
          <StatusBadge active={row.isActive} />
          <ActiveToggle
            path={`/api/v1/masters/${resource}/${row.id}`}
            active={row.isActive}
            version={row.version}
            noun={def.noun}
            onDone={onDone}
          />
          {def.fields.some((f) => f.fixed) && (
            <Badge>
              {def.fields
                .filter((f) => f.fixed)
                .map((f) => f.label)
                .join(', ')}{' '}
              cannot be changed
            </Badge>
          )}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={busy}>
          {row ? 'Save' : `Add ${def.noun}`}
        </Button>
      </div>
    </form>
  );
}
