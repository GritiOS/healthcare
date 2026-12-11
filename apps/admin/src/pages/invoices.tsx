import type { SaasInvoice } from '@hms/contracts';
import {
  Alert,
  Button,
  Card,
  Dialog,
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
  Table,
  toMinor,
  useAccess,
  useApi,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';

export function InvoicesPage() {
  const api = useApi();
  const [status, setStatus] = useState<string>('issued');
  const [viewing, setViewing] = useState<string | null>(null);
  const invoices = useQuery({
    queryKey: ['platform-invoices', status],
    queryFn: () => api.get<{ data: SaasInvoice[] }>('/api/v1/platform/invoices', { status, limit: 200 }),
  });
  return (
    <>
      <PageHeader
        title="Invoices"
        description="Subscription invoices of all tenants. Payments are recorded here."
      />
      <Card>
        <div className="mb-4 max-w-xs">
          <Field label="Status">
            {(p) => (
              <Select {...p} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="issued">Unpaid</option>
                <option value="paid">Paid</option>
                <option value="void">Void</option>
                <option value="">All</option>
              </Select>
            )}
          </Field>
        </div>
        {!invoices.data ? (
          <Loading />
        ) : (
          <InvoiceTable invoices={invoices.data.data} onOpen={setViewing} showTenant />
        )}
      </Card>
      <InvoiceDialog id={viewing} onClose={() => setViewing(null)} />
    </>
  );
}

export function InvoiceTable({
  invoices,
  onOpen,
  showTenant,
}: {
  invoices: SaasInvoice[];
  onOpen: (id: string) => void;
  showTenant?: boolean;
}) {
  return (
    <Table
      rows={invoices}
      rowKey={(i) => i.id}
      columns={[
        {
          header: 'Number',
          cell: (i) => (
            <button className="font-mono text-teal-700 hover:underline" onClick={() => onOpen(i.id)}>
              {i.number}
            </button>
          ),
        },
        ...(showTenant
          ? [
              {
                header: 'Customer',
                cell: (i: SaasInvoice) => (
                  <Link
                    to="/tenants/$id"
                    params={{ id: i.tenantId }}
                    className="text-teal-700 hover:underline"
                  >
                    {String(i.customer.legalName ?? i.tenantId)}
                  </Link>
                ),
              },
            ]
          : []),
        { header: 'Kind', cell: (i) => i.kind },
        { header: 'Issued', cell: (i) => formatDate(i.issuedAt) },
        { header: 'Due', cell: (i) => formatDate(i.dueAt) },
        { header: 'Total', cell: (i) => formatMoney(i.totalMinor, i.currency) },
        { header: 'Balance', cell: (i) => formatMoney(i.balanceMinor, i.currency) },
        { header: 'Status', cell: (i) => <InvoiceStatusBadge invoice={i} /> },
      ]}
    />
  );
}

/** Invoice with payment recording and voiding for platform finance staff. */
export function InvoiceDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const api = useApi();
  const access = useAccess();
  const qc = useQueryClient();
  const invoice = useQuery({
    queryKey: ['platform-invoice', id],
    queryFn: () => api.get<SaasInvoice>(`/api/v1/platform/invoices/${id}`),
    enabled: !!id,
  });
  const [mode, setMode] = useState<'view' | 'pay' | 'void'>('view');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('bank_transfer');
  const [reference, setReference] = useState('');
  const [receivedAt, setReceivedAt] = useState(new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const close = () => {
    setMode('view');
    setError('');
    onClose();
  };
  const i = invoice.data;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['platform-invoice', id] });
      await qc.invalidateQueries({ queryKey: ['platform-invoices'] });
      await qc.invalidateQueries({ queryKey: ['tenant-subscription'] });
      setMode('view');
      setReference('');
      setReason('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const canRecord = access.has('platform.payment:record');
  return (
    <Dialog wide open={!!id} title={i ? `Invoice ${i.number}` : 'Invoice'} onClose={close}>
      {!i ? (
        <Loading />
      ) : (
        <div className="space-y-4">
          {error && <Alert>{error}</Alert>}
          {mode === 'view' && (
            <InvoiceDocument
              invoice={i}
              actions={
                canRecord &&
                i.status === 'issued' && (
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" onClick={() => setMode('void')}>
                      Void
                    </Button>
                    <Button
                      onClick={() => {
                        setAmount((i.balanceMinor / 100).toFixed(2));
                        setMode('pay');
                      }}
                    >
                      Record payment
                    </Button>
                  </div>
                )
              }
            />
          )}
          {mode === 'pay' && (
            <div className="grid gap-3">
              <p className="text-sm text-slate-700">Balance {formatMoney(i.balanceMinor, i.currency)}</p>
              <Field label="Amount received (₹)">
                {(p) => (
                  <Input
                    {...p}
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Method">
                {(p) => (
                  <Select {...p} value={method} onChange={(e) => setMethod(e.target.value)}>
                    <option value="bank_transfer">Bank transfer</option>
                    <option value="upi">UPI</option>
                    <option value="cheque">Cheque</option>
                    <option value="cash">Cash</option>
                    <option value="card">Card</option>
                  </Select>
                )}
              </Field>
              <Field label="Reference (UTR, cheque number…)">
                {(p) => <Input {...p} value={reference} onChange={(e) => setReference(e.target.value)} />}
              </Field>
              <Field label="Received on">
                {(p) => (
                  <Input
                    {...p}
                    type="date"
                    value={receivedAt}
                    onChange={(e) => setReceivedAt(e.target.value)}
                  />
                )}
              </Field>
              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={() => setMode('view')}>
                  Back
                </Button>
                <Button
                  busy={busy}
                  disabled={reference.trim().length < 2 || !(toMinor(amount) > 0)}
                  onClick={() =>
                    void run(() =>
                      api.post(
                        `/api/v1/platform/invoices/${i.id}/payments`,
                        {
                          amountMinor: toMinor(amount),
                          method,
                          reference,
                          receivedAt: new Date(`${receivedAt}T12:00:00`).toISOString(),
                        },
                        { version: i.version },
                      ),
                    )
                  }
                >
                  Record payment
                </Button>
              </div>
            </div>
          )}
          {mode === 'void' && (
            <div className="grid gap-3">
              <p className="text-sm text-slate-700">
                A void invoice keeps its number and stays on record. It no longer counts as owed.
              </p>
              <Field label="Reason">
                {(p) => <Input {...p} value={reason} onChange={(e) => setReason(e.target.value)} />}
              </Field>
              <div className="flex justify-end gap-2">
                <Button variant="secondary" onClick={() => setMode('view')}>
                  Back
                </Button>
                <Button
                  variant="danger"
                  busy={busy}
                  disabled={reason.trim().length < 3}
                  onClick={() =>
                    void run(() =>
                      api.post(`/api/v1/platform/invoices/${i.id}/void`, { reason }, { version: i.version }),
                    )
                  }
                >
                  Void invoice
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
