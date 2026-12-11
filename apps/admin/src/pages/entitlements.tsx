import type { EntitlementValue, Price } from '@hms/contracts';
import { ENTITLEMENT_CATALOGUE } from '@hms/contracts';
import {
  Alert,
  Button,
  errorMessage,
  Field,
  formatDate,
  formatMoney,
  Input,
  Select,
  Table,
  toMinor,
} from '@hms/ui';
import { useState } from 'react';

type Map = Record<string, EntitlementValue>;

/**
 * Edits entitlement values. Plans set absolute limits ({limit}) and features ({enabled}); add-ons add to limits
 * ({add}) or enable features. A blank row means "not set": the next source in the resolution order applies.
 */
export function EntitlementEditor({
  value,
  mode,
  readOnly,
  onSave,
}: {
  value: Map;
  mode: 'plan' | 'addon';
  readOnly: boolean;
  onSave: (next: Map) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Map>(value);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (key: string, v: EntitlementValue | undefined) =>
    setDraft((d) => {
      const n = { ...d };
      if (v === undefined) delete n[key];
      else n[key] = v;
      return n;
    });
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await onSave(draft);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      {error && <Alert>{error}</Alert>}
      <Table
        rows={[...ENTITLEMENT_CATALOGUE]}
        rowKey={(e) => e.key}
        columns={[
          { header: 'Entitlement', cell: (e) => e.label },
          {
            header: 'Value',
            cell: (e) => {
              const v = draft[e.key] as
                { limit?: number | null; add?: number; enabled?: boolean } | undefined;
              if (e.kind === 'feature') {
                const cur = v?.enabled === undefined ? '' : v.enabled ? 'yes' : 'no';
                return (
                  <Select
                    aria-label={e.label}
                    value={cur}
                    disabled={readOnly}
                    onChange={(ev) =>
                      set(e.key, ev.target.value === '' ? undefined : { enabled: ev.target.value === 'yes' })
                    }
                  >
                    <option value="">Not set</option>
                    <option value="yes">Included</option>
                    <option value="no">Not included</option>
                  </Select>
                );
              }
              if (mode === 'addon') {
                return (
                  <Input
                    aria-label={e.label}
                    type="number"
                    min={0}
                    placeholder="Not set"
                    value={v?.add ?? ''}
                    disabled={readOnly}
                    onChange={(ev) =>
                      set(e.key, ev.target.value === '' ? undefined : { add: Number(ev.target.value) })
                    }
                  />
                );
              }
              const unlimited = v !== undefined && v.limit === null;
              return (
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={e.label}
                    type="number"
                    min={0}
                    placeholder={unlimited ? 'Unlimited' : 'Not set'}
                    value={v?.limit ?? ''}
                    disabled={readOnly || unlimited}
                    onChange={(ev) =>
                      set(e.key, ev.target.value === '' ? undefined : { limit: Number(ev.target.value) })
                    }
                  />
                  <label className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-slate-600">
                    <input
                      type="checkbox"
                      checked={unlimited}
                      disabled={readOnly}
                      onChange={(ev) => set(e.key, ev.target.checked ? { limit: null } : undefined)}
                    />
                    Unlimited
                  </label>
                </div>
              );
            },
          },
        ]}
      />
      {!readOnly && (
        <div className="flex justify-end">
          <Button busy={busy} onClick={() => void save()}>
            Save entitlements
          </Button>
        </div>
      )}
    </div>
  );
}

/** Append-only price list with a form to add a new price (amounts entered in rupees). */
export function PriceEditor({
  prices,
  readOnly,
  allowOneTime,
  onAdd,
}: {
  prices: Price[];
  readOnly: boolean;
  allowOneTime?: boolean;
  onAdd: (p: { billingCycle: string; amountMinor: number; taxRateBp: number }) => Promise<void>;
}) {
  const [cycle, setCycle] = useState('monthly');
  const [amount, setAmount] = useState('');
  const [gst, setGst] = useState('18');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    const amountMinor = toMinor(amount);
    const taxRateBp = Math.round(Number(gst) * 100);
    if (!Number.isFinite(amountMinor) || amountMinor < 0) return setError('Enter a valid amount.');
    setBusy(true);
    setError('');
    try {
      await onAdd({ billingCycle: cycle, amountMinor, taxRateBp });
      setAmount('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      {prices.length === 0 ? (
        <p className="text-sm text-slate-600">No price yet. A plan without a price cannot be bought.</p>
      ) : (
        <Table
          rows={prices}
          rowKey={(p) => p.id}
          columns={[
            { header: 'Cycle', cell: (p) => p.billingCycle.replace('_', ' ') },
            { header: 'Amount', cell: (p) => formatMoney(p.amountMinor, p.currency) },
            { header: 'GST', cell: (p) => `${p.taxRateBp / 100}%` },
            { header: 'Effective from', cell: (p) => formatDate(p.effectiveFrom) },
          ]}
        />
      )}
      {!readOnly && (
        <div className="grid items-end gap-3 sm:grid-cols-4">
          {error && (
            <div className="sm:col-span-4">
              <Alert>{error}</Alert>
            </div>
          )}
          <Field label="Cycle">
            {(p) => (
              <Select {...p} value={cycle} onChange={(e) => setCycle(e.target.value)}>
                <option value="monthly">Monthly</option>
                <option value="annual">Annual</option>
                {allowOneTime && <option value="one_time">One-time</option>}
              </Select>
            )}
          </Field>
          <Field label="Amount (₹, before GST)">
            {(p) => (
              <Input {...p} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            )}
          </Field>
          <Field label="GST %">
            {(p) => <Input {...p} inputMode="decimal" value={gst} onChange={(e) => setGst(e.target.value)} />}
          </Field>
          <Button variant="secondary" busy={busy} disabled={!amount} onClick={() => void add()}>
            Add price
          </Button>
        </div>
      )}
      <p className="text-xs text-slate-500">
        Prices are never edited. A new price applies to new purchases and renewals; existing subscribers keep
        their agreed price until they renew.
      </p>
    </div>
  );
}
