import type { ReactNode } from 'react';

export function Frame({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-4 py-8">
      {title && <h1 className="mb-6 text-2xl font-semibold text-slate-900">{title}</h1>}
      <div className="rounded-lg bg-white p-6 shadow-sm ring-1 ring-slate-200">{children}</div>
      <p className="mt-6 text-center text-xs text-slate-500">
        For emergencies, do not book online: go to the nearest emergency department or call 112.
      </p>
    </main>
  );
}
