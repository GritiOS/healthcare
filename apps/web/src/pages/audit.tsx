import type { AuditEvent } from '@hms/contracts';
import { Button, Card, Field, Input, PageHeader, Table, useApi } from '@hms/ui';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';

export function AuditTable({ rows }: { rows: AuditEvent[] }) {
  return (
    <Table
      rows={rows}
      rowKey={(e) => e.id}
      empty="No audit events match."
      columns={[
        {
          header: 'When',
          cell: (e) => <time dateTime={e.occurredAt}>{new Date(e.occurredAt).toLocaleString()}</time>,
        },
        { header: 'Who', cell: (e) => e.actorLabel ?? e.actorType },
        { header: 'Action', cell: (e) => <span className="font-mono text-xs">{e.action}</span> },
        {
          header: 'Record',
          cell: (e) => `${e.resourceType}${e.resourceId ? ` · ${e.resourceId.slice(0, 8)}…` : ''}`,
        },
        { header: 'Reason', cell: (e) => e.reason ?? '' },
        {
          header: 'Changes',
          cell: (e) =>
            e.changes ? (
              <details>
                <summary className="cursor-pointer text-teal-700">View</summary>
                <pre className="mt-1 max-w-md overflow-x-auto whitespace-pre-wrap text-xs">
                  {JSON.stringify(e.changes, null, 2)}
                </pre>
              </details>
            ) : null,
        },
      ]}
    />
  );
}

export function AuditPage() {
  const api = useApi();
  const [action, setAction] = useState('');
  const [resourceType, setResourceType] = useState('');
  const q = useInfiniteQuery({
    queryKey: ['audit', action, resourceType],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.get<{ data: AuditEvent[]; page: { nextCursor: string | null } }>('/api/v1/audit-events', {
        limit: 50,
        cursor: pageParam,
        action: action || undefined,
        resourceType: resourceType || undefined,
      }),
    getNextPageParam: (last) => last.page.nextCursor ?? undefined,
  });
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every change to your organization's records, newest first. Entries cannot be edited or deleted."
      />
      <Card>
        <div className="mb-4 grid gap-4 sm:grid-cols-3">
          <Field label="Action" hint="e.g. user.invited">
            {(p) => <Input {...p} value={action} onChange={(e) => setAction(e.target.value)} />}
          </Field>
          <Field label="Record type" hint="e.g. hospital, membership">
            {(p) => <Input {...p} value={resourceType} onChange={(e) => setResourceType(e.target.value)} />}
          </Field>
        </div>
        <AuditTable rows={q.data?.pages.flatMap((p) => p.data) ?? []} />
        {q.hasNextPage && (
          <div className="mt-4 text-center">
            <Button variant="secondary" busy={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
              Load more
            </Button>
          </div>
        )}
      </Card>
    </>
  );
}
