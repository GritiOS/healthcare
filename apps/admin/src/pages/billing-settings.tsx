import {
  Alert,
  Button,
  Card,
  errorMessage,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  useAccess,
  useApi,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { usePlans } from './plans';

interface Setting {
  key: string;
  value: Record<string, unknown>;
  version: number;
}

const FIELDS: Record<
  string,
  { title: string; help: string; fields: [string, string, 'text' | 'number' | 'textarea' | 'plan'][] }
> = {
  trial: {
    title: 'Free trial',
    help: 'Plan and length given to every new organization.',
    fields: [
      ['planCode', 'Trial plan', 'plan'],
      ['days', 'Days', 'number'],
    ],
  },
  'billing.issuer': {
    title: 'Invoice issuer',
    help: 'Printed on every new invoice. Issued invoices keep the details they were issued with.',
    fields: [
      ['legalName', 'Legal name', 'text'],
      ['gstin', 'GSTIN', 'text'],
      ['address', 'Address', 'textarea'],
      ['email', 'Billing email', 'text'],
    ],
  },
  'billing.paymentInstructions': {
    title: 'Payment instructions',
    help: 'Shown to customers with an outstanding balance.',
    fields: [['text', 'Instructions', 'textarea']],
  },
  'billing.invoiceDueDays': {
    title: 'Invoice due period',
    help: 'Days between issuing an invoice and its due date.',
    fields: [['days', 'Days', 'number']],
  },
  'billing.exitReadOnlyDays': {
    title: 'Read-only period after cancellation',
    help: 'How long a cancelled organization can still view and export its data before it is archived. Data is never deleted.',
    fields: [['days', 'Days', 'number']],
  },
};

export function BillingSettingsPage() {
  const api = useApi();
  const settings = useQuery({
    queryKey: ['platform-settings'],
    queryFn: () => api.get<{ data: Setting[] }>('/api/v1/platform/settings'),
  });
  if (settings.isError) return <Alert>{errorMessage(settings.error)}</Alert>;
  return (
    <>
      <PageHeader title="Billing settings" description="Platform-wide values used by trials and invoicing." />
      {!settings.data ? (
        <Loading />
      ) : (
        <div className="space-y-6">
          {settings.data.data
            .filter((s) => FIELDS[s.key])
            .map((s) => (
              <SettingCard key={`${s.key}:${s.version}`} setting={s} />
            ))}
        </div>
      )}
    </>
  );
}

function SettingCard({ setting }: { setting: Setting }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const plans = usePlans();
  const def = FIELDS[setting.key]!;
  const [value, setValue] = useState<Record<string, unknown>>(setting.value);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = access.has('platform.settings:edit');
  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await api.put(`/api/v1/platform/settings/${setting.key}`, { value }, setting.version);
      await qc.invalidateQueries({ queryKey: ['platform-settings'] });
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={def.title}>
      <p className="mb-4 text-sm text-slate-600">{def.help}</p>
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      <div className="grid max-w-2xl gap-4">
        {def.fields.map(([key, label, kind]) => (
          <Field key={key} label={label}>
            {(p) =>
              kind === 'plan' ? (
                <Select
                  {...p}
                  value={String(value[key] ?? '')}
                  disabled={!canEdit}
                  onChange={(e) => setValue({ ...value, [key]: e.target.value })}
                >
                  {plans.data?.data.map((pl) => (
                    <option key={pl.code} value={pl.code}>
                      {pl.name}
                    </option>
                  ))}
                </Select>
              ) : kind === 'textarea' ? (
                <textarea
                  {...p}
                  rows={4}
                  className="block w-full rounded-md border-0 px-3 py-2 text-sm ring-1 ring-inset ring-slate-300 focus:ring-2 focus:ring-teal-700 disabled:bg-slate-100"
                  value={String(value[key] ?? '')}
                  disabled={!canEdit}
                  onChange={(e) => setValue({ ...value, [key]: e.target.value })}
                />
              ) : (
                <Input
                  {...p}
                  type={kind}
                  value={String(value[key] ?? '')}
                  disabled={!canEdit}
                  onChange={(e) =>
                    setValue({ ...value, [key]: kind === 'number' ? Number(e.target.value) : e.target.value })
                  }
                />
              )
            }
          </Field>
        ))}
        {canEdit && (
          <div>
            <Button busy={busy} onClick={() => void save()}>
              Save
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}
