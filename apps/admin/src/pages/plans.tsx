import type { Plan, PlanVersion } from '@hms/contracts';
import { createPlanSchema } from '@hms/contracts';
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
  Table,
  useAccess,
  useApi,
  useZodForm,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { EntitlementEditor, PriceEditor } from './entitlements';

const versionTone = { draft: 'warning', published: 'success', retired: 'neutral' } as const;

export function usePlans() {
  const api = useApi();
  return useQuery({
    queryKey: ['plans'],
    queryFn: () => api.get<{ data: Plan[] }>('/api/v1/platform/plans'),
  });
}

export function PlansPage() {
  const access = useAccess();
  const plans = usePlans();
  const [open, setOpen] = useState(false);
  return (
    <>
      <PageHeader
        title="Plans"
        description="Plans, their versions, limits and prices. Nothing here is hard-coded in the product."
        actions={access.has('platform.plan:edit') && <Button onClick={() => setOpen(true)}>New plan</Button>}
      />
      <Card>
        {!plans.data ? (
          <Loading />
        ) : (
          <Table
            rows={plans.data.data}
            rowKey={(p) => p.id}
            columns={[
              {
                header: 'Plan',
                cell: (p) => (
                  <Link
                    to="/plans/$id"
                    params={{ id: p.id }}
                    className="font-medium text-teal-700 hover:underline"
                  >
                    {p.name}
                  </Link>
                ),
              },
              { header: 'Code', cell: (p) => <span className="font-mono">{p.code}</span> },
              {
                header: 'Published',
                cell: (p) => {
                  const v = p.versions.find((x) => x.status === 'published');
                  return v ? `v${v.number}` : '—';
                },
              },
              {
                header: 'Subscribers',
                cell: (p) => p.versions.reduce((n, v) => n + v.subscriberCount, 0),
              },
              {
                header: 'Status',
                cell: (p) => (
                  <span className="flex gap-1">
                    <Badge tone={p.status === 'active' ? 'success' : 'neutral'}>{p.status}</Badge>
                    {!p.isPublic && <Badge>Private</Badge>}
                    {p.versions.some((v) => v.status === 'draft') && <Badge tone="warning">Draft</Badge>}
                  </span>
                ),
              },
            ]}
          />
        )}
      </Card>
      <Dialog open={open} title="New plan" onClose={() => setOpen(false)}>
        <CreatePlan onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function CreatePlan({ onDone }: { onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const form = useZodForm(createPlanSchema, {
    defaultValues: { code: '', name: '', description: '', isPublic: true, sortOrder: 0 },
  });
  const e = form.formState.errors;
  return (
    <form
      className="space-y-4"
      onSubmit={form.handleSubmit(async (v) => {
        try {
          await api.post('/api/v1/platform/plans', v);
          await qc.invalidateQueries({ queryKey: ['plans'] });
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
      <Field label="Description (optional)" error={e.description?.message}>
        {(p) => <Input {...p} {...form.register('description')} />}
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" {...form.register('isPublic')} /> Offered to customers for self-service
        purchase
      </label>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={form.formState.isSubmitting}>
          Create with draft version
        </Button>
      </div>
    </form>
  );
}

export function PlanDetailPage({ id }: { id: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const plans = usePlans();
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const plan = plans.data?.data.find((p) => p.id === id);
  const [selected, setSelected] = useState<string | null>(null);
  if (!plans.data) return <Loading />;
  if (!plan) return <Alert>Plan not found.</Alert>;
  const canEdit = access.has('platform.plan:edit');
  const version =
    plan.versions.find((v) => v.id === selected) ??
    plan.versions.find((v) => v.status === 'draft') ??
    plan.versions.find((v) => v.status === 'published') ??
    plan.versions[0]!;
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMessage(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['plans'] });
      setMessage({ tone: 'success', text: ok });
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err) });
    }
  };
  const hasDraft = plan.versions.some((v) => v.status === 'draft');
  return (
    <>
      <PageHeader
        title={plan.name}
        description={`${plan.code} · ${plan.isPublic ? 'public' : 'private'} · ${plan.status}`}
        actions={
          canEdit && (
            <div className="flex gap-2">
              {!hasDraft && (
                <Button
                  variant="secondary"
                  onClick={() =>
                    void act(
                      () => api.post(`/api/v1/platform/plans/${plan.id}/versions`),
                      'Draft version created.',
                    )
                  }
                >
                  New draft version
                </Button>
              )}
              <Button
                variant="ghost"
                onClick={() =>
                  void act(
                    () =>
                      api.patch(
                        `/api/v1/platform/plans/${plan.id}`,
                        { status: plan.status === 'active' ? 'retired' : 'active' },
                        plan.version,
                      ),
                    plan.status === 'active'
                      ? 'Plan retired; existing subscribers keep it.'
                      : 'Plan reactivated.',
                  )
                }
              >
                {plan.status === 'active' ? 'Retire plan' : 'Reactivate plan'}
              </Button>
            </div>
          )
        }
      />
      <div className="space-y-6">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        <nav aria-label="Versions" className="flex flex-wrap gap-2">
          {plan.versions.map((v) => (
            <Button
              key={v.id}
              variant={v.id === version.id ? 'primary' : 'secondary'}
              onClick={() => setSelected(v.id)}
            >
              v{v.number} · {v.status}
            </Button>
          ))}
        </nav>
        <VersionPanel
          key={version.id}
          version={version}
          canEdit={canEdit}
          onChanged={(text) => act(async () => undefined, text)}
        />
      </div>
    </>
  );
}

function VersionPanel({
  version: v,
  canEdit,
  onChanged,
}: {
  version: PlanVersion;
  canEdit: boolean;
  onChanged: (text: string) => Promise<void>;
}) {
  const api = useApi();
  const [error, setError] = useState('');
  const [grace, setGrace] = useState(String(v.graceDays));
  const [restricted, setRestricted] = useState(String(v.restrictedDays));
  const draft = v.status === 'draft';
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setError('');
    try {
      await fn();
      await onChanged(ok);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <>
      {error && <Alert>{error}</Alert>}
      <Card title={`Version ${v.number}`} actions={<Badge tone={versionTone[v.status]}>{v.status}</Badge>}>
        <p className="text-sm text-slate-600">
          {draft
            ? 'Drafts can be edited. Publishing makes this the version new customers get; the previous published version is retired and its subscribers keep it until they change plan.'
            : `Published versions are immutable. ${v.subscriberCount} subscriber(s) on this version.`}
        </p>
        <div className="mt-4 grid max-w-xl items-end gap-3 sm:grid-cols-3">
          <Field label="Grace days (overdue, full access)">
            {(p) => (
              <Input
                {...p}
                type="number"
                value={grace}
                disabled={!draft || !canEdit}
                onChange={(e) => setGrace(e.target.value)}
              />
            )}
          </Field>
          <Field label="Restricted days (read-only)">
            {(p) => (
              <Input
                {...p}
                type="number"
                value={restricted}
                disabled={!draft || !canEdit}
                onChange={(e) => setRestricted(e.target.value)}
              />
            )}
          </Field>
          {draft && canEdit && (
            <Button
              variant="secondary"
              onClick={() =>
                void run(
                  () =>
                    api.patch(
                      `/api/v1/platform/plan-versions/${v.id}`,
                      { graceDays: Number(grace), restrictedDays: Number(restricted) },
                      v.version,
                    ),
                  'Version updated.',
                )
              }
            >
              Save
            </Button>
          )}
        </div>
        {draft && canEdit && (
          <div className="mt-4">
            <Button
              onClick={() =>
                void run(
                  () =>
                    api.post(`/api/v1/platform/plan-versions/${v.id}/publish`, {}, { version: v.version }),
                  `Version ${v.number} published.`,
                )
              }
            >
              Publish version {v.number}
            </Button>
          </div>
        )}
      </Card>
      <Card title="Prices">
        <PriceEditor
          prices={v.prices}
          readOnly={!canEdit || v.status === 'retired'}
          onAdd={(p) =>
            run(() => api.post(`/api/v1/platform/plan-versions/${v.id}/prices`, p), 'Price added.')
          }
        />
      </Card>
      <Card title="Limits and features">
        <EntitlementEditor
          value={v.entitlements}
          mode="plan"
          readOnly={!draft || !canEdit}
          onSave={async (next) => {
            await api.put(`/api/v1/platform/plan-versions/${v.id}/entitlements`, next);
            await onChanged('Entitlements saved.');
          }}
        />
      </Card>
    </>
  );
}
