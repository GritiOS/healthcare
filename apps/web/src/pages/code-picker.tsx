import { Button, Input, useApi } from '@hms/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

export interface CodeRef {
  system?: string;
  versionId: string;
  versionLabel?: string;
  code: string;
  display: string;
}

export const codeRefLabel = (r: CodeRef | null | undefined) => (r ? `${r.code} · ${r.display}` : '—');

interface SearchResult {
  version: { id: string; label: string } | null;
  data: { code: string; display: string }[];
}

/** Searches the published version of a platform code system (ICD-10, drug reference) and picks one code. */
export function CodePicker({
  system,
  value,
  onChange,
  id,
  ...aria
}: {
  system: 'icd10' | 'drug_reference';
  value: CodeRef | null;
  onChange: (v: CodeRef | null) => void;
  id?: string;
  'aria-describedby'?: string;
  invalid?: boolean;
}) {
  const api = useApi();
  const [q, setQ] = useState('');
  const results = useQuery({
    queryKey: ['terminology', system, q],
    queryFn: () => api.get<SearchResult>(`/api/v1/terminology/${system}/search`, { q, limit: 10 }),
    enabled: q.trim().length >= 2,
  });
  if (value)
    return (
      <div className="flex items-center justify-between gap-2 rounded-md px-3 py-2 text-sm ring-1 ring-slate-300">
        <span>
          <span className="font-mono">{value.code}</span> · {value.display}
          {value.versionLabel && <span className="text-slate-500"> ({value.versionLabel})</span>}
        </span>
        <Button variant="ghost" onClick={() => onChange(null)}>
          Clear
        </Button>
      </div>
    );
  const data = results.data;
  return (
    <div className="space-y-1">
      <Input
        id={id}
        aria-describedby={aria['aria-describedby']}
        invalid={aria.invalid}
        type="search"
        placeholder="Type a code or words"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {q.trim().length >= 2 && data && (
        <div className="max-h-48 overflow-y-auto rounded-md ring-1 ring-slate-200">
          {!data.version ? (
            <p className="p-2 text-sm text-slate-600">No published list yet. The platform team imports it.</p>
          ) : data.data.length === 0 ? (
            <p className="p-2 text-sm text-slate-600">No matches.</p>
          ) : (
            <ul role="listbox" aria-label="Matching codes">
              {data.data.map((c) => (
                <li key={c.code}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    className="w-full px-3 py-1.5 text-left text-sm hover:bg-teal-50"
                    onClick={() =>
                      onChange({
                        versionId: data.version!.id,
                        versionLabel: data.version!.label,
                        code: c.code,
                        display: c.display,
                      })
                    }
                  >
                    <span className="font-mono">{c.code}</span> · {c.display}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
