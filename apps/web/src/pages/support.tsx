import type { SupportGrant } from '@hms/contracts';
import { Alert, Badge, Button, Card, errorMessage, PageHeader, Table, useApi } from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

const tone = { requested: 'warning', approved: 'success', rejected: 'neutral', revoked: 'neutral' } as const;

export function SupportAccessPage() {
  const api = useApi();
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const grants = useQuery({
    queryKey: ['support-access'],
    queryFn: () => api.get<{ data: SupportGrant[] }>('/api/v1/support-access'),
  });
  const decide = async (g: SupportGrant, decision: 'approve' | 'reject' | 'revoke') => {
    setError('');
    try {
      await api.post(`/api/v1/support-access/${g.id}/${decision}`, {}, { version: g.version });
      await qc.invalidateQueries({ queryKey: ['support-access'] });
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <>
      <PageHeader
        title="Support access"
        description="Platform support staff can see your data only after you approve a request. Access is read-only, time-limited and recorded in the audit log."
      />
      {error && <Alert>{error}</Alert>}
      <Card>
        <Table
          rows={grants.data?.data ?? []}
          rowKey={(g) => g.id}
          empty="No support access requests."
          columns={[
            { header: 'Requested by', cell: (g) => g.platformUserName ?? '—' },
            { header: 'Reason', cell: (g) => g.reason },
            { header: 'Duration', cell: (g) => `${g.durationMinutes} min` },
            {
              header: 'Status',
              cell: (g) => (
                <Badge tone={g.active ? 'success' : tone[g.status]}>{g.active ? 'Active' : g.status}</Badge>
              ),
            },
            { header: 'Ends', cell: (g) => (g.endsAt ? new Date(g.endsAt).toLocaleString() : '—') },
            {
              header: '',
              cell: (g) => (
                <div className="flex gap-2">
                  {g.status === 'requested' && (
                    <>
                      <Button onClick={() => void decide(g, 'approve')}>Approve</Button>
                      <Button variant="secondary" onClick={() => void decide(g, 'reject')}>
                        Reject
                      </Button>
                    </>
                  )}
                  {g.status === 'approved' && g.active && (
                    <Button variant="danger" onClick={() => void decide(g, 'revoke')}>
                      Revoke now
                    </Button>
                  )}
                </div>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}
