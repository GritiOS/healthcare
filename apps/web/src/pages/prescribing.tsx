import type {
  ClinicalDocument,
  DiagnosisEntry,
  DoctorSet,
  PrescriptionAlert,
  PrescriptionItemInput,
  ServiceOrder,
  Visit,
} from '@hms/contracts';
import {
  CANCELLABLE_ORDER_STATUSES,
  DIAGNOSIS_CERTAINTIES,
  DURATION_UNITS,
  MEDICINE_TIMINGS,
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
  Select,
  Table,
  useAccess,
  useApi,
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ReactNode, useState } from 'react';
import { CodePicker, CodeRef } from './code-picker';
import { ReasonDialog } from './common';
import { OrderAttachments, OrderStatusBadge } from './diagnostics';

/**
 * Phase 11 (docs/phases/PHASE_11_DIAGNOSIS_PRESCRIPTION.md): diagnosis and prescription editors, investigations,
 * doctors' sets, printing and email sharing. Nothing is suggested by the product: every diagnosis, medicine, dose
 * and order is chosen or typed by the doctor; alerts are record matches, not clinical advice.
 */

type Doc = ClinicalDocument;
type Values = Record<string, unknown>;

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const rupees = (minor: number) =>
  `₹${(minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Rows of cells on the shared table. */
export function Grid({ columns, rows, empty }: { columns: string[]; rows: ReactNode[][]; empty: string }) {
  return (
    <Table
      rows={rows.map((cells, i) => ({ i, cells }))}
      rowKey={(r) => String(r.i)}
      empty={empty}
      columns={columns.map((header, c) => ({
        header: header || '\u00a0'.repeat(c + 1),
        cell: (r: { cells: ReactNode[] }) => r.cells[c],
      }))}
    />
  );
}
const textarea = 'block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300';

const TIMING_LABEL: Record<(typeof MEDICINE_TIMINGS)[number], string> = {
  before_food: 'Before food',
  after_food: 'After food',
  with_food: 'With food',
  empty_stomach: 'Empty stomach',
  bedtime: 'Bedtime',
};
const CERTAINTY_LABEL: Record<(typeof DIAGNOSIS_CERTAINTIES)[number], string> = {
  provisional: 'Provisional',
  confirmed: 'Confirmed',
  differential: 'Differential',
};

/** Opens a PDF from the API in a new tab (the access token is never put in a URL). */
export function usePdf() {
  const api = useApi();
  const [error, setError] = useState('');
  const open = async (path: string) => {
    setError('');
    try {
      const blob = await api.blob(path);
      const url = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return { open, error };
}

// ------------------------------------------------------------------------------------------------- diagnosis
type EntryDraft = {
  source: 'text' | 'term' | 'code';
  code?: CodeRef | null;
  termId?: string;
  text?: string;
  display?: string;
  type: 'primary' | 'secondary';
  certainty: (typeof DIAGNOSIS_CERTAINTIES)[number];
  note?: string;
};

interface Term {
  id: string;
  display: string;
  isActive: boolean;
}

function useTerms() {
  const api = useApi();
  return useQuery({
    queryKey: ['masters', 'diagnosis-terms', 'options'],
    queryFn: () => api.get<{ data: Term[] }>('/api/v1/masters/diagnosis-terms', { limit: 500 }),
    staleTime: 30_000,
  });
}

/** Stored entries (with display text) and editor rows are converted both ways. */
function toDrafts(content: Values): EntryDraft[] {
  return ((content.entries as Record<string, unknown>[] | undefined) ?? []).map((e) => {
    const code = (e.code as CodeRef | null | undefined) ?? null;
    const termId = (e.termId as string | null | undefined) ?? undefined;
    return {
      // The editor keeps the chosen source while the entry is still incomplete (never sent to the server).
      source: (e.source as EntryDraft['source'] | undefined) ?? (code ? 'code' : termId ? 'term' : 'text'),
      code,
      termId,
      text: code || termId ? undefined : ((e.display as string) ?? (e.text as string) ?? ''),
      display: e.display as string | undefined,
      type: e.type as EntryDraft['type'],
      certainty: e.certainty as EntryDraft['certainty'],
      note: (e.note as string | null) ?? undefined,
    };
  });
}

export function cleanDiagnosis(content: Values): Values {
  return {
    entries: toDrafts(content).map((d) => ({
      ...(d.source === 'code' && d.code ? { code: { versionId: d.code.versionId, code: d.code.code } } : {}),
      ...(d.source === 'term' && d.termId ? { termId: d.termId } : {}),
      ...(d.source === 'text' ? { text: d.text?.trim() || undefined } : {}),
      type: d.type,
      certainty: d.certainty,
      ...(d.note?.trim() ? { note: d.note.trim() } : {}),
    })),
  };
}

const fromDrafts = (drafts: EntryDraft[]): Values => ({
  entries: drafts.map((d) => ({
    source: d.source,
    code: d.source === 'code' ? (d.code ?? null) : null,
    termId: d.source === 'term' ? (d.termId ?? null) : null,
    display:
      d.source === 'code'
        ? (d.code?.display ?? '')
        : d.source === 'text'
          ? (d.text ?? '')
          : (d.display ?? ''),
    text: d.source === 'text' ? d.text : undefined,
    type: d.type,
    certainty: d.certainty,
    note: d.note ?? null,
  })),
});

export function DiagnosisEditor({
  value,
  onChange,
  errors,
}: {
  value: Values;
  onChange: (v: Values) => void;
  errors: Record<string, string>;
}) {
  const terms = useTerms();
  const rows = toDrafts(value);
  const set = (i: number, patch: Partial<EntryDraft>) =>
    onChange(fromDrafts(rows.map((r, j) => (j === i ? { ...r, ...patch } : r))));
  const add = () =>
    onChange(
      fromDrafts([
        ...rows,
        { source: 'text', text: '', type: rows.length ? 'secondary' : 'primary', certainty: 'provisional' },
      ]),
    );
  return (
    <div className="grid gap-3">
      {errors['content.entries'] && <Alert>{errors['content.entries']}</Alert>}
      {rows.map((r, i) => (
        <fieldset key={i} className="grid gap-2 rounded-md p-3 ring-1 ring-slate-200">
          <legend className="px-1 text-xs font-medium text-slate-600">Diagnosis {i + 1}</legend>
          <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
            <Field label="From">
              {(p) => (
                <Select
                  {...p}
                  value={r.source}
                  onChange={(e) => set(i, { source: e.target.value as EntryDraft['source'] })}
                >
                  <option value="text">Free text</option>
                  <option value="term">Diagnosis list</option>
                  <option value="code">ICD-10 code</option>
                </Select>
              )}
            </Field>
            {r.source === 'text' && (
              <Field label="Diagnosis" error={errors[`content.entries.${i}.text`]}>
                {(p) => (
                  <Input {...p} value={r.text ?? ''} onChange={(e) => set(i, { text: e.target.value })} />
                )}
              </Field>
            )}
            {r.source === 'term' && (
              <Field
                label="Term"
                error={errors[`content.entries.${i}.termId`] ?? errors[`content.entries.${i}.text`]}
              >
                {(p) => (
                  <Select
                    {...p}
                    value={r.termId ?? ''}
                    onChange={(e) =>
                      set(i, {
                        termId: e.target.value || undefined,
                        display: terms.data?.data.find((t) => t.id === e.target.value)?.display,
                      })
                    }
                  >
                    <option value="">Choose…</option>
                    {(terms.data?.data ?? [])
                      .filter((t) => t.isActive || t.id === r.termId)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.display}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
            )}
            {r.source === 'code' && (
              <Field
                label="Code"
                error={errors[`content.entries.${i}.code`] ?? errors[`content.entries.${i}.text`]}
              >
                {(p) => (
                  <CodePicker
                    system="icd10"
                    id={p.id}
                    aria-describedby={p['aria-describedby']}
                    value={r.code ?? null}
                    onChange={(code) => set(i, { code })}
                  />
                )}
              </Field>
            )}
          </div>
          <div className="grid gap-2 sm:grid-cols-[10rem_10rem_1fr_auto] sm:items-end">
            <Field label="Type">
              {(p) => (
                <Select
                  {...p}
                  value={r.type}
                  onChange={(e) => set(i, { type: e.target.value as EntryDraft['type'] })}
                >
                  <option value="primary">Primary</option>
                  <option value="secondary">Secondary</option>
                </Select>
              )}
            </Field>
            <Field label="Certainty">
              {(p) => (
                <Select
                  {...p}
                  value={r.certainty}
                  onChange={(e) => set(i, { certainty: e.target.value as EntryDraft['certainty'] })}
                >
                  {DIAGNOSIS_CERTAINTIES.map((c) => (
                    <option key={c} value={c}>
                      {CERTAINTY_LABEL[c]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Note">
              {(p) => (
                <Input {...p} value={r.note ?? ''} onChange={(e) => set(i, { note: e.target.value })} />
              )}
            </Field>
            <Button variant="ghost" onClick={() => onChange(fromDrafts(rows.filter((_, j) => j !== i)))}>
              Remove
            </Button>
          </div>
        </fieldset>
      ))}
      <div>
        <Button variant="secondary" onClick={add}>
          Add diagnosis
        </Button>
      </div>
    </div>
  );
}

export function DiagnosisView({ content }: { content: Values }) {
  const entries = (content.entries as DiagnosisEntry[] | undefined) ?? [];
  if (!entries.length) return <p className="text-sm text-slate-600">No diagnosis entered.</p>;
  return (
    <ul className="grid gap-1 text-sm">
      {entries.map((e, i) => (
        <li key={i} className="flex flex-wrap items-center gap-2">
          <span className={e.type === 'primary' ? 'font-semibold' : ''}>{e.display}</span>
          {e.code && (
            <span className="font-mono text-xs text-slate-500">
              {e.code.code} ({e.code.versionLabel})
            </span>
          )}
          {e.type === 'primary' && <Badge tone="info">Primary</Badge>}
          {e.certainty !== 'confirmed' && <Badge tone="neutral">{CERTAINTY_LABEL[e.certainty]}</Badge>}
          {e.note && <span className="text-slate-600">— {e.note}</span>}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------- prescription
export interface Medicine {
  id: string;
  genericName: string;
  brandName: string | null;
  dosageForm: string;
  strength: string | null;
  route: string | null;
  schedule: string;
  isActive: boolean;
}

export function useMedicines() {
  const api = useApi();
  return useQuery({
    queryKey: ['masters', 'medicines', 'full'],
    queryFn: () => api.get<{ data: Medicine[] }>('/api/v1/masters/medicines', { limit: 500 }),
    staleTime: 30_000,
  });
}

type Item = PrescriptionItemInput;

/** Drops empty optional fields so the server's strict checks accept the line. */
function cleanItem(item: Item): Item {
  const out: Values = {};
  for (const [k, v] of Object.entries(item)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'string') {
      if (v.trim()) out[k] = v.trim();
    } else out[k] = v;
  }
  return out as Item;
}

export function cleanPrescription(content: Values): Values {
  const out: Values = {
    items: ((content.items as Item[] | undefined) ?? []).map(cleanItem).filter((i) => i.genericName),
  };
  const advice = (content.advice as string | undefined)?.trim();
  if (advice) out.advice = advice;
  if (content.reviewDate) out.reviewDate = content.reviewDate;
  if (content.allergyOverride) out.allergyOverride = content.allergyOverride;
  return out;
}

export function PrescriptionEditor({
  value,
  onChange,
  errors,
  alerts = [],
}: {
  value: Values;
  onChange: (v: Values) => void;
  errors: Record<string, string>;
  alerts?: PrescriptionAlert[];
}) {
  const medicines = useMedicines();
  const items = (value.items as Item[] | undefined) ?? [];
  const setItems = (next: Item[]) => onChange({ ...value, items: next });
  const set = (i: number, patch: Partial<Item>) =>
    setItems(items.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  const choose = (i: number, id: string) => {
    const m = medicines.data?.data.find((x) => x.id === id);
    if (!m) return set(i, { medicineId: undefined });
    set(i, {
      medicineId: m.id,
      genericName: m.genericName,
      brandName: m.brandName ?? undefined,
      strength: m.strength ?? undefined,
      form: m.dosageForm,
      route: (m.route ?? undefined) as Item['route'],
    });
  };
  const duration = (it: Item) => (it.duration === 'continue' ? null : (it.duration ?? null));
  return (
    <div className="grid gap-3">
      <AlertList alerts={alerts} items={items} />
      {errors['content.items'] && <Alert>{errors['content.items']}</Alert>}
      {items.map((it, i) => {
        const e = (k: string) => errors[`content.items.${i}.${k}`];
        return (
          <fieldset key={i} className="grid gap-2 rounded-md p-3 ring-1 ring-slate-200">
            <legend className="px-1 text-xs font-medium text-slate-600">Medicine {i + 1}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="From the medicine list" error={e('medicineId')}>
                {(p) => (
                  <Select {...p} value={it.medicineId ?? ''} onChange={(ev) => choose(i, ev.target.value)}>
                    <option value="">Not from the list</option>
                    {(medicines.data?.data ?? [])
                      .filter((m) => m.isActive || m.id === it.medicineId)
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.genericName}
                          {m.strength ? ` ${m.strength}` : ''}
                          {m.brandName ? ` (${m.brandName})` : ''}
                          {m.schedule === 'X' || m.schedule === 'narcotic' ? ' — handwritten only' : ''}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <Field label="Generic name" error={e('genericName')}>
                {(p) => (
                  <Input
                    {...p}
                    value={it.genericName ?? ''}
                    onChange={(ev) => set(i, { genericName: ev.target.value })}
                  />
                )}
              </Field>
            </div>
            <div className="grid gap-2 sm:grid-cols-4">
              <Field label="Brand" error={e('brandName')}>
                {(p) => (
                  <Input
                    {...p}
                    value={it.brandName ?? ''}
                    onChange={(ev) => set(i, { brandName: ev.target.value })}
                  />
                )}
              </Field>
              <Field label="Strength" error={e('strength')}>
                {(p) => (
                  <Input
                    {...p}
                    value={it.strength ?? ''}
                    onChange={(ev) => set(i, { strength: ev.target.value })}
                  />
                )}
              </Field>
              <Field label="Dose" error={e('dose')}>
                {(p) => (
                  <Input {...p} value={it.dose ?? ''} onChange={(ev) => set(i, { dose: ev.target.value })} />
                )}
              </Field>
              <Field label="Frequency" error={e('frequency')}>
                {(p) => (
                  <Input
                    {...p}
                    placeholder="e.g. 1-0-1"
                    value={it.frequency ?? ''}
                    onChange={(ev) => set(i, { frequency: ev.target.value })}
                  />
                )}
              </Field>
            </div>
            <div className="grid gap-2 sm:grid-cols-[1fr_6rem_8rem_1fr_auto] sm:items-end">
              <Field label="When" error={e('timing')}>
                {(p) => (
                  <Select
                    {...p}
                    value={it.timing ?? ''}
                    onChange={(ev) => set(i, { timing: (ev.target.value || undefined) as Item['timing'] })}
                  >
                    <option value="">—</option>
                    {MEDICINE_TIMINGS.map((t) => (
                      <option key={t} value={t}>
                        {TIMING_LABEL[t]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Duration" error={e('duration') ?? e('duration.value')}>
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    min={1}
                    disabled={it.duration === 'continue'}
                    value={duration(it)?.value ?? ''}
                    onChange={(ev) =>
                      set(i, {
                        duration: ev.target.value
                          ? { value: Number(ev.target.value), unit: duration(it)?.unit ?? 'days' }
                          : undefined,
                      })
                    }
                  />
                )}
              </Field>
              <Field label="Unit">
                {(p) => (
                  <Select
                    {...p}
                    value={it.duration === 'continue' ? 'continue' : (duration(it)?.unit ?? 'days')}
                    onChange={(ev) =>
                      set(i, {
                        duration:
                          ev.target.value === 'continue'
                            ? 'continue'
                            : {
                                value: duration(it)?.value ?? 1,
                                unit: ev.target.value as (typeof DURATION_UNITS)[number],
                              },
                      })
                    }
                  >
                    {DURATION_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                    <option value="continue">continue</option>
                  </Select>
                )}
              </Field>
              <Field label="Instructions" error={e('instructions')}>
                {(p) => (
                  <Input
                    {...p}
                    value={it.instructions ?? ''}
                    onChange={(ev) => set(i, { instructions: ev.target.value })}
                  />
                )}
              </Field>
              <Button variant="ghost" onClick={() => setItems(items.filter((_, j) => j !== i))}>
                Remove
              </Button>
            </div>
          </fieldset>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => setItems([...items, { genericName: '' }])}>
          Add medicine
        </Button>
        <SetPicker
          kind="prescription"
          onApply={(set) => setItems([...items, ...(set.items as Item[])])}
          saveItems={items.map(cleanItem).filter((x) => x.genericName)}
        />
      </div>
      <Field label="Advice" error={errors['content.advice']}>
        {(p) => (
          <textarea
            id={p.id}
            aria-describedby={p['aria-describedby']}
            rows={3}
            className={textarea}
            value={(value.advice as string | undefined) ?? ''}
            onChange={(ev) => onChange({ ...value, advice: ev.target.value })}
          />
        )}
      </Field>
      <div className="w-48">
        <Field label="Review on" error={errors['content.reviewDate']}>
          {(p) => (
            <Input
              {...p}
              type="date"
              value={(value.reviewDate as string | undefined) ?? ''}
              onChange={(ev) => onChange({ ...value, reviewDate: ev.target.value || undefined })}
            />
          )}
        </Field>
      </div>
    </div>
  );
}

function AlertList({ alerts, items }: { alerts: PrescriptionAlert[]; items: Item[] }) {
  if (!alerts.length) return null;
  return (
    <div className="grid gap-1" aria-live="polite">
      {alerts.map((a, i) => (
        <Alert key={i} tone={a.blocking ? 'error' : 'warning'}>
          {a.message}
          {a.item !== null && items[a.item] === undefined ? ' (line removed — save to check again)' : ''}
        </Alert>
      ))}
      <p className="text-xs text-slate-500">
        Checks compare the prescription with the patient’s recorded allergies and the medicine list. They are
        not clinical advice.
      </p>
    </div>
  );
}

export function PrescriptionView({ doc }: { doc: Doc }) {
  const c = doc.content as {
    items?: Item[];
    advice?: string;
    reviewDate?: string;
    allergyOverride?: { reason: string; substances: string[] };
  };
  const items = c.items ?? [];
  const dur = (it: Item) =>
    it.duration === 'continue' ? 'Continue' : it.duration ? `${it.duration.value} ${it.duration.unit}` : '';
  return (
    <div className="grid gap-2">
      {doc.documentNumber && <p className="text-xs text-slate-600">Prescription {doc.documentNumber}</p>}
      <Grid
        columns={['Medicine', 'How to take', 'Duration', 'Instructions']}
        rows={items.map((it, i) => [
          <span key={i}>
            <span className="font-medium">
              {it.genericName} {it.strength}
            </span>
            {it.brandName && <span className="text-slate-500"> ({it.brandName})</span>}
          </span>,
          [it.dose, it.frequency, it.timing ? TIMING_LABEL[it.timing] : null].filter(Boolean).join(' · '),
          dur(it),
          it.instructions ?? '',
        ])}
        empty="No medicines."
      />
      {c.advice && <p className="whitespace-pre-wrap text-sm">Advice: {c.advice}</p>}
      {c.reviewDate && <p className="text-sm">Review on {c.reviewDate}</p>}
      {c.allergyOverride && (
        <Alert tone="warning">
          Signed despite a recorded allergy ({c.allergyOverride.substances.join(', ')}):{' '}
          {c.allergyOverride.reason}
        </Alert>
      )}
    </div>
  );
}

/** Asks for the reason to sign despite an allergy match (R11-5). */
export function allergyAlert(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.problem.code === 'allergy_alert';
}

/** Print and email buttons on a signed prescription (R11-10, R11-12). */
export function PrescriptionActions({ doc }: { doc: Doc }) {
  const api = useApi();
  const access = useAccess();
  const pdf = usePdf();
  const share = useMutation({
    mutationFn: () =>
      api.post<{ queued: boolean; recipient: string }>(`/api/v1/clinical-documents/${doc.id}/share`, {
        channel: 'email',
      }),
  });
  if (doc.kind !== 'prescription' || !access.has('prescription:view')) return null;
  if (doc.status !== 'final' && doc.status !== 'superseded') return null;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-1">
        <Button variant="secondary" onClick={() => void pdf.open(`/api/v1/clinical-documents/${doc.id}/pdf`)}>
          Print / PDF
        </Button>
        {doc.status === 'final' && (
          <Button variant="secondary" busy={share.isPending} onClick={() => share.mutate()}>
            Email to patient
          </Button>
        )}
      </div>
      {pdf.error && <Alert>{pdf.error}</Alert>}
      {share.isError && <Alert>{errorMessage(share.error)}</Alert>}
      {share.data && <Alert tone="success">Queued to {share.data.recipient}.</Alert>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- doctor sets
function SetPicker({
  kind,
  onApply,
  saveItems,
}: {
  kind: 'prescription' | 'orders';
  onApply: (set: DoctorSet) => void;
  saveItems: unknown[];
}) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const enabled = access.has('clinical_document:write');
  const sets = useQuery({
    queryKey: ['doctor-sets', kind],
    queryFn: () => api.get<{ data: DoctorSet[] }>('/api/v1/doctor-sets', { kind }),
    enabled,
  });
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const save = useMutation({
    mutationFn: () => api.post('/api/v1/doctor-sets', { kind, name, items: saveItems }),
    onSuccess: async () => {
      setNaming(false);
      setName('');
      await qc.invalidateQueries({ queryKey: ['doctor-sets', kind] });
    },
  });
  if (!enabled) return null;
  const active = (sets.data?.data ?? []).filter((s) => s.isActive);
  return (
    <>
      {active.length > 0 && (
        <Select
          aria-label={kind === 'prescription' ? 'Apply a prescription set' : 'Apply an order set'}
          className="w-auto"
          value=""
          onChange={(e) => {
            const s = active.find((x) => x.id === e.target.value);
            if (s) onApply(s);
          }}
        >
          <option value="">Apply my set…</option>
          {active.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      )}
      {saveItems.length > 0 && (
        <Button variant="ghost" onClick={() => setNaming(true)}>
          Save as my set
        </Button>
      )}
      <Dialog open={naming} title="Save as my set" onClose={() => setNaming(false)}>
        <div className="grid gap-4">
          <Field label="Set name" hint="Only you see your sets.">
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
          {save.isError && <Alert>{errorMessage(save.error)}</Alert>}
          <div>
            <Button busy={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
              Save set
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

// ------------------------------------------------------------------------------------------- investigations
interface Service {
  id: string;
  code: string;
  name: string;
  kind: string;
  isActive: boolean;
}
const ORDERABLE = ['lab', 'radiology', 'procedure'];
const KIND_LABEL: Record<string, string> = { lab: 'Lab', radiology: 'Radiology', procedure: 'Procedure' };
type OrderLine = { serviceId: string; priority: 'routine' | 'urgent'; clinicalNote?: string };

export function OrdersCard({ visit: v }: { visit: Visit }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const orders = useQuery({
    queryKey: ['visit', v.id, 'orders'],
    queryFn: () => api.get<{ data: ServiceOrder[] }>(`/api/v1/visits/${v.id}/orders`),
    enabled: access.has('order:view'),
  });
  const [adding, setAdding] = useState(false);
  const [cancelling, setCancelling] = useState<ServiceOrder | null>(null);
  const [files, setFiles] = useState<ServiceOrder | null>(null);
  if (!access.has('order:view')) return null;
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['visit', v.id, 'orders'] }),
      qc.invalidateQueries({ queryKey: ['visit', v.id] }),
    ]);
  const canOrder =
    access.has('order:create') && ['arrived', 'in_progress', 'on_hold', 'completed'].includes(v.status);
  return (
    <Card
      title="Investigations and procedures"
      actions={
        canOrder && (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Order
          </Button>
        )
      }
    >
      {orders.isError && <Alert>{errorMessage(orders.error)}</Alert>}
      {!orders.data ? (
        <Loading />
      ) : (
        <Grid
          columns={['Number', 'Service', 'Priority', 'Charge', 'Advised by', 'Status', '']}
          rows={orders.data.data.map((o) => [
            <span key="n" className="font-mono text-xs">
              {o.number}
            </span>,
            <span key="s">
              {o.service.name} <span className="text-xs text-slate-500">{KIND_LABEL[o.service.kind]}</span>
              {o.clinicalNote && <span className="block text-xs text-slate-600">{o.clinicalNote}</span>}
            </span>,
            o.priority === 'urgent' ? <Badge tone="danger">Urgent</Badge> : 'Routine',
            o.charge ? (
              <span className={o.charge.status === 'cancelled' ? 'line-through' : ''}>
                {rupees(o.charge.amountMinor)}{' '}
                {o.charge.status === 'billed' && <Badge tone="success">Billed</Badge>}
              </span>
            ) : (
              <Badge tone="warning">Not priced</Badge>
            ),
            o.advisedBy.name,
            <OrderStatusBadge key="st" order={o} />,
            <span key="a" className="flex flex-wrap gap-1">
              {o.service.kind !== 'procedure' && o.status !== 'cancelled' && (
                <Button variant="ghost" onClick={() => setFiles(o)}>
                  Files
                </Button>
              )}
              {CANCELLABLE_ORDER_STATUSES.includes(o.status) && canOrder && o.charge?.status !== 'billed' && (
                <Button variant="ghost" onClick={() => setCancelling(o)}>
                  Cancel
                </Button>
              )}
            </span>,
          ])}
          empty="No orders."
        />
      )}
      <Dialog open={adding} wide title="Order investigations or procedures" onClose={() => setAdding(false)}>
        {adding && (
          <OrderForm
            visitId={v.id}
            onDone={async () => {
              setAdding(false);
              await refresh();
            }}
          />
        )}
      </Dialog>
      <Dialog
        open={!!files}
        wide
        title={files ? `Files · ${files.service.name} · ${files.number}` : ''}
        onClose={() => setFiles(null)}
      >
        {files && <OrderAttachments order={files} />}
      </Dialog>
      <ReasonDialog
        title={cancelling ? `Cancel order ${cancelling.number}` : null}
        action="Cancel order"
        danger
        onClose={() => setCancelling(null)}
        onSubmit={async (reason) => {
          await api.post(
            `/api/v1/orders/${cancelling!.id}/cancel`,
            { reason },
            { version: cancelling!.version },
          );
          await refresh();
        }}
      />
    </Card>
  );
}

function OrderForm({ visitId, onDone }: { visitId: string; onDone: () => Promise<unknown> }) {
  const api = useApi();
  const services = useQuery({
    queryKey: ['masters', 'services', 'full'],
    queryFn: () => api.get<{ data: Service[] }>('/api/v1/masters/services', { limit: 500 }),
    staleTime: 30_000,
  });
  const [lines, setLines] = useState<OrderLine[]>([{ serviceId: '', priority: 'routine' }]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (i: number, patch: Partial<OrderLine>) =>
    setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const m = useMutation({
    mutationFn: () =>
      api.post(`/api/v1/visits/${visitId}/orders`, {
        items: lines
          .filter((l) => l.serviceId)
          .map((l) => ({ ...l, clinicalNote: l.clinicalNote?.trim() || undefined })),
      }),
    onSuccess: onDone,
    onError: (err) => setErrors(err instanceof ApiError ? err.fieldErrors() : {}),
  });
  const options = (services.data?.data ?? []).filter((s) => s.isActive && ORDERABLE.includes(s.kind));
  return (
    <div className="grid gap-3">
      {lines.map((l, i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-[1fr_8rem_1fr_auto] sm:items-end">
          <Field label="Service" error={errors[`items.${i}.serviceId`]}>
            {(p) => (
              <Select {...p} value={l.serviceId} onChange={(e) => set(i, { serviceId: e.target.value })}>
                <option value="">Choose…</option>
                {options.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({KIND_LABEL[s.kind]})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Priority">
            {(p) => (
              <Select
                {...p}
                value={l.priority}
                onChange={(e) => set(i, { priority: e.target.value as OrderLine['priority'] })}
              >
                <option value="routine">Routine</option>
                <option value="urgent">Urgent</option>
              </Select>
            )}
          </Field>
          <Field label="Clinical note" error={errors[`items.${i}.clinicalNote`]}>
            {(p) => (
              <Input
                {...p}
                value={l.clinicalNote ?? ''}
                onChange={(e) => set(i, { clinicalNote: e.target.value })}
              />
            )}
          </Field>
          <Button variant="ghost" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
            Remove
          </Button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          onClick={() => setLines([...lines, { serviceId: '', priority: 'routine' }])}
        >
          Add line
        </Button>
        <SetPicker
          kind="orders"
          onApply={(s) => setLines([...lines.filter((l) => l.serviceId), ...(s.items as OrderLine[])])}
          saveItems={lines
            .filter((l) => l.serviceId)
            .map((l) => ({ serviceId: l.serviceId, priority: l.priority }))}
        />
      </div>
      <p className="text-xs text-slate-500">
        Each order is numbered and charged to the visit at the tariff price. Services without a price are
        ordered as “not priced”.
      </p>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!lines.some((l) => l.serviceId)} onClick={() => m.mutate()}>
          Place orders
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------- patient record
export function PatientOrders({ patientId }: { patientId: string }) {
  const api = useApi();
  const access = useAccess();
  const orders = useQuery({
    queryKey: ['patient', patientId, 'orders'],
    queryFn: () => api.get<{ data: ServiceOrder[] }>(`/api/v1/patients/${patientId}/orders`),
    enabled: access.has('order:view'),
  });
  if (!access.has('order:view')) return null;
  return (
    <Card title="Investigations and procedures">
      {orders.isError && <Alert>{errorMessage(orders.error)}</Alert>}
      {!orders.data ? (
        <Loading />
      ) : (
        <Grid
          columns={['Ordered', 'Number', 'Service', 'Visit', 'Status']}
          rows={orders.data.data.map((o) => [
            when(o.orderedAt),
            o.number,
            o.service.name,
            o.encounterNumber,
            <OrderStatusBadge key="s" order={o} />,
          ])}
          empty="No orders."
        />
      )}
    </Card>
  );
}

/** Signed prescriptions for staff who read prescriptions but not the full chart (pharmacists). */
export function PatientPrescriptions({ patientId }: { patientId: string }) {
  const api = useApi();
  const access = useAccess();
  const list = useQuery({
    queryKey: ['patient', patientId, 'prescriptions'],
    queryFn: () => api.get<{ data: Doc[] }>(`/api/v1/patients/${patientId}/prescriptions`),
    enabled: access.has('prescription:view'),
  });
  if (!access.has('prescription:view')) return null;
  return (
    <Card title="Prescriptions">
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {!list.data ? (
        <Loading />
      ) : list.data.data.length === 0 ? (
        <p className="text-sm text-slate-600">No signed prescriptions.</p>
      ) : (
        <div className="grid gap-4">
          {list.data.data.map((d) => (
            <div key={d.id} className="grid gap-2 border-b border-slate-200 pb-3">
              <p className="text-xs text-slate-600">
                Visit {d.encounterNumber} · {d.author.name} · signed {d.signedAt ? when(d.signedAt) : ''}
              </p>
              <PrescriptionView doc={d} />
              <PrescriptionActions doc={d} />
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/** The visit's signed prescription for readers without the clinical chart (pharmacists). */
export function VisitPrescription({ visit: v }: { visit: Visit }) {
  const api = useApi();
  const access = useAccess();
  const list = useQuery({
    queryKey: ['visit', v.id, 'prescription'],
    queryFn: () => api.get<{ data: Doc[] }>(`/api/v1/visits/${v.id}/prescription`),
    enabled: access.has('prescription:view'),
  });
  if (!access.has('prescription:view')) return null;
  const d = list.data?.data[0];
  return (
    <Card title="Prescription">
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {!list.data ? (
        <Loading />
      ) : !d ? (
        <p className="text-sm text-slate-600">No signed prescription yet.</p>
      ) : (
        <div className="grid gap-2">
          <p className="text-xs text-slate-600">
            {d.author.name} · signed {d.signedAt ? when(d.signedAt) : ''}
            {d.versionNo > 1 ? ` · version ${d.versionNo}` : ''}
          </p>
          <PrescriptionView doc={d} />
          <PrescriptionActions doc={d} />
        </div>
      )}
    </Card>
  );
}
