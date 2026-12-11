import {
  Branch,
  branchTypeSchema,
  departmentKindSchema,
  createBranchSchema,
  createDepartmentSchema,
  Department,
  updateBranchSchema,
} from '@hms/contracts';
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
  Select,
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
import { optionLabel, useBranches, useDepartments, useHospitals, useMasterOptions } from '../lib/data';
import { BranchScheduleCards } from './branch-schedule';
import { formatAddress } from './common';
import { ActiveToggle } from './status-actions';

const TYPES = branchTypeSchema.options;
const typeLabel = (t: string) => t.replace('_', ' ').replace(/^./, (c) => c.toUpperCase());

export function BranchesPage() {
  const access = useAccess();
  const { me } = useAuth();
  const [hospitalId, setHospitalId] = useState('');
  const hospitals = useHospitals();
  const branches = useBranches(hospitalId || undefined);
  const [open, setOpen] = useState(false);
  const tenantId = me!.workplace!.tenantId!;
  const creatable = (hospitals.data?.data ?? []).filter(
    (h) => h.isActive && access.can('branch:create', { organizationId: tenantId, hospitalId: h.id }),
  );
  const hospitalName = (id: string) => hospitals.data?.data.find((h) => h.id === id)?.name ?? '—';
  return (
    <>
      <PageHeader
        title="Branches"
        description="Physical locations. A clinic is a branch of type Clinic."
        actions={creatable.length > 0 && <Button onClick={() => setOpen(true)}>Add branch</Button>}
      />
      <Card>
        <div className="mb-4 max-w-xs">
          <Field label="Hospital">
            {(p) => (
              <Select {...p} value={hospitalId} onChange={(e) => setHospitalId(e.target.value)}>
                <option value="">All hospitals</option>
                {hospitals.data?.data.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {branches.isLoading ? (
          <Loading />
        ) : (
          <Table
            rows={branches.data?.data ?? []}
            rowKey={(b) => b.id}
            columns={[
              { header: 'Code', cell: (b) => <span className="font-mono">{b.code}</span> },
              {
                header: 'Name',
                cell: (b) => (
                  <Link
                    to="/branches/$id"
                    params={{ id: b.id }}
                    className="font-medium text-teal-700 hover:underline"
                  >
                    {b.name}
                  </Link>
                ),
              },
              { header: 'Type', cell: (b) => typeLabel(b.type) },
              { header: 'Hospital', cell: (b) => hospitalName(b.hospitalId) },
              { header: 'Status', cell: (b) => <StatusBadge active={b.isActive} /> },
            ]}
          />
        )}
      </Card>
      <Dialog open={open} title="Add branch" onClose={() => setOpen(false)}>
        <BranchCreateForm hospitals={creatable} onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function BranchCreateForm({
  hospitals,
  onDone,
}: {
  hospitals: { id: string; name: string }[];
  onDone: () => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const form = useZodForm(createBranchSchema, {
    defaultValues: { hospitalId: hospitals[0]?.id ?? '', code: '', name: '', type: 'clinic' },
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={form.handleSubmit(async (v) => {
        try {
          const b = await api.post<Branch>('/api/v1/branches', v);
          await qc.invalidateQueries({ queryKey: ['branches'] });
          onDone();
          void navigate({ to: '/branches/$id', params: { id: b.id } });
        } catch (err) {
          setError(applyServerErrors(err, form as never));
        }
      })}
    >
      {error && <Alert>{error}</Alert>}
      <Field label="Hospital" error={form.formState.errors.hospitalId?.message}>
        {(p) => (
          <Select {...p} {...form.register('hospitalId')}>
            {hospitals.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Code" error={form.formState.errors.code?.message}>
          {(p) => <Input {...p} {...form.register('code')} />}
        </Field>
        <Field label="Name" error={form.formState.errors.name?.message}>
          {(p) => <Input {...p} {...form.register('name')} />}
        </Field>
        <Field label="Type" error={form.formState.errors.type?.message}>
          {(p) => (
            <Select {...p} {...form.register('type')}>
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {typeLabel(t)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Contact phone (optional)" error={form.formState.errors.contactPhone?.message}>
          {(p) => <Input {...p} {...form.register('contactPhone')} type="tel" />}
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={form.formState.isSubmitting}>
          Add branch
        </Button>
      </div>
    </form>
  );
}

export function BranchDetailPage({ id }: { id: string }) {
  const api = useApi();
  const access = useAccess();
  const { me } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [addDept, setAddDept] = useState(false);
  const [error, setError] = useState('');
  const branch = useQuery({
    queryKey: ['branch', id],
    queryFn: () => api.get<Branch>(`/api/v1/branches/${id}`),
  });
  const departments = useDepartments(id);
  const form = useZodForm(updateBranchSchema, { emptyAs: 'null' });
  if (branch.isError) return <Alert>Branch not found.</Alert>;
  if (!branch.data) return <Loading />;
  const b = branch.data;
  const chain = { organizationId: me!.workplace!.tenantId!, hospitalId: b.hospitalId, branchId: b.id };
  const canEdit = access.can('branch:edit', chain);
  const canAddDept = b.isActive && access.can('department:create', chain);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['branch', id] });
    void qc.invalidateQueries({ queryKey: ['branches'] });
  };
  return (
    <>
      <PageHeader
        title={b.name}
        description={`${typeLabel(b.type)} · ${b.code}`}
        actions={
          canEdit && (
            <>
              {!editing && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    form.reset({
                      name: b.name,
                      type: b.type,
                      registrationNumber: b.registrationNumber,
                      hfrId: b.hfrId,
                      contactPhone: b.contactPhone,
                    });
                    setEditing(true);
                  }}
                >
                  Edit
                </Button>
              )}
              <ActiveToggle
                path={`/api/v1/branches/${b.id}`}
                active={b.isActive}
                version={b.version}
                noun="branch"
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
                  await api.patch(`/api/v1/branches/${b.id}`, v, b.version);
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
                <Field label="Type" error={form.formState.errors.type?.message}>
                  {(p) => (
                    <Select {...p} {...form.register('type')}>
                      {TYPES.map((t) => (
                        <option key={t} value={t}>
                          {typeLabel(t)}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Registration number" error={form.formState.errors.registrationNumber?.message}>
                  {(p) => <Input {...p} {...form.register('registrationNumber')} />}
                </Field>
                <Field label="ABDM facility ID (HFR)" error={form.formState.errors.hfrId?.message}>
                  {(p) => <Input {...p} {...form.register('hfrId')} />}
                </Field>
                <Field label="Contact phone" error={form.formState.errors.contactPhone?.message}>
                  {(p) => <Input {...p} {...form.register('contactPhone')} type="tel" />}
                </Field>
                {form.watch('type') !== b.type && (
                  <Field
                    label="Reason for the type change"
                    hint="Required. The change and reason are kept in the audit log."
                    error={form.formState.errors.reason?.message}
                  >
                    {(p) => <Input {...p} {...form.register('reason', { shouldUnregister: true })} />}
                  </Field>
                )}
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
                ['Status', <StatusBadge key="s" active={b.isActive} />],
                ['Registration number', b.registrationNumber],
                ['ABDM facility ID (HFR)', b.hfrId],
                ['Contact phone', b.contactPhone],
                ['Address', formatAddress(b.address)],
              ]}
            />
          )}
        </Card>
        <BranchScheduleCards branchId={b.id} canEdit={b.isActive && access.can('schedule:edit', chain)} />
        <Card
          title="Departments"
          actions={
            canAddDept && (
              <Button variant="secondary" onClick={() => setAddDept(true)}>
                Add department
              </Button>
            )
          }
        >
          <DepartmentTable rows={departments.data?.data ?? []} />
        </Card>
      </div>
      <Dialog open={addDept} title="Add department" onClose={() => setAddDept(false)}>
        <DepartmentCreateForm branchId={b.id} onDone={() => setAddDept(false)} />
      </Dialog>
    </>
  );
}

export function DepartmentTable({
  rows,
  branchName,
}: {
  rows: Department[];
  branchName?: (id: string) => string;
}) {
  const specialties = useMasterOptions('specialties');
  const specialtyName = (id: string | null) => {
    const sp = specialties.data?.data.find((x) => x.id === id);
    return sp ? sp.name : '—';
  };
  return (
    <Table
      rows={rows}
      rowKey={(d) => d.id}
      empty="No departments yet."
      columns={[
        { header: 'Code', cell: (d) => <span className="font-mono">{d.code}</span> },
        { header: 'Name', cell: (d) => d.name },
        { header: 'Kind', cell: (d) => typeLabel(d.kind) },
        { header: 'Specialty', cell: (d) => specialtyName(d.specialtyId) },
        ...(branchName ? [{ header: 'Branch', cell: (d: Department) => branchName(d.branchId) }] : []),
        { header: 'Status', cell: (d) => <StatusBadge active={d.isActive} /> },
      ]}
    />
  );
}

export function DepartmentCreateForm({
  branchId,
  branches,
  onDone,
}: {
  branchId?: string;
  branches?: Branch[];
  onDone: () => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const specialties = useMasterOptions('specialties');
  const form = useZodForm(createDepartmentSchema, {
    defaultValues: { branchId: branchId ?? branches?.[0]?.id ?? '', code: '', name: '', kind: 'clinical' },
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={form.handleSubmit(async (v) => {
        try {
          await api.post('/api/v1/departments', v);
          await qc.invalidateQueries({ queryKey: ['departments'] });
          onDone();
        } catch (err) {
          setError(applyServerErrors(err, form as never));
        }
      })}
    >
      {error && <Alert>{error}</Alert>}
      {branches && (
        <Field label="Branch" error={form.formState.errors.branchId?.message}>
          {(p) => (
            <Select {...p} {...form.register('branchId')}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Code" hint="e.g. GEN, PED" error={form.formState.errors.code?.message}>
          {(p) => <Input {...p} {...form.register('code')} />}
        </Field>
        <Field label="Name" error={form.formState.errors.name?.message}>
          {(p) => <Input {...p} {...form.register('name')} />}
        </Field>
        <Field label="Kind" error={form.formState.errors.kind?.message}>
          {(p) => (
            <Select {...p} {...form.register('kind')}>
              {departmentKindSchema.options.map((k) => (
                <option key={k} value={k}>
                  {typeLabel(k)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Specialty (optional)" error={form.formState.errors.specialtyId?.message}>
          {(p) => (
            <Select {...p} {...form.register('specialtyId')}>
              <option value="">None</option>
              {specialties.data?.data
                .filter((x) => x.isActive)
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {optionLabel(x)}
                  </option>
                ))}
            </Select>
          )}
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={form.formState.isSubmitting}>
          Add department
        </Button>
      </div>
    </form>
  );
}
