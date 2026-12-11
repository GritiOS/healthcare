import { createHospitalSchema, Hospital, updateHospitalSchema } from '@hms/contracts';
import {
  Alert,
  applyServerErrors,
  Button,
  Card,
  DescriptionList,
  Dialog,
  Field,
  Input,
  Loading,
  PageHeader,
  StatusBadge,
  Table,
  useAccess,
  useApi,
  useAuth,
  useZodForm,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useBranches, useHospitals } from '../lib/data';
import { formatAddress } from './common';
import { ActiveToggle } from './status-actions';

export function HospitalsPage() {
  const { me } = useAuth();
  const access = useAccess();
  const hospitals = useHospitals();
  const [open, setOpen] = useState(false);
  const canCreate = access.can('hospital:create', { organizationId: me!.workplace!.tenantId! });
  return (
    <>
      <PageHeader
        title="Hospitals"
        description="Each hospital can be a separate legal entity with its own GSTIN."
        actions={canCreate && <Button onClick={() => setOpen(true)}>Add hospital</Button>}
      />
      <Card>
        {hospitals.isLoading ? (
          <Loading />
        ) : (
          <Table
            rows={hospitals.data?.data ?? []}
            rowKey={(h) => h.id}
            columns={[
              { header: 'Code', cell: (h) => <span className="font-mono">{h.code}</span> },
              {
                header: 'Name',
                cell: (h) => (
                  <Link
                    to="/hospitals/$id"
                    params={{ id: h.id }}
                    className="font-medium text-teal-700 hover:underline"
                  >
                    {h.name}
                  </Link>
                ),
              },
              { header: 'Legal entity', cell: (h) => h.legalEntityName ?? '—' },
              { header: 'GSTIN', cell: (h) => h.gstin ?? '—' },
              { header: 'Status', cell: (h) => <StatusBadge active={h.isActive} /> },
            ]}
          />
        )}
      </Card>
      <Dialog open={open} title="Add hospital" onClose={() => setOpen(false)}>
        <HospitalCreateForm onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function HospitalCreateForm({ onDone }: { onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const form = useZodForm(createHospitalSchema, { defaultValues: { code: '', name: '' } });
  return (
    <form
      className="grid gap-4"
      onSubmit={form.handleSubmit(async (v) => {
        try {
          const h = await api.post<Hospital>('/api/v1/hospitals', v);
          await qc.invalidateQueries({ queryKey: ['hospitals'] });
          onDone();
          void navigate({ to: '/hospitals/$id', params: { id: h.id } });
        } catch (err) {
          setError(applyServerErrors(err, form as never));
        }
      })}
    >
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Code" hint="Short code, e.g. BLR" error={form.formState.errors.code?.message}>
          {(p) => <Input {...p} {...form.register('code')} />}
        </Field>
        <Field label="Name" error={form.formState.errors.name?.message}>
          {(p) => <Input {...p} {...form.register('name')} />}
        </Field>
        <Field label="Legal entity name (optional)" error={form.formState.errors.legalEntityName?.message}>
          {(p) => <Input {...p} {...form.register('legalEntityName')} />}
        </Field>
        <Field label="GSTIN (optional)" error={form.formState.errors.gstin?.message}>
          {(p) => <Input {...p} {...form.register('gstin')} />}
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={form.formState.isSubmitting}>
          Add hospital
        </Button>
      </div>
    </form>
  );
}

export function HospitalDetailPage({ id }: { id: string }) {
  const api = useApi();
  const access = useAccess();
  const { me } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const hospital = useQuery({
    queryKey: ['hospital', id],
    queryFn: () => api.get<Hospital>(`/api/v1/hospitals/${id}`),
  });
  const branches = useBranches(id);
  const form = useZodForm(updateHospitalSchema, { emptyAs: 'null' });
  if (hospital.isError) return <Alert>Hospital not found.</Alert>;
  if (!hospital.data) return <Loading />;
  const h = hospital.data;
  const canEdit = access.can('hospital:edit', { organizationId: me!.workplace!.tenantId!, hospitalId: h.id });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['hospital', id] });
    void qc.invalidateQueries({ queryKey: ['hospitals'] });
  };
  return (
    <>
      <PageHeader
        title={h.name}
        description={`Hospital ${h.code}`}
        actions={
          canEdit && (
            <>
              {!editing && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    form.reset({
                      name: h.name,
                      legalEntityName: h.legalEntityName,
                      gstin: h.gstin,
                      registrationNumber: h.registrationNumber,
                    });
                    setEditing(true);
                  }}
                >
                  Edit
                </Button>
              )}
              <ActiveToggle
                path={`/api/v1/hospitals/${h.id}`}
                active={h.isActive}
                version={h.version}
                noun="hospital"
                onDone={refresh}
              />
            </>
          )
        }
      />
      <div className="space-y-6">
        <Card>
          {editing ? (
            <form
              className="grid gap-4"
              onSubmit={form.handleSubmit(async (v) => {
                try {
                  await api.patch(`/api/v1/hospitals/${h.id}`, v, h.version);
                  refresh();
                  setEditing(false);
                } catch (err) {
                  setError(applyServerErrors(err, form as never));
                }
              })}
            >
              {error && <Alert>{error}</Alert>}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name" error={form.formState.errors.name?.message}>
                  {(p) => <Input {...p} {...form.register('name')} />}
                </Field>
                <Field label="Legal entity name" error={form.formState.errors.legalEntityName?.message}>
                  {(p) => <Input {...p} {...form.register('legalEntityName')} />}
                </Field>
                <Field label="GSTIN" error={form.formState.errors.gstin?.message}>
                  {(p) => <Input {...p} {...form.register('gstin')} />}
                </Field>
                <Field label="Registration number" error={form.formState.errors.registrationNumber?.message}>
                  {(p) => <Input {...p} {...form.register('registrationNumber')} />}
                </Field>
              </div>
              <div className="flex gap-2">
                <Button type="submit" busy={form.formState.isSubmitting}>
                  Save
                </Button>
                <Button variant="secondary" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <DescriptionList
              items={[
                ['Status', <StatusBadge key="s" active={h.isActive} />],
                ['Legal entity', h.legalEntityName],
                ['GSTIN', h.gstin],
                ['Registration number', h.registrationNumber],
                ['Contact', [h.contactEmail, h.contactPhone].filter(Boolean).join(' · ') || null],
                ['Address', formatAddress(h.address)],
              ]}
            />
          )}
        </Card>
        <Card title="Branches">
          <Table
            rows={branches.data?.data ?? []}
            rowKey={(b) => b.id}
            columns={[
              { header: 'Code', cell: (b) => <span className="font-mono">{b.code}</span> },
              {
                header: 'Name',
                cell: (b) => (
                  <Link to="/branches/$id" params={{ id: b.id }} className="text-teal-700 hover:underline">
                    {b.name}
                  </Link>
                ),
              },
              { header: 'Type', cell: (b) => b.type.replace('_', ' ') },
              { header: 'Status', cell: (b) => <StatusBadge active={b.isActive} /> },
            ]}
          />
        </Card>
      </div>
    </>
  );
}
