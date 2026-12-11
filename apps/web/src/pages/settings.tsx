import { SETTING_DEFINITIONS, SettingScopeType } from '@hms/contracts';
import type { ScopeChain } from '@hms/permissions';
import {
  Alert,
  Badge,
  Button,
  Card,
  errorMessage,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  useAccess,
  useApi,
  useAuth,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';
import { useBranches, useHospitals } from '../lib/data';

interface Effective {
  key: string;
  value: unknown;
  source: 'default' | SettingScopeType;
  sourceScopeId: string | null;
  overrideVersion: number | null;
}

const LABELS: Record<string, string> = {
  'general.timeZone': 'Time zone',
  'general.locale': 'Language and region',
  'general.dateFormat': 'Date format',
  'general.currency': 'Currency',
  'finance.financialYearStartMonth': 'Financial year starts in month',
  'patients.historyVisibility': 'Patient history across hospitals',
  'security.mfaRequired': 'Require authenticator app for all users',
};

export function SettingsPage() {
  const api = useApi();
  const access = useAccess();
  const { me } = useAuth();
  const tenantId = me!.workplace!.tenantId!;
  const hospitals = useHospitals();
  const branches = useBranches();
  const [scope, setScope] = useState<{ type: SettingScopeType; id: string }>({
    type: 'organization',
    id: tenantId,
  });
  const settings = useQuery({
    queryKey: ['settings', scope],
    queryFn: () =>
      api.get<{ data: Effective[] }>('/api/v1/settings', { scopeType: scope.type, scopeId: scope.id }),
  });
  const chain: ScopeChain =
    scope.type === 'organization'
      ? { organizationId: tenantId }
      : scope.type === 'hospital'
        ? { organizationId: tenantId, hospitalId: scope.id }
        : {
            organizationId: tenantId,
            hospitalId: branches.data?.data.find((b) => b.id === scope.id)?.hospitalId,
            branchId: scope.id,
          };
  const canEdit = access.can('settings:edit', chain);
  return (
    <>
      <PageHeader
        title="Settings"
        description="Values set for the organization apply everywhere unless a hospital or branch overrides them."
      />
      <Card>
        <div className="mb-6 max-w-sm">
          <Field label="Applies to">
            {(p) => (
              <Select
                {...p}
                value={`${scope.type}:${scope.id}`}
                onChange={(e) => {
                  const [type, id] = e.target.value.split(':') as [SettingScopeType, string];
                  setScope({ type, id });
                }}
              >
                <option value={`organization:${tenantId}`}>Whole organization</option>
                <optgroup label="Hospitals">
                  {hospitals.data?.data.map((h) => (
                    <option key={h.id} value={`hospital:${h.id}`}>
                      {h.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Branches">
                  {branches.data?.data.map((b) => (
                    <option key={b.id} value={`branch:${b.id}`}>
                      {b.name}
                    </option>
                  ))}
                </optgroup>
              </Select>
            )}
          </Field>
        </div>
        {settings.isError ? (
          <Alert>{errorMessage(settings.error)}</Alert>
        ) : !settings.data ? (
          <Loading />
        ) : (
          <ul className="divide-y divide-slate-100">
            {settings.data.data
              .filter((s) => SETTING_DEFINITIONS.find((d) => d.key === s.key)?.scopes.includes(scope.type))
              .map((s) => (
                <SettingRow key={s.key} setting={s} scope={scope} canEdit={canEdit} />
              ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function SettingRow({
  setting,
  scope,
  canEdit,
}: {
  setting: Effective;
  scope: { type: SettingScopeType; id: string };
  canEdit: boolean;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const def = SETTING_DEFINITIONS.find((d) => d.key === setting.key)!;
  const [value, setValue] = useState<unknown>(setting.value);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const here = setting.overrideVersion !== null;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['settings'] });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(() =>
      api.put(
        `/api/v1/settings/${setting.key}`,
        { scopeType: scope.type, scopeId: scope.id, value },
        setting.overrideVersion ?? undefined,
      ),
    );
  const reset = () =>
    run(() =>
      api.del(`/api/v1/settings/${setting.key}`, {
        query: { scopeType: scope.type, scopeId: scope.id },
        version: setting.overrideVersion!,
      }),
    );
  const schema = def.schema as z.ZodType;
  const options = schema instanceof z.ZodEnum ? (schema.options as string[]) : null;
  return (
    <li className="grid gap-3 py-4 sm:grid-cols-[1fr_auto] sm:items-end">
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <span className="font-medium text-slate-900">{LABELS[setting.key] ?? setting.key}</span>
          <Badge tone={here ? 'info' : 'neutral'}>
            {here
              ? 'Set here'
              : setting.source === 'default'
                ? 'Default'
                : `Inherited from ${setting.source}`}
          </Badge>
        </div>
        <p className="text-sm text-slate-600">{def.description}</p>
        {error && <Alert>{error}</Alert>}
        <div className="max-w-sm">
          {typeof def.defaultValue === 'boolean' ? (
            <label className="inline-flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={value === true}
                disabled={!canEdit}
                onChange={(e) => setValue(e.target.checked)}
              />
              Enabled
            </label>
          ) : options ? (
            <Select
              aria-label={LABELS[setting.key]}
              value={String(value)}
              disabled={!canEdit}
              onChange={(e) => setValue(e.target.value)}
            >
              {options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </Select>
          ) : typeof def.defaultValue === 'number' ? (
            <Input
              aria-label={LABELS[setting.key]}
              type="number"
              value={String(value)}
              disabled={!canEdit}
              onChange={(e) => setValue(Number(e.target.value))}
            />
          ) : (
            <Input
              aria-label={LABELS[setting.key]}
              value={String(value)}
              disabled={!canEdit}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </div>
      </div>
      {canEdit && (
        <div className="flex gap-2">
          <Button
            variant="secondary"
            busy={busy}
            disabled={value === setting.value && here}
            onClick={() => void save()}
          >
            Save
          </Button>
          {here && (
            <Button variant="ghost" disabled={busy} onClick={() => void reset()}>
              Use inherited value
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
