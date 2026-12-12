import type { Bill, Charge, Payment, PaymentMode, Visit, VisitBilling } from '@hms/contracts';
import {
  Alert,
  Badge,
  Button,
  Card,
  Dialog,
  errorMessage,
  Field,
  formatMoney,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  toMinor,
  useAccess,
  useApi,
} from '@hms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useMasterOptions, optionLabel } from '../lib/data';
import { BranchPicker, useBranchChoice } from './appointments';
import { usePdf } from './prescribing';

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

const BILL_STATUS: Record<Bill['status'], [string, Tone]> = {
  issued: ['Unpaid', 'warning'],
  partially_paid: ['Part paid', 'info'],
  paid: ['Paid', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};

const CHARGE_STATUS: Record<Charge['status'], [string, Tone]> = {
  unbilled: ['Not billed', 'warning'],
  billed: ['Billed', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};

export const PAYMENT_MODE: Record<PaymentMode, string> = {
  cash: 'Cash',
  card: 'Card',
  upi: 'UPI',
  bank_transfer: 'Bank transfer',
  other: 'Other',
};

const taxRate = (bp: number) => `${(bp / 100).toFixed(bp % 100 ? 2 : 0)}%`;

function BillStatus({ status }: { status: Bill['status'] }) {
  return <Badge tone={BILL_STATUS[status][1]}>{BILL_STATUS[status][0]}</Badge>;
}

const printLink = (billId: string, receipt?: string) =>
  `/bills/${billId}/print${receipt ? `?receipt=${encodeURIComponent(receipt)}` : ''}`;

// ------------------------------------------------------------------------------------------------ visit billing
type DialogState =
  | { kind: 'charge' }
  | { kind: 'cancel-charge'; charge: Charge }
  | { kind: 'pay'; bill: Bill }
  | { kind: 'cancel-bill'; bill: Bill }
  | { kind: 'void'; payment: Payment }
  | null;

/** Charges, bills and payments of one visit (R9-5 to R9-7). */
export function VisitBillingCard({ visit }: { visit: Visit }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const pdf = usePdf();
  const [dialog, setDialog] = useState<DialogState>(null);
  const billing = useQuery({
    queryKey: ['billing', visit.id],
    queryFn: () => api.get<VisitBilling>(`/api/v1/visits/${visit.id}/billing`),
  });
  const refresh = async () => {
    setDialog(null);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['billing'] }),
      qc.invalidateQueries({ queryKey: ['visit'] }),
      qc.invalidateQueries({ queryKey: ['visits'] }),
      qc.invalidateQueries({ queryKey: ['bills'] }),
    ]);
  };
  const issue = useMutation({
    mutationFn: () => api.post<Bill>(`/api/v1/visits/${visit.id}/bills`),
    onSuccess: refresh,
  });
  const b = billing.data;
  const closed = visit.status === 'cancelled' || visit.status === 'entered_in_error';
  const canCharge = access.has('charge:create') && !closed;
  return (
    <Card
      title="Billing"
      actions={
        <span className="flex gap-2">
          {canCharge && (
            <Button
              variant="secondary"
              className="px-2 py-1 text-xs"
              onClick={() => setDialog({ kind: 'charge' })}
            >
              Add charge
            </Button>
          )}
          {access.has('bill:create') && b && b.unbilledMinor > 0 && (
            <Button className="px-2 py-1 text-xs" busy={issue.isPending} onClick={() => issue.mutate()}>
              Issue bill ({formatMoney(b.unbilledMinor)})
            </Button>
          )}
        </span>
      }
    >
      {billing.isError && <Alert>{errorMessage(billing.error)}</Alert>}
      {issue.isError && <Alert>{errorMessage(issue.error)}</Alert>}
      {!b ? (
        <Loading />
      ) : (
        <div className="grid gap-4">
          <Table
            rows={b.charges}
            rowKey={(c) => c.id}
            empty="No charges. A visit type with a consultation service adds the fee automatically."
            columns={[
              { header: 'Charge', cell: (c) => `${c.description} (${c.service.code})` },
              { header: 'Qty', cell: (c) => c.quantity },
              { header: 'Rate', cell: (c) => formatMoney(c.unitPriceMinor) },
              {
                header: 'Tax',
                cell: (c) => (c.taxRateBp ? `${formatMoney(c.taxMinor)} (${taxRate(c.taxRateBp)})` : '—'),
              },
              { header: 'Amount', cell: (c) => formatMoney(c.amountMinor + c.taxMinor) },
              {
                header: 'Status',
                cell: (c) => <Badge tone={CHARGE_STATUS[c.status][1]}>{CHARGE_STATUS[c.status][0]}</Badge>,
              },
              {
                header: '',
                cell: (c) =>
                  access.has('charge:create') &&
                  c.status === 'unbilled' && (
                    <Button
                      variant="secondary"
                      className="px-2 py-1 text-xs"
                      onClick={() => setDialog({ kind: 'cancel-charge', charge: c })}
                    >
                      Remove
                    </Button>
                  ),
              },
            ]}
          />
          {pdf.error && <Alert>{pdf.error}</Alert>}
          {b.bills.map((bill) => (
            <div key={bill.id} className="rounded-md p-3 ring-1 ring-slate-200">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm font-semibold">{bill.number}</span>
                  <BillStatus status={bill.status} />
                  <span className="text-sm text-slate-700">
                    Total {formatMoney(bill.totalMinor)} · Paid {formatMoney(bill.paidMinor)}
                    {bill.status !== 'cancelled' &&
                      bill.balanceMinor > 0 &&
                      ` · Due ${formatMoney(bill.balanceMinor)}`}
                  </span>
                </span>
                <span className="flex flex-wrap gap-2">
                  {access.has('payment:collect') && bill.status !== 'cancelled' && bill.balanceMinor > 0 && (
                    <Button className="px-2 py-1 text-xs" onClick={() => setDialog({ kind: 'pay', bill })}>
                      Collect payment
                    </Button>
                  )}
                  {access.has('bill:cancel') && bill.status === 'issued' && bill.paidMinor === 0 && (
                    <Button
                      variant="secondary"
                      className="px-2 py-1 text-xs"
                      onClick={() => setDialog({ kind: 'cancel-bill', bill })}
                    >
                      Cancel bill
                    </Button>
                  )}
                  <a
                    href={printLink(bill.id)}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
                  >
                    Print bill
                  </a>
                  <Button
                    variant="secondary"
                    className="px-2 py-1 text-xs"
                    onClick={() => void pdf.open(`/api/v1/bills/${bill.id}/pdf`)}
                  >
                    Bill PDF
                  </Button>
                </span>
              </div>
              {bill.cancelReason && (
                <p className="mt-1 text-sm text-slate-600">Cancelled: {bill.cancelReason}</p>
              )}
              {bill.payments.length > 0 && (
                <ul className="mt-2 grid gap-1 text-sm">
                  {bill.payments.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center gap-2">
                      <span className="font-mono">{p.receiptNumber}</span>
                      <span>
                        {formatMoney(p.amountMinor)} · {PAYMENT_MODE[p.mode]}
                        {p.reference ? ` (${p.reference})` : ''}
                      </span>
                      {p.status === 'voided' ? (
                        <Badge>Voided: {p.voidReason}</Badge>
                      ) : (
                        <>
                          <a
                            href={printLink(bill.id, p.receiptNumber)}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs text-teal-700 hover:underline"
                          >
                            Print receipt
                          </a>
                          <button
                            type="button"
                            className="text-xs text-teal-700 hover:underline"
                            onClick={() => void pdf.open(`/api/v1/payments/${p.id}/receipt`)}
                          >
                            Receipt PDF
                          </button>
                          {access.has('bill:cancel') && (
                            <button
                              type="button"
                              className="text-xs text-red-700 hover:underline"
                              onClick={() => setDialog({ kind: 'void', payment: p })}
                            >
                              Void
                            </button>
                          )}
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
      <Dialog open={dialog?.kind === 'charge'} title="Add a charge" onClose={() => setDialog(null)}>
        {dialog?.kind === 'charge' && <AddChargeForm visitId={visit.id} onDone={refresh} />}
      </Dialog>
      <Dialog open={dialog?.kind === 'pay'} title="Collect payment" onClose={() => setDialog(null)}>
        {dialog?.kind === 'pay' && <PaymentForm bill={dialog.bill} onDone={refresh} />}
      </Dialog>
      <Dialog
        open={dialog?.kind === 'cancel-charge'}
        title="Remove the charge"
        onClose={() => setDialog(null)}
      >
        {dialog?.kind === 'cancel-charge' && (
          <BillingReasonForm
            submit="Remove charge"
            onSubmit={(reason) => api.post(`/api/v1/charges/${dialog.charge.id}/cancel`, { reason })}
            onDone={refresh}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'cancel-bill'} title="Cancel the bill" onClose={() => setDialog(null)}>
        {dialog?.kind === 'cancel-bill' && (
          <BillingReasonForm
            submit="Cancel bill"
            note="The bill stays on record as cancelled; its charges become unbilled again so a corrected bill can be issued."
            onSubmit={(reason) =>
              api.post(`/api/v1/bills/${dialog.bill.id}/cancel`, { reason }, { version: dialog.bill.version })
            }
            onDone={refresh}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'void'} title="Void the payment" onClose={() => setDialog(null)}>
        {dialog?.kind === 'void' && (
          <BillingReasonForm
            submit="Void payment"
            note="Only payments received today can be voided. The receipt stays on record, marked void."
            onSubmit={(reason) => api.post(`/api/v1/payments/${dialog.payment.id}/void`, { reason })}
            onDone={refresh}
          />
        )}
      </Dialog>
    </Card>
  );
}

function BillingReasonForm({
  submit,
  note,
  onSubmit,
  onDone,
}: {
  submit: string;
  note?: string;
  onSubmit: (reason: string) => Promise<unknown>;
  onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const m = useMutation({ mutationFn: () => onSubmit(reason.trim()), onSuccess: onDone });
  return (
    <div className="grid gap-4">
      {note && <Alert tone="info">{note}</Alert>}
      <Field label="Reason">
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={reason.trim().length < 3} onClick={() => m.mutate()}>
          {submit}
        </Button>
      </div>
    </div>
  );
}

function AddChargeForm({ visitId, onDone }: { visitId: string; onDone: () => void }) {
  const api = useApi();
  const services = useMasterOptions('services');
  const active = (services.data?.data ?? []).filter((s) => s.isActive);
  const [serviceId, setServiceId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const m = useMutation({
    mutationFn: () =>
      api.post<Charge>(`/api/v1/visits/${visitId}/charges`, { serviceId, quantity: Number(quantity) }),
    onSuccess: onDone,
  });
  if (services.isLoading) return <Loading />;
  return (
    <div className="grid gap-4">
      <Alert tone="info">The price comes from the branch tariff for the patient’s category.</Alert>
      <Field label="Service">
        {(f) => (
          <Select {...f} value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
            <option value="">Choose a service</option>
            {active.map((s) => (
              <option key={s.id} value={s.id}>
                {optionLabel(s)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="w-28">
        <Field label="Quantity">
          {(f) => (
            <Input
              {...f}
              type="number"
              min={1}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          )}
        </Field>
      </div>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button
          busy={m.isPending}
          disabled={!serviceId || !(Number(quantity) >= 1)}
          onClick={() => m.mutate()}
        >
          Add charge
        </Button>
      </div>
    </div>
  );
}

function PaymentForm({ bill, onDone }: { bill: Bill; onDone: () => void }) {
  const api = useApi();
  const [amount, setAmount] = useState((bill.balanceMinor / 100).toFixed(2));
  const [mode, setMode] = useState<PaymentMode>('cash');
  const [reference, setReference] = useState('');
  const minor = toMinor(amount);
  const m = useMutation({
    mutationFn: () =>
      api.post<Payment>(`/api/v1/bills/${bill.id}/payments`, {
        amountMinor: minor,
        mode,
        reference: reference.trim() || undefined,
      }),
    onSuccess: onDone,
  });
  const valid = minor > 0 && minor <= bill.balanceMinor && (mode === 'cash' || reference.trim().length > 0);
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">
        Bill {bill.number}: due {formatMoney(bill.balanceMinor)}
      </p>
      <Field label="Amount (₹)">
        {(f) => (
          <Input {...f} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        )}
      </Field>
      <Field label="Mode">
        {(f) => (
          <Select {...f} value={mode} onChange={(e) => setMode(e.target.value as PaymentMode)}>
            {Object.entries(PAYMENT_MODE).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {mode !== 'cash' && (
        <Field label="Transaction reference">
          {(f) => <Input {...f} value={reference} onChange={(e) => setReference(e.target.value)} />}
        </Field>
      )}
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!valid} onClick={() => m.mutate()}>
          Record payment
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ bills list
interface BillList {
  date: string;
  data: Omit<Bill, 'lines' | 'issuer'>[];
}

/** Bills issued at a branch on a day, with the day's collection by mode. */
export function BillsPage() {
  const api = useApi();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [date, setDate] = useState('');
  const bills = useQuery({
    queryKey: ['bills', branchId, date],
    queryFn: () => api.get<BillList>('/api/v1/bills', { branchId, date: date || undefined }),
    enabled: !!branchId,
  });
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  const rows = bills.data?.data ?? [];
  const valid = rows.filter((b) => b.status !== 'cancelled');
  const byMode = new Map<string, number>();
  for (const b of rows)
    for (const p of b.payments)
      if (p.status === 'received') byMode.set(p.mode, (byMode.get(p.mode) ?? 0) + p.amountMinor);
  return (
    <>
      <PageHeader title="Bills" description="Bills issued on a day. Open the visit to collect payments." />
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          <div className="w-44">
            <Field label="Date">
              {(f) => (
                <Input
                  {...f}
                  type="date"
                  value={date || bills.data?.date || ''}
                  onChange={(e) => setDate(e.target.value)}
                />
              )}
            </Field>
          </div>
          {bills.data && (
            <p className="pb-2 text-sm text-slate-700">
              Billed {formatMoney(valid.reduce((s, b) => s + b.totalMinor, 0))} · Outstanding{' '}
              {formatMoney(valid.reduce((s, b) => s + b.balanceMinor, 0))}
              {[...byMode].map(
                ([mode, amount]) => ` · ${PAYMENT_MODE[mode as PaymentMode]} ${formatMoney(amount)}`,
              )}
            </p>
          )}
        </div>
      </Card>
      <div className="mt-4">
        {bills.isError && <Alert>{errorMessage(bills.error)}</Alert>}
        {!bills.data ? (
          <Loading />
        ) : (
          <Card>
            <Table
              rows={rows}
              rowKey={(b) => b.id}
              empty="No bills on this day."
              columns={[
                { header: 'Bill', cell: (b) => <span className="font-mono">{b.number}</span> },
                {
                  header: 'Visit',
                  cell: (b) => (
                    <Link
                      to="/visits/$id"
                      params={{ id: b.encounterId }}
                      className="text-teal-700 hover:underline"
                    >
                      {b.encounterNumber}
                    </Link>
                  ),
                },
                { header: 'Patient', cell: (b) => `${b.patient.name} (${b.patient.uhid})` },
                { header: 'Total', cell: (b) => formatMoney(b.totalMinor) },
                { header: 'Paid', cell: (b) => formatMoney(b.paidMinor) },
                { header: 'Status', cell: (b) => <BillStatus status={b.status} /> },
                {
                  header: '',
                  cell: (b) => (
                    <a
                      href={printLink(b.id)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm text-teal-700 hover:underline"
                    >
                      Print
                    </a>
                  ),
                },
              ]}
            />
          </Card>
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ print
/** Printable bill, or one receipt of it when `receipt` is given (R9-11: HTML print; PDFs come in Phase 11). */
export function BillPrintPage({ id, receipt }: { id: string; receipt?: string }) {
  const api = useApi();
  const bill = useQuery({ queryKey: ['bill', id], queryFn: () => api.get<Bill>(`/api/v1/bills/${id}`) });
  if (bill.isError) return <Alert>{errorMessage(bill.error)}</Alert>;
  if (!bill.data) return <Loading />;
  const b = bill.data;
  const payment = receipt ? b.payments.find((p) => p.receiptNumber === receipt) : undefined;
  const issuedOn = new Date(b.issuedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <div className="mx-auto max-w-3xl bg-white p-8 text-sm text-slate-900 print:p-0">
      <div className="mb-4 flex justify-end gap-2 print:hidden">
        <Button onClick={() => window.print()}>Print</Button>
      </div>
      <header className="border-b border-slate-300 pb-3">
        <h1 className="text-xl font-semibold">{b.issuer.legalName ?? b.issuer.hospital}</h1>
        <p>
          {b.issuer.hospital} · {b.issuer.branch}
        </p>
        {b.issuer.address && <p>{b.issuer.address}</p>}
        <p>
          {[b.issuer.phone && `Phone ${b.issuer.phone}`, b.issuer.gstin && `GSTIN ${b.issuer.gstin}`]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </header>
      <h2 className="mt-4 text-lg font-semibold">
        {payment ? 'Payment receipt' : b.status === 'cancelled' ? 'Bill (CANCELLED)' : 'Bill'}
      </h2>
      <div className="mt-2 grid grid-cols-2 gap-1">
        <p>
          {payment ? 'Receipt' : 'Bill'} no:{' '}
          <span className="font-mono">{payment?.receiptNumber ?? b.number}</span>
        </p>
        <p>
          Date:{' '}
          {payment
            ? new Date(payment.receivedAt).toLocaleString('en-IN', {
                dateStyle: 'medium',
                timeStyle: 'short',
              })
            : issuedOn}
        </p>
        <p>
          Patient: {b.patient.name} ({b.patient.uhid})
        </p>
        <p>Visit: {b.encounterNumber}</p>
        {payment && <p>Against bill: {b.number}</p>}
      </div>
      {payment ? (
        <div className="mt-4 grid gap-1">
          <p className="text-base">
            Received <strong>{formatMoney(payment.amountMinor)}</strong> by {PAYMENT_MODE[payment.mode]}
            {payment.reference ? ` (ref ${payment.reference})` : ''}.
          </p>
          {payment.status === 'voided' && (
            <p className="font-semibold text-red-700">VOID: {payment.voidReason}</p>
          )}
          <p>
            Bill total {formatMoney(b.totalMinor)} · Paid to date {formatMoney(b.paidMinor)} · Balance{' '}
            {formatMoney(b.balanceMinor)}
          </p>
        </div>
      ) : (
        <>
          <table className="mt-4 w-full border-collapse">
            <thead>
              <tr className="border-b border-slate-300 text-left">
                <th className="py-1">#</th>
                <th>Description</th>
                <th>SAC/HSN</th>
                <th className="text-right">Qty</th>
                <th className="text-right">Rate</th>
                <th className="text-right">Amount</th>
                <th className="text-right">Tax</th>
              </tr>
            </thead>
            <tbody>
              {b.lines.map((l) => (
                <tr key={l.lineNo} className="border-b border-slate-200">
                  <td className="py-1">{l.lineNo}</td>
                  <td>{l.description}</td>
                  <td>{l.sacHsn ?? '—'}</td>
                  <td className="text-right">{l.quantity}</td>
                  <td className="text-right">{formatMoney(l.unitPriceMinor)}</td>
                  <td className="text-right">{formatMoney(l.amountMinor)}</td>
                  <td className="text-right">
                    {l.taxRateBp ? `${formatMoney(l.taxMinor)} (${taxRate(l.taxRateBp)})` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-3 ml-auto grid w-64 gap-1">
            <p className="flex justify-between">
              <span>Subtotal</span>
              <span>{formatMoney(b.subtotalMinor)}</span>
            </p>
            <p className="flex justify-between">
              <span>Tax</span>
              <span>{formatMoney(b.taxMinor)}</span>
            </p>
            <p className="flex justify-between border-t border-slate-300 pt-1 font-semibold">
              <span>Total</span>
              <span>{formatMoney(b.totalMinor)}</span>
            </p>
            <p className="flex justify-between">
              <span>Paid</span>
              <span>{formatMoney(b.paidMinor)}</span>
            </p>
            <p className="flex justify-between font-semibold">
              <span>Balance</span>
              <span>{formatMoney(b.balanceMinor)}</span>
            </p>
          </div>
          {b.cancelReason && <p className="mt-3 font-semibold text-red-700">Cancelled: {b.cancelReason}</p>}
        </>
      )}
      <p className="mt-8 text-xs text-slate-500">Computer-generated document.</p>
    </div>
  );
}
