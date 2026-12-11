import type { AuditEvent } from '@hms/contracts';
import { Alert, Badge, Button, Card, Field, Input, PageHeader, Table, useApi } from '@hms/ui';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';

interface Verification {
  valid: boolean;
  seals: number;
  eventsVerified: number;
  detail: string | null;
}

export function PlatformAuditPage() {
  const api = useApi();
  const [tenantId, setTenantId] = useState('');
  const [verification, setVerification] = useState<Verification | null>(null);
  const q = useInfiniteQuery({
    queryKey: ['platform-audit', tenantId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<{ data: AuditEvent[]; page: { nextCursor: string | null } }>('/api/v1/platform/audit/events', {
        limit: 50,
        cursor: pageParam,
        tenantId: /^[0-9a-f-]{36}$/i.test(tenantId) ? tenantId : undefined,
      }),
    getNextPageParam: (last) => last.page.nextCursor ?? undefined,
  });
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Platform-wide audit events. Integrity verification checks the sealed hash chain."
      />
      <Card>
        <div className="mb-4 flex flex-wrap items-end gap-4">
          <div className="w-96">
            <Field label="Tenant ID (optional)">
              {(p) => <Input {...p} value={tenantId} onChange={(e) => setTenantId(e.target.value.trim())} />}
            </Field>
          </div>
          <Button
            variant="secondary"
            onClick={async () =>
              setVerification(
                await api.get<Verification>('/api/v1/platform/audit/integrity', {
                  tenantId: tenantId || undefined,
                }),
              )
            }
          >
            Verify integrity
          </Button>
        </div>
        {verification && (
          <div className="mb-4">
            <Alert tone={verification.valid ? 'success' : 'error'}>
              <Badge tone={verification.valid ? 'success' : 'danger'}>
                {verification.valid ? 'Intact' : 'Broken'}
              </Badge>{' '}
              {verification.seals} seals, {verification.eventsVerified} events verified. {verification.detail}
            </Alert>
          </div>
        )}
        <Table
          rows={q.data?.pages.flatMap((p) => p.data) ?? []}
          rowKey={(e) => e.id}
          columns={[
            { header: 'When', cell: (e) => new Date(e.occurredAt).toLocaleString() },
            {
              header: 'Tenant',
              cell: (e) =>
                e.tenantId ? (
                  <span className="font-mono text-xs">{e.tenantId.slice(0, 8)}…</span>
                ) : (
                  'Platform'
                ),
            },
            { header: 'Who', cell: (e) => e.actorLabel ?? e.actorType },
            { header: 'Action', cell: (e) => <span className="font-mono text-xs">{e.action}</span> },
            { header: 'Record', cell: (e) => e.resourceType },
          ]}
        />
        {q.hasNextPage && (
          <div className="mt-4 text-center">
            <Button variant="secondary" onClick={() => void q.fetchNextPage()}>
              Load more
            </Button>
          </div>
        )}
      </Card>
    </>
  );
}
