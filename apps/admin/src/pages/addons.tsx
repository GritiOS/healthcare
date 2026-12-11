import type { Addon } from '@hms/contracts';
import { createAddonSchema } from '@hms/contracts';
import {
  Alert,
  applyServerErrors,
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
  useZodForm,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { EntitlementEditor, PriceEditor } from './entitlements';

export function AddonsPage() {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const addons = useQuery({
    queryKey: ['addons'],
    queryFn: () => api.get<{ data: Addon[] }>('/api/v1/platform/addons'),
  });
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const canEdit = access.has('platform.plan:edit');
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMessage(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['addons'] });
      setMessage({ tone: 'success', text: ok });
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err) });
      throw err;
    }
  };
  return (
    <>
      <PageHeader
        title="Add-ons"
        description="Extra capacity or modules sold on top of a plan. What an add-on grants cannot change once sold."
        actions={canEdit && <Button onClick={() => setOpen(true)}>New add-on</Button>}
      />
      <div className="space-y-6">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {!addons.data ? (
          <Loading />
        ) : (
          addons.data.data.map((a) => (
            <Card
              key={a.id}
              title={
                <span className="flex items-center gap-2">
                  {a.name} <span className="font-mono text-xs text-slate-500">{a.code}</span>
                </span>
              }
              actions={
                <>
                  <Badge tone={a.status === 'active' ? 'success' : 'neutral'}>{a.status}</Badge>
                  {canEdit && (
                    <Button
                      variant="ghost"
                      onClick={() =>
                        void act(
                          () =>
                            api.patch(
                              `/api/v1/platform/addons/${a.id}`,
                              { status: a.status === 'active' ? 'retired' : 'active' },
                              a.version,
                            ),
                          a.status === 'active' ? 'Add-on retired.' : 'Add-on reactivated.',
                        ).catch(() => undefined)
                      }
                    >
                      {a.status === 'active' ? 'Retire' : 'Reactivate'}
                    </Button>
                  )}
                </>
              }
            >
              <div className="grid gap-6 lg:grid-cols-2">
                <div>
                  <h3 className="mb-2 text-sm font-semibold text-slate-800">Prices</h3>
                  <PriceEditor
                    prices={a.prices}
                    allowOneTime
                    readOnly={!canEdit}
                    onAdd={(p) =>
                      act(() => api.post(`/api/v1/platform/addons/${a.id}/prices`, p), 'Price added.')
                    }
                  />
                </div>
                <div>
                  <h3 className="mb-2 text-sm font-semibold text-slate-800">Grants ({a.kind})</h3>
                  <EntitlementEditor
                    key={a.version}
                    value={a.entitlements}
                    mode="addon"
                    readOnly={!canEdit}
                    onSave={(next) =>
                      act(
                        () => api.put(`/api/v1/platform/addons/${a.id}/entitlements`, next),
                        'Grants saved.',
                      )
                    }
                  />
                </div>
              </div>
            </Card>
          ))
        )}
      </div>
      <Dialog open={open} title="New add-on" onClose={() => setOpen(false)}>
        <CreateAddon onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function CreateAddon({ onDone }: { onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const form = useZodForm(createAddonSchema, {
    defaultValues: { code: '', name: '', description: '', kind: 'quantity' },
  });
  const e = form.formState.errors;
  return (
    <form
      className="space-y-4"
      onSubmit={form.handleSubmit(async (v) => {
        try {
          await api.post('/api/v1/platform/addons', v);
          await qc.invalidateQueries({ queryKey: ['addons'] });
          onDone();
        } catch (err) {
          setError(applyServerErrors(err, form as never));
        }
      })}
    >
      {error && <Alert>{error}</Alert>}
      <Field label="Code" hint="Lowercase, permanent" error={e.code?.message}>
        {(p) => <Input {...p} {...form.register('code')} />}
      </Field>
      <Field label="Name" error={e.name?.message}>
        {(p) => <Input {...p} {...form.register('name')} />}
      </Field>
      <Field label="Kind" error={e.kind?.message}>
        {(p) => (
          <Select {...p} {...form.register('kind')}>
            <option value="quantity">Quantity (adds to a limit)</option>
            <option value="module">Module (enables a feature)</option>
            <option value="consumable">Consumable (message packs and similar)</option>
          </Select>
        )}
      </Field>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={form.formState.isSubmitting}>
          Create
        </Button>
      </div>
    </form>
  );
}
