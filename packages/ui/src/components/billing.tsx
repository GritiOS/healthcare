import type { SaasInvoice, SubscriptionStatus, UsageItem } from '@hms/contracts';
import { ReactNode } from 'react';
import { Badge } from './ui';

/** Amounts are stored in minor units (paise); display uses Indian grouping. */
export function formatMoney(amountMinor: number, currency = 'INR'): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency, minimumFractionDigits: 2 }).format(
    amountMinor / 100,
  );
}

export const formatDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

/** Rupees typed by a person → paise. Returns NaN for invalid input. */
export const toMinor = (rupees: string): number => {
  const n = Number(rupees.replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : Number.NaN;
};

export const SUBSCRIPTION_STATUS_TEXT: Record<SubscriptionStatus, string> = {
  trialing: 'Trial',
  active: 'Active',
  past_due: 'Payment overdue',
  restricted: 'Restricted (read-only)',
  expired: 'Expired (read-only)',
  suspended: 'Suspended (read-only)',
  cancelled: 'Cancelled (read-only)',
  archived: 'Archived',
};

const STATUS_TONE: Record<SubscriptionStatus, 'neutral' | 'success' | 'warning' | 'danger' | 'info'> = {
  trialing: 'info',
  active: 'success',
  past_due: 'warning',
  restricted: 'danger',
  expired: 'danger',
  suspended: 'danger',
  cancelled: 'neutral',
  archived: 'neutral',
};

export function SubscriptionStatusBadge({ status }: { status: SubscriptionStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{SUBSCRIPTION_STATUS_TEXT[status]}</Badge>;
}

export function InvoiceStatusBadge({ invoice }: { invoice: Pick<SaasInvoice, 'status' | 'overdue'> }) {
  if (invoice.status === 'paid') return <Badge tone="success">Paid</Badge>;
  if (invoice.status === 'void') return <Badge>Void</Badge>;
  return (
    <Badge tone={invoice.overdue ? 'danger' : 'warning'}>{invoice.overdue ? 'Overdue' : 'Unpaid'}</Badge>
  );
}

/** Usage against a limit; a null limit means unlimited. */
export function UsageMeter({ item }: { item: UsageItem }) {
  const pct = item.limit ? Math.min(100, Math.round((item.used / item.limit) * 100)) : 0;
  const over = item.limit !== null && item.used > item.limit;
  const tone = over ? 'bg-red-600' : pct >= 80 ? 'bg-amber-500' : 'bg-teal-600';
  return (
    <div>
      <div className="flex justify-between text-sm">
        <span className="text-slate-700">{item.label}</span>
        <span className="tabular-nums text-slate-900">
          {item.used.toLocaleString('en-IN')} /{' '}
          {item.limit === null ? 'Unlimited' : item.limit.toLocaleString('en-IN')}
        </span>
      </div>
      <div
        className="mt-1 h-2 rounded bg-slate-100"
        role="meter"
        aria-label={item.label}
        aria-valuemin={0}
        aria-valuemax={item.limit ?? undefined}
        aria-valuenow={item.used}
      >
        {item.limit !== null && <div className={`h-2 rounded ${tone}`} style={{ width: `${pct}%` }} />}
      </div>
    </div>
  );
}

const asText = (v: unknown) => (typeof v === 'string' ? v : '');

/** Printable invoice body: issuer, customer, lines, GST and payments. */
export function InvoiceDocument({ invoice, actions }: { invoice: SaasInvoice; actions?: ReactNode }) {
  const m = (n: number) => formatMoney(n, invoice.currency);
  return (
    <article className="space-y-5 text-sm" aria-label={`Invoice ${invoice.number}`}>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="font-semibold text-slate-900">{asText(invoice.issuer.legalName) || 'Platform'}</p>
          {asText(invoice.issuer.gstin) && (
            <p className="text-slate-600">GSTIN {asText(invoice.issuer.gstin)}</p>
          )}
          <p className="whitespace-pre-line text-slate-600">{asText(invoice.issuer.address)}</p>
        </div>
        <div className="text-right">
          <p className="text-lg font-semibold text-slate-900">Tax invoice {invoice.number}</p>
          <p className="text-slate-600">
            Issued {formatDate(invoice.issuedAt)} · Due {formatDate(invoice.dueAt)}
          </p>
          <div className="mt-1">
            <InvoiceStatusBadge invoice={invoice} />
          </div>
        </div>
      </header>
      <div>
        <p className="text-xs font-semibold uppercase text-slate-500">Billed to</p>
        <p className="font-medium text-slate-900">{asText(invoice.customer.legalName)}</p>
        {asText(invoice.customer.gstin) && (
          <p className="text-slate-600">GSTIN {asText(invoice.customer.gstin)}</p>
        )}
        <p className="text-slate-600">{asText(invoice.customer.address)}</p>
      </div>
      {invoice.periodStart && (
        <p className="text-slate-600">
          Service period {formatDate(invoice.periodStart)} – {formatDate(invoice.periodEnd)}
        </p>
      )}
      <table className="w-full">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs uppercase text-slate-500">
            <th className="py-2 font-medium">Description</th>
            <th className="py-2 text-right font-medium">Qty</th>
            <th className="py-2 text-right font-medium">Amount</th>
            <th className="py-2 text-right font-medium">GST</th>
          </tr>
        </thead>
        <tbody>
          {invoice.lines.map((l, i) => (
            <tr key={i} className="border-b border-slate-100">
              <td className="py-2">{l.description}</td>
              <td className="py-2 text-right tabular-nums">{l.quantity}</td>
              <td className="py-2 text-right tabular-nums">{m(l.amountMinor)}</td>
              <td className="py-2 text-right tabular-nums">
                {m(l.taxMinor)} <span className="text-slate-500">({l.taxRateBp / 100}%)</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="ml-auto grid max-w-xs grid-cols-2 gap-y-1 tabular-nums">
        <dt className="text-slate-600">Subtotal</dt>
        <dd className="text-right">{m(invoice.subtotalMinor)}</dd>
        <dt className="text-slate-600">GST</dt>
        <dd className="text-right">{m(invoice.taxMinor)}</dd>
        <dt className="font-semibold">Total</dt>
        <dd className="text-right font-semibold">{m(invoice.totalMinor)}</dd>
        <dt className="text-slate-600">Paid</dt>
        <dd className="text-right">{m(invoice.paidMinor)}</dd>
        <dt className="font-semibold">Balance</dt>
        <dd className="text-right font-semibold">{m(invoice.balanceMinor)}</dd>
      </dl>
      {invoice.payments.length > 0 && (
        <div>
          <p className="text-xs font-semibold uppercase text-slate-500">Payments received</p>
          <ul className="mt-1 space-y-1">
            {invoice.payments.map((p) => (
              <li key={p.id} className="flex justify-between">
                <span>
                  {formatDate(p.receivedAt)} · {p.method.replace('_', ' ')} · {p.reference}
                </span>
                <span className="tabular-nums">{m(p.amountMinor)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {invoice.voidReason && <p className="text-slate-600">Voided: {invoice.voidReason}</p>}
      {actions}
    </article>
  );
}
