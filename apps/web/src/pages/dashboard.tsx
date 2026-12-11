import { Card, PageHeader, useAccess, useAuth } from '@hms/ui';
import { Link } from '@tanstack/react-router';
import { useBranches, useHospitals, useMembers } from '../lib/data';

export function DashboardPage() {
  const { me } = useAuth();
  const access = useAccess();
  const hospitals = useHospitals();
  const branches = useBranches();
  const users = useMembers({});
  const tiles = [
    access.has('hospital:view') && {
      label: 'Hospitals',
      value: hospitals.data?.data.filter((h) => h.isActive).length,
      to: '/hospitals',
    },
    access.has('branch:view') && {
      label: 'Branches',
      value: branches.data?.data.filter((b) => b.isActive).length,
      to: '/branches',
    },
    access.has('user:view') && {
      label: 'Staff users',
      value: users.data?.data.filter((u) => u.status === 'active').length,
      to: '/users',
    },
  ].filter(Boolean) as { label: string; value: number | undefined; to: string }[];
  return (
    <>
      <PageHeader title={`Welcome, ${me?.user.name}`} description={me?.workplace?.name} />
      <div className="grid gap-4 sm:grid-cols-3">
        {tiles.map((t) => (
          <Link
            key={t.label}
            to={t.to}
            className="block rounded-lg bg-white p-5 shadow-sm ring-1 ring-slate-200 hover:ring-teal-600"
          >
            <p className="text-sm text-slate-600">{t.label}</p>
            <p className="mt-1 text-3xl font-semibold text-slate-900">{t.value ?? '…'}</p>
          </Link>
        ))}
      </div>
      {tiles.length === 0 && (
        <Card>
          <p className="text-sm text-slate-700">Clinical modules will appear here as they are released.</p>
        </Card>
      )}
    </>
  );
}
