import { createRoleSchema, Role } from '@hms/contracts';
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
  useAuth,
  useZodForm,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useRoles } from '../lib/data';

interface PermissionInfo {
  key: string;
  description: string;
  group: string;
}

function usePermissionCatalogue() {
  const api = useApi();
  return useQuery({
    queryKey: ['permissions'],
    queryFn: () => api.get<{ data: PermissionInfo[] }>('/api/v1/permissions'),
  });
}

function PermissionChecklist({
  selected,
  onChange,
  disabled,
}: {
  selected: string[];
  onChange?: (next: string[]) => void;
  disabled?: boolean;
}) {
  const catalogue = usePermissionCatalogue();
  const { me } = useAuth();
  const access = useAccess();
  if (!catalogue.data) return <Loading />;
  const groups = [...new Set(catalogue.data.data.map((p) => p.group))];
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {groups.map((g) => (
        <fieldset key={g} className="rounded-md p-3 ring-1 ring-slate-200">
          <legend className="px-1 text-sm font-semibold capitalize text-slate-800">
            {g.replace('_', ' ')}
          </legend>
          {catalogue.data.data
            .filter((p) => p.group === g)
            .map((p) => {
              const grantable = access.can(p.key, { organizationId: me!.workplace!.tenantId! });
              return (
                <label key={p.key} className="flex items-start gap-2 py-1 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4"
                    checked={selected.includes(p.key)}
                    disabled={disabled || !grantable}
                    onChange={(e) =>
                      onChange?.(
                        e.target.checked ? [...selected, p.key] : selected.filter((x) => x !== p.key),
                      )
                    }
                  />
                  <span>
                    {p.description}
                    <span className="block font-mono text-xs text-slate-500">{p.key}</span>
                  </span>
                </label>
              );
            })}
        </fieldset>
      ))}
    </div>
  );
}

export function RolesPage() {
  const roles = useRoles();
  const access = useAccess();
  const { me } = useAuth();
  const [open, setOpen] = useState(false);
  const canCreate = access.can('role:create', { organizationId: me!.workplace!.tenantId! });
  return (
    <>
      <PageHeader
        title="Roles"
        description="System roles follow the product templates and update automatically. Custom roles combine permissions you hold."
        actions={canCreate && <Button onClick={() => setOpen(true)}>Create custom role</Button>}
      />
      <Card>
        {roles.isLoading ? (
          <Loading />
        ) : (
          <Table
            rows={roles.data?.data ?? []}
            rowKey={(r) => r.id}
            columns={[
              {
                header: 'Role',
                cell: (r) => (
                  <Link
                    to="/roles/$id"
                    params={{ id: r.id }}
                    className="font-medium text-teal-700 hover:underline"
                  >
                    {r.name}
                  </Link>
                ),
              },
              {
                header: 'Type',
                cell: (r) => (
                  <Badge tone={r.isSystem ? 'neutral' : 'info'}>{r.isSystem ? 'System' : 'Custom'}</Badge>
                ),
              },
              { header: 'Permissions', cell: (r) => r.permissions.length },
              { header: 'Assigned', cell: (r) => r.assignmentCount },
            ]}
          />
        )}
      </Card>
      <Dialog open={open} title="Create custom role" onClose={() => setOpen(false)} wide>
        <CreateRoleForm onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function CreateRoleForm({ onDone }: { onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const form = useZodForm(createRoleSchema, { defaultValues: { name: '', permissions: [] } });
  const permissions = form.watch('permissions');
  return (
    <form
      className="grid max-h-[70vh] gap-4 overflow-y-auto"
      onSubmit={form.handleSubmit(async (v) => {
        try {
          const role = await api.post<Role>('/api/v1/roles', v);
          await qc.invalidateQueries({ queryKey: ['roles'] });
          onDone();
          void navigate({ to: '/roles/$id', params: { id: role.id } });
        } catch (err) {
          setError(applyServerErrors(err, form as never));
        }
      })}
    >
      {error && <Alert>{error}</Alert>}
      <Field label="Name" error={form.formState.errors.name?.message}>
        {(p) => <Input {...p} {...form.register('name')} />}
      </Field>
      {form.formState.errors.permissions && <Alert>Choose at least one permission.</Alert>}
      <PermissionChecklist
        selected={permissions}
        onChange={(next) => form.setValue('permissions', next, { shouldValidate: true })}
      />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={form.formState.isSubmitting}>
          Create role
        </Button>
      </div>
    </form>
  );
}

export function RoleDetailPage({ id }: { id: string }) {
  const api = useApi();
  const access = useAccess();
  const { me } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const role = useQuery({ queryKey: ['role', id], queryFn: () => api.get<Role>(`/api/v1/roles/${id}`) });
  const [draft, setDraft] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  if (role.isError) return <Alert>Role not found.</Alert>;
  if (!role.data) return <Loading />;
  const r = role.data;
  const org = { organizationId: me!.workplace!.tenantId! };
  const canEdit = !r.isSystem && access.can('role:edit', org);
  const selected = draft ?? r.permissions;
  return (
    <>
      <PageHeader
        title={r.name}
        description={r.description ?? (r.isSystem ? 'System role' : 'Custom role')}
        actions={
          !r.isSystem &&
          access.can('role:delete', org) && (
            <Button
              variant="danger"
              disabled={r.assignmentCount > 0}
              title={r.assignmentCount > 0 ? 'Remove the role from all users first' : undefined}
              onClick={async () => {
                try {
                  await api.del(`/api/v1/roles/${r.id}`, { version: r.version });
                  await qc.invalidateQueries({ queryKey: ['roles'] });
                  void navigate({ to: '/roles' });
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              Delete role
            </Button>
          )
        }
      />
      {error && <Alert>{error}</Alert>}
      <Card
        title="Permissions"
        actions={
          canEdit &&
          draft && (
            <Button
              onClick={async () => {
                try {
                  await api.patch(`/api/v1/roles/${r.id}`, { permissions: draft }, r.version);
                  setDraft(null);
                  await qc.invalidateQueries({ queryKey: ['role', id] });
                  await qc.invalidateQueries({ queryKey: ['roles'] });
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              Save changes
            </Button>
          )
        }
      >
        {r.isSystem && (
          <p className="mb-4 text-sm text-slate-600">
            System roles cannot be changed. Create a custom role for a different combination.
          </p>
        )}
        <PermissionChecklist selected={selected} disabled={!canEdit} onChange={(next) => setDraft(next)} />
      </Card>
    </>
  );
}
