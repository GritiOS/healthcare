import type {
  ApiClient,
  ApiScope,
  IntegrationCredential,
  IntegrationProvider,
  PaymentLink,
  Webhook,
  WebhookDelivery,
  WebhookEvent,
} from '@hms/contracts';
import { API_SCOPES, WEBHOOK_EVENTS } from '@hms/contracts';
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
  Table,
  errorMessage,
  formatMoney,
  useApi,
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

/** Phase 16C screens: credentials vault, API clients, webhooks, and the payment link of a bill. */

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const isEntitlementOff = (err: unknown) =>
  err instanceof ApiError && err.problem.type.endsWith('entitlement-required');

// ------------------------------------------------------------------------------------------------ credentials
interface FieldSpec {
  key: string;
  label: string;
  secret?: boolean;
  hint?: string;
  /** Template maps are edited as lines `notification.template = value`. */
  map?: 'text' | 'whatsapp';
  /** A secret of several lines (a PEM key). */
  multiline?: boolean;
}
const PROVIDERS: { provider: IntegrationProvider; title: string; intro: string; fields: FieldSpec[] }[] = [
  {
    provider: 'razorpay',
    title: 'Online payments (Razorpay)',
    intro:
      'Payment links for bills. Add the callback address below as a webhook for "payment_link.paid" in the Razorpay dashboard.',
    fields: [
      { key: 'keyId', label: 'Key ID' },
      { key: 'keySecret', label: 'Key secret', secret: true },
      { key: 'webhookSecret', label: 'Webhook secret', secret: true },
    ],
  },
  {
    provider: 'msg91',
    title: 'SMS (MSG91)',
    intro:
      'SMS through your MSG91 account with DLT-approved templates. Add the callback address as the delivery report URL.',
    fields: [
      { key: 'authKey', label: 'Auth key', secret: true },
      { key: 'senderId', label: 'Sender ID (DLT header)', hint: 'Six capital letters' },
      {
        key: 'templates',
        label: 'Templates',
        map: 'text',
        hint: 'One per line: notification.template = DLT template id',
      },
    ],
  },
  {
    provider: 'whatsapp_cloud',
    title: 'WhatsApp (Cloud API)',
    intro:
      'WhatsApp messages with approved templates. Add the callback address as the webhook for message statuses; its last part is the verify token.',
    fields: [
      { key: 'accessToken', label: 'Access token', secret: true },
      { key: 'phoneNumberId', label: 'Phone number ID' },
      { key: 'appSecret', label: 'App secret', secret: true },
      {
        key: 'templates',
        label: 'Templates',
        map: 'whatsapp',
        hint: 'One per line: notification.template = template_name:language',
      },
    ],
  },
  {
    provider: 'dicomweb',
    title: 'Image archive (DICOMweb)',
    intro:
      'Radiology orders find their study in your archive by accession number (the order number) and open it in the archive’s viewer.',
    fields: [
      {
        key: 'baseUrl',
        label: 'DICOMweb address (QIDO-RS/WADO-RS)',
        hint: 'For example https://pacs.example.in/dicom-web',
      },
      { key: 'viewerUrl', label: 'Viewer address', hint: 'Use {study} where the study instance UID goes' },
      { key: 'token', label: 'Access token (if the archive needs one)', secret: true },
    ],
  },
  {
    provider: 'abdm',
    title: 'ABDM (sandbox until certified)',
    intro:
      'ABHA verification, linking visits to ABHA and sharing records under the patient’s consent. Register the callback address as the facility’s bridge URL with ABDM.',
    fields: [
      { key: 'clientId', label: 'Client ID' },
      { key: 'clientSecret', label: 'Client secret', secret: true },
      { key: 'hipId', label: 'HIP ID (facility id)' },
      { key: 'hipName', label: 'Facility name' },
      {
        key: 'hiuId',
        label: 'HIU ID (to request records)',
        hint: 'Leave empty if you do not request records',
      },
      { key: 'cmId', label: 'Consent manager', hint: 'sbx in the sandbox, abdm in production' },
    ],
  },
  {
    provider: 'nhcx',
    title: 'Claims exchange (NHCX)',
    intro:
      'Pre-authorizations and claims sent to payers through the National Health Claims Exchange after onboarding. The callback address receives the payers’ answers.',
    fields: [
      { key: 'participantCode', label: 'Participant code' },
      { key: 'username', label: 'User name' },
      { key: 'password', label: 'Password', secret: true },
      {
        key: 'privateKey',
        label: 'Private key (PEM, registered with the exchange)',
        secret: true,
        multiline: true,
      },
    ],
  },
];

const mapToText = (v: unknown, kind: 'text' | 'whatsapp') =>
  Object.entries((v ?? {}) as Record<string, unknown>)
    .map(
      ([k, x]) =>
        `${k} = ${kind === 'text' ? String(x) : `${(x as { name: string }).name}:${(x as { language: string }).language}`}`,
    )
    .join('\n');
const textToMap = (text: string, kind: 'text' | 'whatsapp') =>
  Object.fromEntries(
    text
      .split('\n')
      .map((l) => l.split('=').map((s) => s.trim()))
      .filter(([k, v]) => k && v)
      .map(([k, v]) => {
        if (kind === 'text') return [k, v];
        const [name, language] = v!.split(':').map((s) => s.trim());
        return [k, { name, language: language || 'en' }];
      }),
  );

function ProviderCard({ spec, saved }: { spec: (typeof PROVIDERS)[number]; saved?: IntegrationCredential }) {
  const api = useApi();
  const qc = useQueryClient();
  const [values, setValues] = useState<Record<string, string>>({});
  const [enabled, setEnabled] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  useEffect(() => {
    const v: Record<string, string> = {};
    for (const f of spec.fields)
      if (!f.secret)
        v[f.key] = f.map ? mapToText(saved?.settings[f.key], f.map) : String(saved?.settings[f.key] ?? '');
    setValues(v);
    setEnabled(saved?.isEnabled ?? true);
  }, [saved, spec.fields]);
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { provider: spec.provider, isEnabled: enabled };
      for (const f of spec.fields) {
        const v = values[f.key] ?? '';
        if (f.secret) {
          if (v) body[f.key] = v;
        } else if (f.map) body[f.key] = textToMap(v, f.map);
        // Optional settings left empty are left out.
        else if (v.trim()) body[f.key] = v.trim();
      }
      return api.request('/api/v1/integrations/credentials', { method: 'PUT', body });
    },
    onSuccess: async () => {
      setErrors({});
      setNotice({ tone: 'success', text: 'Saved.' });
      setValues((v) =>
        Object.fromEntries(Object.entries(v).filter(([k]) => !spec.fields.find((f) => f.key === k)?.secret)),
      );
      await qc.invalidateQueries({ queryKey: ['integration-credentials'] });
    },
    onError: (err) => {
      setErrors(err instanceof ApiError ? err.fieldErrors() : {});
      setNotice({ tone: 'error', text: errorMessage(err) });
    },
  });
  const test = useMutation({
    mutationFn: () =>
      api.post<{ ok: boolean; message: string }>(
        `/api/v1/integrations/credentials/${spec.provider}/test`,
        {},
      ),
    onSuccess: async (r) => {
      setNotice({ tone: r.ok ? 'success' : 'error', text: r.message });
      await qc.invalidateQueries({ queryKey: ['integration-credentials'] });
    },
    onError: (err) => setNotice({ tone: 'error', text: errorMessage(err) }),
  });
  return (
    <Card
      title={spec.title}
      actions={
        saved ? (
          <Badge tone={saved.lastTestOk === false ? 'danger' : saved.isEnabled ? 'success' : 'neutral'}>
            {saved.isEnabled ? (saved.lastTestOk === false ? 'Not connected' : 'On') : 'Off'}
          </Badge>
        ) : null
      }
    >
      <p className="mb-3 text-sm text-slate-600">{spec.intro}</p>
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <form
        className="grid max-w-2xl gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {spec.fields.map((f) => (
          <Field
            key={f.key}
            label={f.label}
            error={errors[f.key]}
            hint={
              f.secret
                ? saved?.secretsSaved.includes(f.key)
                  ? 'Saved. Leave empty to keep it.'
                  : 'Stored encrypted; never shown again.'
                : f.hint
            }
          >
            {(p) =>
              f.multiline ? (
                <textarea
                  id={p.id}
                  aria-describedby={p['aria-describedby']}
                  rows={4}
                  autoComplete="off"
                  className="block w-full rounded-md px-3 py-2 font-mono text-xs ring-1 ring-slate-300"
                  value={values[f.key] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                />
              ) : f.map ? (
                <textarea
                  id={p.id}
                  aria-describedby={p['aria-describedby']}
                  rows={3}
                  className="block w-full rounded-md px-3 py-2 font-mono text-sm ring-1 ring-slate-300"
                  value={values[f.key] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                />
              ) : (
                <Input
                  {...p}
                  type={f.secret ? 'password' : 'text'}
                  autoComplete="off"
                  value={values[f.key] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                />
              )
            }
          </Field>
        ))}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          In use
        </label>
        {saved && (
          <Field label="Callback address">{(p) => <Input {...p} readOnly value={saved.callbackUrl} />}</Field>
        )}
        <div className="flex gap-2">
          <Button type="submit" busy={save.isPending}>
            Save
          </Button>
          {saved && (
            <Button type="button" variant="secondary" busy={test.isPending} onClick={() => test.mutate()}>
              Test connection
            </Button>
          )}
        </div>
        {saved?.lastTestedAt && (
          <p className="text-xs text-slate-500">
            Last tested {fmtTime(saved.lastTestedAt)}: {saved.lastTestMessage}
          </p>
        )}
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ API clients
const SCOPE_LABEL: Record<ApiScope, string> = {
  'patients:read': 'Read patients',
  'appointments:read': 'Read appointments',
  'visits:read': 'Read visits',
  'bills:read': 'Read bills',
  'appointments:write': 'Book appointments',
  'lab_results:write': 'Post lab results (analyzer middleware)',
};

function ApiClientsCard() {
  const api = useApi();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['api-clients'],
    queryFn: () => api.get<{ data: ApiClient[] }>('/api/v1/api-clients'),
  });
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiScope[]>(['patients:read']);
  const [key, setKey] = useState('');
  const make = useMutation({
    mutationFn: () => api.post<ApiClient & { key: string }>('/api/v1/api-clients', { name, scopes }),
    onSuccess: async (r) => {
      setKey(r.key);
      setName('');
      await qc.invalidateQueries({ queryKey: ['api-clients'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.post(`/api/v1/api-clients/${id}/revoke`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['api-clients'] }),
  });
  if (list.error)
    return (
      <Card title="API clients">
        <Alert tone="info">
          {isEntitlementOff(list.error)
            ? 'API clients and webhooks are part of the Enterprise plan.'
            : errorMessage(list.error)}
        </Alert>
      </Card>
    );
  return (
    <Card title="API clients">
      <p className="mb-3 text-sm text-slate-600">
        Other systems call <code className="font-mono">/api/ext/v1</code> with a key. The key is shown once;
        keep it in the other system's secret store.
      </p>
      {key && (
        <Alert tone="warning">
          Copy this key now; it will not be shown again:
          <code className="mt-1 block break-all font-mono text-slate-900" data-testid="new-api-key">
            {key}
          </code>
        </Alert>
      )}
      {make.error && <Alert>{errorMessage(make.error)}</Alert>}
      <form
        className="mb-4 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          make.mutate();
        }}
      >
        <div className="w-64">
          <Field label="Client name">
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} />}
          </Field>
        </div>
        <fieldset className="flex flex-wrap gap-3">
          <legend className="sr-only">Scopes</legend>
          {API_SCOPES.map((s) => (
            <label key={s} className="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                checked={scopes.includes(s)}
                onChange={(e) => setScopes((x) => (e.target.checked ? [...x, s] : x.filter((y) => y !== s)))}
              />
              {SCOPE_LABEL[s]}
            </label>
          ))}
        </fieldset>
        <Button type="submit" busy={make.isPending} disabled={name.trim().length < 2 || !scopes.length}>
          Create client
        </Button>
      </form>
      {list.isLoading ? (
        <Loading />
      ) : (
        <Table
          rows={list.data?.data ?? []}
          rowKey={(c) => c.id}
          empty="No API clients."
          columns={[
            { header: 'Name', cell: (c) => c.name },
            { header: 'Key', cell: (c) => <code className="font-mono text-xs">hms_{c.keyPrefix}_…</code> },
            { header: 'Scopes', cell: (c) => c.scopes.map((s) => SCOPE_LABEL[s]).join(', ') },
            { header: 'Last used', cell: (c) => (c.lastUsedAt ? fmtTime(c.lastUsedAt) : 'Never') },
            {
              header: '',
              cell: (c) =>
                c.revokedAt ? (
                  <Badge tone="neutral">Revoked</Badge>
                ) : (
                  <Button variant="ghost" onClick={() => revoke.mutate(c.id)}>
                    Revoke
                  </Button>
                ),
            },
          ]}
        />
      )}
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ webhooks
const EVENT_LABEL: Record<WebhookEvent, string> = {
  'patient.registered': 'Patient registered',
  'appointment.booked': 'Appointment booked',
  'appointment.cancelled': 'Appointment cancelled',
  'visit.completed': 'Visit completed',
  'bill.issued': 'Bill issued',
  'payment.received': 'Payment received',
  'result.verified': 'Report verified',
  'patient.discharged': 'Patient discharged',
};

function DeliveriesDialog({ hook, onClose }: { hook: Webhook | null; onClose: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['webhook-deliveries', hook?.id],
    queryFn: () => api.get<{ data: WebhookDelivery[] }>(`/api/v1/webhooks/${hook!.id}/deliveries`),
    enabled: !!hook,
  });
  const again = useMutation({
    mutationFn: (id: string) => api.post(`/api/v1/webhook-deliveries/${id}/redeliver`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['webhook-deliveries'] }),
  });
  return (
    <Dialog open={!!hook} onClose={onClose} title={`Deliveries: ${hook?.url ?? ''}`} wide>
      {list.isLoading ? (
        <Loading />
      ) : (
        <Table
          rows={list.data?.data ?? []}
          rowKey={(d) => d.id}
          empty="Nothing delivered yet."
          columns={[
            { header: 'When', cell: (d) => fmtTime(d.createdAt) },
            { header: 'Event', cell: (d) => d.eventType },
            {
              header: 'Status',
              cell: (d) => (
                <Badge
                  tone={d.status === 'delivered' ? 'success' : d.status === 'failed' ? 'danger' : 'warning'}
                >
                  {d.status}
                </Badge>
              ),
            },
            {
              header: 'Attempts',
              cell: (d) => `${d.attempts}${d.lastStatusCode ? ` (HTTP ${d.lastStatusCode})` : ''}`,
            },
            {
              header: '',
              cell: (d) => (
                <Button variant="ghost" onClick={() => again.mutate(d.id)}>
                  Deliver again
                </Button>
              ),
            },
          ]}
        />
      )}
      <div className="mt-4 flex justify-end">
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}

function WebhooksCard() {
  const api = useApi();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['webhooks'],
    queryFn: () => api.get<{ data: Webhook[] }>('/api/v1/webhooks'),
  });
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<WebhookEvent[]>(['patient.registered']);
  const [secret, setSecret] = useState('');
  const [notice, setNotice] = useState('');
  const [viewing, setViewing] = useState<Webhook | null>(null);
  const make = useMutation({
    mutationFn: () => api.post<Webhook & { secret: string }>('/api/v1/webhooks', { url, events }),
    onSuccess: async (r) => {
      setSecret(r.secret);
      setUrl('');
      await qc.invalidateQueries({ queryKey: ['webhooks'] });
    },
  });
  const test = useMutation({
    mutationFn: (id: string) => api.post<WebhookDelivery>(`/api/v1/webhooks/${id}/test`, {}),
    onSuccess: (d) =>
      setNotice(
        d.status === 'delivered'
          ? 'Test event delivered.'
          : `Test event not delivered: ${d.lastError ?? d.status}.`,
      ),
  });
  const toggle = useMutation({
    mutationFn: (h: Webhook) =>
      api.request(`/api/v1/webhooks/${h.id}`, {
        method: 'PATCH',
        body: { isActive: !h.isActive },
        version: h.version,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['webhooks'] }),
  });
  if (list.error) return null;
  return (
    <Card title="Webhooks">
      <p className="mb-3 text-sm text-slate-600">
        Events are posted to your https address with an <code className="font-mono">X-HMS-Signature</code>{' '}
        header (HMAC-SHA256 of the timestamp and body with the signing secret). They carry identifiers only;
        failed deliveries are retried for 24 hours.
      </p>
      {secret && (
        <Alert tone="warning">
          Copy the signing secret now; it will not be shown again:
          <code className="mt-1 block break-all font-mono text-slate-900">{secret}</code>
        </Alert>
      )}
      {notice && <Alert tone="info">{notice}</Alert>}
      {make.error && <Alert>{errorMessage(make.error)}</Alert>}
      <form
        className="mb-4 grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          make.mutate();
        }}
      >
        <div className="max-w-xl">
          <Field label="Address (https)">
            {(p) => <Input {...p} value={url} onChange={(e) => setUrl(e.target.value)} />}
          </Field>
        </div>
        <fieldset className="flex flex-wrap gap-3">
          <legend className="text-sm font-medium text-slate-700">Events</legend>
          {WEBHOOK_EVENTS.map((ev) => (
            <label key={ev} className="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                checked={events.includes(ev)}
                onChange={(e) =>
                  setEvents((x) => (e.target.checked ? [...x, ev] : x.filter((y) => y !== ev)))
                }
              />
              {EVENT_LABEL[ev]}
            </label>
          ))}
        </fieldset>
        <div>
          <Button type="submit" busy={make.isPending} disabled={!url || !events.length}>
            Add webhook
          </Button>
        </div>
      </form>
      <Table
        rows={list.data?.data ?? []}
        rowKey={(h) => h.id}
        empty="No webhooks."
        columns={[
          { header: 'Address', cell: (h) => <span className="break-all">{h.url}</span> },
          { header: 'Events', cell: (h) => h.events.map((e) => EVENT_LABEL[e]).join(', ') },
          {
            header: 'Status',
            cell: (h) => (
              <Badge tone={h.isActive ? 'success' : 'neutral'}>{h.isActive ? 'On' : 'Paused'}</Badge>
            ),
          },
          {
            header: '',
            cell: (h) => (
              <div className="flex flex-wrap justify-end gap-1">
                <Button variant="ghost" onClick={() => test.mutate(h.id)}>
                  Send test
                </Button>
                <Button variant="ghost" onClick={() => setViewing(h)}>
                  Deliveries
                </Button>
                <Button variant="ghost" onClick={() => toggle.mutate(h)}>
                  {h.isActive ? 'Pause' : 'Resume'}
                </Button>
              </div>
            ),
          },
        ]}
      />
      <DeliveriesDialog hook={viewing} onClose={() => setViewing(null)} />
    </Card>
  );
}

/** R16-30 to R16-34: providers, API clients and webhooks of the organization. */
export function IntegrationsPage() {
  const api = useApi();
  const creds = useQuery({
    queryKey: ['integration-credentials'],
    queryFn: () => api.get<{ data: IntegrationCredential[] }>('/api/v1/integrations/credentials'),
  });
  if (creds.error) return <Alert>{errorMessage(creds.error)}</Alert>;
  if (creds.isLoading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Integrations"
        description="Connect payment, SMS and WhatsApp providers, the image archive, ABDM and the claims exchange, and let other systems use your data through keys and webhooks. Secrets are stored encrypted and never shown again."
      />
      {PROVIDERS.map((p) => (
        <ProviderCard
          key={p.provider}
          spec={p}
          saved={creds.data?.data.find((c) => c.provider === p.provider)}
        />
      ))}
      <ApiClientsCard />
      <WebhooksCard />
    </>
  );
}

// ------------------------------------------------------------------------------------------------ bill payment link
/** R16-33: a payment link for the patient's balance, to send by SMS, WhatsApp or email. */
export function PaymentLinkButton({ billId }: { billId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const links = useQuery({
    queryKey: ['payment-links', billId],
    queryFn: () => api.get<{ data: PaymentLink[] }>(`/api/v1/bills/${billId}/payment-links`),
    enabled: open,
  });
  const make = useMutation({
    mutationFn: () => api.post<PaymentLink>(`/api/v1/bills/${billId}/payment-links`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['payment-links', billId] }),
  });
  return (
    <>
      <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => setOpen(true)}>
        Payment link
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Online payment link">
        {make.error && <Alert>{errorMessage(make.error)}</Alert>}
        {links.isLoading ? (
          <Loading />
        ) : (
          <Table
            rows={links.data?.data ?? []}
            rowKey={(l) => l.id}
            empty="No payment link yet."
            columns={[
              {
                header: 'Link',
                cell: (l) => <span className="break-all font-mono text-xs">{l.shortUrl}</span>,
              },
              { header: 'Amount', cell: (l) => formatMoney(l.amountMinor) },
              {
                header: 'Status',
                cell: (l) => (
                  <Badge tone={l.status === 'paid' ? 'success' : 'neutral'}>
                    {l.status === 'paid' ? 'Paid' : 'Sent'}
                  </Badge>
                ),
              },
            ]}
          />
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setOpen(false)}>
            Close
          </Button>
          <Button busy={make.isPending} onClick={() => make.mutate()}>
            Make link for the balance
          </Button>
        </div>
      </Dialog>
    </>
  );
}
