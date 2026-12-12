import type { QueueDisplay } from '@hms/contracts';
import { Alert, errorMessage, Loading, useApi } from '@hms/ui';
import { useQuery } from '@tanstack/react-query';

/**
 * Waiting-room display board (OP-12): token numbers and doctor names only, no patient details.
 * Opens full screen without the application menu; refreshes every 10 seconds.
 */
export function QueueDisplayPage({ branchId }: { branchId: string }) {
  const api = useApi();
  const board = useQuery({
    queryKey: ['queue-display', branchId],
    queryFn: () => api.get<QueueDisplay>('/api/v1/queue-display', { branchId }),
    enabled: !!branchId,
    refetchInterval: 10_000,
  });
  if (!branchId) return <Alert>Open the board from the Queue page so it knows the branch.</Alert>;
  if (board.isError && !board.data)
    return (
      <div className="p-8">
        <Alert>{errorMessage(board.error)}</Alert>
      </div>
    );
  if (!board.data) return <Loading />;
  const d = board.data;
  return (
    <div className="min-h-screen bg-slate-900 p-8 text-white">
      <header className="mb-8 flex items-baseline justify-between">
        <h1 className="text-4xl font-semibold">{d.branchName}</h1>
        <p className="text-xl text-slate-300">
          {new Date(d.generatedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}
        </p>
      </header>
      {d.doctors.length === 0 ? (
        <p className="text-2xl text-slate-300">Nobody is waiting.</p>
      ) : (
        <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
          {d.doctors.map((doc) => (
            <section key={doc.id} className="rounded-xl bg-slate-800 p-6 ring-1 ring-slate-700">
              <h2 className="text-2xl font-semibold">{doc.name}</h2>
              <p className="mt-4 text-sm tracking-wide text-slate-400 uppercase">Now calling</p>
              <p className="font-mono text-6xl font-bold text-amber-300" aria-live="polite">
                {doc.calling.length ? doc.calling.join(', ') : '—'}
              </p>
              <p className="mt-4 text-sm tracking-wide text-slate-400 uppercase">Next</p>
              <p className="font-mono text-3xl">{doc.next.length ? doc.next.join('  ') : '—'}</p>
              <p className="mt-4 text-slate-300">{doc.waiting} waiting</p>
            </section>
          ))}
        </div>
      )}
      {board.isError && (
        <p className="mt-6 text-sm text-amber-300">Connection lost; showing the last update.</p>
      )}
    </div>
  );
}
