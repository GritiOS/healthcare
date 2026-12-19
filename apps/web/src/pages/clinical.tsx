import type {
  ClinicalDocument,
  ClinicalSettings,
  ClinicalTemplate,
  ConsultationNoteContent,
  DischargeSummaryContent,
  PatientDocument,
  TemplateDefinition,
  TemplateField,
  VitalKey,
  Visit,
} from '@hms/contracts';
import {
  bmiOf,
  celsiusToFahrenheit,
  DISCHARGE_SUMMARY_SECTIONS,
  DOCUMENT_CATEGORIES,
  fahrenheitToCelsius,
  VITAL_KEYS,
  VITALS,
} from '@hms/contracts';
import {
  ApiError,
  Alert,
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
  useAuth,
} from '@hms/ui';
import { VisitResults } from './diagnostics';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ReactNode, useState } from 'react';
import { ReasonDialog } from './common';
import {
  allergyAlert,
  cleanDiagnosis,
  cleanPrescription,
  DiagnosisEditor,
  DiagnosisView,
  OrdersCard,
  PrescriptionActions,
  PrescriptionEditor,
  PrescriptionView,
  VisitPrescription,
} from './prescribing';
import { RestrictedRecord } from './enterprise';

/**
 * Phase 10 (docs/phases/PHASE_10_EMR.md): vitals, the consultation note, template notes and attachments on the
 * visit page, and the signed chart on the patient record. Clinical content is the organization's own; no ranges,
 * templates or protocols are shipped (D-08).
 */

type Doc = ClinicalDocument;
type Values = Record<string, unknown>;

const OPEN: Visit['status'][] = ['arrived', 'in_progress', 'on_hold'];
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const fieldErrors = (err: unknown) => (err instanceof ApiError ? err.fieldErrors() : {});

const STATUS: Record<Doc['status'], [string, 'neutral' | 'success' | 'warning' | 'danger' | 'info']> = {
  draft: ['Draft — not signed', 'warning'],
  final: ['Signed', 'success'],
  superseded: ['Replaced by a later version', 'neutral'],
  discarded: ['Discarded', 'neutral'],
  entered_in_error: ['Entered in error', 'danger'],
};

export function useClinicalSettings(branchId: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['clinical-settings', branchId],
    queryFn: () => api.get<ClinicalSettings>(`/api/v1/clinical-settings/${branchId}`),
    enabled: !!branchId,
    staleTime: 5 * 60_000,
  });
}

// ------------------------------------------------------------------------------------------------ vitals display
function vitalText(key: VitalKey, value: number, unit: ClinicalSettings['temperatureUnit']) {
  if (key === 'temperatureC') return unit === 'F' ? `${celsiusToFahrenheit(value)} °F` : `${value} °C`;
  return `${value} ${VITALS[key].unit}`;
}

function VitalsLine({ doc, unit }: { doc: Doc; unit: ClinicalSettings['temperatureUnit'] }) {
  if (doc.restricted) return <RestrictedRecord patientId={doc.patientId} compact />;
  const c = doc.content as Partial<Record<VitalKey, number>> & { note?: string };
  const parts: ReactNode[] = [];
  const flag = (k: string) =>
    doc.flags[k] ? <Badge tone="danger">{doc.flags[k] === 'high' ? 'High' : 'Low'}</Badge> : null;
  if (c.systolicMmHg !== undefined)
    parts.push(
      <span key="bp">
        BP {c.systolicMmHg}/{c.diastolicMmHg} mmHg {flag('systolicMmHg') ?? flag('diastolicMmHg')}
      </span>,
    );
  for (const k of VITAL_KEYS) {
    if (k === 'systolicMmHg' || k === 'diastolicMmHg' || c[k] === undefined) continue;
    parts.push(
      <span key={k}>
        {VITALS[k].label} {vitalText(k, c[k]!, unit)} {flag(k)}
      </span>,
    );
  }
  if (doc.bmi !== null) parts.push(<span key="bmi">BMI {doc.bmi}</span>);
  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">{parts}</div>
      {c.note && <p className="text-sm text-slate-600">{c.note}</p>}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- visit page
export function VisitClinical({ visit: v }: { visit: Visit }) {
  const api = useApi();
  const access = useAccess();
  const { me } = useAuth();
  const docs = useQuery({
    queryKey: ['visit', v.id, 'documents'],
    queryFn: () => api.get<{ data: Doc[] }>(`/api/v1/visits/${v.id}/documents`),
    enabled: access.has('clinical_document:view'),
  });
  const settings = useClinicalSettings(v.branchId);
  if (!access.has('clinical_document:view'))
    return (
      <>
        <VisitPrescription visit={v} />
        <OrdersCard visit={v} />
        <VisitResults visit={v} />
      </>
    );
  if (docs.isError) return <Alert>{errorMessage(docs.error)}</Alert>;
  if (!docs.data || !settings.data) return <Loading />;
  const open = OPEN.includes(v.status);
  const ctx: Ctx = {
    visit: v,
    open,
    settings: settings.data,
    // Any doctor may write on an inpatient or emergency visit (Phase 14); otherwise only the visit's own doctor.
    isVisitDoctor:
      v.type === 'ipd' || v.type === 'emergency'
        ? access.has('clinical_document:write')
        : !!v.doctor && v.doctor.id === me?.workplace?.membershipId,
  };
  const all = docs.data.data;
  if (v.type === 'ipd')
    return (
      <>
        <VitalsCard ctx={ctx} docs={all.filter((d) => d.kind === 'vitals')} />
        <ProgressNotesCard ctx={ctx} docs={all.filter((d) => d.kind === 'progress_note')} />
        <SingleDocCard ctx={ctx} kind="diagnosis" doc={all.find((d) => d.kind === 'diagnosis')} />
        <OrdersCard visit={v} />
        <VisitResults visit={v} />
        <SingleDocCard
          ctx={ctx}
          kind="discharge_summary"
          doc={all.find((d) => d.kind === 'discharge_summary')}
        />
        <TemplateNotesCard ctx={ctx} docs={all.filter((d) => d.kind === 'template_note')} />
        <AttachmentsCard ctx={ctx} />
      </>
    );
  return (
    <>
      <VitalsCard ctx={ctx} docs={all.filter((d) => d.kind === 'vitals')} />
      <ConsultationCard ctx={ctx} doc={all.find((d) => d.kind === 'consultation_note')} />
      <SingleDocCard ctx={ctx} kind="diagnosis" doc={all.find((d) => d.kind === 'diagnosis')} />
      <SingleDocCard ctx={ctx} kind="prescription" doc={all.find((d) => d.kind === 'prescription')} />
      <OrdersCard visit={v} />
      <VisitResults visit={v} />
      <TemplateNotesCard ctx={ctx} docs={all.filter((d) => d.kind === 'template_note')} />
      <AttachmentsCard ctx={ctx} />
    </>
  );
}

interface Ctx {
  visit: Visit;
  open: boolean;
  settings: ClinicalSettings;
  isVisitDoctor: boolean;
}

function useRefresh(visitId: string) {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['visit', visitId, 'documents'] }),
      qc.invalidateQueries({ queryKey: ['clinical-document'] }),
    ]);
}

// ---------------------------------------------------------------------------------------------------- vitals
function VitalsCard({ ctx, docs }: { ctx: Ctx; docs: Doc[] }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useRefresh(ctx.visit.id);
  const [recording, setRecording] = useState(false);
  const [correcting, setCorrecting] = useState<Doc | null>(null);
  const [voiding, setVoiding] = useState<Doc | null>(null);
  const canRecord = access.has('vitals:record');
  return (
    <Card
      title="Vitals"
      actions={
        canRecord &&
        ctx.open && (
          <Button variant="secondary" onClick={() => setRecording(true)}>
            Record vitals
          </Button>
        )
      }
    >
      {docs.length === 0 ? (
        <p className="text-sm text-slate-600">No vitals recorded for this visit.</p>
      ) : (
        <ul className="grid gap-3">
          {docs.map((d) => (
            <li key={d.id} className="rounded-md p-3 ring-1 ring-slate-200">
              <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span>
                  {when(d.recordedAt)} · {d.author.name}
                </span>
                {d.versionNo > 1 && <Badge tone="info">Corrected: {d.amendReason}</Badge>}
                {d.status === 'entered_in_error' && (
                  <Badge tone="danger">Entered in error: {d.errorReason}</Badge>
                )}
                <span className="ml-auto flex gap-1">
                  {d.status === 'final' && d.isMine && canRecord && (
                    <Button variant="ghost" onClick={() => setCorrecting(d)}>
                      Correct
                    </Button>
                  )}
                  {d.status === 'final' && !d.isMine && access.has('clinical_document:void') && (
                    <Button variant="ghost" onClick={() => setVoiding(d)}>
                      Entered in error
                    </Button>
                  )}
                </span>
              </div>
              <div className={d.status === 'entered_in_error' ? 'line-through opacity-60' : ''}>
                <VitalsLine doc={d} unit={ctx.settings.temperatureUnit} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={recording || !!correcting}
        wide
        title={correcting ? 'Correct vitals' : 'Record vitals'}
        onClose={() => {
          setRecording(false);
          setCorrecting(null);
        }}
      >
        <VitalsForm
          unit={ctx.settings.temperatureUnit}
          correcting={correcting}
          onSubmit={(values, reason) =>
            correcting
              ? api.post(
                  `/api/v1/clinical-documents/${correcting.id}/amend`,
                  { reason, content: values },
                  { version: correcting.version },
                )
              : api.post(`/api/v1/visits/${ctx.visit.id}/vitals`, { values })
          }
          onDone={async () => {
            setRecording(false);
            setCorrecting(null);
            await refresh();
          }}
        />
      </Dialog>
      <VoidDialog doc={voiding} onClose={() => setVoiding(null)} onDone={refresh} />
    </Card>
  );
}

function VitalsForm({
  unit,
  correcting,
  onSubmit,
  onDone,
}: {
  unit: ClinicalSettings['temperatureUnit'];
  correcting: Doc | null;
  onSubmit: (values: Values, reason: string) => Promise<unknown>;
  onDone: () => Promise<unknown>;
}) {
  const initial = (correcting?.content ?? {}) as Partial<Record<VitalKey, number>> & { note?: string };
  const [v, setV] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = { note: initial.note ?? '' };
    for (const k of VITAL_KEYS) {
      const n = initial[k];
      out[k] =
        n === undefined
          ? ''
          : k === 'temperatureC' && unit === 'F'
            ? String(celsiusToFahrenheit(n))
            : String(n);
    }
    return out;
  });
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const values = (): Values => {
    const out: Values = {};
    for (const k of VITAL_KEYS) {
      const raw = v[k]?.trim();
      if (!raw) continue;
      const n = Number(raw);
      out[k] = k === 'temperatureC' && unit === 'F' ? fahrenheitToCelsius(n) : n;
    }
    if (v.note?.trim()) out.note = v.note.trim();
    return out;
  };
  const bmi = bmiOf({ heightCm: Number(v.heightCm) || undefined, weightKg: Number(v.weightKg) || undefined });
  return (
    <form
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErrors({});
        setError('');
        try {
          await onSubmit(values(), reason);
          await onDone();
        } catch (err) {
          const fe = fieldErrors(err);
          const mapped: Record<string, string> = {};
          for (const [k, m] of Object.entries(fe)) mapped[k.split('.').pop()!] = m;
          setErrors(mapped);
          if (!Object.keys(fe).length || fe.values || fe.content)
            setError(fe.values ?? fe.content ?? errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        {VITAL_KEYS.map((k) => {
          const meta = VITALS[k];
          const f = k === 'temperatureC' && unit === 'F';
          return (
            <Field key={k} label={`${meta.label} (${f ? '°F' : meta.unit})`} error={errors[k]}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  inputMode="decimal"
                  step={meta.step}
                  min={f ? celsiusToFahrenheit(meta.min) : meta.min}
                  max={f ? celsiusToFahrenheit(meta.max) : meta.max}
                  value={v[k]}
                  onChange={(e) => setV({ ...v, [k]: e.target.value })}
                />
              )}
            </Field>
          );
        })}
      </div>
      {bmi !== null && <p className="text-sm text-slate-700">BMI {bmi} (calculated)</p>}
      <Field label="Note (optional)" error={errors.note}>
        {(p) => <Input {...p} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />}
      </Field>
      {correcting && (
        <Field label="Reason for the correction" error={errors.reason}>
          {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      )}
      {error && <Alert>{error}</Alert>}
      <p className="text-xs text-slate-500">
        Saved vitals are signed with your name and cannot be edited, only corrected.
      </p>
      <div>
        <Button
          type="submit"
          busy={busy}
          disabled={
            !Object.keys(values()).some((k) => k !== 'note') || (!!correcting && reason.trim().length < 3)
          }
        >
          {correcting ? 'Save correction' : 'Save vitals'}
        </Button>
      </div>
    </form>
  );
}

// -------------------------------------------------------------------------------------------- consultation note
function ConsultationCard({ ctx, doc }: { ctx: Ctx; doc: Doc | undefined }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useRefresh(ctx.visit.id);
  const start = useMutation({
    mutationFn: () =>
      api.post(`/api/v1/visits/${ctx.visit.id}/documents`, { kind: 'consultation_note', content: {} }),
    onSuccess: refresh,
  });
  const canStart =
    !doc &&
    ctx.open &&
    ctx.isVisitDoctor &&
    access.has('clinical_document:write') &&
    ctx.visit.status !== 'arrived';
  return (
    <Card
      title="Consultation note"
      actions={
        canStart && (
          <Button busy={start.isPending} onClick={() => start.mutate()}>
            Write note
          </Button>
        )
      }
    >
      {start.isError && <Alert>{errorMessage(start.error)}</Alert>}
      {!doc ? (
        <p className="text-sm text-slate-600">
          {ctx.open && ctx.isVisitDoctor && ctx.visit.status === 'arrived'
            ? 'Start the consultation to write the note.'
            : 'No consultation note.'}
        </p>
      ) : (
        <NoteDocument ctx={ctx} doc={doc} />
      )}
    </Card>
  );
}

/** Diagnosis and prescription: one current document per visit, written by the visit's doctor (R11-1). */
function SingleDocCard({
  ctx,
  kind,
  doc,
}: {
  ctx: Ctx;
  kind: 'diagnosis' | 'prescription' | 'discharge_summary';
  doc: Doc | undefined;
}) {
  const api = useApi();
  const access = useAccess();
  const refresh = useRefresh(ctx.visit.id);
  const title = SINGLE[kind][0];
  const start = useMutation({
    mutationFn: () =>
      api.post(`/api/v1/visits/${ctx.visit.id}/documents`, {
        kind,
        content: kind === 'diagnosis' ? { entries: [] } : kind === 'prescription' ? { items: [] } : {},
      }),
    onSuccess: refresh,
  });
  const canStart =
    !doc &&
    ctx.open &&
    ctx.isVisitDoctor &&
    access.has('clinical_document:write') &&
    ctx.visit.status !== 'arrived';
  return (
    <Card
      title={title}
      actions={
        canStart && (
          <Button busy={start.isPending} onClick={() => start.mutate()}>
            {SINGLE[kind][1]}
          </Button>
        )
      }
    >
      {start.isError && <Alert>{errorMessage(start.error)}</Alert>}
      {!doc ? (
        <p className="text-sm text-slate-600">{SINGLE[kind][2]}</p>
      ) : (
        <NoteDocument ctx={ctx} doc={doc} />
      )}
    </Card>
  );
}

const SINGLE = {
  diagnosis: ['Diagnosis', 'Add diagnosis', 'No diagnosis recorded.'],
  prescription: ['Prescription', 'Write prescription', 'No prescription.'],
  discharge_summary: ['Discharge summary', 'Write discharge summary', 'No discharge summary.'],
} as const;

/** Progress notes on an inpatient visit: any doctor may add one; each is signed separately (Phase 14). */
function ProgressNotesCard({ ctx, docs }: { ctx: Ctx; docs: Doc[] }) {
  const api = useApi();
  const refresh = useRefresh(ctx.visit.id);
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState('');
  const add = useMutation({
    mutationFn: async (sign: boolean) => {
      const doc = await api.post<Doc>(`/api/v1/visits/${ctx.visit.id}/documents`, {
        kind: 'progress_note',
        content: { note: note.trim() },
      });
      if (sign) await api.post(`/api/v1/clinical-documents/${doc.id}/sign`, {}, { version: doc.version });
    },
    onSuccess: async () => {
      setWriting(false);
      setNote('');
      await refresh();
    },
  });
  // The API lists documents oldest first; show the latest progress note on top.
  const sorted = [...docs].reverse();
  return (
    <Card
      title="Progress notes"
      actions={
        ctx.open && ctx.isVisitDoctor && <Button onClick={() => setWriting(true)}>New progress note</Button>
      }
    >
      {sorted.length === 0 ? (
        <p className="text-sm text-slate-600">No progress notes.</p>
      ) : (
        <div className="grid gap-4 divide-y divide-slate-200">
          {sorted.map((d) => (
            <div key={d.id} className="pt-3 first:pt-0">
              <NoteDocument ctx={ctx} doc={d} />
            </div>
          ))}
        </div>
      )}
      <Dialog open={writing} title="New progress note" onClose={() => setWriting(false)}>
        <div className="grid gap-3">
          <Field label="Progress note">
            {(p) => (
              <textarea
                id={p.id}
                aria-describedby={p['aria-describedby']}
                rows={6}
                className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            )}
          </Field>
          {add.isError && <Alert>{errorMessage(add.error)}</Alert>}
          <div className="flex gap-2">
            <Button
              busy={add.isPending && add.variables === true}
              disabled={!note.trim()}
              onClick={() => add.mutate(true)}
            >
              Save and sign
            </Button>
            <Button
              variant="secondary"
              busy={add.isPending && add.variables === false}
              disabled={!note.trim()}
              onClick={() => add.mutate(false)}
            >
              Save draft
            </Button>
          </div>
        </div>
      </Dialog>
    </Card>
  );
}

export const DISCHARGE_LABELS: Record<keyof DischargeSummaryContent, string> = {
  diagnosis: 'Diagnosis',
  presentingComplaints: 'Presenting complaints',
  course: 'Course in hospital',
  procedures: 'Procedures',
  investigations: 'Investigations',
  conditionAtDischarge: 'Condition at discharge',
  medicinesAndAdvice: 'Medicines and advice',
  followUp: 'Follow-up',
};

function TextSectionsEditor({
  sections,
  value,
  onChange,
  errors,
}: {
  sections: [string, string][];
  value: Values;
  onChange: (v: Values) => void;
  errors: Record<string, string>;
}) {
  return (
    <div className="grid gap-4">
      {sections.map(([k, label]) => (
        <Field key={k} label={label} error={errors[`content.${k}`]}>
          {(p) => (
            <textarea
              id={p.id}
              aria-describedby={p['aria-describedby']}
              rows={sections.length === 1 ? 5 : 3}
              className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
              value={(value[k] as string | undefined) ?? ''}
              onChange={(e) => onChange({ ...value, [k]: e.target.value })}
            />
          )}
        </Field>
      ))}
    </div>
  );
}

function TextSectionsView({ sections, content }: { sections: [string, string][]; content: Values }) {
  const shown = sections.filter(([k]) => content[k]);
  if (shown.length === 0) return <p className="text-sm text-slate-500">Empty.</p>;
  return (
    <dl className="grid gap-3 text-sm">
      {shown.map(([k, label]) => (
        <div key={k}>
          {sections.length > 1 && <dt className="font-medium text-slate-700">{label}</dt>}
          <dd className="whitespace-pre-wrap">{content[k] as string}</dd>
        </div>
      ))}
    </dl>
  );
}

const PROGRESS_SECTIONS: [string, string][] = [['note', 'Progress note']];
const DISCHARGE_SECTIONS: [string, string][] = DISCHARGE_SUMMARY_SECTIONS.map((k) => [
  k,
  DISCHARGE_LABELS[k],
]);
const textSections = (kind: Doc['kind']) =>
  kind === 'progress_note' ? PROGRESS_SECTIONS : kind === 'discharge_summary' ? DISCHARGE_SECTIONS : null;

/** Trims each text section and drops empty ones (a progress note always keeps its `note`). */
const cleanSections = (kind: Doc['kind'], v: Values): Values => {
  const out: Values = {};
  for (const [k, text] of Object.entries(v)) {
    const t = typeof text === 'string' ? text.trim() : '';
    if (t || kind === 'progress_note') out[k] = t;
  }
  return out;
};

const SECTIONS: [keyof ConsultationNoteContent, string][] = [
  ['hpi', 'History of present illness'],
  ['examination', 'Examination'],
  ['assessment', 'Assessment'],
  ['plan', 'Plan'],
  ['followUpNote', 'Follow-up instructions'],
];

function cleanConsultation(c: Values): Values {
  const complaints = ((c.complaints as { text: string; duration?: string }[] | undefined) ?? [])
    .map((x) => ({ text: x.text.trim(), duration: x.duration?.trim() || undefined }))
    .filter((x) => x.text);
  const out: Values = { complaints };
  for (const [k] of SECTIONS) {
    const s = (c[k] as string | undefined)?.trim();
    if (s) out[k] = s;
  }
  return out;
}

function ConsultationEditor({
  value,
  onChange,
  errors,
}: {
  value: Values;
  onChange: (v: Values) => void;
  errors: Record<string, string>;
}) {
  const complaints = (value.complaints as { text: string; duration?: string }[] | undefined) ?? [];
  const setComplaint = (i: number, patch: Partial<{ text: string; duration: string }>) =>
    onChange({ ...value, complaints: complaints.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  return (
    <div className="grid gap-4">
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium text-slate-700">Presenting complaints</legend>
        {complaints.map((c, i) => (
          <div key={i} className="flex items-end gap-2">
            <div className="flex-1">
              <Field label={`Complaint ${i + 1}`} error={errors[`content.complaints.${i}.text`]}>
                {(p) => (
                  <Input {...p} value={c.text} onChange={(e) => setComplaint(i, { text: e.target.value })} />
                )}
              </Field>
            </div>
            <div className="w-40">
              <Field label="Duration" error={errors[`content.complaints.${i}.duration`]}>
                {(p) => (
                  <Input
                    {...p}
                    placeholder="e.g. 3 days"
                    value={c.duration ?? ''}
                    onChange={(e) => setComplaint(i, { duration: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <Button
              variant="ghost"
              onClick={() => onChange({ ...value, complaints: complaints.filter((_, j) => j !== i) })}
            >
              Remove
            </Button>
          </div>
        ))}
        <div>
          <Button
            variant="secondary"
            onClick={() => onChange({ ...value, complaints: [...complaints, { text: '', duration: '' }] })}
          >
            Add complaint
          </Button>
        </div>
      </fieldset>
      {SECTIONS.map(([k, label]) => (
        <Field key={k} label={label} error={errors[`content.${k}`]}>
          {(p) => (
            <textarea
              id={p.id}
              aria-describedby={p['aria-describedby']}
              rows={k === 'hpi' || k === 'examination' ? 4 : 3}
              className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
              value={(value[k] as string | undefined) ?? ''}
              onChange={(e) => onChange({ ...value, [k]: e.target.value })}
            />
          )}
        </Field>
      ))}
    </div>
  );
}

function ConsultationView({ content }: { content: Values }) {
  const complaints = (content.complaints as { text: string; duration?: string }[] | undefined) ?? [];
  return (
    <dl className="grid gap-3 text-sm">
      {complaints.length > 0 && (
        <div>
          <dt className="font-medium text-slate-700">Presenting complaints</dt>
          <dd>
            <ul className="list-disc pl-5">
              {complaints.map((c, i) => (
                <li key={i}>
                  {c.text}
                  {c.duration ? ` — ${c.duration}` : ''}
                </li>
              ))}
            </ul>
          </dd>
        </div>
      )}
      {SECTIONS.filter(([k]) => content[k]).map(([k, label]) => (
        <div key={k}>
          <dt className="font-medium text-slate-700">{label}</dt>
          <dd className="whitespace-pre-wrap">{content[k] as string}</dd>
        </div>
      ))}
    </dl>
  );
}

// ------------------------------------------------------------------------------------------------ template notes
function TemplateNotesCard({ ctx, docs }: { ctx: Ctx; docs: Doc[] }) {
  const access = useAccess();
  const [picking, setPicking] = useState(false);
  const canAdd =
    ctx.open && ctx.isVisitDoctor && access.has('clinical_document:write') && ctx.visit.status !== 'arrived';
  if (!docs.length && !canAdd) return null;
  return (
    <Card
      title="Template notes"
      actions={
        canAdd && (
          <Button variant="secondary" onClick={() => setPicking(true)}>
            Add from a template
          </Button>
        )
      }
    >
      {docs.length === 0 ? (
        <p className="text-sm text-slate-600">
          Use your organization’s published templates for structured examinations and assessments.
        </p>
      ) : (
        <div className="grid gap-4">
          {docs.map((d) => (
            <section key={d.id} className="rounded-md p-3 ring-1 ring-slate-200">
              <h3 className="mb-2 text-sm font-semibold text-slate-900">
                {d.title}{' '}
                <span className="font-normal text-slate-500">(template version {d.template?.number})</span>
              </h3>
              <NoteDocument ctx={ctx} doc={d} />
            </section>
          ))}
        </div>
      )}
      <Dialog open={picking} title="Add from a template" onClose={() => setPicking(false)}>
        {picking && <TemplatePicker visitId={ctx.visit.id} onDone={() => setPicking(false)} />}
      </Dialog>
    </Card>
  );
}

function TemplatePicker({ visitId, onDone }: { visitId: string; onDone: () => void }) {
  const api = useApi();
  const refresh = useRefresh(visitId);
  const templates = useQuery({
    queryKey: ['clinical-templates', 'active'],
    queryFn: () => api.get<{ data: ClinicalTemplate[] }>('/api/v1/clinical-templates', { isActive: true }),
  });
  const [choice, setChoice] = useState('');
  const add = useMutation({
    mutationFn: () =>
      api.post(`/api/v1/visits/${visitId}/documents`, {
        kind: 'template_note',
        templateVersionId: choice,
        content: { values: {} },
      }),
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  if (templates.isError) return <Alert>{errorMessage(templates.error)}</Alert>;
  if (!templates.data) return <Loading />;
  const published = templates.data.data.flatMap((t) =>
    t.versions
      .filter((v) => v.status === 'published')
      .map((v) => ({ id: v.id, label: `${t.name} (v${v.number})` })),
  );
  if (!published.length)
    return (
      <Alert tone="info">
        No published templates yet. An administrator can create them under Masters → Clinical templates.
      </Alert>
    );
  const id = choice || published[0]!.id;
  return (
    <div className="grid gap-4">
      <Field label="Template">
        {(p) => (
          <Select {...p} value={id} onChange={(e) => setChoice(e.target.value)}>
            {published.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {add.isError && <Alert>{errorMessage(add.error)}</Alert>}
      <div>
        <Button
          busy={add.isPending}
          onClick={() => {
            setChoice(id);
            add.mutate();
          }}
        >
          Add
        </Button>
      </div>
    </div>
  );
}

function TemplateEditor({
  definition,
  value,
  onChange,
  errors,
}: {
  definition: TemplateDefinition;
  value: Values;
  onChange: (v: Values) => void;
  errors: Record<string, string>;
}) {
  const answers = (value.values as Record<string, unknown> | undefined) ?? {};
  const set = (id: string, a: unknown) => onChange({ values: { ...answers, [id]: a } });
  return (
    <div className="grid gap-5">
      {definition.sections.map((s) => (
        <fieldset key={s.id} className="grid gap-3">
          <legend className="mb-1 text-sm font-semibold text-slate-900">{s.title}</legend>
          {s.fields.map((f) => (
            <AnswerField
              key={f.id}
              field={f}
              value={answers[f.id]}
              onChange={(a) => set(f.id, a)}
              error={errors[`content.values.${f.id}`]}
            />
          ))}
        </fieldset>
      ))}
    </div>
  );
}

function AnswerField({
  field,
  value,
  onChange,
  error,
}: {
  field: TemplateField;
  value: unknown;
  onChange: (v: unknown) => void;
  error?: string;
}) {
  const label = `${field.label}${field.required ? ' *' : ''}${field.unit ? ` (${field.unit})` : ''}`;
  if (field.type === 'checkbox')
    return (
      <div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />{' '}
          {label}
        </label>
        {error && <p className="text-sm text-red-700">{error}</p>}
      </div>
    );
  if (field.type === 'multiselect') {
    const chosen = Array.isArray(value) ? (value as string[]) : [];
    return (
      <fieldset>
        <legend className="text-sm font-medium text-slate-700">{label}</legend>
        <div className="mt-1 flex flex-wrap gap-3">
          {(field.options ?? []).map((o) => (
            <label key={o} className="inline-flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={chosen.includes(o)}
                onChange={(e) => onChange(e.target.checked ? [...chosen, o] : chosen.filter((x) => x !== o))}
              />{' '}
              {o}
            </label>
          ))}
        </div>
        {error && <p className="text-sm text-red-700">{error}</p>}
      </fieldset>
    );
  }
  const text = value === undefined || value === null ? '' : String(value);
  return (
    <Field label={label} hint={field.help} error={error}>
      {(p) =>
        field.type === 'textarea' ? (
          <textarea
            id={p.id}
            aria-describedby={p['aria-describedby']}
            rows={3}
            className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
            value={text}
            onChange={(e) => onChange(e.target.value || null)}
          />
        ) : field.type === 'select' ? (
          <Select {...p} value={text} onChange={(e) => onChange(e.target.value || null)}>
            <option value="">Choose…</option>
            {(field.options ?? []).map((o) => (
              <option key={o}>{o}</option>
            ))}
          </Select>
        ) : (
          <Input
            {...p}
            type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}
            min={field.min}
            max={field.max}
            value={text}
            onChange={(e) =>
              onChange(
                e.target.value === ''
                  ? null
                  : field.type === 'number'
                    ? Number(e.target.value)
                    : e.target.value,
              )
            }
          />
        )
      }
    </Field>
  );
}

function TemplateView({ definition, content }: { definition: TemplateDefinition; content: Values }) {
  const answers = (content.values as Record<string, unknown> | undefined) ?? {};
  const shown = (v: unknown, f: TemplateField) =>
    v === true
      ? 'Yes'
      : v === false
        ? 'No'
        : Array.isArray(v)
          ? v.join(', ')
          : `${String(v)}${f.unit ? ` ${f.unit}` : ''}`;
  return (
    <div className="grid gap-3 text-sm">
      {definition.sections.map((s) => {
        const fields = s.fields.filter((f) => answers[f.id] !== undefined && answers[f.id] !== null);
        if (!fields.length) return null;
        return (
          <div key={s.id}>
            <p className="font-medium text-slate-700">{s.title}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              {fields.map((f) => (
                <div key={f.id} className="contents">
                  <dt className="text-slate-600">{f.label}</dt>
                  <dd>{shown(answers[f.id], f)}</dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------------------------------- a note document
function NoteEditor({
  doc,
  value,
  onChange,
  errors,
}: {
  doc: Doc;
  value: Values;
  onChange: (v: Values) => void;
  errors: Record<string, string>;
}) {
  const sections = textSections(doc.kind);
  if (sections)
    return <TextSectionsEditor sections={sections} value={value} onChange={onChange} errors={errors} />;
  if (doc.kind === 'diagnosis') return <DiagnosisEditor value={value} onChange={onChange} errors={errors} />;
  if (doc.kind === 'prescription')
    return <PrescriptionEditor value={value} onChange={onChange} errors={errors} alerts={doc.alerts} />;
  return doc.kind === 'template_note' && doc.template ? (
    <TemplateEditor definition={doc.template.definition} value={value} onChange={onChange} errors={errors} />
  ) : (
    <ConsultationEditor value={value} onChange={onChange} errors={errors} />
  );
}

export function NoteView({ doc }: { doc: Doc }) {
  if (doc.restricted) return <RestrictedRecord patientId={doc.patientId} />;
  const sections = textSections(doc.kind);
  if (sections) return <TextSectionsView sections={sections} content={doc.content} />;
  if (doc.kind === 'diagnosis') return <DiagnosisView content={doc.content} />;
  if (doc.kind === 'prescription') return <PrescriptionView doc={doc} />;
  return doc.kind === 'template_note' && doc.template ? (
    <TemplateView definition={doc.template.definition} content={doc.content} />
  ) : (
    <ConsultationView content={doc.content} />
  );
}

const clean = (doc: Doc, v: Values) =>
  doc.kind === 'consultation_note'
    ? cleanConsultation(v)
    : doc.kind === 'diagnosis'
      ? cleanDiagnosis(v)
      : doc.kind === 'prescription'
        ? cleanPrescription(v)
        : textSections(doc.kind)
          ? cleanSections(doc.kind, v)
          : v;

function NoteDocument({ ctx, doc }: { ctx: Ctx; doc: Doc }) {
  const api = useApi();
  const access = useAccess();
  const refresh = useRefresh(ctx.visit.id);
  const [draft, setDraft] = useState<Values>(doc.content);
  const [draftOf, setDraftOf] = useState(doc.id + doc.version);
  if (draftOf !== doc.id + doc.version) {
    setDraft(doc.content);
    setDraftOf(doc.id + doc.version);
  }
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'' | 'save' | 'sign'>('');
  const [saved, setSaved] = useState(false);
  const [dialog, setDialog] = useState<
    '' | 'amend' | 'addendum' | 'discard' | 'void' | 'history' | 'allergy'
  >('');
  const [st, tone] = STATUS[doc.status];

  const save = async (andSign: boolean) => {
    setBusy(andSign ? 'sign' : 'save');
    setErrors({});
    setError('');
    setSaved(false);
    try {
      let current = doc;
      if (JSON.stringify(clean(doc, draft)) !== JSON.stringify(doc.content))
        current = await api.patch<Doc>(
          `/api/v1/clinical-documents/${doc.id}`,
          { content: clean(doc, draft) },
          doc.version,
        );
      if (andSign)
        await api.post(`/api/v1/clinical-documents/${doc.id}/sign`, {}, { version: current.version });
      else setSaved(true);
      await refresh();
    } catch (err) {
      if (allergyAlert(err)) setDialog('allergy');
      else {
        setErrors(fieldErrors(err));
        setError(errorMessage(err));
      }
      await refresh();
    } finally {
      setBusy('');
    }
  };

  const editable = doc.status === 'draft' && doc.isMine;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        <Badge tone={tone}>{st}</Badge>
        <span>
          {doc.author.name}
          {doc.signedAt ? ` · signed ${when(doc.signedAt)}` : ''}
        </span>
        {doc.versionNo > 1 && (
          <Badge tone="info">
            Version {doc.versionNo}: {doc.amendReason}
          </Badge>
        )}
        {doc.status === 'entered_in_error' && <Badge tone="danger">{doc.errorReason}</Badge>}
      </div>
      {editable ? (
        <>
          <NoteEditor doc={doc} value={draft} onChange={setDraft} errors={errors} />
          {error && <Alert>{error}</Alert>}
          {saved && <Alert tone="success">Draft saved.</Alert>}
          <div className="flex flex-wrap gap-2">
            <Button busy={busy === 'sign'} disabled={!!busy} onClick={() => void save(true)}>
              Sign
            </Button>
            <Button
              variant="secondary"
              busy={busy === 'save'}
              disabled={!!busy}
              onClick={() => void save(false)}
            >
              Save draft
            </Button>
            <Button variant="ghost" disabled={!!busy} onClick={() => setDialog('discard')}>
              Discard
            </Button>
          </div>
          <p className="text-xs text-slate-500">
            Signing records your name, the time and a fingerprint of the content. A signed note cannot be
            edited; changes are made as a new version with a reason.
          </p>
        </>
      ) : (
        <>
          {doc.status === 'draft' && (
            <Alert tone="info">This draft is being written by {doc.author.name} and is not yet signed.</Alert>
          )}
          <div className={doc.status === 'entered_in_error' ? 'line-through opacity-60' : ''}>
            <NoteView doc={doc} />
          </div>
        </>
      )}
      {doc.addenda.length > 0 && (
        <div className="grid gap-2 border-t border-slate-200 pt-2">
          <p className="text-sm font-medium text-slate-700">Addenda</p>
          {doc.addenda.map((a) => (
            <div key={a.id} className="text-sm">
              <p className="whitespace-pre-wrap">{a.text}</p>
              <p className="text-xs text-slate-500">
                {a.author.name} · {when(a.createdAt)}
              </p>
            </div>
          ))}
        </div>
      )}
      {doc.status !== 'draft' && !doc.restricted && (
        <div className="flex flex-wrap gap-1">
          {doc.status === 'final' && doc.isMine && access.has('clinical_document:write') && (
            <Button variant="ghost" onClick={() => setDialog('amend')}>
              Amend
            </Button>
          )}
          {doc.status === 'final' && doc.kind !== 'prescription' && access.has('clinical_document:write') && (
            <Button variant="ghost" onClick={() => setDialog('addendum')}>
              Add addendum
            </Button>
          )}
          {(doc.versionNo > 1 || doc.status !== 'final') && (
            <Button variant="ghost" onClick={() => setDialog('history')}>
              Version history
            </Button>
          )}
          {doc.status === 'final' && !doc.isMine && access.has('clinical_document:void') && (
            <Button variant="ghost" onClick={() => setDialog('void')}>
              Entered in error
            </Button>
          )}
        </div>
      )}
      <Dialog open={dialog === 'amend'} wide title="Amend signed note" onClose={() => setDialog('')}>
        {dialog === 'amend' && <AmendForm doc={doc} onDone={async () => (setDialog(''), await refresh())} />}
      </Dialog>
      <Dialog open={dialog === 'history'} wide title="Version history" onClose={() => setDialog('')}>
        {dialog === 'history' && <History doc={doc} />}
      </Dialog>
      <AddendumDialog open={dialog === 'addendum'} doc={doc} onClose={() => setDialog('')} onDone={refresh} />
      <ReasonDialog
        title={dialog === 'discard' ? 'Discard this draft' : null}
        action="Discard draft"
        danger
        onClose={() => setDialog('')}
        onSubmit={async (reason) => {
          await api.post(
            `/api/v1/clinical-documents/${doc.id}/discard`,
            { reason },
            { version: doc.version },
          );
          await refresh();
        }}
      />
      <VoidDialog doc={dialog === 'void' ? doc : null} onClose={() => setDialog('')} onDone={refresh} />
      <ReasonDialog
        title={dialog === 'allergy' ? 'Sign despite a recorded allergy' : null}
        action="Sign with this reason"
        danger
        onClose={() => setDialog('')}
        onSubmit={async (allergyReason) => {
          await api.post(
            `/api/v1/clinical-documents/${doc.id}/sign`,
            { allergyReason },
            { version: doc.version },
          );
          await refresh();
        }}
      />
      <PrescriptionActions doc={doc} />
    </div>
  );
}

function AmendForm({ doc, onDone }: { doc: Doc; onDone: () => Promise<unknown> }) {
  const api = useApi();
  const [value, setValue] = useState<Values>(doc.content);
  const [reason, setReason] = useState('');
  const [allergyReason, setAllergyReason] = useState('');
  const [needsAllergyReason, setNeedsAllergyReason] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const m = useMutation({
    mutationFn: () =>
      api.post(
        `/api/v1/clinical-documents/${doc.id}/amend`,
        { reason, content: clean(doc, value), allergyReason: allergyReason.trim() || undefined },
        { version: doc.version },
      ),
    onSuccess: onDone,
    onError: (err) => {
      setErrors(fieldErrors(err));
      if (allergyAlert(err)) setNeedsAllergyReason(true);
    },
  });
  return (
    <div className="grid gap-4">
      <Alert tone="info">
        The signed version is kept unchanged; your changes become version {doc.versionNo + 1}.
      </Alert>
      <NoteEditor doc={doc} value={value} onChange={setValue} errors={errors} />
      <Field label="Reason for the amendment" error={errors.reason}>
        {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {needsAllergyReason && (
        <Field label="Reason to prescribe despite the recorded allergy" error={errors.allergyReason}>
          {(p) => <Input {...p} value={allergyReason} onChange={(e) => setAllergyReason(e.target.value)} />}
        </Field>
      )}
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={reason.trim().length < 3} onClick={() => m.mutate()}>
          Sign amendment
        </Button>
      </div>
    </div>
  );
}

function AddendumDialog({
  open,
  doc,
  onClose,
  onDone,
}: {
  open: boolean;
  doc: Doc;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [text, setText] = useState('');
  const m = useMutation({
    mutationFn: () => api.post(`/api/v1/clinical-documents/${doc.id}/addenda`, { text }),
    onSuccess: async () => {
      setText('');
      onClose();
      await onDone();
    },
  });
  return (
    <Dialog open={open} title="Add an addendum" onClose={onClose}>
      <div className="grid gap-4">
        <Field
          label="Addendum"
          hint="Added below the signed note with your name and the time; it cannot be changed."
        >
          {(p) => (
            <textarea
              id={p.id}
              aria-describedby={p['aria-describedby']}
              rows={4}
              className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          )}
        </Field>
        {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
        <div>
          <Button busy={m.isPending} disabled={!text.trim()} onClick={() => m.mutate()}>
            Add addendum
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function VoidDialog({
  doc,
  onClose,
  onDone,
}: {
  doc: Doc | null;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  return (
    <ReasonDialog
      title={doc ? `Mark ${doc.title.toLowerCase()} entered in error` : null}
      action="Mark entered in error"
      danger
      onClose={onClose}
      onSubmit={async (reason) => {
        await api.post(
          `/api/v1/clinical-documents/${doc!.id}/entered-in-error`,
          { reason },
          { version: doc!.version },
        );
        await onDone();
      }}
    />
  );
}

function History({ doc }: { doc: Doc }) {
  const api = useApi();
  const h = useQuery({
    queryKey: ['clinical-document', doc.id],
    queryFn: () => api.get<{ document: Doc; versions: Doc[] }>(`/api/v1/clinical-documents/${doc.id}`),
  });
  if (h.isError) return <Alert>{errorMessage(h.error)}</Alert>;
  if (!h.data) return <Loading />;
  return (
    <ol className="grid gap-4">
      {[...h.data.versions].reverse().map((d) => (
        <li key={d.id} className="rounded-md p-3 ring-1 ring-slate-200">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span className="font-semibold text-slate-900">Version {d.versionNo}</span>
            <Badge tone={STATUS[d.status][1]}>{STATUS[d.status][0]}</Badge>
            <span>
              {d.author.name}
              {d.signedAt ? ` · signed ${when(d.signedAt)}` : ''}
            </span>
            {d.amendReason && <span>Reason: {d.amendReason}</span>}
          </div>
          {d.kind === 'vitals' ? <VitalsLine doc={d} unit="C" /> : <NoteView doc={d} />}
          {d.contentSha256 && (
            <p className="mt-2 break-all font-mono text-[11px] text-slate-400">SHA-256 {d.contentSha256}</p>
          )}
        </li>
      ))}
    </ol>
  );
}

// -------------------------------------------------------------------------------------------------- attachments
function AttachmentsCard({ ctx }: { ctx: Ctx }) {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const pid = ctx.visit.patient.id;
  const docs = useQuery({
    queryKey: ['patient', pid, 'documents', false],
    queryFn: () => api.get<{ data: PatientDocument[] }>(`/api/v1/patients/${pid}/documents`),
    enabled: access.has('patient:view'),
  });
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('report');
  const [file, setFile] = useState<File | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [viewError, setViewError] = useState('');
  if (!access.has('patient:view')) return null;
  const mine = docs.data?.data.filter((d) => d.encounterId === ctx.visit.id) ?? [];
  const canUpload = access.has('patient_document:create') && ctx.visit.status !== 'entered_in_error';
  const view = async (d: PatientDocument) => {
    setViewError('');
    try {
      const blob = await api.blob(`/api/v1/patients/${pid}/documents/${d.id}/content`);
      const url = URL.createObjectURL(new Blob([blob], { type: d.contentType }));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setViewError(errorMessage(err));
    }
  };
  return (
    <Card title="Attachments">
      {viewError && <Alert>{viewError}</Alert>}
      {!docs.data ? (
        <Loading />
      ) : mine.length === 0 ? (
        <p className="mb-3 text-sm text-slate-600">No files attached to this visit.</p>
      ) : (
        <Table
          rows={mine}
          rowKey={(d) => d.id}
          columns={[
            { header: 'Title', cell: (d) => <span className="font-medium">{d.title}</span> },
            { header: 'Category', cell: (d) => d.category.replaceAll('_', ' ') },
            { header: 'Added', cell: (d) => when(d.createdAt) },
            {
              header: '',
              cell: (d) =>
                d.status === 'entered_in_error' ? (
                  <Badge tone="danger">Entered in error</Badge>
                ) : (
                  <Button variant="ghost" onClick={() => void view(d)}>
                    View
                  </Button>
                ),
            },
          ]}
        />
      )}
      {canUpload && (
        <form
          className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            try {
              const form = new FormData();
              form.set('branchId', ctx.visit.branchId);
              form.set('category', category);
              form.set('title', title);
              form.set('encounterId', ctx.visit.id);
              if (file) form.set('file', file);
              await api.upload(`/api/v1/patients/${pid}/documents`, form);
              setTitle('');
              setFile(null);
              setInputKey((k) => k + 1);
              await qc.invalidateQueries({ queryKey: ['patient', pid, 'documents'] });
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="File" hint="PDF, JPEG, PNG or WebP, up to 10 MB.">
            {(p) => (
              <input
                id={p.id}
                aria-describedby={p['aria-describedby']}
                key={inputKey}
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                className="block w-full text-sm"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Title">
              {(p) => <Input {...p} value={title} onChange={(e) => setTitle(e.target.value)} />}
            </Field>
            <Field label="Category">
              {(p) => (
                <Select {...p} value={category} onChange={(e) => setCategory(e.target.value)}>
                  {DOCUMENT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c.charAt(0).toUpperCase() + c.slice(1).replaceAll('_', ' ')}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Button type="submit" variant="secondary" busy={busy} disabled={!file || !title.trim()}>
            Attach
          </Button>
          {error && (
            <div className="sm:col-span-3">
              <Alert>{error}</Alert>
            </div>
          )}
        </form>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------- patient record: chart
export function PatientClinical({ patientId }: { patientId: string }) {
  const api = useApi();
  const chart = useQuery({
    queryKey: ['patient', patientId, 'clinical'],
    queryFn: () => api.get<{ data: Doc[] }>(`/api/v1/patients/${patientId}/clinical-documents`),
  });
  const [historyOf, setHistoryOf] = useState<Doc | null>(null);
  const branchId = chart.data?.data[0]?.branchId;
  const settings = useClinicalSettings(branchId ?? '');
  if (chart.isError) return <Alert>{errorMessage(chart.error)}</Alert>;
  if (!chart.data) return <Loading />;
  const unit = settings.data?.temperatureUnit ?? 'C';
  const vitals = chart.data.data.filter((d) => d.kind === 'vitals');
  const notes = chart.data.data.filter((d) => d.kind !== 'vitals');
  const keys = VITAL_KEYS.filter(
    (k) => k !== 'diastolicMmHg' && vitals.some((d) => (d.content as Values)[k] !== undefined),
  );
  return (
    <div className="grid gap-6">
      <Card title="Vitals over time">
        {vitals.length === 0 ? (
          <p className="text-sm text-slate-600">No signed vitals.</p>
        ) : (
          <Table
            rows={vitals}
            rowKey={(d) => d.id}
            columns={[
              { header: 'Recorded', cell: (d) => when(d.recordedAt) },
              ...keys.map((k) => ({
                header: k === 'systolicMmHg' ? 'BP (mmHg)' : `${VITALS[k].label}`,
                cell: (d: Doc) => {
                  const c = d.content as Partial<Record<VitalKey, number>>;
                  const value = c[k];
                  if (value === undefined) return '—';
                  const text =
                    k === 'systolicMmHg' ? `${value}/${c.diastolicMmHg}` : vitalText(k, value, unit);
                  return d.flags[k] ? (
                    <span className="font-semibold text-red-700">
                      {text} ({d.flags[k]})
                    </span>
                  ) : (
                    text
                  );
                },
              })),
              { header: 'BMI', cell: (d) => d.bmi ?? '—' },
              {
                header: 'Visit',
                cell: (d) => (
                  <Link
                    to="/visits/$id"
                    params={{ id: d.encounterId }}
                    className="text-teal-800 hover:underline"
                  >
                    {d.encounterNumber}
                  </Link>
                ),
              },
            ]}
          />
        )}
      </Card>
      <Card title="Signed notes">
        {notes.length === 0 ? (
          <p className="text-sm text-slate-600">No signed notes.</p>
        ) : (
          <ul className="grid gap-4">
            {notes.map((d) => (
              <li key={d.id} className="rounded-md p-3 ring-1 ring-slate-200">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                  <span className="text-sm font-semibold text-slate-900">{d.title}</span>
                  <Link
                    to="/visits/$id"
                    params={{ id: d.encounterId }}
                    className="text-teal-800 hover:underline"
                  >
                    {d.encounterNumber}
                  </Link>
                  <span>
                    {d.author.name} · signed {d.signedAt ? when(d.signedAt) : ''}
                  </span>
                  {d.versionNo > 1 && (
                    <>
                      <Badge tone="info">Version {d.versionNo}</Badge>
                      <Button variant="ghost" onClick={() => setHistoryOf(d)}>
                        Version history
                      </Button>
                    </>
                  )}
                </div>
                <NoteView doc={d} />
                {d.addenda.map((a) => (
                  <p key={a.id} className="mt-2 border-t border-slate-100 pt-2 text-sm">
                    <span className="text-xs text-slate-500">
                      Addendum · {a.author.name} · {when(a.createdAt)}:{' '}
                    </span>
                    {a.text}
                  </p>
                ))}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Dialog open={!!historyOf} wide title="Version history" onClose={() => setHistoryOf(null)}>
        {historyOf && <History doc={historyOf} />}
      </Dialog>
    </div>
  );
}
