import type { SupportGrant } from '@hms/contracts';
import { Alert, Badge, Card, PageHeader, Table, useApi } from '@hms/ui';
import { useQuery } from '@tanstack/react-query';

export function MySupportAccessPage() {
  const api = useApi();
  const grants = useQuery({
    queryKey: ['my-support'],
    queryFn: () => api.get<{ data: SupportGrant[] }>('/api/v1/platform/support-access'),
  });
  return (
    <>
      <PageHeader
        title="My support access"
        description="Request access from a tenant's page. Approved access opens in the staff web app as a read-only workplace."
      />
      <Alert tone="info">
        To use approved access, sign in to the staff web app and choose the organization marked “support
        access”.
      </Alert>
      <Card className="mt-4">
        <Table
          rows={grants.data?.data ?? []}
          rowKey={(g) => g.id}
          empty="No requests yet."
          columns={[
            { header: 'Organization', cell: (g) => g.tenantName ?? g.tenantId },
            { header: 'Reason', cell: (g) => g.reason },
            {
              header: 'Status',
              cell: (g) => (
                <Badge tone={g.active ? 'success' : g.status === 'requested' ? 'warning' : 'neutral'}>
                  {g.active ? 'Active' : g.status}
                </Badge>
              ),
            },
            { header: 'Ends', cell: (g) => (g.endsAt ? new Date(g.endsAt).toLocaleString() : '—') },
          ]}
        />
      </Card>
    </>
  );
}
