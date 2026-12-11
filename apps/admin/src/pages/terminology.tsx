import type { CodeSystem, CodeSystemVersion } from '@hms/contracts';
import {
  Alert,
  Badge,
  Button,
  Card,
  Dialog,
  errorMessage,
  Field,
  Input,
  Loading,
  PageHeader,
  parseCsv,
  Table,
  useAccess,
  useApi,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

const BATCH = 5000;
const tone = { draft: 'warning', published: 'success', superseded: 'neutral' } as const;

/**
 * Platform code systems (ICD-10, drug reference). The product ships no codes (D-08): the platform team imports a
 * licensed list into a draft, checks it and publishes it. Published versions never change.
 */
export function TerminologyPage() {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const systems = useQuery({
    queryKey: ['code-systems'],
    queryFn: () => api.get<{ data: CodeSystem[] }>('/api/v1/platform/code-systems'),
  });
  const [creating, setCreating] = useState<string | null>(null);
  const [importing, setImporting] = useState<CodeSystemVersion | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const canEdit = access.has('platform.terminology:edit');
  const refresh = () => qc.invalidateQueries({ queryKey: ['code-systems'] });
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMessage(null);
    try {
      await fn();
      await refresh();
      setMessage({ tone: 'success', text: ok });
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err) });
    }
  };
  return (
    <>
      <PageHeader
        title="Terminology"
        description="Code lists tenants search when recording diagnoses and medicines. Import only lists you are licensed to distribute."
      />
      <div className="space-y-6">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {!systems.data ? (
          <Loading />
        ) : (
          systems.data.data.map((s) => (
            <Card
              key={s.code}
              title={`${s.name} (${s.code})`}
              actions={
                canEdit &&
                !s.versions.some((v) => v.status === 'draft') && (
                  <Button variant="secondary" onClick={() => setCreating(s.code)}>
                    New version
                  </Button>
                )
              }
            >
              {s.description && <p className="mb-2 text-sm text-slate-600">{s.description}</p>}
              {s.licenceNote && <p className="mb-4 text-sm text-slate-600">Licence: {s.licenceNote}</p>}
              <Table
                rows={s.versions}
                rowKey={(v) => v.id}
                empty="No versions yet. Tenants cannot search this list until a version is published."
                columns={[
                  { header: 'Version', cell: (v) => v.label },
                  { header: 'Status', cell: (v) => <Badge tone={tone[v.status]}>{v.status}</Badge> },
                  { header: 'Codes', cell: (v) => v.codeCount.toLocaleString() },
                  { header: 'Source', cell: (v) => v.sourceNote ?? '—' },
                  {
                    header: 'Published',
                    cell: (v) => (v.publishedAt ? new Date(v.publishedAt).toLocaleDateString() : '—'),
                  },
                  {
                    header: 'Actions',
                    cell: (v) =>
                      canEdit && v.status === 'draft' ? (
                        <div className="flex flex-wrap gap-2">
                          <Button variant="ghost" onClick={() => setImporting(v)}>
                            Import CSV
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={v.codeCount === 0}
                            onClick={() =>
                              void act(
                                () =>
                                  api.post(
                                    `/api/v1/platform/code-systems/versions/${v.id}/publish`,
                                    {},
                                    { version: v.version },
                                  ),
                                `${v.label} published.`,
                              )
                            }
                          >
                            Publish
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() =>
                              void act(
                                () => api.del(`/api/v1/platform/code-systems/versions/${v.id}`),
                                'Draft discarded.',
                              )
                            }
                          >
                            Discard
                          </Button>
                        </div>
                      ) : null,
                  },
                ]}
              />
            </Card>
          ))
        )}
      </div>
      <Dialog open={!!creating} title="New version" onClose={() => setCreating(null)}>
        {creating && (
          <NewVersionForm
            system={creating}
            onDone={() => {
              setCreating(null);
              void refresh();
            }}
          />
        )}
      </Dialog>
      <Dialog
        open={!!importing}
        wide
        title={`Import codes · ${importing?.label ?? ''}`}
        onClose={() => setImporting(null)}
      >
        {importing && (
          <ImportCodes
            version={importing}
            onDone={() => {
              setImporting(null);
              void refresh();
            }}
          />
        )}
      </Dialog>
    </>
  );
}

function NewVersionForm({ system, onDone }: { system: string; onDone: () => void }) {
  const api = useApi();
  const [label, setLabel] = useState('');
  const [sourceNote, setSourceNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await api.post(`/api/v1/platform/code-systems/${system}/versions`, { label, sourceNote });
          onDone();
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Alert>{error}</Alert>}
      <Field label="Version label" hint="For example 2026 or WHO-2019.">
        {(p) => <Input {...p} value={label} onChange={(e) => setLabel(e.target.value)} />}
      </Field>
      <Field
        label="Source and licence"
        hint="Where the list comes from and the licence that allows us to use it."
      >
        {(p) => <Input {...p} value={sourceNote} onChange={(e) => setSourceNote(e.target.value)} />}
      </Field>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={busy} disabled={!label.trim() || sourceNote.trim().length < 3}>
          Create draft
        </Button>
      </div>
    </form>
  );
}

function ImportCodes({ version, onDone }: { version: CodeSystemVersion; onDone: () => void }) {
  const api = useApi();
  const [codes, setCodes] = useState<{ code: string; display: string; parentCode?: string }[] | null>(null);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!codes) return;
    setBusy(true);
    setError('');
    try {
      for (let i = 0; i < codes.length; i += BATCH) {
        setProgress(
          `Importing ${Math.min(i + BATCH, codes.length).toLocaleString()} of ${codes.length.toLocaleString()}…`,
        );
        await api.post(`/api/v1/platform/code-systems/versions/${version.id}/codes`, {
          codes: codes.slice(i, i + BATCH),
        });
      }
      onDone();
    } catch (err) {
      setError(
        `${errorMessage(err)} Batches already sent stay in the draft; importing the file again replaces them.`,
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4 text-sm">
      <p className="text-slate-700">
        CSV with a header row and columns <span className="font-mono">code, display</span> and optionally{' '}
        <span className="font-mono">parentCode</span>. Codes already in the draft are replaced.
      </p>
      <input
        type="file"
        accept=".csv,text/csv"
        aria-label="CSV file"
        onChange={async (e) => {
          setError('');
          setCodes(null);
          const file = e.target.files?.[0];
          if (!file) return;
          const rows = parseCsv(await file.text());
          const bad = rows.findIndex((r) => !r.code || !r.display);
          if (!rows.length) return setError('The file has no data rows.');
          if (bad >= 0) return setError(`Row ${bad + 2} needs both code and display.`);
          setCodes(
            rows.map((r) => ({
              code: r.code!,
              display: r.display!,
              ...(r.parentCode ? { parentCode: r.parentCode } : {}),
            })),
          );
        }}
      />
      {codes && <Alert tone="info">{codes.length.toLocaleString()} codes ready.</Alert>}
      {progress && busy && <p>{progress}</p>}
      {error && <Alert>{error}</Alert>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Close
        </Button>
        <Button busy={busy} disabled={!codes} onClick={() => void run()}>
          Import
        </Button>
      </div>
    </div>
  );
}
