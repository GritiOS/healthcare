import type { Addon, BillingCycle, Price, SaasInvoice, Subscription } from '@hms/contracts';
import { ENTITLEMENT_CATALOGUE } from '@hms/contracts';
import {
  Alert,
  Badge,
  Button,
  Card,
  DescriptionList,
  Dialog,
  EmptyState,
  errorMessage,
  Field,
  formatDate,
  formatMoney,
  Input,
  InvoiceDocument,
  InvoiceStatusBadge,
  Loading,
  PageHeader,
  Select,
  SubscriptionStatusBadge,
  Table,
  UsageMeter,
  useAccess,
  useApi,
  useAuth,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Page } from '../lib/data';

interface PurchasablePlan {
  code: string;
  name: string;
  description: string | null;
  entitlements: Record<string, { limit?: number | null; enabled?: boolean; add?: number }>;
  prices: Price[];
}

const DAY = 86_400_000;
const daysUntil = (iso: string | null) => (iso ? Math.ceil((new Date(iso).getTime() - Date.now()) / DAY) : 0);
const cycleText: Record<BillingCycle, string> = { monthly: 'Monthly', annual: 'Annual' };

export function useSubscription(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['subscription'],
    queryFn: () => api.get<Subscription>('/api/v1/subscription'),
    enabled,
  });
}

/** Status messages shared by the banner and the subscription page. */
export function subscriptionNotice(
  s: Pick<Subscription, 'status' | 'trialEndsAt' | 'readOnlyUntil' | 'outstandingMinor'>,
): { tone: 'info' | 'warning' | 'error'; text: string } | null {
  switch (s.status) {
    case 'trialing': {
      const d = daysUntil(s.trialEndsAt);
      return d <= 7
        ? {
            tone: 'warning',
            text: `Your free trial ends in ${d} day${d === 1 ? '' : 's'}. Choose a plan to keep full access.`,
          }
        : null;
    }
    case 'past_due':
      return {
        tone: 'warning',
        text: `A payment of ${formatMoney(s.outstandingMinor)} is overdue. Pay it to avoid read-only mode.`,
      };
    case 'expired':
    case 'restricted':
    case 'suspended':
      return {
        tone: 'error',
        text: 'Your subscription is read-only: records can be viewed and exported, but not changed. All data is kept.',
      };
    case 'cancelled':
      return {
        tone: 'error',
        text: `Your subscription has ended. Data can be viewed and exported until ${formatDate(s.readOnlyUntil)}.`,
      };
    default:
      return null;
  }
}

export function SubscriptionPage() {
  const api = useApi();
  const access = useAccess();
  const { reload } = useAuth();
  const qc = useQueryClient();
  const sub = useSubscription();
  const invoices = useQuery({
    queryKey: ['subscription', 'invoices'],
    queryFn: () => api.get<Page<SaasInvoice>>('/api/v1/subscription/invoices', { limit: 100 }),
  });
  const canManage = access.organizationWide('subscription:manage');
  const [dialog, setDialog] = useState<'plan' | 'addon' | 'cancel' | null>(null);
  const [viewing, setViewing] = useState<SaasInvoice | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  if (sub.isError) return <Alert>{errorMessage(sub.error)}</Alert>;
  if (!sub.data) return <Loading />;
  const s = sub.data;
  const refresh = async (text?: string) => {
    await qc.invalidateQueries({ queryKey: ['subscription'] });
    await reload();
    if (text) setMessage({ tone: 'success', text });
    setDialog(null);
  };
  const undoCancel = async () => {
    try {
      await api.post('/api/v1/subscription/undo-cancel', {}, { version: s.version });
      await refresh('Cancellation withdrawn.');
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err) });
    }
  };
  const notice = subscriptionNotice(s);
  const ended = s.status === 'cancelled' || s.status === 'archived';
  return (
    <>
      <PageHeader
        title="Subscription"
        description="Your plan, limits, usage and invoices."
        actions={
          canManage &&
          !ended && (
            <div className="flex gap-2">
              <Button onClick={() => setDialog('plan')}>{s.isTrial ? 'Choose a plan' : 'Change plan'}</Button>
              {!s.isTrial && (
                <Button variant="secondary" onClick={() => setDialog('addon')}>
                  Buy add-on
                </Button>
              )}
            </div>
          )
        }
      />
      <div className="space-y-6">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
        {s.pendingChange && (
          <Alert tone="info">
            Changing to {s.pendingChange.planName} ({cycleText[s.pendingChange.billingCycle].toLowerCase()})
            on {formatDate(s.currentPeriodEnd)}.
            {s.pendingChange.holdReason && ` On hold: ${s.pendingChange.holdReason}`}
          </Alert>
        )}
        {s.cancelAtPeriodEnd && (
          <Alert tone="warning">
            The subscription is set to end on {formatDate(s.currentPeriodEnd)}. Your data stays available
            read-only afterwards.{' '}
            {canManage && (
              <Button variant="secondary" onClick={() => void undoCancel()}>
                Keep my subscription
              </Button>
            )}
          </Alert>
        )}
        <Card title="Plan">
          <DescriptionList
            items={[
              ['Plan', `${s.plan.name}${s.isTrial ? ' (free trial)' : ''}`],
              ['Status', <SubscriptionStatusBadge key="s" status={s.status} />],
              ...(s.isTrial
                ? ([
                    [
                      'Trial ends',
                      `${formatDate(s.trialEndsAt)} (${Math.max(0, daysUntil(s.trialEndsAt))} days left)`,
                    ],
                  ] as [string, string][])
                : ([
                    ['Billing', s.billingCycle ? cycleText[s.billingCycle] : '—'],
                    [
                      'Price',
                      s.price
                        ? `${formatMoney(s.price.amountMinor, s.price.currency)} + GST ${s.price.taxRateBp / 100}%`
                        : '—',
                    ],
                    [
                      'Current period',
                      `${formatDate(s.currentPeriodStart)} – ${formatDate(s.currentPeriodEnd)}`,
                    ],
                  ] as [string, string][])),
              ['Outstanding', formatMoney(s.outstandingMinor)],
              ...(s.addons.length
                ? ([['Add-ons', s.addons.map((a) => `${a.name} × ${a.quantity}`).join(', ')]] as [
                    string,
                    string,
                  ][])
                : []),
            ]}
          />
          {canManage && !ended && !s.isTrial && !s.cancelAtPeriodEnd && (
            <div className="mt-4">
              <Button variant="ghost" onClick={() => setDialog('cancel')}>
                Cancel subscription
              </Button>
            </div>
          )}
        </Card>
        {s.outstandingMinor > 0 && (
          <Card title="How to pay">
            <p className="whitespace-pre-line text-sm text-slate-700">{s.paymentInstructions}</p>
            <p className="mt-2 text-sm text-slate-600">
              Quote the invoice number with your payment. It is applied once our team records it.
            </p>
          </Card>
        )}
        <Card title="Usage and limits">
          <div className="grid gap-4 sm:grid-cols-2">
            {s.usage.map((u) => (
              <UsageMeter key={u.key} item={u} />
            ))}
          </div>
          <h3 className="mt-6 text-sm font-semibold text-slate-800">Included modules</h3>
          <ul className="mt-2 flex flex-wrap gap-2">
            {ENTITLEMENT_CATALOGUE.filter((e) => e.kind === 'feature' && s.features[e.key]).map((e) => (
              <li key={e.key}>
                <Badge tone="info">{e.label}</Badge>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Invoices">
          {!invoices.data ? (
            <Loading />
          ) : invoices.data.data.length === 0 ? (
            <EmptyState>No invoices yet.</EmptyState>
          ) : (
            <Table
              rows={invoices.data.data}
              rowKey={(i) => i.id}
              columns={[
                {
                  header: 'Number',
                  cell: (i) => (
                    <button className="font-mono text-teal-700 hover:underline" onClick={() => setViewing(i)}>
                      {i.number}
                    </button>
                  ),
                },
                { header: 'Issued', cell: (i) => formatDate(i.issuedAt) },
                { header: 'Due', cell: (i) => formatDate(i.dueAt) },
                {
                  header: 'Total',
                  cell: (i) => formatMoney(i.totalMinor, i.currency),
                  className: 'text-right',
                },
                {
                  header: 'Balance',
                  cell: (i) => formatMoney(i.balanceMinor, i.currency),
                  className: 'text-right',
                },
                { header: 'Status', cell: (i) => <InvoiceStatusBadge invoice={i} /> },
              ]}
            />
          )}
        </Card>
      </div>
      <Dialog
        wide
        open={dialog === 'plan'}
        title={s.isTrial ? 'Choose a plan' : 'Change plan'}
        onClose={() => setDialog(null)}
      >
        <ChangePlan subscription={s} onDone={refresh} />
      </Dialog>
      <Dialog open={dialog === 'addon'} title="Buy add-on" onClose={() => setDialog(null)}>
        <BuyAddon subscription={s} onDone={refresh} />
      </Dialog>
      <Dialog open={dialog === 'cancel'} title="Cancel subscription" onClose={() => setDialog(null)}>
        <CancelSubscription subscription={s} onDone={refresh} />
      </Dialog>
      <Dialog wide open={!!viewing} title="Invoice" onClose={() => setViewing(null)}>
        {viewing && (
          <InvoiceDocument
            invoice={viewing}
            actions={
              <div className="flex justify-end">
                <Button variant="secondary" onClick={() => window.print()}>
                  Print
                </Button>
              </div>
            }
          />
        )}
      </Dialog>
    </>
  );
}

function usePurchasable() {
  const api = useApi();
  return useQuery({
    queryKey: ['subscription', 'plans'],
    queryFn: () => api.get<{ data: PurchasablePlan[]; addons: Addon[] }>('/api/v1/subscription/plans'),
  });
}

const priceFor = (prices: Price[], cycle: string) => prices.find((p) => p.billingCycle === cycle);
const LIMIT_KEYS = ['limit.doctors', 'limit.staff_users', 'limit.hospitals', 'limit.branches'] as const;

function ChangePlan({
  subscription: s,
  onDone,
}: {
  subscription: Subscription;
  onDone: (m: string) => Promise<void>;
}) {
  const api = useApi();
  const plans = usePurchasable();
  const [cycle, setCycle] = useState<BillingCycle>(s.billingCycle ?? 'monthly');
  const [chosen, setChosen] = useState<string>('');
  const [error, setError] = useState('');
  const [violations, setViolations] = useState<{ key: string; limit: number; used: number }[]>([]);
  const [busy, setBusy] = useState(false);
  if (!plans.data) return <Loading />;
  const submit = async () => {
    setBusy(true);
    setError('');
    setViolations([]);
    try {
      const r = await api.post<{ effective: 'now' | 'period_end'; invoiceId: string | null }>(
        '/api/v1/subscription/change',
        { planCode: chosen, billingCycle: cycle },
        { version: s.version },
      );
      await onDone(
        r.effective === 'now'
          ? `Plan changed.${r.invoiceId ? ' An invoice has been issued; see Invoices below.' : ''}`
          : 'The change is scheduled for the end of the current period.',
      );
    } catch (err) {
      setError(errorMessage(err));
      const v = (err as { problem?: { violations?: typeof violations } }).problem?.violations;
      if (v) setViolations(v);
    } finally {
      setBusy(false);
    }
  };
  const label = (k: string) => ENTITLEMENT_CATALOGUE.find((e) => e.key === `limit.${k}`)?.label ?? k;
  return (
    <div className="space-y-4">
      {error && <Alert>{error}</Alert>}
      {violations.length > 0 && (
        <Alert tone="warning">
          Reduce usage first:{' '}
          {violations.map((v) => `${label(v.key)} ${v.used} in use, the plan allows ${v.limit}`).join('; ')}.
        </Alert>
      )}
      <Field label="Billing">
        {(p) => (
          <Select {...p} value={cycle} onChange={(e) => setCycle(e.target.value as BillingCycle)}>
            <option value="monthly">Monthly</option>
            <option value="annual">Annual</option>
          </Select>
        )}
      </Field>
      <fieldset className="space-y-2">
        <legend className="sr-only">Plan</legend>
        {plans.data.data.map((p) => {
          const price = priceFor(p.prices, cycle);
          const current = !s.isTrial && p.code === s.plan.code && cycle === s.billingCycle;
          return (
            <label
              key={p.code}
              className={`flex cursor-pointer gap-3 rounded-md p-3 ring-1 ${chosen === p.code ? 'ring-2 ring-teal-700' : 'ring-slate-200'} ${!price || current ? 'opacity-60' : ''}`}
            >
              <input
                type="radio"
                name="plan"
                value={p.code}
                disabled={!price || current}
                checked={chosen === p.code}
                onChange={() => setChosen(p.code)}
                className="mt-1"
              />
              <span className="flex-1">
                <span className="flex justify-between font-medium text-slate-900">
                  {p.name}
                  <span className="tabular-nums">
                    {price ? `${formatMoney(price.amountMinor, price.currency)} + GST` : 'Contact sales'}
                  </span>
                </span>
                <span className="block text-sm text-slate-600">
                  {LIMIT_KEYS.map((k) => {
                    const v = p.entitlements[k]?.limit;
                    const name = ENTITLEMENT_CATALOGUE.find((e) => e.key === k)!.label;
                    return `${name}: ${v === null || v === undefined ? 'unlimited' : v}`;
                  }).join(' · ')}
                  {current && ' · Current plan'}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>
      <p className="text-sm text-slate-600">
        Upgrades apply now and are charged for the rest of the period. Downgrades apply at the end of the
        period.
      </p>
      <div className="flex justify-end">
        <Button disabled={!chosen} busy={busy} onClick={() => void submit()}>
          Confirm
        </Button>
      </div>
    </div>
  );
}

function BuyAddon({
  subscription: s,
  onDone,
}: {
  subscription: Subscription;
  onDone: (m: string) => Promise<void>;
}) {
  const api = useApi();
  const plans = usePurchasable();
  const [code, setCode] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!plans.data) return <Loading />;
  const available = plans.data.addons.filter((a) => priceFor(a.prices, s.billingCycle ?? 'monthly'));
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await api.post('/api/v1/subscription/addons', { addonCode: code, quantity });
      await onDone('Add-on added. An invoice has been issued.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  if (!available.length) return <EmptyState>No add-ons are available for your billing cycle.</EmptyState>;
  return (
    <div className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <Field label="Add-on">
        {(p) => (
          <Select {...p} value={code} onChange={(e) => setCode(e.target.value)}>
            <option value="">Select…</option>
            {available.map((a) => {
              const price = priceFor(a.prices, s.billingCycle ?? 'monthly')!;
              return (
                <option key={a.code} value={a.code}>
                  {a.name} — {formatMoney(price.amountMinor, price.currency)} + GST each
                </option>
              );
            })}
          </Select>
        )}
      </Field>
      <Field label="Quantity">
        {(p) => (
          <Input
            {...p}
            type="number"
            min={1}
            max={100}
            value={quantity}
            onChange={(e) => setQuantity(Number(e.target.value))}
          />
        )}
      </Field>
      <p className="text-sm text-slate-600">
        Charged for the rest of the current period, then renewed with your plan.
      </p>
      <div className="flex justify-end">
        <Button disabled={!code || quantity < 1} busy={busy} onClick={() => void submit()}>
          Buy
        </Button>
      </div>
    </div>
  );
}

function CancelSubscription({
  subscription: s,
  onDone,
}: {
  subscription: Subscription;
  onDone: (m: string) => Promise<void>;
}) {
  const api = useApi();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await api.post('/api/v1/subscription/cancel', { reason }, { version: s.version });
      await onDone('Cancellation scheduled.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-700">
        Your subscription stays active until {formatDate(s.currentPeriodEnd)}. Afterwards your organization
        can view and export its records for 90 days. Patient records are never deleted.
      </p>
      <Field label="Reason">
        {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      <div className="flex justify-end">
        <Button
          variant="danger"
          disabled={reason.trim().length < 3}
          busy={busy}
          onClick={() => void submit()}
        >
          Cancel at period end
        </Button>
      </div>
    </div>
  );
}
