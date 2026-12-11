import { inviteUserSchema, Member, ScopeTypeName } from '@hms/contracts';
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
  useAuth,
  useZodForm,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useFieldArray } from 'react-hook-form';
import { scopeLabel, useBranches, useDepartments, useHospitals, useMembers, useRoles } from '../lib/data';

const statusTone = { active: 'success', invited: 'info', suspended: 'warning' } as const;

export function UsersPage() {
  const access = useAccess();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const members = useMembers({ search: search || undefined, status: status || undefined });
  const [open, setOpen] = useState(false);
  return (
    <>
      <PageHeader
        title="Users"
        description="Staff with access to this organization. One person can work in several organizations with one login."
        actions={access.has('user:create') && <Button onClick={() => setOpen(true)}>Invite user</Button>}
      />
      <Card>
        <div className="mb-4 grid gap-4 sm:grid-cols-3">
          <Field label="Search">
            {(p) => (
              <Input
                {...p}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Name or email"
              />
            )}
          </Field>
          <Field label="Status">
            {(p) => (
              <Select {...p} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All</option>
                <option value="active">Active</option>
                <option value="invited">Invited</option>
                <option value="suspended">Suspended</option>
              </Select>
            )}
          </Field>
        </div>
        {members.isLoading ? (
          <Loading />
        ) : (
          <Table
            rows={members.data?.data ?? []}
            rowKey={(m) => m.id}
            columns={[
              {
                header: 'Name',
                cell: (m) => (
                  <Link
                    to="/users/$id"
                    params={{ id: m.id }}
                    className="font-medium text-teal-700 hover:underline"
                  >
                    {m.name}
                  </Link>
                ),
              },
              { header: 'Email', cell: (m) => m.email },
              {
                header: 'Roles',
                cell: (m) => m.assignments.map((a) => `${a.roleName} (${a.scopeName})`).join(', '),
              },
              { header: 'Status', cell: (m) => <Badge tone={statusTone[m.status]}>{m.status}</Badge> },
            ]}
          />
        )}
      </Card>
      <Dialog open={open} title="Invite user" onClose={() => setOpen(false)} wide>
        <InviteForm onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

/** Role + scope picker rows. Only scopes the caller manages are offered; the API re-checks everything. */
function useScopeOptions() {
  const { me } = useAuth();
  const access = useAccess();
  const hospitals = useHospitals();
  const branches = useBranches();
  const departments = useDepartments();
  const tenantId = me!.workplace!.tenantId!;
  const branchOf = (id: string) => branches.data?.data.find((b) => b.id === id);
  return (type: ScopeTypeName) => {
    if (type === 'organization')
      return access.can('user:edit', { organizationId: tenantId })
        ? [{ id: '', name: 'Whole organization' }]
        : [];
    if (type === 'hospital')
      return (hospitals.data?.data ?? []).filter((h) =>
        access.can('user:edit', { organizationId: tenantId, hospitalId: h.id }),
      );
    if (type === 'branch')
      return (branches.data?.data ?? []).filter((b) =>
        access.can('user:edit', { organizationId: tenantId, hospitalId: b.hospitalId, branchId: b.id }),
      );
    return (departments.data?.data ?? []).filter((d) => {
      const b = branchOf(d.branchId);
      return access.can('user:edit', {
        organizationId: tenantId,
        hospitalId: b?.hospitalId,
        branchId: d.branchId,
        departmentId: d.id,
      });
    });
  };
}

function InviteForm({ onDone }: { onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const roles = useRoles();
  const options = useScopeOptions();
  const [error, setError] = useState('');
  const form = useZodForm(inviteUserSchema, {
    defaultValues: {
      email: '',
      name: '',
      isPrescriber: false,
      roles: [{ roleId: '', scopeType: 'branch', scopeId: undefined }],
    },
  });
  const rows = useFieldArray({ control: form.control, name: 'roles' });
  return (
    <form
      className="grid gap-4"
      onSubmit={form.handleSubmit(async (v) => {
        try {
          await api.post('/api/v1/users/invitations', {
            ...v,
            roles: v.roles.map((r) => ({
              ...r,
              scopeId: r.scopeType === 'organization' ? undefined : r.scopeId,
            })),
          });
          await qc.invalidateQueries({ queryKey: ['users'] });
          onDone();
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
        <Field label="Email" error={form.formState.errors.email?.message}>
          {(p) => <Input {...p} {...form.register('email')} type="email" />}
        </Field>
        <Field label="Designation (optional)">
          {(p) => (
            <Input {...p} {...form.register('designation', { setValueAs: (v: string) => v || undefined })} />
          )}
        </Field>
        <label className="mt-6 inline-flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4" {...form.register('isPrescriber')} /> Doctor who
          prescribes
        </label>
      </div>
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-slate-800">Roles</legend>
        {rows.fields.map((row, i) => {
          const type = form.watch(`roles.${i}.scopeType`);
          return (
            <div key={row.id} className="grid gap-2 sm:grid-cols-[1fr_9rem_1fr_auto] sm:items-end">
              <Field label="Role" error={form.formState.errors.roles?.[i]?.roleId?.message}>
                {(p) => (
                  <Select {...p} {...form.register(`roles.${i}.roleId`)}>
                    <option value="">Choose…</option>
                    {roles.data?.data.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Level">
                {(p) => (
                  <Select {...p} {...form.register(`roles.${i}.scopeType`)}>
                    {(['organization', 'hospital', 'branch', 'department'] as const).map((s) => (
                      <option key={s} value={s}>
                        {scopeLabel[s]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Where" error={form.formState.errors.roles?.[i]?.scopeId?.message}>
                {(p) => (
                  <Select
                    {...p}
                    {...form.register(`roles.${i}.scopeId`, { setValueAs: (v: string) => v || undefined })}
                    disabled={type === 'organization'}
                  >
                    <option value="">{type === 'organization' ? 'Whole organization' : 'Choose…'}</option>
                    {type !== 'organization' &&
                      options(type).map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <Button variant="ghost" disabled={rows.fields.length === 1} onClick={() => rows.remove(i)}>
                Remove
              </Button>
            </div>
          );
        })}
        <Button
          variant="secondary"
          onClick={() => rows.append({ roleId: '', scopeType: 'branch', scopeId: undefined })}
        >
          Add another role
        </Button>
      </fieldset>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={form.formState.isSubmitting}>
          Send invitation
        </Button>
      </div>
    </form>
  );
}

export function UserDetailPage({ id }: { id: string }) {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const roles = useRoles();
  const options = useScopeOptions();
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [reason, setReason] = useState('');
  const [newRole, setNewRole] = useState<{ roleId: string; scopeType: ScopeTypeName; scopeId: string }>({
    roleId: '',
    scopeType: 'branch',
    scopeId: '',
  });
  const member = useQuery({ queryKey: ['user', id], queryFn: () => api.get<Member>(`/api/v1/users/${id}`) });
  if (member.isError) return <Alert>User not found.</Alert>;
  if (!member.data) return <Loading />;
  const m = member.data;
  const canEdit = access.has('user:edit');
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMessage(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['user', id] });
      await qc.invalidateQueries({ queryKey: ['users'] });
      setMessage({ tone: 'success', text: ok });
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err) });
    }
  };
  return (
    <>
      <PageHeader
        title={m.name}
        description={m.email}
        actions={<Badge tone={statusTone[m.status]}>{m.status}</Badge>}
      />
      <div className="space-y-6">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        <Card title="Profile">
          <DescriptionList
            items={[
              ['Designation', m.designation],
              ['Employee code', m.employeeCode],
              ['Prescriber', m.isPrescriber ? 'Yes' : 'No'],
              ['Joined', m.joinedAt ? new Date(m.joinedAt).toLocaleDateString() : 'Invitation pending'],
              ['Status note', m.statusReason],
            ]}
          />
        </Card>
        <Card title="Roles">
          <Table
            rows={m.assignments}
            rowKey={(a) => a.id}
            columns={[
              { header: 'Role', cell: (a) => a.roleName },
              { header: 'Applies to', cell: (a) => `${scopeLabel[a.scopeType]}: ${a.scopeName}` },
              {
                header: '',
                cell: (a) =>
                  canEdit && (
                    <Button
                      variant="ghost"
                      onClick={() =>
                        void act(
                          () => api.del(`/api/v1/users/${m.id}/role-assignments/${a.id}`),
                          'Role removed.',
                        )
                      }
                    >
                      Remove
                    </Button>
                  ),
              },
            ]}
          />
          {canEdit && (
            <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_9rem_1fr_auto] sm:items-end">
              <Field label="Add role">
                {(p) => (
                  <Select
                    {...p}
                    value={newRole.roleId}
                    onChange={(e) => setNewRole({ ...newRole, roleId: e.target.value })}
                  >
                    <option value="">Choose…</option>
                    {roles.data?.data.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Level">
                {(p) => (
                  <Select
                    {...p}
                    value={newRole.scopeType}
                    onChange={(e) =>
                      setNewRole({ ...newRole, scopeType: e.target.value as ScopeTypeName, scopeId: '' })
                    }
                  >
                    {(['organization', 'hospital', 'branch', 'department'] as const).map((s) => (
                      <option key={s} value={s}>
                        {scopeLabel[s]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Where">
                {(p) => (
                  <Select
                    {...p}
                    value={newRole.scopeId}
                    disabled={newRole.scopeType === 'organization'}
                    onChange={(e) => setNewRole({ ...newRole, scopeId: e.target.value })}
                  >
                    <option value="">
                      {newRole.scopeType === 'organization' ? 'Whole organization' : 'Choose…'}
                    </option>
                    {newRole.scopeType !== 'organization' &&
                      options(newRole.scopeType).map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <Button
                variant="secondary"
                disabled={!newRole.roleId || (newRole.scopeType !== 'organization' && !newRole.scopeId)}
                onClick={() =>
                  void act(
                    () =>
                      api.post(`/api/v1/users/${m.id}/role-assignments`, {
                        roleId: newRole.roleId,
                        scopeType: newRole.scopeType,
                        ...(newRole.scopeType === 'organization' ? {} : { scopeId: newRole.scopeId }),
                      }),
                    'Role added.',
                  )
                }
              >
                Add
              </Button>
            </div>
          )}
        </Card>
        {canEdit && (
          <Card title="Access">
            <div className="grid max-w-xl gap-3">
              {m.status === 'invited' && (
                <div>
                  <Button
                    variant="secondary"
                    onClick={() =>
                      void act(() => api.post(`/api/v1/users/${m.id}/invitations`), 'Invitation sent again.')
                    }
                  >
                    Re-send invitation
                  </Button>
                </div>
              )}
              <Field label="Reason (required)">
                {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
              </Field>
              <div>
                {m.status === 'suspended' ? (
                  <Button
                    disabled={reason.trim().length < 3}
                    onClick={() =>
                      void act(
                        () =>
                          api.post(`/api/v1/users/${m.id}/reactivate`, { reason }, { version: m.version }),
                        'User reactivated.',
                      )
                    }
                  >
                    Reactivate
                  </Button>
                ) : (
                  <Button
                    variant="danger"
                    disabled={reason.trim().length < 3}
                    onClick={() =>
                      void act(
                        () => api.post(`/api/v1/users/${m.id}/suspend`, { reason }, { version: m.version }),
                        'User suspended and signed out.',
                      )
                    }
                  >
                    Suspend
                  </Button>
                )}
              </div>
            </div>
          </Card>
        )}
      </div>
    </>
  );
}
