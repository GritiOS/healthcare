import { invitePlatformUserSchema } from '@hms/contracts';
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
  PageHeader,
  Select,
  Table,
  useAccess,
  useApi,
  useAuth,
  useZodForm,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

interface PlatformUser {
  userId: string;
  email: string;
  name: string;
  role: 'super_admin' | 'support_admin';
  status: 'active' | 'suspended';
  mfaEnabled: boolean;
  version: number;
}

const roleName = { super_admin: 'Super Admin', support_admin: 'SaaS Support Admin' };

export function PlatformUsersPage() {
  const api = useApi();
  const access = useAccess();
  const { me } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const users = useQuery({
    queryKey: ['platform-users'],
    queryFn: () => api.get<{ data: PlatformUser[] }>('/api/v1/platform/users'),
  });
  const update = async (u: PlatformUser, body: Partial<Pick<PlatformUser, 'role' | 'status'>>) => {
    setError('');
    try {
      await api.patch(`/api/v1/platform/users/${u.userId}`, body, u.version);
      await qc.invalidateQueries({ queryKey: ['platform-users'] });
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const canEdit = access.has('platform.user:edit');
  return (
    <>
      <PageHeader
        title="Platform staff"
        actions={access.has('platform.user:create') && <Button onClick={() => setOpen(true)}>Invite</Button>}
      />
      {error && <Alert>{error}</Alert>}
      <Card>
        <Table
          rows={users.data?.data ?? []}
          rowKey={(u) => u.userId}
          columns={[
            { header: 'Name', cell: (u) => u.name },
            { header: 'Email', cell: (u) => u.email },
            {
              header: 'Role',
              cell: (u) =>
                canEdit && u.userId !== me?.user.id ? (
                  <Select
                    aria-label={`Role of ${u.name}`}
                    value={u.role}
                    onChange={(e) => void update(u, { role: e.target.value as PlatformUser['role'] })}
                  >
                    <option value="super_admin">Super Admin</option>
                    <option value="support_admin">SaaS Support Admin</option>
                  </Select>
                ) : (
                  roleName[u.role]
                ),
            },
            {
              header: 'MFA',
              cell: (u) => (
                <Badge tone={u.mfaEnabled ? 'success' : 'warning'}>{u.mfaEnabled ? 'On' : 'Pending'}</Badge>
              ),
            },
            {
              header: 'Status',
              cell: (u) => <Badge tone={u.status === 'active' ? 'success' : 'warning'}>{u.status}</Badge>,
            },
            {
              header: '',
              cell: (u) =>
                canEdit &&
                u.userId !== me?.user.id && (
                  <Button
                    variant="ghost"
                    onClick={() => void update(u, { status: u.status === 'active' ? 'suspended' : 'active' })}
                  >
                    {u.status === 'active' ? 'Suspend' : 'Reactivate'}
                  </Button>
                ),
            },
          ]}
        />
      </Card>
      <Dialog open={open} title="Invite platform staff" onClose={() => setOpen(false)}>
        <InviteForm onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function InviteForm({ onDone }: { onDone: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const form = useZodForm(invitePlatformUserSchema, {
    defaultValues: { email: '', name: '', role: 'support_admin' },
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={form.handleSubmit(async (v) => {
        try {
          await api.post('/api/v1/platform/users', v);
          await qc.invalidateQueries({ queryKey: ['platform-users'] });
          onDone();
        } catch (err) {
          setError(applyServerErrors(err, form as never));
        }
      })}
    >
      {error && <Alert>{error}</Alert>}
      <Field label="Name" error={form.formState.errors.name?.message}>
        {(p) => <Input {...p} {...form.register('name')} />}
      </Field>
      <Field label="Email" error={form.formState.errors.email?.message}>
        {(p) => <Input {...p} {...form.register('email')} type="email" />}
      </Field>
      <Field label="Role">
        {(p) => (
          <Select {...p} {...form.register('role')}>
            <option value="support_admin">SaaS Support Admin</option>
            <option value="super_admin">Super Admin</option>
          </Select>
        )}
      </Field>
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
