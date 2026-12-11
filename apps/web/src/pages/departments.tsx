import { Button, Card, Dialog, Loading, PageHeader, useAccess, useAuth } from '@hms/ui';
import { useState } from 'react';
import { useBranches, useDepartments } from '../lib/data';
import { DepartmentCreateForm, DepartmentTable } from './branches';

export function DepartmentsPage() {
  const access = useAccess();
  const { me } = useAuth();
  const departments = useDepartments();
  const branches = useBranches();
  const [open, setOpen] = useState(false);
  const tenantId = me!.workplace!.tenantId!;
  const creatable = (branches.data?.data ?? []).filter(
    (b) =>
      b.isActive &&
      access.can('department:create', { organizationId: tenantId, hospitalId: b.hospitalId, branchId: b.id }),
  );
  const branchName = (id: string) => branches.data?.data.find((b) => b.id === id)?.name ?? '—';
  return (
    <>
      <PageHeader
        title="Departments"
        description="Departments are used to scope staff access. Specialties and clinical settings follow in a later phase."
        actions={creatable.length > 0 && <Button onClick={() => setOpen(true)}>Add department</Button>}
      />
      <Card>
        {departments.isLoading ? (
          <Loading />
        ) : (
          <DepartmentTable rows={departments.data?.data ?? []} branchName={branchName} />
        )}
      </Card>
      <Dialog open={open} title="Add department" onClose={() => setOpen(false)}>
        <DepartmentCreateForm branches={creatable} onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}
