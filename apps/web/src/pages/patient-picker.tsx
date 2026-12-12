import type { PatientSummary } from '@hms/contracts';
import { Alert, Button, errorMessage, Field, Input, useApi } from '@hms/ui';
import { useMutation } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { patientLine } from './patients';

/** Search by UHID, mobile, ID or name and choose one patient. */
export function PatientPicker({
  label = 'Find the patient (UHID, mobile or name)',
  initialQuery = '',
  selected,
  onSelect,
}: {
  label?: string;
  initialQuery?: string;
  selected: PatientSummary | null;
  onSelect: (p: PatientSummary) => void;
}) {
  const api = useApi();
  const [query, setQuery] = useState(initialQuery);
  // Each picker has its own radio group, so two pickers on one page do not uncheck each other.
  const group = useId();
  const search = useMutation({
    mutationFn: (q: string) => api.post<{ data: PatientSummary[] }>('/api/v1/patients/search', { query: q }),
  });
  return (
    <div className="grid gap-3">
      <div className="flex items-end gap-3" role="search">
        <div className="flex-1">
          <Field label={label}>
            {(f) => (
              <Input
                {...f}
                type="search"
                autoComplete="off"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (query.trim().length >= 2) search.mutate(query.trim());
                  }
                }}
              />
            )}
          </Field>
        </div>
        <Button
          variant="secondary"
          busy={search.isPending}
          disabled={query.trim().length < 2}
          onClick={() => search.mutate(query.trim())}
        >
          Search
        </Button>
      </div>
      {search.isError && <Alert>{errorMessage(search.error)}</Alert>}
      {search.data &&
        (search.data.data.length === 0 ? (
          <p className="text-sm text-slate-600">No patient found. Register the patient first.</p>
        ) : (
          <ul className="max-h-60 divide-y divide-slate-200 overflow-y-auto rounded-md ring-1 ring-slate-200">
            {search.data.data.map((x) => (
              <li key={x.id}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                  <input
                    type="radio"
                    name={group}
                    checked={selected?.id === x.id}
                    onChange={() => onSelect(x)}
                  />
                  <span className="font-mono">{x.uhid}</span>
                  <span className="font-medium">{x.name}</span>
                  <span className="text-slate-600">{patientLine(x)}</span>
                  {x.mobile && <span className="text-slate-600">{x.mobile}</span>}
                </label>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}
