import { IMPORT_MAX_ROWS } from '@hms/contracts';
import { Alert, ApiError, Button, csvRows, Dialog, errorMessage, parseCsv, useApi } from '@hms/ui';
import { useState } from 'react';

const SPECS = {
  services: {
    title: 'Import services',
    columns:
      'code, name, kind, categoryCode, taxCode, unit, sampleType, modality, resultUnit, referenceRange, turnaroundHours',
    required:
      'code, name, kind (consultation, procedure, lab, radiology, bed, package, other) and categoryCode',
    numeric: ['turnaroundHours'],
  },
  medicines: {
    title: 'Import medicines',
    columns: 'genericName, brandName, dosageForm, strength, route, manufacturer, schedule, taxCode',
    required: 'genericName and dosageForm',
    numeric: [],
  },
  tariffs: {
    title: 'Import prices',
    columns: 'serviceCode, scopeType, scopeCode, patientCategoryCode, amountMinor, effectiveFrom',
    required:
      'serviceCode, scopeType (organization, hospital, branch) and amountMinor (in paise: ₹500 = 50000)',
    numeric: ['amountMinor'],
  },
} as const;

/** CSV import: parsed in the browser, validated by the API, saved all-or-nothing (MD-10). */
export function ImportDialog({
  kind,
  open,
  onClose,
  onDone,
}: {
  kind: keyof typeof SPECS;
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const api = useApi();
  const spec = SPECS[kind];
  const [rows, setRows] = useState<Record<string, unknown>[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const reset = () => {
    setRows(null);
    setErrors([]);
    setResult('');
    setFileName('');
  };
  const submit = async () => {
    setBusy(true);
    setErrors([]);
    try {
      const r = await api.post<{ created: number }>(`/api/v1/imports/${kind}`, { rows });
      setResult(`${r.created} rows imported.`);
      setRows(null);
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.problem.errors?.length)
        setErrors([
          err.problem.detail ?? 'Nothing was imported.',
          ...err.problem.errors.map((e) => {
            const m = /^rows\.(\d+)\.?(.*)$/.exec(e.field);
            return m
              ? `Row ${Number(m[1]) + 2}${m[2] ? ` (${m[2]})` : ''}: ${e.message}`
              : `${e.field}: ${e.message}`;
          }),
        ]);
      else setErrors([errorMessage(err)]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      wide
      title={spec.title}
      onClose={() => {
        reset();
        onClose();
      }}
    >
      <div className="space-y-4 text-sm">
        <p className="text-slate-700">
          Use a CSV file with a header row. Columns: <span className="font-mono">{spec.columns}</span>.
          Required: {spec.required}. Up to {IMPORT_MAX_ROWS} rows. If any row has a problem, nothing is saved.
        </p>
        <label className="block">
          <span className="mb-1 block font-medium text-slate-700">CSV file</span>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={async (e) => {
              reset();
              const file = e.target.files?.[0];
              if (!file) return;
              setFileName(file.name);
              const parsed = csvRows(parseCsv(await file.text()), [...spec.numeric]);
              if (!parsed.length) setErrors(['The file has no data rows.']);
              else if (parsed.length > IMPORT_MAX_ROWS)
                setErrors([`Split the file: at most ${IMPORT_MAX_ROWS} rows per import.`]);
              else setRows(parsed);
            }}
          />
        </label>
        {rows && (
          <Alert tone="info">
            {fileName}: {rows.length} rows ready to import.
          </Alert>
        )}
        {result && <Alert tone="success">{result}</Alert>}
        {errors.length > 0 && (
          <Alert>
            <ul className="list-disc space-y-1 pl-4">
              {errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              reset();
              onClose();
            }}
          >
            Close
          </Button>
          <Button disabled={!rows} busy={busy} onClick={() => void submit()}>
            Import
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
