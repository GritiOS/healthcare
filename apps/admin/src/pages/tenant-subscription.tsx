import type { SaasInvoice, Subscription } from '@hms/contracts';
import { ENTITLEMENT_CATALOGUE } from '@hms/contracts';
import {
  Alert,
  Button,
  Card,
  DescriptionList,
  errorMessage,
  Field,
  formatDate,
  formatMoney,
  Input,
  Loading,
  Select,
  SubscriptionStatusBadge,
  Table,
  UsageMeter,
  useAccess,
  useApi,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { InvoiceDialog, InvoiceTable } from './invoices';
import { usePlans } from './plans';

interface Override {
  id: string;
  key: string;
  value: { limit?: number | null; enabled?: boolean; add?: number };
  reason: string;
  expiresAt: string | null;
  createdAt: string;
}

const describe = (v: Override['value']) =>
  'enabled' in v
    ? v.enabled
      ? 'Included'
      : 'Not included'
    : v.limit === null
      ? 'Unlimited'
      : String(v.limit ?? v.add);

/** Subscription panel on the tenant page: plan, usage, invoices and the platform's commercial actions. */
export function TenantSubscriptionPanel({ tenantId }: { tenantId: string }) {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const plans = usePlans();
  const detail = useQuery({
    queryKey: ['tenant-subscription', tenantId],
    queryFn: () =>
      api.get<{ subscription: Subscription; overrides: Override[]; invoices: SaasInvoice[] }>(
        `/api/v1/platform/tenants/${tenantId}/subscription`,
      ),
  });
  const [viewing, setViewing] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [planCode, setPlanCode] = useState('');
  const [cycle, setCycle] = useState('monthly');
  const [issueInvoice, setIssueInvoice] = useState(true);
  const [days, setDays] = useState('14');
  const [reason, setReason] = useState('');
  const [ovKey, setOvKey] = useState('limit.doctors');
  const [ovValue, setOvValue] = useState('');
  const [ovReason, setOvReason] = useState('');
  if (detail.isError) return <Alert>{errorMessage(detail.error)}</Alert>;
  if (!detail.data) return <Loading />;
  const { subscription: s, overrides, invoices } = detail.data;
  const canEdit = access.has('platform.subscription:edit');
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMessage(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['tenant-subscription', tenantId] });
      setMessage({ tone: 'success', text: ok });
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err) });
    }
  };
  const ovDef = ENTITLEMENT_CATALOGUE.find((e) => e.key === ovKey)!;
  const ovPayload =
    ovDef.kind === 'feature'
      ? { enabled: ovValue === 'yes' }
      : { limit: ovValue.trim() === '' || ovValue === 'unlimited' ? null : Number(ovValue) };
  return (
    <>
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      <Card title="Subscription" actions={<SubscriptionStatusBadge status={s.status} />}>
        <DescriptionList
          items={[
            ['Plan', `${s.plan.name} v${s.plan.versionNumber}${s.isTrial ? ' (trial)' : ''}`],
            ['Trial ends', s.isTrial ? formatDate(s.trialEndsAt) : null],
            ['Billing', s.billingCycle],
            [
              'Agreed price',
              s.price
                ? `${formatMoney(s.price.amountMinor, s.price.currency)} + ${s.price.taxRateBp / 100}% GST`
                : null,
            ],
            [
              'Current period',
              s.currentPeriodStart
                ? `${formatDate(s.currentPeriodStart)} – ${formatDate(s.currentPeriodEnd)}`
                : null,
            ],
            [
              'Pending change',
              s.pendingChange ? `${s.pendingChange.planName} (${s.pendingChange.billingCycle})` : null,
            ],
            ['Cancels at period end', s.cancelAtPeriodEnd ? 'Yes' : null],
            ['Read-only until', s.readOnlyUntil ? formatDate(s.readOnlyUntil) : null],
            ['Outstanding', formatMoney(s.outstandingMinor)],
            ['Add-ons', s.addons.map((a) => `${a.name} × ${a.quantity}`).join(', ') || null],
          ]}
        />
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {s.usage.map((u) => (
            <UsageMeter key={u.key} item={u} />
          ))}
        </div>
      </Card>
      {canEdit && s.status !== 'archived' && (
        <Card title="Change plan">
          <div className="grid max-w-2xl items-end gap-3 sm:grid-cols-3">
            <Field label="Plan">
              {(p) => (
                <Select {...p} value={planCode} onChange={(e) => setPlanCode(e.target.value)}>
                  <option value="">Select…</option>
                  {plans.data?.data
                    .filter((pl) => pl.versions.some((v) => v.status === 'published'))
                    .map((pl) => (
                      <option key={pl.code} value={pl.code}>
                        {pl.name}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
            <Field label="Billing">
              {(p) => (
                <Select {...p} value={cycle} onChange={(e) => setCycle(e.target.value)}>
                  <option value="monthly">Monthly</option>
                  <option value="annual">Annual</option>
                </Select>
              )}
            </Field>
            <Button
              disabled={!planCode}
              onClick={() =>
                void act(
                  () =>
                    api.post(
                      `/api/v1/platform/tenants/${tenantId}/subscription/change`,
                      { planCode, billingCycle: cycle, issueInvoice },
                      { version: s.version },
                    ),
                  'Plan changed.',
                )
              }
            >
              Apply
            </Button>
            <label className="flex items-center gap-2 text-sm sm:col-span-3">
              <input
                type="checkbox"
                checked={issueInvoice}
                onChange={(e) => setIssueInvoice(e.target.checked)}
              />
              Issue an invoice (untick for a complimentary or offline-billed change)
            </label>
          </div>
        </Card>
      )}
      {canEdit && s.status !== 'archived' && (
        <Card title="Trial and cancellation">
          <div className="grid max-w-2xl items-end gap-3 sm:grid-cols-3">
            <Field label="Reason for the trial or cancellation change">
              {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
            </Field>
            {s.isTrial && (
              <>
                <Field label="Extend trial by (days)">
                  {(p) => (
                    <Input {...p} type="number" value={days} onChange={(e) => setDays(e.target.value)} />
                  )}
                </Field>
                <Button
                  variant="secondary"
                  disabled={reason.trim().length < 3}
                  onClick={() =>
                    void act(
                      () =>
                        api.post(`/api/v1/platform/tenants/${tenantId}/subscription/extend-trial`, {
                          days: Number(days),
                          reason,
                        }),
                      'Trial extended.',
                    )
                  }
                >
                  Extend trial
                </Button>
              </>
            )}
            {!['cancelled'].includes(s.status) && (
              <Button
                variant="danger"
                disabled={reason.trim().length < 3}
                onClick={() =>
                  void act(
                    () =>
                      api.post(
                        `/api/v1/platform/tenants/${tenantId}/subscription/cancel`,
                        { immediate: true, reason },
                        { version: s.version },
                      ),
                    'Subscription cancelled. Data stays readable for the configured period.',
                  )
                }
              >
                Cancel now
              </Button>
            )}
          </div>
        </Card>
      )}
      <Card title="Overrides">
        <p className="mb-3 text-sm text-slate-600">
          Overrides beat the plan and add-ons for this organization only. Use them for negotiated deals; each
          needs a reason and is audited.
        </p>
        <Table
          rows={overrides}
          rowKey={(o) => o.id}
          columns={[
            {
              header: 'Entitlement',
              cell: (o) => ENTITLEMENT_CATALOGUE.find((e) => e.key === o.key)?.label ?? o.key,
            },
            { header: 'Value', cell: (o) => describe(o.value) },
            { header: 'Reason', cell: (o) => o.reason },
            { header: 'Expires', cell: (o) => formatDate(o.expiresAt) },
            {
              header: '',
              cell: (o) =>
                canEdit && (
                  <Button
                    variant="ghost"
                    onClick={() =>
                      void act(
                        () => api.post(`/api/v1/platform/overrides/${o.id}/revoke`),
                        'Override revoked.',
                      )
                    }
                  >
                    Revoke
                  </Button>
                ),
            },
          ]}
        />
        {canEdit && (
          <div className="mt-4 grid max-w-3xl items-end gap-3 sm:grid-cols-4">
            <Field label="Entitlement">
              {(p) => (
                <Select
                  {...p}
                  value={ovKey}
                  onChange={(e) => {
                    setOvKey(e.target.value);
                    setOvValue('');
                  }}
                >
                  {ENTITLEMENT_CATALOGUE.map((e) => (
                    <option key={e.key} value={e.key}>
                      {e.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Value" hint={ovDef.kind === 'limit' ? 'Blank = unlimited' : undefined}>
              {(p) =>
                ovDef.kind === 'feature' ? (
                  <Select {...p} value={ovValue} onChange={(e) => setOvValue(e.target.value)}>
                    <option value="yes">Included</option>
                    <option value="no">Not included</option>
                  </Select>
                ) : (
                  <Input
                    {...p}
                    type="number"
                    min={0}
                    value={ovValue}
                    onChange={(e) => setOvValue(e.target.value)}
                  />
                )
              }
            </Field>
            <Field label="Reason">
              {(p) => <Input {...p} value={ovReason} onChange={(e) => setOvReason(e.target.value)} />}
            </Field>
            <Button
              variant="secondary"
              disabled={ovReason.trim().length < 3}
              onClick={() =>
                void act(
                  () =>
                    api.post(`/api/v1/platform/tenants/${tenantId}/overrides`, {
                      key: ovKey,
                      value: ovPayload,
                      reason: ovReason,
                    }),
                  'Override added.',
                ).then(() => setOvReason(''))
              }
            >
              Add override
            </Button>
          </div>
        )}
      </Card>
      <Card title="Invoices">
        <InvoiceTable invoices={invoices} onOpen={setViewing} />
      </Card>
      <InvoiceDialog id={viewing} onClose={() => setViewing(null)} />
    </>
  );
}
