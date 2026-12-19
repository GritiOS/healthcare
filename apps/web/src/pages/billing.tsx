import type {
  Bill,
  Charge,
  Deposit,
  DiscountApproval,
  Patient,
  Payment,
  PaymentMode,
  Visit,
  VisitBilling,
  VisitInsurance,
} from '@hms/contracts';
import { PAYMENT_MODES } from '@hms/contracts';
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
import { PaymentLinkButton } from './integrations';

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

const BILL_STATUS: Record<Bill['status'], [string, Tone]> = {
  issued: ['Unpaid', 'warning'],
  partially_paid: ['Part paid', 'info'],
  paid: ['Paid', 'success'],
  credited: ['Credited', 'neutral'],
  cancelled: ['Cancelled', 'neutral'],
};

const CHARGE_STATUS: Record<Charge['status'], [string, Tone]> = {
  unbilled: ['Not billed', 'warning'],
  billed: ['Billed', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};

export const PAYMENT_MODE: Record<Payment['mode'], string> = {
  cash: 'Cash',
  card: 'Card',
  upi: 'UPI',
  bank_transfer: 'Bank transfer',
  other: 'Other',
  deposit: 'Deposit',
  online: 'Online',
};

/** The patient with UHID, or the walk-in customer of a pharmacy sale. */
export const billParty = (b: Pick<Bill, 'patient' | 'customer'>) =>
  b.patient
    ? `${b.patient.name} (${b.patient.uhid})`
    : `${b.customer?.name ?? '—'}${b.customer?.phone ? ` · ${b.customer.phone}` : ''}`;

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
  | { kind: 'issue' }
  | { kind: 'credit'; bill: Bill }
  | { kind: 'refund'; bill: Bill }
  | { kind: 'deposit-pay'; bill: Bill }
  | { kind: 'cancel-credit'; id: string; number: string }
  | { kind: 'void-refund'; id: string; number: string }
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
            <Button className="px-2 py-1 text-xs" onClick={() => setDialog({ kind: 'issue' })}>
              Issue bill ({formatMoney(b.unbilledMinor)})
            </Button>
          )}
        </span>
      }
    >
      {billing.isError && <Alert>{errorMessage(billing.error)}</Alert>}
      {!b ? (
        <Loading />
      ) : (
        <div className="grid gap-4">
          <Table
            rows={b.charges}
            rowKey={(c) => c.id}
            empty="No charges. A visit type with a consultation service adds the fee automatically."
            columns={[
              {
                header: 'Charge',
                cell: (c) => (c.service ? `${c.description} (${c.service.code})` : c.description),
              },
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
                    {bill.creditedMinor > 0 && ` · Credited ${formatMoney(bill.creditedMinor)}`}
                    {bill.refundedMinor > 0 && ` · Refunded ${formatMoney(bill.refundedMinor)}`}
                    {bill.status !== 'cancelled' &&
                      bill.balanceMinor > 0 &&
                      ` · Due ${formatMoney(bill.balanceMinor)}`}
                    {bill.refundDueMinor > 0 && ` · Refund due ${formatMoney(bill.refundDueMinor)}`}
                  </span>
                </span>
                <span className="flex flex-wrap gap-2">
                  {access.has('payment:collect') && bill.status !== 'cancelled' && bill.balanceMinor > 0 && (
                    <Button className="px-2 py-1 text-xs" onClick={() => setDialog({ kind: 'pay', bill })}>
                      Collect payment
                    </Button>
                  )}
                  {access.has('payment:collect') &&
                    bill.status !== 'cancelled' &&
                    bill.patientBalanceMinor > 0 && <PaymentLinkButton billId={bill.id} />}
                  {access.has('payment:collect') &&
                    bill.status !== 'cancelled' &&
                    bill.patientBalanceMinor > 0 && (
                      <Button
                        variant="secondary"
                        className="px-2 py-1 text-xs"
                        onClick={() => setDialog({ kind: 'deposit-pay', bill })}
                      >
                        Pay from deposit
                      </Button>
                    )}
                  {access.has('credit_note:issue') && creditable(bill) && (
                    <Button
                      variant="secondary"
                      className="px-2 py-1 text-xs"
                      onClick={() => setDialog({ kind: 'credit', bill })}
                    >
                      Credit note
                    </Button>
                  )}
                  {access.has('refund:pay') && bill.refundDueMinor > 0 && (
                    <Button
                      variant="secondary"
                      className="px-2 py-1 text-xs"
                      onClick={() => setDialog({ kind: 'refund', bill })}
                    >
                      Refund
                    </Button>
                  )}
                  {access.has('bill:cancel') &&
                    bill.status === 'issued' &&
                    bill.paidMinor === 0 &&
                    bill.creditNotes.length === 0 && (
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
              {(bill.discountMinor > 0 || bill.payer) && (
                <p className="mt-1 text-sm text-slate-600">
                  {bill.discountMinor > 0 &&
                    `Discount ${formatMoney(bill.discountMinor)} (${bill.discountReason ?? ''})`}
                  {bill.discountMinor > 0 && bill.payer && ' · '}
                  {bill.payer &&
                    `${bill.payer.name} pays ${formatMoney(bill.payer.amountMinor)}, received ${formatMoney(
                      bill.payer.paidMinor,
                    )}${bill.payer.tdsMinor ? `, TDS ${formatMoney(bill.payer.tdsMinor)}` : ''}${
                      bill.payer.movedMinor ? `, moved to patient ${formatMoney(bill.payer.movedMinor)}` : ''
                    }${
                      bill.payer.writtenOffMinor
                        ? `, written off ${formatMoney(bill.payer.writtenOffMinor)}`
                        : ''
                    }, due ${formatMoney(bill.payer.balanceMinor)} · Patient due ${formatMoney(
                      bill.patientBalanceMinor,
                    )}`}
                </p>
              )}
              {bill.creditNotes.length > 0 && (
                <ul className="mt-2 grid gap-1 text-sm">
                  {bill.creditNotes.map((cn) => (
                    <li key={cn.id} className="flex flex-wrap items-center gap-2">
                      <span className="font-mono">{cn.number}</span>
                      <span>Credit note {formatMoney(cn.totalMinor)}</span>
                      {cn.status === 'cancelled' ? (
                        <Badge>Cancelled</Badge>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="text-xs text-teal-700 hover:underline"
                            onClick={() => void pdf.open(`/api/v1/credit-notes/${cn.id}/pdf`)}
                          >
                            Credit note PDF
                          </button>
                          {access.has('credit_note:issue') && (
                            <button
                              type="button"
                              className="text-xs text-red-700 hover:underline"
                              onClick={() =>
                                setDialog({ kind: 'cancel-credit', id: cn.id, number: cn.number })
                              }
                            >
                              Cancel
                            </button>
                          )}
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {bill.refunds.length > 0 && (
                <ul className="mt-2 grid gap-1 text-sm">
                  {bill.refunds.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center gap-2">
                      <span className="font-mono">{r.number}</span>
                      <span>
                        Refund {formatMoney(r.amountMinor)} · {PAYMENT_MODE[r.mode]}
                      </span>
                      {r.status === 'voided' ? (
                        <Badge>Voided</Badge>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="text-xs text-teal-700 hover:underline"
                            onClick={() => void pdf.open(`/api/v1/refunds/${r.id}/pdf`)}
                          >
                            Refund PDF
                          </button>
                          {access.has('refund:pay') && (
                            <button
                              type="button"
                              className="text-xs text-red-700 hover:underline"
                              onClick={() => setDialog({ kind: 'void-refund', id: r.id, number: r.number })}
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
      <Dialog open={dialog?.kind === 'issue'} title="Issue bill" onClose={() => setDialog(null)}>
        {dialog?.kind === 'issue' && b && (
          <IssueBillForm visit={visit} unbilledMinor={b.unbilledMinor} onDone={() => void refresh()} />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'credit'} title="Issue a credit note" onClose={() => setDialog(null)}>
        {dialog?.kind === 'credit' && <CreditNoteForm bill={dialog.bill} onDone={refresh} />}
      </Dialog>
      <Dialog open={dialog?.kind === 'refund'} title="Refund" onClose={() => setDialog(null)}>
        {dialog?.kind === 'refund' && (
          <RefundForm
            due={dialog.bill.refundDueMinor}
            note={`Bill ${dialog.bill.number}: refund due ${formatMoney(dialog.bill.refundDueMinor)}`}
            onSubmit={(body) => api.post(`/api/v1/bills/${dialog.bill.id}/refunds`, body)}
            onDone={refresh}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'deposit-pay'} title="Pay from deposit" onClose={() => setDialog(null)}>
        {dialog?.kind === 'deposit-pay' && (
          <DepositPaymentForm bill={dialog.bill} patientId={visit.patient.id} onDone={refresh} />
        )}
      </Dialog>
      <Dialog
        open={dialog?.kind === 'cancel-credit'}
        title="Cancel the credit note"
        onClose={() => setDialog(null)}
      >
        {dialog?.kind === 'cancel-credit' && (
          <BillingReasonForm
            submit="Cancel credit note"
            note={`Credit note ${dialog.number} stays on record as cancelled. Only credit notes issued today, with nothing refunded since, can be cancelled.`}
            onSubmit={async (reason) => {
              const cn = await api.get<{ version: number }>(`/api/v1/credit-notes/${dialog.id}`);
              return api.post(
                `/api/v1/credit-notes/${dialog.id}/cancel`,
                { reason },
                { version: cn.version },
              );
            }}
            onDone={refresh}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'void-refund'} title="Void the refund" onClose={() => setDialog(null)}>
        {dialog?.kind === 'void-refund' && (
          <BillingReasonForm
            submit="Void refund"
            note={`Refund ${dialog.number} stays on record, marked void. Only refunds paid today can be voided.`}
            onSubmit={(reason) => api.post(`/api/v1/refunds/${dialog.id}/void`, { reason })}
            onDone={refresh}
          />
        )}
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

/** A bill still has value that a credit note can reverse (BL-03). */
const creditable = (bill: Bill) =>
  bill.status !== 'cancelled' && bill.lines.some((l) => l.amountMinor - l.creditedMinor > 0);

/**
 * Issue a bill for the visit's unbilled charges, with an optional discount and payer share (R13-1, R13-7). The
 * visit's payer is proposed, capped by its approved pre-authorization (R15-4, R15-6). An admission bills through its
 * own path, which posts bed days first.
 */
export function IssueBillForm({
  visit,
  unbilledMinor,
  onDone,
  path,
}: {
  visit: Visit;
  unbilledMinor: number | null;
  onDone: (bill: Bill) => void;
  path?: string;
}) {
  const api = useApi();
  const access = useAccess();
  const [discount, setDiscount] = useState<'none' | 'percent' | 'amount'>('none');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [approvalId, setApprovalId] = useState('');
  const [coverageId, setCoverageId] = useState(visit.payer?.coverageId ?? '');
  const [payerAmount, setPayerAmount] = useState('');
  const [override, setOverride] = useState('');
  const insurance = useQuery({
    queryKey: ['visit-insurance', visit.id],
    queryFn: () => api.get<VisitInsurance>(`/api/v1/visits/${visit.id}/insurance`),
    enabled: access.has('insurance:view'),
    retry: false,
  });
  const cap = insurance.data?.cap?.coverageId === coverageId ? insurance.data.cap : null;
  const overCap = !!cap && toMinor(payerAmount) > cap.availableMinor;
  const patient = useQuery({
    queryKey: ['patient', visit.patient.id],
    queryFn: () => api.get<Patient>(`/api/v1/patients/${visit.patient.id}`),
    enabled: access.has('patient:view'),
  });
  const approvals = useQuery({
    queryKey: ['discount-approvals', visit.branchId, visit.patient.id],
    queryFn: () =>
      api.get<{ data: DiscountApproval[] }>('/api/v1/discount-approvals', {
        branchId: visit.branchId,
        patientId: visit.patient.id,
        status: 'approved',
      }),
    enabled: discount !== 'none',
  });
  const coverages = (patient.data?.coverages ?? []).filter((c) => c.isActive);
  const usable = (approvals.data?.data ?? []).filter((a) => !a.expired);
  const discountValue = discount === 'percent' ? Number(value) : toMinor(value);
  const body = {
    discount:
      discount === 'none'
        ? undefined
        : {
            kind: discount,
            value: discountValue,
            reason: reason.trim(),
            approvalId: approvalId || undefined,
          },
    payer: coverageId
      ? {
          coverageId,
          amountMinor: toMinor(payerAmount),
          overrideReason: overCap && override.trim() ? override.trim() : undefined,
        }
      : undefined,
  };
  const m = useMutation({
    mutationFn: () => api.post<Bill>(path ?? `/api/v1/visits/${visit.id}/bills`, body),
    onSuccess: onDone,
  });
  const valid =
    (discount === 'none' ||
      (discountValue > 0 && (discount === 'amount' || discountValue <= 100) && reason.trim().length >= 3)) &&
    (!coverageId || toMinor(payerAmount) > 0) &&
    (!overCap || override.trim().length >= 3);
  return (
    <div className="grid gap-4">
      {unbilledMinor !== null && (
        <p className="text-sm text-slate-700">Unbilled charges: {formatMoney(unbilledMinor)}</p>
      )}
      {access.has('bill:discount') && (
        <>
          <Field label="Discount">
            {(f) => (
              <Select
                {...f}
                value={discount}
                onChange={(e) => setDiscount(e.target.value as typeof discount)}
              >
                <option value="none">No discount</option>
                <option value="percent">Percentage</option>
                <option value="amount">Amount (₹)</option>
              </Select>
            )}
          </Field>
          {discount !== 'none' && (
            <>
              <Field label={discount === 'percent' ? 'Discount (%)' : 'Discount (₹)'}>
                {(f) => (
                  <Input
                    {...f}
                    inputMode="decimal"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Discount reason">
                {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
              </Field>
              <Field label="Approval">
                {(f) => (
                  <Select {...f} value={approvalId} onChange={(e) => setApprovalId(e.target.value)}>
                    <option value="">
                      {access.has('discount:approve') ? 'I approve it myself' : 'Within my limit'}
                    </option>
                    {usable.map((a) => (
                      <option key={a.id} value={a.id}>
                        Approved up to {formatMoney(a.maxAmountMinor)} by {a.decidedBy?.name ?? '—'}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Alert tone="info">
                Discounts above the hospital limit need an approval, requested from Cash &amp; deposits.
              </Alert>
            </>
          )}
        </>
      )}
      {coverages.length > 0 && (
        <>
          <Field label="Payer (insurance or corporate)">
            {(f) => (
              <Select {...f} value={coverageId} onChange={(e) => setCoverageId(e.target.value)}>
                <option value="">Patient pays everything</option>
                {coverages.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.payerName}
                    {c.policyNumber ? ` (${c.policyNumber})` : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {coverageId && (
            <Field label="Payer share (₹)">
              {(f) => (
                <Input
                  {...f}
                  inputMode="decimal"
                  value={payerAmount}
                  onChange={(e) => setPayerAmount(e.target.value)}
                />
              )}
            </Field>
          )}
          {cap && (
            <Alert tone={overCap ? 'warning' : 'info'}>
              Approved pre-authorization {formatMoney(cap.approvedMinor)}, already billed{' '}
              {formatMoney(cap.billedMinor)}: up to {formatMoney(cap.availableMinor)} for the payer.
            </Alert>
          )}
          {overCap && access.has('claim:manage') && (
            <Field label="Reason to exceed the approval">
              {(f) => <Input {...f} value={override} onChange={(e) => setOverride(e.target.value)} />}
            </Field>
          )}
        </>
      )}
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!valid} onClick={() => m.mutate()}>
          Issue bill
        </Button>
      </div>
    </div>
  );
}

/** Reverse all or part of a bill (R13-2); tax is reversed in proportion by the server. */
function CreditNoteForm({ bill, onDone }: { bill: Bill; onDone: () => void }) {
  const api = useApi();
  const [full, setFull] = useState(false);
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [reason, setReason] = useState('');
  const lines = bill.lines
    .map((l) => ({ ...l, left: l.amountMinor - l.creditedMinor }))
    .filter((l) => l.left > 0);
  const chosen = lines
    .map((l) => ({ lineNo: l.lineNo, amountMinor: toMinor(amounts[l.lineNo] ?? ''), left: l.left }))
    .filter((l) => l.amountMinor > 0);
  const m = useMutation({
    mutationFn: () =>
      api.post(`/api/v1/bills/${bill.id}/credit-notes`, {
        reason: reason.trim(),
        full,
        lines: full ? undefined : chosen.map(({ lineNo, amountMinor }) => ({ lineNo, amountMinor })),
      }),
    onSuccess: onDone,
  });
  const valid =
    reason.trim().length >= 3 &&
    (full || (chosen.length > 0 && chosen.every((l) => l.amountMinor <= l.left)));
  return (
    <div className="grid gap-4">
      <Alert tone="info">
        A credit note reverses value on an issued bill; the bill itself is never changed. Money already
        received beyond what is then owed becomes refund due.
      </Alert>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} />
        Credit everything still on the bill
      </label>
      {!full && (
        <div className="grid gap-2">
          {lines.map((l) => (
            <div key={l.lineNo} className="flex items-end gap-3">
              <span className="flex-1 pb-2 text-sm">
                {l.lineNo}. {l.description} (up to {formatMoney(l.left)} before tax)
              </span>
              <div className="w-32">
                <Field label={`Line ${l.lineNo} (₹)`}>
                  {(f) => (
                    <Input
                      {...f}
                      inputMode="decimal"
                      value={amounts[l.lineNo] ?? ''}
                      onChange={(e) => setAmounts({ ...amounts, [l.lineNo]: e.target.value })}
                    />
                  )}
                </Field>
              </div>
            </div>
          ))}
        </div>
      )}
      <Field label="Reason">
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!valid} onClick={() => m.mutate()}>
          Issue credit note
        </Button>
      </div>
    </div>
  );
}

/** Pays money back, for a bill's refund due or a deposit's unused balance (R13-4). */
export function RefundForm({
  due,
  note,
  onSubmit,
  onDone,
}: {
  due: number;
  note: string;
  onSubmit: (body: {
    amountMinor: number;
    mode: PaymentMode;
    reference?: string;
    reason: string;
  }) => Promise<unknown>;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState((due / 100).toFixed(2));
  const [mode, setMode] = useState<PaymentMode>('cash');
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const minor = toMinor(amount);
  const m = useMutation({
    mutationFn: () =>
      onSubmit({ amountMinor: minor, mode, reference: reference.trim() || undefined, reason: reason.trim() }),
    onSuccess: onDone,
  });
  const valid =
    minor > 0 &&
    minor <= due &&
    reason.trim().length >= 3 &&
    (mode === 'cash' || reference.trim().length > 0);
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">{note}</p>
      <Field label="Amount (₹)">
        {(f) => (
          <Input {...f} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        )}
      </Field>
      <ModeFields mode={mode} setMode={setMode} reference={reference} setReference={setReference} />
      <Field label="Reason">
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!valid} onClick={() => m.mutate()}>
          Pay refund
        </Button>
      </div>
    </div>
  );
}

/** Payment mode and, for anything but cash, the transaction reference. */
export function ModeFields({
  mode,
  setMode,
  reference,
  setReference,
}: {
  mode: PaymentMode;
  setMode: (m: PaymentMode) => void;
  reference: string;
  setReference: (r: string) => void;
}) {
  return (
    <>
      <Field label="Mode">
        {(f) => (
          <Select {...f} value={mode} onChange={(e) => setMode(e.target.value as PaymentMode)}>
            {PAYMENT_MODES.map((k) => (
              <option key={k} value={k}>
                {PAYMENT_MODE[k]}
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
    </>
  );
}

/** Pays part of the patient share from the patient's deposit balance (R13-6). */
function DepositPaymentForm({
  bill,
  patientId,
  onDone,
}: {
  bill: Bill;
  patientId: string;
  onDone: () => void;
}) {
  const api = useApi();
  const deposits = useQuery({
    queryKey: ['deposits', patientId],
    queryFn: () => api.get<{ balanceMinor: number; data: Deposit[] }>('/api/v1/deposits', { patientId }),
  });
  const [depositId, setDepositId] = useState('');
  const [amount, setAmount] = useState('');
  const open = (deposits.data?.data ?? []).filter((d) => d.status === 'received' && d.balanceMinor > 0);
  const chosen = open.find((d) => d.id === depositId);
  const max = Math.min(bill.patientBalanceMinor, chosen?.balanceMinor ?? 0);
  const minor = toMinor(amount);
  const m = useMutation({
    mutationFn: () =>
      api.post(`/api/v1/bills/${bill.id}/deposit-payments`, { depositId, amountMinor: minor }),
    onSuccess: onDone,
  });
  if (deposits.isError) return <Alert>{errorMessage(deposits.error)}</Alert>;
  if (!deposits.data) return <Loading />;
  if (open.length === 0) return <Alert tone="info">The patient has no unused deposit.</Alert>;
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">
        Bill {bill.number}: patient due {formatMoney(bill.patientBalanceMinor)} · Deposit balance{' '}
        {formatMoney(deposits.data.balanceMinor)}
      </p>
      <Field label="Deposit">
        {(f) => (
          <Select
            {...f}
            value={depositId}
            onChange={(e) => {
              setDepositId(e.target.value);
              const d = open.find((x) => x.id === e.target.value);
              if (d) setAmount((Math.min(bill.patientBalanceMinor, d.balanceMinor) / 100).toFixed(2));
            }}
          >
            <option value="">Choose a deposit</option>
            {open.map((d) => (
              <option key={d.id} value={d.id}>
                {d.receiptNumber}: {formatMoney(d.balanceMinor)} unused
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Amount (₹)">
        {(f) => (
          <Input {...f} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        )}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!chosen || minor <= 0 || minor > max} onClick={() => m.mutate()}>
          Pay from deposit
        </Button>
      </div>
    </div>
  );
}

export function BillingReasonForm({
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

export function PaymentForm({ bill, onDone }: { bill: Bill; onDone: () => void }) {
  const api = useApi();
  const payerDue = bill.payer?.balanceMinor ?? 0;
  const [payer, setPayer] = useState(bill.patientBalanceMinor === 0 && payerDue > 0);
  const due = payer ? payerDue : bill.patientBalanceMinor;
  const [amount, setAmount] = useState((due / 100).toFixed(2));
  const [mode, setMode] = useState<PaymentMode>('cash');
  const [reference, setReference] = useState('');
  const minor = toMinor(amount);
  const m = useMutation({
    mutationFn: () =>
      api.post<Payment>(`/api/v1/bills/${bill.id}/payments`, {
        amountMinor: minor,
        mode,
        reference: reference.trim() || undefined,
        payer,
      }),
    onSuccess: onDone,
  });
  const valid = minor > 0 && minor <= due && (mode === 'cash' || reference.trim().length > 0);
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">
        Bill {bill.number}: patient due {formatMoney(bill.patientBalanceMinor)}
        {bill.payer && ` · ${bill.payer.name} due ${formatMoney(payerDue)}`}
      </p>
      {bill.payer && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={payer}
            onChange={(e) => {
              setPayer(e.target.checked);
              setAmount(((e.target.checked ? payerDue : bill.patientBalanceMinor) / 100).toFixed(2));
            }}
          />
          Payment from {bill.payer.name} (payer share)
        </label>
      )}
      <Field label="Amount (₹)">
        {(f) => (
          <Input {...f} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        )}
      </Field>
      <Field label="Mode">
        {(f) => (
          <Select {...f} value={mode} onChange={(e) => setMode(e.target.value as PaymentMode)}>
            {Object.entries(PAYMENT_MODE)
              .filter(([k]) => k !== 'deposit')
              .map(([k, label]) => (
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
                ([mode, amount]) => ` · ${PAYMENT_MODE[mode as Payment['mode']]} ${formatMoney(amount)}`,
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
                  cell: (b) =>
                    b.encounterId ? (
                      <Link
                        to="/visits/$id"
                        params={{ id: b.encounterId }}
                        className="text-teal-700 hover:underline"
                      >
                        {b.encounterNumber}
                      </Link>
                    ) : (
                      'Pharmacy counter'
                    ),
                },
                { header: 'Patient', cell: (b) => billParty(b) },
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
          {b.patient ? 'Patient' : 'Customer'}: {billParty(b)}
        </p>
        {b.encounterNumber && <p>Visit: {b.encounterNumber}</p>}
        {b.prescriber && (
          <p>
            Prescriber: {b.prescriber.name} (Reg. {b.prescriber.registrationNumber})
          </p>
        )}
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
            {b.discountMinor > 0 && (
              <p className="flex justify-between text-slate-600">
                <span>Includes discount</span>
                <span>{formatMoney(b.discountMinor)}</span>
              </p>
            )}
            {b.creditedMinor > 0 && (
              <p className="flex justify-between">
                <span>Credit notes</span>
                <span>−{formatMoney(b.creditedMinor)}</span>
              </p>
            )}
            <p className="flex justify-between">
              <span>Paid</span>
              <span>{formatMoney(b.paidMinor)}</span>
            </p>
            {b.refundedMinor > 0 && (
              <p className="flex justify-between">
                <span>Refunded</span>
                <span>{formatMoney(b.refundedMinor)}</span>
              </p>
            )}
            {b.payer && (
              <p className="flex justify-between">
                <span>{b.payer.name} share</span>
                <span>{formatMoney(b.payer.amountMinor)}</span>
              </p>
            )}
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
