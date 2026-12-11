import { PrivacyNotice } from '@hms/contracts';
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
  Table,
  useApi,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

/**
 * DPDP privacy notice (P7-4): the organization writes its own text; nothing is supplied by the product. Published
 * versions never change; patients' answers refer to the version they were shown.
 */
export function PrivacyNoticePage() {
  const api = useApi();
  const notices = useQuery({
    queryKey: ['privacy-notices'],
    queryFn: () => api.get<{ data: PrivacyNotice[] }>('/api/v1/privacy-notices'),
  });
  const [viewing, setViewing] = useState<PrivacyNotice | null>(null);
  if (notices.isError) return <Alert>{errorMessage(notices.error)}</Alert>;
  if (!notices.data) return <Loading />;
  const list = notices.data.data;
  const draft = list.find((n) => n.status === 'draft');
  const published = list.find((n) => n.status === 'published');
  return (
    <>
      <PageHeader
        title="Privacy notice"
        description="The notice reception shows patients before recording their answer. Write it with your legal adviser; publishing a new version keeps the old ones for the record."
      />
      <div className="grid gap-6">
        <NoticeEditor key={draft?.id ?? 'new'} draft={draft} base={published} />
        <Card title="Versions">
          <Table
            rows={list}
            rowKey={(n) => n.id}
            empty="No versions yet."
            columns={[
              { header: 'Version', cell: (n) => n.number },
              { header: 'Title', cell: (n) => n.title },
              {
                header: 'Status',
                cell: (n) => (
                  <Badge
                    tone={n.status === 'published' ? 'success' : n.status === 'draft' ? 'warning' : 'neutral'}
                  >
                    {n.status}
                  </Badge>
                ),
              },
              { header: 'Published', cell: (n) => when(n.publishedAt) },
              {
                header: '',
                cell: (n) => (
                  <Button variant="ghost" onClick={() => setViewing(viewing?.id === n.id ? null : n)}>
                    {viewing?.id === n.id ? 'Hide' : 'Read'}
                  </Button>
                ),
              },
            ]}
          />
          {viewing && (
            <div className="mt-4 whitespace-pre-wrap rounded bg-slate-50 p-4 text-sm">
              <p className="mb-2 font-semibold">{viewing.title}</p>
              {viewing.body}
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

function NoticeEditor({ draft, base }: { draft?: PrivacyNotice; base?: PrivacyNotice }) {
  const api = useApi();
  const qc = useQueryClient();
  const [title, setTitle] = useState(draft?.title ?? base?.title ?? '');
  const [body, setBody] = useState(draft?.body ?? base?.body ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'' | 'save' | 'publish' | 'delete'>('');
  const run = async (kind: 'save' | 'publish' | 'delete') => {
    setBusy(kind);
    setErrors({});
    setError('');
    try {
      let current = draft;
      if (kind === 'delete') await api.del(`/api/v1/privacy-notices/${draft!.id}`);
      else {
        current = current
          ? await api.patch<PrivacyNotice>(
              `/api/v1/privacy-notices/${current.id}`,
              { title, body },
              current.version,
            )
          : await api.post<PrivacyNotice>('/api/v1/privacy-notices', { title, body });
        if (kind === 'publish')
          await api.request(`/api/v1/privacy-notices/${current.id}/publish`, {
            method: 'POST',
            version: current.version,
          });
      }
      await qc.invalidateQueries({ queryKey: ['privacy-notices'] });
      await qc.invalidateQueries({ queryKey: ['privacy-notice'] });
    } catch (err) {
      const fe = err instanceof ApiError ? err.fieldErrors() : {};
      setErrors(fe);
      if (!Object.keys(fe).length) setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  };
  return (
    <Card
      title={
        draft ? `Draft version ${draft.number}` : base ? 'Start a new version' : 'Write your privacy notice'
      }
    >
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run('save');
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Field label="Title" error={errors.title}>
          {(f) => <Input {...f} value={title} onChange={(e) => setTitle(e.target.value)} />}
        </Field>
        <Field
          label="Notice text"
          hint="What you collect, why, who you share it with, how long you keep it, and how patients exercise their rights."
          error={errors.body}
        >
          {(f) => (
            <textarea
              id={f.id}
              aria-describedby={f['aria-describedby']}
              aria-invalid={f.invalid || undefined}
              rows={12}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="block w-full rounded-md border-0 px-3 py-2 text-sm ring-1 ring-inset ring-slate-300 focus:ring-2 focus:ring-teal-700"
            />
          )}
        </Field>
        <div className="flex gap-2">
          <Button type="submit" variant="secondary" busy={busy === 'save'}>
            Save draft
          </Button>
          <Button busy={busy === 'publish'} onClick={() => void run('publish')}>
            Publish
          </Button>
          {draft && (
            <Button variant="ghost" busy={busy === 'delete'} onClick={() => void run('delete')}>
              Discard draft
            </Button>
          )}
        </div>
      </form>
    </Card>
  );
}
