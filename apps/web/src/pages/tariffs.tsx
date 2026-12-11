import { createTariffSchema, Tariff } from '@hms/contracts';
import {
  Alert,
  ApiError,
  Badge,
  Button,
  Dialog,
  errorMessage,
  Field,
  formatMoney,
  Input,
  Loading,
  Select,
  Table,
  toMinor,
  useAccess,
  useApi,
  useAuth,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { optionLabel, useBranches, useHospitals, useMasterOptions } from '../lib/data';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—');

/** Current and scheduled prices of a service, with overrides per hospital, branch and patient category. */
export function TariffsDialog({
  service,
  onClose,
}: {
  service: { id: string; name: string; code: string };
  onClose: () => void;
}) {
  const api = useApi();
  const access = useAccess();
  const { me } = useAuth();
  const qc = useQueryClient();
  const tenantId = me!.workplace!.tenantId!;
  const hospitals = useHospitals();
  const branches = useBranches();
  const categories = useMasterOptions('patient-categories');
  const tariffs = useQuery({
    queryKey: ['tariffs', service.id],
    queryFn: () => api.get<{ data: Tariff[] }>('/api/v1/tariffs', { serviceId: service.id }),
  });
  const [form, setForm] = useState({
    scope: `organization:${tenantId}`,
    patientCategoryId: '',
    amount: '',
    effectiveFrom: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const scopeName = (t: Tariff) =>
    t.scopeType === 'organization'
      ? 'Whole organization'
      : t.scopeType === 'hospital'
        ? (hospitals.data?.data.find((h) => h.id === t.scopeId)?.name ?? 'Hospital')
        : (branches.data?.data.find((b) => b.id === t.scopeId)?.name ?? 'Branch');
  const categoryName = (id: string | null) => {
    const c = categories.data?.data.find((x) => x.id === id);
    return id ? (c ? optionLabel(c) : '—') : 'All patients';
  };
  const scopes = [
    { value: `organization:${tenantId}`, label: 'Whole organization', chain: { organizationId: tenantId } },
    ...(hospitals.data?.data ?? []).map((h) => ({
      value: `hospital:${h.id}`,
      label: `Hospital: ${h.name}`,
      chain: { organizationId: tenantId, hospitalId: h.id },
    })),
    ...(branches.data?.data ?? []).map((b) => ({
      value: `branch:${b.id}`,
      label: `Branch: ${b.name}`,
      chain: { organizationId: tenantId, hospitalId: b.hospitalId, branchId: b.id },
    })),
  ].filter((s) => access.can('tariff:edit', s.chain));

  const add = async () => {
    const [scopeType, scopeId] = form.scope.split(':') as ['organization' | 'hospital' | 'branch', string];
    const body = {
      serviceId: service.id,
      scopeType,
      scopeId: scopeType === 'organization' ? undefined : scopeId,
      patientCategoryId: form.patientCategoryId || undefined,
      amountMinor: form.amount.trim() === '' ? Number.NaN : toMinor(form.amount),
      effectiveFrom: form.effectiveFrom ? new Date(form.effectiveFrom).toISOString() : undefined,
    };
    const parsed = createTariffSchema.safeParse(body);
    if (!parsed.success) {
      setErrors(
        Object.fromEntries(
          parsed.error.issues.map((i) => [
            String(i.path[0]),
            i.path[0] === 'amountMinor' ? 'Enter a price.' : i.message,
          ]),
        ),
      );
      return;
    }
    setBusy(true);
    setErrors({});
    setError('');
    try {
      await api.post('/api/v1/tariffs', parsed.data);
      await qc.invalidateQueries({ queryKey: ['tariffs', service.id] });
      setForm((f) => ({ ...f, amount: '', effectiveFrom: '' }));
    } catch (err) {
      if (err instanceof ApiError && err.problem.errors?.length) setErrors(err.fieldErrors());
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open wide title={`Prices · ${service.name}`} onClose={onClose}>
      <div className="space-y-5">
        <p className="text-sm text-slate-600">
          A branch price beats a hospital price, which beats the organization price. A patient-category price
          beats the general price at the same level. A new price closes the previous one; past bills keep
          their price.
        </p>
        {!tariffs.data ? (
          <Loading />
        ) : (
          <Table
            rows={tariffs.data.data}
            rowKey={(t) => t.id}
            empty="No price yet. The service cannot be billed until it has one."
            columns={[
              { header: 'Applies to', cell: (t) => scopeName(t) },
              { header: 'Patients', cell: (t) => categoryName(t.patientCategoryId) },
              { header: 'Price', cell: (t) => formatMoney(t.amountMinor) },
              {
                header: 'From',
                cell: (t) => (
                  <>
                    {when(t.effectiveFrom)}{' '}
                    {new Date(t.effectiveFrom) > new Date() && <Badge tone="info">Scheduled</Badge>}
                  </>
                ),
              },
              { header: 'Until', cell: (t) => when(t.effectiveTo) },
            ]}
          />
        )}
        {scopes.length > 0 && (
          <form
            className="space-y-4 border-t border-slate-200 pt-4"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <h3 className="font-medium text-slate-900">Set a price</h3>
            {error && <Alert>{error}</Alert>}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Applies to" error={errors.scopeId}>
                {(p) => (
                  <Select
                    {...p}
                    value={form.scope}
                    onChange={(e) => setForm({ ...form, scope: e.target.value })}
                  >
                    {scopes.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Patients" error={errors.patientCategoryId}>
                {(p) => (
                  <Select
                    {...p}
                    value={form.patientCategoryId}
                    onChange={(e) => setForm({ ...form, patientCategoryId: e.target.value })}
                  >
                    <option value="">All patients</option>
                    {categories.data?.data
                      .filter((c) => c.isActive)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {optionLabel(c)}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <Field label="Price (₹)" error={errors.amountMinor}>
                {(p) => (
                  <Input
                    {...p}
                    inputMode="decimal"
                    value={form.amount}
                    onChange={(e) => setForm({ ...form, amount: e.target.value })}
                  />
                )}
              </Field>
              <Field
                label="Starts (optional)"
                hint="Empty means now. Cannot be in the past."
                error={errors.effectiveFrom}
              >
                {(p) => (
                  <Input
                    {...p}
                    type="datetime-local"
                    value={form.effectiveFrom}
                    onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>
                Close
              </Button>
              <Button type="submit" busy={busy}>
                Save price
              </Button>
            </div>
          </form>
        )}
      </div>
    </Dialog>
  );
}
