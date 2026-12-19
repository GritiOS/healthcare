import type {
  AbdmConsent,
  AbdmHiType,
  AbdmPatient,
  AbdmTransfer,
  ConsentRequest,
  Hl7Result,
  ImagingStudy,
  LabAnalyzer,
  NhcxSubmission,
  Patient,
} from '@hms/contracts';
import { ABDM_HI_TYPES } from '@hms/contracts';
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
  formatMoney,
  useAccess,
  useApi,
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useBranches } from '../lib/data';

/** Phase 16D screens: laboratory analyzers, ABDM, FHIR export, image archive links and the claims exchange. */

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium' });
const isEntitlementOff = (err: unknown) =>
  err instanceof ApiError && err.problem.type.endsWith('entitlement-required');
const HI_LABEL: Record<AbdmHiType, string> = {
  OPConsultation: 'OP consultation',
  Prescription: 'Prescription',
  DiagnosticReport: 'Diagnostic report',
  DischargeSummary: 'Discharge summary',
  ImmunizationRecord: 'Immunization',
  HealthDocumentRecord: 'Health document',
  WellnessRecord: 'Wellness record',
};

/** Saves a JSON document from the API as a file. */
async function saveJson(api: ReturnType<typeof useApi>, path: string, name: string) {
  const blob = await api.blob(path);
  const url = URL.createObjectURL(new Blob([blob], { type: 'application/fhir+json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ------------------------------------------------------------------------------------------------ laboratory machines
const mapToText = (m: Record<string, string>) =>
  Object.entries(m)
    .map(([k, v]) => `${k} = ${v}`)
    .join('\n');
const textToMap = (t: string) =>
  Object.fromEntries(
    t
      .split('\n')
      .map((l) => l.split('=').map((s) => s.trim()))
      .filter(([k, v]) => k && v),
  ) as Record<string, string>;

function AnalyzerDialog({ analyzer, onClose }: { analyzer: LabAnalyzer | 'new'; onClose: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const branches = useBranches();
  const editing = analyzer !== 'new' ? analyzer : null;
  const [v, setV] = useState({
    branchId: editing?.branch.id ?? '',
    code: editing?.code ?? '',
    name: editing?.name ?? '',
    codeMap: editing ? mapToText(editing.codeMap) : '',
    isActive: editing?.isActive ?? true,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: () =>
      editing
        ? api.patch(
            `/api/v1/lab/analyzers/${editing.id}`,
            { name: v.name.trim(), codeMap: textToMap(v.codeMap), isActive: v.isActive },
            editing.version,
          )
        : api.post('/api/v1/lab/analyzers', {
            branchId: v.branchId,
            code: v.code.trim().toUpperCase(),
            name: v.name.trim(),
            codeMap: textToMap(v.codeMap),
          }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['lab-analyzers'] });
      onClose();
    },
    onError: (err) => setErrors(err instanceof ApiError ? err.fieldErrors() : {}),
  });
  return (
    <Dialog open wide title={editing ? `Edit ${editing.code}` : 'New analyzer'} onClose={onClose}>
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {!editing && (
          <>
            <Field label="Branch" error={errors.branchId}>
              {(p) => (
                <Select {...p} value={v.branchId} onChange={(e) => setV({ ...v, branchId: e.target.value })}>
                  <option value="">Choose…</option>
                  {(branches.data?.data ?? [])
                    .filter((b) => b.isActive)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
            <Field
              label="Code"
              error={errors.code}
              hint="Capital letters, digits and hyphens (the analyzer's name in messages)"
            >
              {(p) => <Input {...p} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} />}
            </Field>
          </>
        )}
        <Field label="Name" error={errors.name}>
          {(p) => <Input {...p} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
        </Field>
        <Field
          label="Code map"
          error={errors.codeMap}
          hint="One per line: analyzer test code = lab parameter code (from the test definition)"
        >
          {(p) => (
            <textarea
              id={p.id}
              aria-describedby={p['aria-describedby']}
              rows={6}
              className="block w-full rounded-md px-3 py-2 font-mono text-sm ring-1 ring-slate-300"
              value={v.codeMap}
              onChange={(e) => setV({ ...v, codeMap: e.target.value })}
            />
          )}
        </Field>
        {editing && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={v.isActive}
              onChange={(e) => setV({ ...v, isActive: e.target.checked })}
            />
            In use
          </label>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            busy={save.isPending}
            disabled={!v.name.trim() || (!editing && (!v.branchId || !v.code.trim()))}
          >
            {editing ? 'Save' : 'Add analyzer'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function UploadDialog({ analyzer, onClose }: { analyzer: LabAnalyzer; onClose: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<Hl7Result | null>(null);
  const send = useMutation({
    mutationFn: () => api.post<Hl7Result>(`/api/v1/lab/analyzers/${analyzer.id}/messages`, { message }),
    onSuccess: async (r) => {
      setResult(r);
      await qc.invalidateQueries({ queryKey: ['lab-analyzer-messages', analyzer.id] });
      await qc.invalidateQueries({ queryKey: ['lab-analyzers'] });
    },
  });
  return (
    <Dialog open wide title={`Results from ${analyzer.code}`} onClose={onClose}>
      <p className="mb-3 text-sm text-slate-600">
        Paste an HL7 ORU^R01 message or choose its file. Matching values are entered for verification; nothing
        is verified automatically.
      </p>
      {send.error && <Alert>{errorMessage(send.error)}</Alert>}
      {result && (
        <Alert tone={result.outcome === 'unmatched' ? 'error' : 'success'}>
          {result.outcome === 'duplicate'
            ? 'This message was already received; nothing was entered again.'
            : result.outcome === 'unmatched'
              ? `Nothing entered: ${result.skipped[0]?.reason ?? 'no match'}`
              : `${result.entered.reduce((n, e) => n + e.values, 0)} values entered for verification (${result.entered
                  .map((e) => e.orderNumber)
                  .join(', ')}).`}
        </Alert>
      )}
      {result && result.skipped.length > 0 && result.outcome !== 'unmatched' && (
        <Table
          rows={result.skipped}
          rowKey={(s) => `${s.code}-${s.reason}`}
          columns={[
            { header: 'Code', cell: (s) => <span className="font-mono">{s.code}</span> },
            { header: 'Not taken because', cell: (s) => s.reason },
          ]}
        />
      )}
      <div className="mt-3 grid gap-3">
        <input
          type="file"
          accept=".hl7,.txt,text/plain"
          aria-label="HL7 file"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) setMessage(await f.text());
          }}
        />
        <textarea
          aria-label="HL7 message"
          rows={8}
          className="block w-full rounded-md px-3 py-2 font-mono text-xs ring-1 ring-slate-300"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button busy={send.isPending} disabled={message.trim().length < 10} onClick={() => send.mutate()}>
            Enter results
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function MessagesDialog({ analyzer, onClose }: { analyzer: LabAnalyzer; onClose: () => void }) {
  const api = useApi();
  const list = useQuery({
    queryKey: ['lab-analyzer-messages', analyzer.id],
    queryFn: () =>
      api.get<{
        data: {
          id: string;
          messageControlId: string;
          specimenNumber: string | null;
          outcome: string;
          summary: { entered: number; skipped: { code: string; reason: string }[] };
          receivedAt: string;
        }[];
      }>(`/api/v1/lab/analyzers/${analyzer.id}/messages`),
  });
  return (
    <Dialog open wide title={`Messages from ${analyzer.code}`} onClose={onClose}>
      {list.isLoading ? (
        <Loading />
      ) : (
        <Table
          rows={list.data?.data ?? []}
          rowKey={(m) => m.id}
          empty="No message received yet."
          columns={[
            { header: 'Received', cell: (m) => fmtTime(m.receivedAt) },
            {
              header: 'Message',
              cell: (m) => <span className="font-mono text-xs">{m.messageControlId}</span>,
            },
            { header: 'Sample', cell: (m) => m.specimenNumber ?? '—' },
            {
              header: 'Outcome',
              cell: (m) => (
                <Badge
                  tone={
                    m.outcome === 'entered' ? 'success' : m.outcome === 'unmatched' ? 'danger' : 'neutral'
                  }
                >
                  {m.outcome}
                </Badge>
              ),
            },
            { header: 'Values entered', cell: (m) => m.summary.entered },
            { header: 'Skipped', cell: (m) => m.summary.skipped.length },
          ]}
        />
      )}
    </Dialog>
  );
}

/** R16-42: analyzers, their code maps, result messages and work lists. */
export function LabInterfacePage() {
  const api = useApi();
  const access = useAccess();
  const [dialog, setDialog] = useState<{
    kind: 'edit' | 'upload' | 'messages';
    analyzer: LabAnalyzer | 'new';
  } | null>(null);
  const [error, setError] = useState('');
  const list = useQuery({
    queryKey: ['lab-analyzers'],
    queryFn: () => api.get<{ data: LabAnalyzer[] }>('/api/v1/lab/analyzers'),
  });
  if (list.error)
    return isEntitlementOff(list.error) ? (
      <Alert tone="info">The laboratory module is not part of your plan.</Alert>
    ) : (
      <Alert>{errorMessage(list.error)}</Alert>
    );
  const worklist = async (a: LabAnalyzer) => {
    setError('');
    try {
      const blob = await api.blob(`/api/v1/lab/analyzers/${a.id}/worklist`);
      const url = URL.createObjectURL(new Blob([blob], { type: 'text/plain' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${a.code}-worklist.hl7`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <>
      <PageHeader
        title="Lab analyzers"
        description="Results from laboratory machines (HL7 v2), matched to the sample by its barcode and entered for verification. Machine results are never verified automatically."
        actions={
          access.has('investigation_definition:edit') && (
            <Button onClick={() => setDialog({ kind: 'edit', analyzer: 'new' })}>New analyzer</Button>
          )
        }
      />
      {error && <Alert>{error}</Alert>}
      {list.isLoading ? (
        <Loading />
      ) : (
        <Card>
          <Table
            rows={list.data?.data ?? []}
            rowKey={(a) => a.id}
            empty="No analyzer yet."
            columns={[
              { header: 'Code', cell: (a) => <span className="font-mono">{a.code}</span> },
              { header: 'Name', cell: (a) => a.name },
              { header: 'Branch', cell: (a) => a.branch.name },
              { header: 'Codes mapped', cell: (a) => Object.keys(a.codeMap).length },
              { header: 'Last message', cell: (a) => (a.lastMessageAt ? fmtTime(a.lastMessageAt) : '—') },
              {
                header: 'Status',
                cell: (a) => (
                  <Badge tone={a.isActive ? 'success' : 'neutral'}>{a.isActive ? 'In use' : 'Off'}</Badge>
                ),
              },
              {
                header: '',
                cell: (a) => (
                  <div className="flex flex-wrap justify-end gap-1">
                    <Button
                      variant="secondary"
                      className="px-2 py-1 text-xs"
                      onClick={() => setDialog({ kind: 'upload', analyzer: a })}
                    >
                      Upload results
                    </Button>
                    <Button
                      variant="ghost"
                      className="px-2 py-1 text-xs"
                      onClick={() => setDialog({ kind: 'messages', analyzer: a })}
                    >
                      Messages
                    </Button>
                    <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => worklist(a)}>
                      Work list
                    </Button>
                    {access.has('investigation_definition:edit') && (
                      <Button
                        variant="ghost"
                        className="px-2 py-1 text-xs"
                        onClick={() => setDialog({ kind: 'edit', analyzer: a })}
                      >
                        Edit
                      </Button>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </Card>
      )}
      {dialog?.kind === 'edit' && (
        <AnalyzerDialog analyzer={dialog.analyzer} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'upload' && dialog.analyzer !== 'new' && (
        <UploadDialog analyzer={dialog.analyzer} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'messages' && dialog.analyzer !== 'new' && (
        <MessagesDialog analyzer={dialog.analyzer} onClose={() => setDialog(null)} />
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ ABDM oversight
/** R16-41, IO-01: consent artefacts and the log of every share and refusal. */
export function AbdmPage() {
  const api = useApi();
  const consents = useQuery({
    queryKey: ['abdm-consents'],
    queryFn: () => api.get<{ data: AbdmConsent[] }>('/api/v1/abdm/consents'),
  });
  const transfers = useQuery({
    queryKey: ['abdm-transfers'],
    queryFn: () => api.get<{ data: AbdmTransfer[] }>('/api/v1/abdm/transfers'),
  });
  const err = consents.error ?? transfers.error;
  if (err)
    return isEntitlementOff(err) ? (
      <Alert tone="info">ABDM is not part of your plan.</Alert>
    ) : (
      <Alert>{errorMessage(err)}</Alert>
    );
  if (consents.isLoading || transfers.isLoading) return <Loading />;
  return (
    <>
      <PageHeader
        title="ABDM"
        description="Consents received from patients through ABDM, consents granted to your requests, and the log of every record shared, refused or received."
      />
      <Card title="Consents">
        <Table
          rows={consents.data?.data ?? []}
          rowKey={(c) => c.id}
          empty="No consent yet."
          columns={[
            { header: 'Received', cell: (c) => fmtTime(c.createdAt) },
            { header: 'Role', cell: (c) => (c.role === 'hip' ? 'We hold the records' : 'We requested') },
            {
              header: 'Patient',
              cell: (c) => (c.patient ? `${c.patient.name} · ${c.patient.uhid}` : c.abhaAddress),
            },
            {
              header: 'Records',
              cell: (c) => c.hiTypes.map((h) => HI_LABEL[h as AbdmHiType] ?? h).join(', '),
            },
            { header: 'Dates', cell: (c) => `${fmtDate(c.dateFrom)} – ${fmtDate(c.dateTo)}` },
            {
              header: 'Status',
              cell: (c) => <Badge tone={c.status === 'granted' ? 'success' : 'neutral'}>{c.status}</Badge>,
            },
          ]}
        />
      </Card>
      <Card title="Sharing log">
        <Table
          rows={transfers.data?.data ?? []}
          rowKey={(t) => t.id}
          empty="Nothing shared or received yet."
          columns={[
            { header: 'When', cell: (t) => fmtTime(t.createdAt) },
            { header: 'Direction', cell: (t) => (t.direction === 'sent' ? 'Sent' : 'Received') },
            { header: 'Consent', cell: (t) => <span className="font-mono text-xs">{t.consentId}</span> },
            { header: 'Visits', cell: (t) => t.careContexts.join(', ') || '—' },
            { header: 'Documents', cell: (t) => t.entryCount },
            {
              header: 'Outcome',
              cell: (t) => (
                <span>
                  <Badge tone={t.outcome === 'delivered' || t.outcome === 'stored' ? 'success' : 'danger'}>
                    {t.outcome}
                  </Badge>
                  {t.error && <span className="ml-2 text-xs text-slate-600">{t.error}</span>}
                </span>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ ABDM on the patient
function ConsentRequestDialog({ patientId, onClose }: { patientId: string; onClose: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const today = new Date().toISOString().slice(0, 10);
  const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  const inMonth = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const [v, setV] = useState({
    hiTypes: ['OPConsultation', 'Prescription', 'DiagnosticReport'] as AbdmHiType[],
    dateFrom: yearAgo,
    dateTo: today,
    expiresAt: inMonth,
  });
  const ask = useMutation({
    mutationFn: () =>
      api.post(`/api/v1/abdm/patients/${patientId}/consent-requests`, { purpose: 'CAREMGT', ...v }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['abdm-requests', patientId] });
      onClose();
    },
  });
  return (
    <Dialog open title="Request records through ABDM" onClose={onClose}>
      <p className="mb-3 text-sm text-slate-600">
        The patient approves or declines in their ABHA app. Records received are shown read-only and are
        deleted when the consent ends.
      </p>
      {ask.error && <Alert>{errorMessage(ask.error)}</Alert>}
      <fieldset className="mb-3">
        <legend className="mb-1 text-sm font-medium">Records</legend>
        <div className="grid grid-cols-2 gap-1">
          {ABDM_HI_TYPES.map((h) => (
            <label key={h} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={v.hiTypes.includes(h)}
                onChange={(e) =>
                  setV({
                    ...v,
                    hiTypes: e.target.checked ? [...v.hiTypes, h] : v.hiTypes.filter((x) => x !== h),
                  })
                }
              />
              {HI_LABEL[h]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid grid-cols-3 gap-3">
        <Field label="From">
          {(p) => (
            <Input
              {...p}
              type="date"
              value={v.dateFrom}
              onChange={(e) => setV({ ...v, dateFrom: e.target.value })}
            />
          )}
        </Field>
        <Field label="To">
          {(p) => (
            <Input
              {...p}
              type="date"
              value={v.dateTo}
              onChange={(e) => setV({ ...v, dateTo: e.target.value })}
            />
          )}
        </Field>
        <Field label="Consent ends">
          {(p) => (
            <Input
              {...p}
              type="date"
              value={v.expiresAt}
              onChange={(e) => setV({ ...v, expiresAt: e.target.value })}
            />
          )}
        </Field>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button busy={ask.isPending} disabled={!v.hiTypes.length} onClick={() => ask.mutate()}>
          Send request
        </Button>
      </div>
    </Dialog>
  );
}

function ReceivedRecordsDialog({ consent, onClose }: { consent: AbdmConsent; onClose: () => void }) {
  const api = useApi();
  const records = useQuery({
    queryKey: ['abdm-records', consent.id],
    queryFn: () =>
      api.get<{
        data: {
          id: string;
          careContextReference: string;
          receivedAt: string;
          bundle: { entry?: { resource: Record<string, unknown> }[] };
        }[];
      }>(`/api/v1/abdm/consents/${consent.id}/records`),
  });
  return (
    <Dialog open wide title={`Records from ${consent.hipId ?? 'another provider'}`} onClose={onClose}>
      <p className="mb-3 text-sm text-slate-600">
        Read-only. Kept until {consent.dataEraseAt ? fmtDate(consent.dataEraseAt) : 'the consent ends'}.
      </p>
      {records.error && <Alert>{errorMessage(records.error)}</Alert>}
      {records.isLoading ? (
        <Loading />
      ) : (records.data?.data ?? []).length === 0 ? (
        <p className="text-sm text-slate-600">Nothing received yet.</p>
      ) : (
        (records.data?.data ?? []).map((r) => {
          const comp = r.bundle.entry?.[0]?.resource as
            { title?: string; date?: string; section?: { title: string; entry?: unknown[] }[] } | undefined;
          return (
            <Card key={r.id} title={comp?.title ?? 'Document'}>
              <p className="text-xs text-slate-500">
                Visit {r.careContextReference} · received {fmtTime(r.receivedAt)}
              </p>
              <ul className="mt-2 list-disc pl-5 text-sm">
                {(comp?.section ?? []).map((s) => (
                  <li key={s.title}>
                    {s.title}: {s.entry?.length ?? 0} entries
                  </li>
                ))}
              </ul>
              <details className="mt-2">
                <summary className="cursor-pointer text-sm text-teal-800">FHIR document</summary>
                <pre className="mt-1 max-h-64 overflow-auto rounded bg-slate-50 p-2 text-xs">
                  {JSON.stringify(r.bundle, null, 2)}
                </pre>
              </details>
            </Card>
          );
        })
      )}
    </Dialog>
  );
}

function OtpDialog({ patientId, onClose }: { patientId: string; onClose: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const [abhaNumber, setAbhaNumber] = useState('');
  const [txn, setTxn] = useState<{ txnId: string; message: string } | null>(null);
  const [otp, setOtp] = useState('');
  const [done, setDone] = useState<{ abhaNumber: string; mismatches: string[] } | null>(null);
  const request = useMutation({
    mutationFn: () =>
      api.post<{ txnId: string; message: string }>(`/api/v1/abdm/patients/${patientId}/abha/otp`, {
        abhaNumber,
      }),
    onSuccess: setTxn,
  });
  const verify = useMutation({
    mutationFn: () =>
      api.post<{ abhaNumber: string; mismatches: string[] }>(
        `/api/v1/abdm/patients/${patientId}/abha/otp/verify`,
        { txnId: txn!.txnId, otp },
      ),
    onSuccess: async (r) => {
      setDone(r);
      await qc.invalidateQueries({ queryKey: ['abdm-patient', patientId] });
      await qc.invalidateQueries({ queryKey: ['patient', patientId] });
    },
  });
  return (
    <Dialog open title="Verify ABHA with an OTP" onClose={onClose}>
      {(request.error || verify.error) && <Alert>{errorMessage(request.error ?? verify.error)}</Alert>}
      {done ? (
        <>
          <Alert tone="success">ABHA {done.abhaNumber} verified.</Alert>
          {done.mismatches.length > 0 && (
            <Alert tone="warning">
              The ABHA profile differs from this record in:{' '}
              {done.mismatches.map((m) => m.replace('_', ' ')).join(', ')}. Check the patient’s details.
            </Alert>
          )}
          <div className="flex justify-end">
            <Button onClick={onClose}>Close</Button>
          </div>
        </>
      ) : !txn ? (
        <div className="grid gap-3">
          <Field label="ABHA number">
            {(p) => (
              <Input
                {...p}
                inputMode="numeric"
                value={abhaNumber}
                onChange={(e) => setAbhaNumber(e.target.value)}
              />
            )}
          </Field>
          <div className="flex justify-end">
            <Button
              busy={request.isPending}
              disabled={abhaNumber.replace(/\D/g, '').length !== 14}
              onClick={() => request.mutate()}
            >
              Send OTP
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-3">
          <p className="text-sm text-slate-600">{txn.message}</p>
          <Field label="OTP">
            {(p) => (
              <Input
                {...p}
                inputMode="numeric"
                autoComplete="one-time-code"
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
              />
            )}
          </Field>
          <div className="flex justify-end">
            <Button busy={verify.isPending} disabled={!/^\d{6}$/.test(otp)} onClick={() => verify.mutate()}>
              Verify
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** R16-41 on the patient record: ABHA verification, linked visits and records requested from other providers. */
export function AbdmPanel({ patient, readOnly }: { patient: Patient; readOnly: boolean }) {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<'otp' | 'request' | null>(null);
  const [viewing, setViewing] = useState<AbdmConsent | null>(null);
  const view = useQuery({
    queryKey: ['abdm-patient', patient.id],
    queryFn: () => api.get<AbdmPatient>(`/api/v1/abdm/patients/${patient.id}`),
  });
  const requests = useQuery({
    queryKey: ['abdm-requests', patient.id],
    queryFn: () =>
      api.get<{ data: ConsentRequest[] }>(`/api/v1/abdm/patients/${patient.id}/consent-requests`),
    enabled: access.has('abdm:request'),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['abdm-patient', patient.id] });
  const verifyDoc = useMutation({
    mutationFn: (identifierId: string) =>
      api.post(`/api/v1/abdm/patients/${patient.id}/abha/verify-document`, { identifierId }),
    onSuccess: refresh,
  });
  const link = useMutation({
    mutationFn: () => api.post(`/api/v1/abdm/patients/${patient.id}/care-contexts/link`, {}),
    onSuccess: refresh,
  });
  if (view.error)
    return isEntitlementOff(view.error) ? (
      <Alert tone="info">ABDM is not part of your plan.</Alert>
    ) : (
      <Alert>{errorMessage(view.error)}</Alert>
    );
  if (!view.data) return <Loading />;
  const d = view.data;
  const editable = !readOnly && access.has('patient:edit');
  const verified = !!(d.abhaNumber?.verification || d.abhaAddress?.verification);
  const idRow = (label: string, x: AbdmPatient['abhaNumber']) => (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="w-32 text-slate-600">{label}</span>
      {x ? (
        <>
          <span className="font-mono">{x.value}</span>
          {x.verification ? (
            <Badge tone="success">
              {x.verification === 'abdm' ? 'Verified by ABDM OTP' : 'Seen on ABHA card'}
            </Badge>
          ) : (
            <Badge tone="warning">Not verified</Badge>
          )}
          {!x.verification && editable && (
            <Button
              variant="secondary"
              className="px-2 py-1 text-xs"
              busy={verifyDoc.isPending}
              onClick={() => verifyDoc.mutate(x.identifierId)}
            >
              I have seen the ABHA card
            </Button>
          )}
        </>
      ) : (
        <span className="text-slate-500">Not recorded (add it under Edit details)</span>
      )}
    </div>
  );
  return (
    <div className="grid gap-4">
      {!d.connected && (
        <Alert tone="info">
          ABDM is not connected for your organization. ABHA can be recorded and checked against the card.
        </Alert>
      )}
      {(verifyDoc.error || link.error) && <Alert>{errorMessage(verifyDoc.error ?? link.error)}</Alert>}
      <Card
        title="ABHA"
        actions={
          editable &&
          d.connected && (
            <Button variant="secondary" onClick={() => setDialog('otp')}>
              Verify with OTP
            </Button>
          )
        }
      >
        <div className="grid gap-2">
          {idRow('ABHA number', d.abhaNumber)}
          {idRow('ABHA address', d.abhaAddress)}
        </div>
      </Card>
      <Card
        title="Visits linked to ABHA"
        actions={
          editable &&
          d.connected &&
          verified && (
            <Button variant="secondary" busy={link.isPending} onClick={() => link.mutate()}>
              Link visits
            </Button>
          )
        }
      >
        <Table
          rows={d.careContexts}
          rowKey={(c) => c.id}
          empty={verified ? 'No visit with signed records yet.' : 'Verify the ABHA first.'}
          columns={[
            { header: 'Visit', cell: (c) => c.display },
            {
              header: 'Records',
              cell: (c) => c.hiTypes.map((h) => HI_LABEL[h as AbdmHiType] ?? h).join(', '),
            },
            {
              header: 'ABDM',
              cell: (c) => (
                <span>
                  <Badge
                    tone={
                      c.linkStatus === 'linked' ? 'success' : c.linkStatus === 'failed' ? 'danger' : 'neutral'
                    }
                  >
                    {c.linkStatus === 'linked'
                      ? 'Linked'
                      : c.linkStatus === 'requested'
                        ? 'Linking…'
                        : c.linkStatus === 'failed'
                          ? 'Failed'
                          : 'Not linked'}
                  </Badge>
                  {c.linkError && <span className="ml-2 text-xs text-slate-600">{c.linkError}</span>}
                </span>
              ),
            },
          ]}
        />
      </Card>
      {access.has('abdm:request') && (
        <Card
          title="Records from other providers"
          actions={
            !readOnly &&
            d.connected &&
            d.abhaAddress && (
              <Button variant="secondary" onClick={() => setDialog('request')}>
                Request records
              </Button>
            )
          }
        >
          {requests.error && <Alert>{errorMessage(requests.error)}</Alert>}
          <Table
            rows={requests.data?.data ?? []}
            rowKey={(r) => r.id}
            empty="No request yet."
            columns={[
              { header: 'Asked', cell: (r) => fmtTime(r.createdAt) },
              {
                header: 'Records',
                cell: (r) => r.hiTypes.map((h) => HI_LABEL[h as AbdmHiType] ?? h).join(', '),
              },
              { header: 'Dates', cell: (r) => `${fmtDate(r.dateFrom)} – ${fmtDate(r.dateTo)}` },
              {
                header: 'Status',
                cell: (r) => (
                  <Badge
                    tone={
                      r.status === 'granted' ? 'success' : r.status === 'requested' ? 'neutral' : 'danger'
                    }
                  >
                    {r.status}
                  </Badge>
                ),
              },
              {
                header: 'Received',
                cell: (r) =>
                  r.consents.length ? (
                    <div className="flex flex-wrap gap-1">
                      {r.consents.map((c) => (
                        <Button
                          key={c.id}
                          variant="ghost"
                          className="px-2 py-1 text-xs"
                          onClick={() => setViewing(c)}
                        >
                          {c.hipId ?? 'Provider'}: {c.records} documents
                        </Button>
                      ))}
                    </div>
                  ) : (
                    '—'
                  ),
              },
            ]}
          />
        </Card>
      )}
      {dialog === 'otp' && <OtpDialog patientId={patient.id} onClose={() => setDialog(null)} />}
      {dialog === 'request' && (
        <ConsentRequestDialog patientId={patient.id} onClose={() => setDialog(null)} />
      )}
      {viewing && <ReceivedRecordsDialog consent={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ FHIR export
/** R16-40: everything of the patient the user may read, as a FHIR R4 bundle. */
export function FhirExportButton({ patientId, uhid }: { patientId: string; uhid: string }) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <>
      <Button
        variant="secondary"
        busy={busy}
        title={error || undefined}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            await saveJson(api, `/api/fhir/r4/Patient/${patientId}/$everything`, `${uhid}-fhir.json`);
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        FHIR export
      </Button>
      {error && <span className="text-xs text-red-700">{error}</span>}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ image archive
export function useImagingStudy(orderId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['imaging-study', orderId],
    queryFn: () => api.get<ImagingStudy>(`/api/v1/imaging/orders/${orderId}/study`),
    enabled,
    retry: false,
  });
}

/** R16-43: the order's study in the archive and its viewer link. */
export function ImagingStudyPanel({ orderId, compact = false }: { orderId: string; compact?: boolean }) {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const study = useImagingStudy(orderId);
  const link = useMutation({
    mutationFn: () => api.post<ImagingStudy>(`/api/v1/imaging/orders/${orderId}/study`, {}),
    onSuccess: (s) => qc.setQueryData(['imaging-study', orderId], s),
  });
  const s = study.data;
  if (!s || (!s.archiveConnected && !s.studyInstanceUid)) return null;
  return (
    <div
      className={`flex flex-wrap items-center gap-2 text-sm ${compact ? '' : 'mb-3 rounded-md bg-slate-50 p-3'}`}
    >
      <span className="font-medium">Images:</span>
      {s.viewerUrl ? (
        <a href={s.viewerUrl} target="_blank" rel="noreferrer noopener" className="text-teal-800 underline">
          Open in viewer
        </a>
      ) : (
        <span className="text-slate-600">No study linked (accession {s.accessionNumber})</span>
      )}
      {!compact && access.has('radiology:perform') && (
        <Button
          variant="secondary"
          className="px-2 py-1 text-xs"
          busy={link.isPending}
          onClick={() => link.mutate()}
        >
          {s.studyInstanceUid ? 'Find again' : 'Find study in archive'}
        </Button>
      )}
      {link.error && <span className="text-xs text-red-700">{errorMessage(link.error)}</span>}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ claims exchange
/** R16-44: the claim or pre-authorization as an NHCX bundle, its submissions and the payer's answers. */
export function NhcxCard({
  use,
  id,
  submitted,
}: {
  use: 'claim' | 'preauthorization';
  id: string;
  submitted: boolean;
}) {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const base = use === 'claim' ? `/api/v1/claims/${id}` : `/api/v1/preauthorizations/${id}`;
  const [error, setError] = useState('');
  const list = useQuery({
    queryKey: ['nhcx', use, id],
    queryFn: () => api.get<{ data: NhcxSubmission[] }>(`${base}/nhcx`),
  });
  const submit = useMutation({
    mutationFn: () => api.post<NhcxSubmission>(`${base}/nhcx`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['nhcx', use, id] }),
  });
  const canSubmit = access.has(use === 'claim' ? 'claim:manage' : 'preauth:manage');
  return (
    <Card
      title="Claims exchange (NHCX)"
      actions={
        <div className="flex gap-2">
          <Button
            variant="secondary"
            onClick={async () => {
              setError('');
              try {
                await saveJson(api, `${base}/fhir`, `${use}-${id}.json`);
              } catch (err) {
                setError(errorMessage(err));
              }
            }}
          >
            FHIR bundle
          </Button>
          {canSubmit && submitted && (
            <Button busy={submit.isPending} onClick={() => submit.mutate()}>
              Send through NHCX
            </Button>
          )}
        </div>
      }
    >
      {(error || submit.error) && <Alert>{error || errorMessage(submit.error)}</Alert>}
      <Table
        rows={list.data?.data ?? []}
        rowKey={(s) => s.id}
        empty="Not sent through the exchange."
        columns={[
          { header: 'Sent', cell: (s) => fmtTime(s.submittedAt) },
          { header: 'To', cell: (s) => <span className="font-mono text-xs">{s.recipientCode}</span> },
          {
            header: 'Status',
            cell: (s) => (
              <Badge
                tone={s.status === 'failed' ? 'danger' : s.status === 'responded' ? 'success' : 'neutral'}
              >
                {s.status === 'responded' ? 'Answered' : s.status === 'failed' ? 'Failed' : 'Sent'}
              </Badge>
            ),
          },
          {
            header: 'Answer',
            cell: (s) =>
              s.response
                ? [
                    s.response.disposition ?? s.response.outcome,
                    s.response.approvedMinor !== null ? formatMoney(s.response.approvedMinor) : null,
                    s.response.preAuthRef,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : (s.error ?? '—'),
          },
        ]}
      />
    </Card>
  );
}
