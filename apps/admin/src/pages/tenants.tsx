import { branchTypeSchema, customerCategorySchema, registerTenantSchema, Tenant } from '@hms/contracts';
import {
  Alert,
  applyServerErrors,
  Badge,
  Button,
  Card,
  DescriptionList,
  Dialog,
  errorMessage,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  useAccess,
  useApi,
  useZodForm,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { TenantSubscriptionPanel } from './tenant-subscription';

const statusTone = { active: 'success', suspended: 'warning', deactivated: 'neutral' } as const;
const label = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export function TenantsPage() {
  const api = useApi();
  const access = useAccess();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState(false);
  const tenants = useQuery({
    queryKey: ['tenants', search, status],
    queryFn: () =>
      api.get<{ data: Tenant[] }>('/api/v1/platform/tenants', {
        limit: 200,
        search: search || undefined,
        status: status || undefined,
      }),
  });
  return (
    <>
      <PageHeader
        title="Tenants"
        description="Organizations using the platform. Platform staff cannot see tenant records without approved support access."
        actions={
          access.has('platform.tenant:create') && (
            <Button onClick={() => setOpen(true)}>Register organization</Button>
          )
        }
      />
      <Card>
        <div className="mb-4 grid gap-4 sm:grid-cols-3">
          <Field label="Search">
            {(p) => (
              <Input
                {...p}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Name or slug"
              />
            )}
          </Field>
          <Field label="Status">
            {(p) => (
              <Select {...p} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
                <option value="deactivated">Deactivated</option>
              </Select>
            )}
          </Field>
        </div>
        {tenants.isLoading ? (
          <Loading />
        ) : (
          <Table
            rows={tenants.data?.data ?? []}
            rowKey={(t) => t.id}
            columns={[
              {
                header: 'Organization',
                cell: (t) => (
                  <Link
                    to="/tenants/$id"
                    params={{ id: t.id }}
                    className="font-medium text-teal-700 hover:underline"
                  >
                    {t.displayName}
                  </Link>
                ),
              },
              { header: 'Slug', cell: (t) => <span className="font-mono">{t.slug}</span> },
              { header: 'Category', cell: (t) => label(t.customerCategory) },
              { header: 'Status', cell: (t) => <Badge tone={statusTone[t.status]}>{t.status}</Badge> },
              { header: 'Registered', cell: (t) => new Date(t.createdAt).toLocaleDateString() },
            ]}
          />
        )}
      </Card>
      <Dialog open={open} title="Register organization" onClose={() => setOpen(false)} wide>
        <RegisterForm onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function RegisterForm({ onDone }: { onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const form = useZodForm(registerTenantSchema, {
    defaultValues: {
      slug: '',
      customerCategory: 'small_clinic',
      organization: {
        legalName: '',
        displayName: '',
        contactEmail: '',
        contactPhone: '',
        address: { line1: '', city: '', state: '', postalCode: '', country: 'IN' },
      },
      hospital: { code: '', name: '' },
      branch: { code: '', name: '', type: 'clinic' },
      owner: { name: '', email: '' },
    },
  });
  const e = form.formState.errors;
  return (
    <form
      className="grid max-h-[75vh] gap-4 overflow-y-auto"
      onSubmit={form.handleSubmit(async (v) => {
        try {
          const t = await api.post<Tenant>('/api/v1/platform/tenants', v, {
            idempotencyKey: crypto.randomUUID(),
          });
          await qc.invalidateQueries({ queryKey: ['tenants'] });
          onDone();
          void navigate({ to: '/tenants/$id', params: { id: t.id } });
        } catch (err) {
          setError(applyServerErrors(err, form as never));
        }
      })}
    >
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Slug" hint="Lowercase, used in links" error={e.slug?.message}>
          {(p) => <Input {...p} {...form.register('slug')} />}
        </Field>
        <Field label="Customer category" error={e.customerCategory?.message}>
          {(p) => (
            <Select {...p} {...form.register('customerCategory')}>
              {customerCategorySchema.options.map((c) => (
                <option key={c} value={c}>
                  {label(c)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Legal name" error={e.organization?.legalName?.message}>
          {(p) => <Input {...p} {...form.register('organization.legalName')} />}
        </Field>
        <Field label="Display name" error={e.organization?.displayName?.message}>
          {(p) => <Input {...p} {...form.register('organization.displayName')} />}
        </Field>
        <Field label="Contact email" error={e.organization?.contactEmail?.message}>
          {(p) => <Input {...p} {...form.register('organization.contactEmail')} type="email" />}
        </Field>
        <Field label="Contact phone" hint="+91…" error={e.organization?.contactPhone?.message}>
          {(p) => <Input {...p} {...form.register('organization.contactPhone')} type="tel" />}
        </Field>
        <Field label="Address line 1" error={e.organization?.address?.line1?.message}>
          {(p) => <Input {...p} {...form.register('organization.address.line1')} />}
        </Field>
        <Field label="City" error={e.organization?.address?.city?.message}>
          {(p) => <Input {...p} {...form.register('organization.address.city')} />}
        </Field>
        <Field label="State" error={e.organization?.address?.state?.message}>
          {(p) => <Input {...p} {...form.register('organization.address.state')} />}
        </Field>
        <Field label="PIN code" error={e.organization?.address?.postalCode?.message}>
          {(p) => <Input {...p} {...form.register('organization.address.postalCode')} />}
        </Field>
      </div>
      <h3 className="text-sm font-semibold text-slate-800">First hospital and branch</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Hospital code" error={e.hospital?.code?.message}>
          {(p) => <Input {...p} {...form.register('hospital.code')} />}
        </Field>
        <Field label="Hospital name" error={e.hospital?.name?.message}>
          {(p) => <Input {...p} {...form.register('hospital.name')} />}
        </Field>
        <Field label="Branch code" error={e.branch?.code?.message}>
          {(p) => <Input {...p} {...form.register('branch.code')} />}
        </Field>
        <Field label="Branch name" error={e.branch?.name?.message}>
          {(p) => <Input {...p} {...form.register('branch.name')} />}
        </Field>
        <Field label="Branch type" error={e.branch?.type?.message}>
          {(p) => (
            <Select {...p} {...form.register('branch.type')}>
              {branchTypeSchema.options.map((t) => (
                <option key={t} value={t}>
                  {label(t)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <h3 className="text-sm font-semibold text-slate-800">Owner (receives an invitation email)</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Owner name" error={e.owner?.name?.message}>
          {(p) => <Input {...p} {...form.register('owner.name')} />}
        </Field>
        <Field label="Owner email" error={e.owner?.email?.message}>
          {(p) => <Input {...p} {...form.register('owner.email')} type="email" />}
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={form.formState.isSubmitting}>
          Register
        </Button>
      </div>
    </form>
  );
}

export function TenantDetailPage({ id }: { id: string }) {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState(60);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const tenant = useQuery({
    queryKey: ['tenant', id],
    queryFn: () => api.get<Tenant>(`/api/v1/platform/tenants/${id}`),
  });
  if (tenant.isError) return <Alert>Tenant not found.</Alert>;
  if (!tenant.data) return <Loading />;
  const t = tenant.data;
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMessage(null);
    try {
      await fn();
      setReason('');
      await qc.invalidateQueries({ queryKey: ['tenant', id] });
      await qc.invalidateQueries({ queryKey: ['tenants'] });
      setMessage({ tone: 'success', text: ok });
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err) });
    }
  };
  const status = (action: 'suspend' | 'reactivate' | 'deactivate') =>
    act(
      () => api.post(`/api/v1/platform/tenants/${t.id}/${action}`, { reason }, { version: t.version }),
      `Tenant ${action === 'reactivate' ? 'reactivated' : `${action}ed`}.`,
    );
  return (
    <>
      <PageHeader
        title={t.displayName}
        description={t.slug}
        actions={<Badge tone={statusTone[t.status]}>{t.status}</Badge>}
      />
      <div className="space-y-6">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        <Card>
          <DescriptionList
            items={[
              ['Category', label(t.customerCategory)],
              ['Status reason', t.statusReason],
              ['Status changed', t.statusChangedAt ? new Date(t.statusChangedAt).toLocaleString() : null],
              ['Registered', new Date(t.createdAt).toLocaleString()],
              [
                'Tenant ID',
                <span key="id" className="font-mono text-xs">
                  {t.id}
                </span>,
              ],
            ]}
          />
        </Card>
        {access.has('platform.subscription:view') && <TenantSubscriptionPanel tenantId={t.id} />}
        {access.has('platform.tenant:status') && (
          <Card title="Status">
            <div className="grid max-w-xl gap-3">
              <p className="text-sm text-slate-600">
                Suspending or deactivating never deletes data. Users of the organization lose access until it
                is reactivated.
              </p>
              <Field label="Reason (required)">
                {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
              </Field>
              <div className="flex flex-wrap gap-2">
                {t.status === 'active' && (
                  <Button
                    variant="secondary"
                    disabled={reason.trim().length < 3}
                    onClick={() => void status('suspend')}
                  >
                    Suspend
                  </Button>
                )}
                {t.status !== 'active' && (
                  <Button disabled={reason.trim().length < 3} onClick={() => void status('reactivate')}>
                    Reactivate
                  </Button>
                )}
                {t.status !== 'deactivated' && (
                  <Button
                    variant="danger"
                    disabled={reason.trim().length < 3}
                    onClick={() => void status('deactivate')}
                  >
                    Deactivate
                  </Button>
                )}
              </div>
            </div>
          </Card>
        )}
        {access.has('platform.support:request') && t.status === 'active' && (
          <Card title="Request support access">
            <div className="grid max-w-xl gap-3">
              <p className="text-sm text-slate-600">
                The organization's owner or administrator must approve. Access is read-only and audited.
              </p>
              <Field label="Reason (ticket or purpose)">
                {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
              </Field>
              <Field label="Duration">
                {(p) => (
                  <Select {...p} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
                    {[30, 60, 120, 240, 480].map((m) => (
                      <option key={m} value={m}>
                        {m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <div>
                <Button
                  variant="secondary"
                  disabled={reason.trim().length < 3}
                  onClick={() =>
                    void act(
                      () =>
                        api.post(`/api/v1/platform/tenants/${t.id}/support-access`, {
                          reason,
                          durationMinutes: minutes,
                        }),
                      'Request sent to the organization.',
                    )
                  }
                >
                  Send request
                </Button>
              </div>
            </div>
          </Card>
        )}
      </div>
    </>
  );
}
