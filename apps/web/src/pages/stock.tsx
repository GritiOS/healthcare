import {
  ADJUSTMENT_KINDS,
  type Batch,
  type GoodsReceipt,
  type Item,
  type Movement,
  type PurchaseOrder,
  type PurchaseReturn,
  STOCK_REPORTS,
  STORE_KINDS,
  type StockAlerts,
  type StockItem,
  type StockReport,
  type StockReportKind,
  type Store,
  type Vendor,
} from '@hms/contracts';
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
import { useState } from 'react';
import { useDepartments } from '../lib/data';
import { BranchPicker, useBranchChoice } from './appointments';
import { DateField, cell as reportCell } from './finance';
import { medicineLabel, StoreBar } from './pharmacy';
import { type Medicine, useMedicines, usePdf } from './prescribing';

/** Phase 13B stock screens: stock and batches, purchasing, pharmacy setup and stock reports. */

const today = () => new Date().toLocaleDateString('en-CA');
const monthStart = () => `${today().slice(0, 8)}01`;
const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '—';
const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 ? 2 : 0)}%`;
const digits = (v: string) => v.replace(/\D/g, '');
const refLabel = (m: { name: string; strength: string | null; form: string }) =>
  [m.name, m.strength, m.form].filter(Boolean).join(' · ');
type Art = {
  medicine: { id: string; name: string; strength: string | null; form: string } | null;
  item: { id: string; code: string; name: string; unit: string } | null;
};
/** A medicine or a general item (Phase 15C): name, strength and form, or name and unit. */
const artLabel = (a: Art) =>
  a.medicine ? refLabel(a.medicine) : a.item ? `${a.item.name} (${a.item.unit})` : '';
const artKey = (a: Art) => (a.medicine ? `m:${a.medicine.id}` : `i:${a.item?.id ?? ''}`);
const activeMedicines = (list: Medicine[] | undefined) =>
  (list ?? []).filter((m) => m.isActive && m.schedule !== 'X' && m.schedule !== 'narcotic');

function useInvalidateStock() {
  const qc = useQueryClient();
  return async () => {
    await qc.invalidateQueries({ queryKey: ['stock'] });
    await qc.invalidateQueries({ queryKey: ['purchasing'] });
  };
}

function useVendors() {
  const api = useApi();
  return useQuery({
    queryKey: ['purchasing', 'vendors'],
    queryFn: () => api.get<{ data: Vendor[] }>('/api/v1/vendors'),
    staleTime: 30_000,
  });
}

/** Active general items (Phase 15C) for purchasing in central and department stores. */
export function useItems() {
  const api = useApi();
  return useQuery({
    queryKey: ['items', 'active'],
    queryFn: () => api.get<{ data: Item[] }>('/api/v1/items'),
    staleTime: 30_000,
  });
}

/** A row's article key, `m:<medicine id>` or `i:<item id>`, as the API body field. */
const articleBody = (key: string) =>
  key.startsWith('i:') ? { itemId: key.slice(2) } : { medicineId: key.slice(2) };

function ArticleSelect({
  label,
  value,
  onChange,
  medicines,
  items,
}: {
  label: string;
  value: string;
  onChange: (key: string) => void;
  medicines: Medicine[];
  items: Item[];
}) {
  return (
    <Field label={label}>
      {(f) => (
        <Select {...f} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose a medicine or item</option>
          {medicines.length > 0 && (
            <optgroup label="Medicines">
              {medicines.map((m) => (
                <option key={m.id} value={`m:${m.id}`}>
                  {medicineLabel(m)}
                </option>
              ))}
            </optgroup>
          )}
          {items.length > 0 && (
            <optgroup label="General items">
              {items.map((x) => (
                <option key={x.id} value={`i:${x.id}`}>
                  {x.name} ({x.unit})
                </option>
              ))}
            </optgroup>
          )}
        </Select>
      )}
    </Field>
  );
}

function BatchBadges({ b }: { b: Batch }) {
  return (
    <span className="flex flex-wrap gap-1">
      {b.expired && <Badge tone="danger">Expired</Badge>}
      {!b.expired && b.nearExpiry && <Badge tone="warning">Near expiry</Badge>}
      {b.blocked && <Badge tone="danger">Blocked</Badge>}
    </span>
  );
}

// ================================================================================================ stock
type StockDialog =
  | { kind: 'batches'; item: StockItem }
  | { kind: 'ledger'; batch: Batch }
  | { kind: 'block'; batch: Batch }
  | { kind: 'unblock'; batch: Batch }
  | { kind: 'adjust'; batch: Batch }
  | { kind: 'reorder'; item: StockItem }
  | null;

/** Stock on hand by medicine and batch, alerts, ledger, adjustments and reorder levels (R13-15 to R13-18). */
export function StockPage() {
  return (
    <>
      <PageHeader
        title="Stock"
        description="Stock moves only through receipts, sales, returns and adjustments; every change is in the batch ledger."
      />
      <StoreBar render={({ storeId }) => <StockBody storeId={storeId} />} />
    </>
  );
}

function StockBody({ storeId }: { storeId: string }) {
  const api = useApi();
  const access = useAccess();
  const invalidate = useInvalidateStock();
  const [search, setSearch] = useState('');
  const [all, setAll] = useState(false);
  const [dialog, setDialog] = useState<StockDialog>(null);
  const alerts = useQuery({
    queryKey: ['stock', 'alerts', storeId],
    queryFn: () => api.get<StockAlerts>('/api/v1/stock-alerts', { storeId }),
  });
  const stock = useQuery({
    queryKey: ['stock', 'list', storeId, search, all],
    queryFn: () =>
      api.get<{ data: StockItem[] }>('/api/v1/stock', {
        storeId,
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(all ? { all: 'true' } : {}),
      }),
  });
  const close = () => setDialog(null);
  const done = async () => {
    setDialog(null);
    await invalidate();
  };
  const a = alerts.data;
  // Keep the batches dialog in step with the refreshed list.
  const openItem =
    dialog?.kind === 'batches'
      ? (stock.data?.data.find((i) => artKey(i) === artKey(dialog.item)) ?? dialog.item)
      : null;
  return (
    <>
      <Card title="Alerts">
        {alerts.isError && <Alert>{errorMessage(alerts.error)}</Alert>}
        {!a ? (
          <Loading />
        ) : !a.expired.length && !a.nearExpiry.length && !a.belowReorder.length ? (
          <p className="text-sm text-slate-600">No expired, near-expiry or low-stock items.</p>
        ) : (
          <ul className="grid gap-1 text-sm">
            {a.expired.map((b) => (
              <li key={b.id}>
                <Badge tone="danger">Expired</Badge> {artLabel(b)} · Batch {b.batchNo} · {b.quantity} units ·
                expired {fmtDate(b.expiryDate)}
              </li>
            ))}
            {a.nearExpiry.map((b) => (
              <li key={b.id}>
                <Badge tone="warning">Near expiry</Badge> {artLabel(b)} · Batch {b.batchNo} · {b.quantity}{' '}
                units · expires {fmtDate(b.expiryDate)}
              </li>
            ))}
            {a.belowReorder.map((r) => (
              <li key={artKey(r)}>
                <Badge tone="info">Reorder</Badge> {artLabel(r)} · {r.available} available, reorder level{' '}
                {r.reorderLevel}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card
        title="Stock on hand"
        actions={
          <div className="flex items-end gap-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
              Include empty batches
            </label>
            <div className="w-56">
              <Input
                aria-label="Search medicines and items"
                placeholder="Search medicines and items"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
        }
      >
        {stock.isError && <Alert>{errorMessage(stock.error)}</Alert>}
        {!stock.data ? (
          <Loading />
        ) : (
          <Table
            rows={stock.data.data}
            rowKey={(i) => artKey(i)}
            empty="No stock in this store yet. Receive goods under Purchasing."
            columns={[
              { header: 'Medicine', cell: (i) => artLabel(i) },
              {
                header: 'Schedule',
                cell: (i) => (!i.medicine || i.medicine.schedule === 'none' ? '—' : i.medicine.schedule),
              },
              { header: 'On hand', cell: (i) => i.onHand },
              {
                header: 'Available',
                cell: (i) => (
                  <span className="flex items-center gap-2">
                    {i.available}
                    {i.belowReorder && <Badge tone="info">Below reorder</Badge>}
                  </span>
                ),
              },
              { header: 'Reorder level', cell: (i) => i.reorderLevel ?? '—' },
              { header: 'Batches', cell: (i) => i.batches.length },
              {
                header: '',
                cell: (i) => (
                  <span className="flex gap-2 text-xs">
                    <button
                      type="button"
                      className="text-teal-700 hover:underline"
                      onClick={() => setDialog({ kind: 'batches', item: i })}
                    >
                      Batches
                    </button>
                    {access.has('store:manage') && (
                      <button
                        type="button"
                        className="text-teal-700 hover:underline"
                        onClick={() => setDialog({ kind: 'reorder', item: i })}
                      >
                        Reorder level
                      </button>
                    )}
                  </span>
                ),
              },
            ]}
          />
        )}
      </Card>
      <Dialog
        open={dialog?.kind === 'batches'}
        title={openItem ? `Batches: ${artLabel(openItem)}` : 'Batches'}
        onClose={close}
        wide
      >
        {openItem && (
          <Table
            rows={openItem.batches}
            rowKey={(b) => b.id}
            empty="No batches."
            columns={[
              { header: 'Batch', cell: (b) => <span className="font-mono">{b.batchNo}</span> },
              { header: 'Expiry', cell: (b) => fmtDate(b.expiryDate) },
              { header: 'Units', cell: (b) => b.quantity },
              { header: 'MRP', cell: (b) => formatMoney(b.mrpMinor) },
              { header: 'Rate', cell: (b) => formatMoney(b.purchaseRateMinor) },
              { header: 'GST', cell: (b) => pct(b.taxRateBp) },
              { header: 'Status', cell: (b) => <BatchBadges b={b} /> },
              {
                header: '',
                cell: (b) => (
                  <span className="flex flex-wrap gap-2 text-xs">
                    <button
                      type="button"
                      className="text-teal-700 hover:underline"
                      onClick={() => setDialog({ kind: 'ledger', batch: b })}
                    >
                      Ledger
                    </button>
                    {access.has('stock:adjust') && (
                      <>
                        {!access.subscriptionReadOnly && (
                          <button
                            type="button"
                            className="text-teal-700 hover:underline"
                            onClick={() => setDialog({ kind: 'adjust', batch: b })}
                          >
                            Adjust
                          </button>
                        )}
                        {b.blocked ? (
                          <button
                            type="button"
                            className="text-teal-700 hover:underline"
                            onClick={() => setDialog({ kind: 'unblock', batch: b })}
                          >
                            Unblock
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="text-teal-700 hover:underline"
                            onClick={() => setDialog({ kind: 'block', batch: b })}
                          >
                            Block
                          </button>
                        )}
                      </>
                    )}
                  </span>
                ),
              },
            ]}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'ledger'} title="Batch ledger" onClose={close} wide>
        {dialog?.kind === 'ledger' && <LedgerView batch={dialog.batch} />}
      </Dialog>
      <Dialog open={dialog?.kind === 'block'} title="Block batch" onClose={close}>
        {dialog?.kind === 'block' && (
          <ReasonForm
            note={`Batch ${dialog.batch.batchNo} will not be sold until it is unblocked.`}
            action="Block batch"
            onSubmit={(reason) =>
              api.post(
                `/api/v1/stock/batches/${dialog.batch.id}/block`,
                { reason },
                { version: dialog.batch.version },
              )
            }
            onDone={() => void done()}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'unblock'} title="Unblock batch" onClose={close}>
        {dialog?.kind === 'unblock' && (
          <ReasonForm
            note={`Batch ${dialog.batch.batchNo} (blocked: ${dialog.batch.blockReason ?? '—'}) can be sold again.`}
            action="Unblock batch"
            onSubmit={(reason) =>
              api.post(
                `/api/v1/stock/batches/${dialog.batch.id}/unblock`,
                { reason },
                { version: dialog.batch.version },
              )
            }
            onDone={() => void done()}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'adjust'} title="Stock adjustment" onClose={close}>
        {dialog?.kind === 'adjust' && (
          <AdjustForm storeId={storeId} batch={dialog.batch} onDone={() => void done()} />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'reorder'} title="Reorder level" onClose={close}>
        {dialog?.kind === 'reorder' && (
          <ReorderForm storeId={storeId} item={dialog.item} onDone={() => void done()} />
        )}
      </Dialog>
    </>
  );
}

const MOVEMENT_LABEL: Record<Movement['kind'], string> = {
  receipt: 'Receipt',
  sale: 'Sale',
  sale_return: 'Customer return',
  purchase_return: 'Return to vendor',
  adjustment: 'Adjustment',
  write_off: 'Write-off',
  ward_issue: 'Ward issue',
  ward_return: 'Ward return',
  ot_issue: 'OT issue',
  ot_return: 'OT return',
  indent_issue: 'Indent issue',
  transfer_out: 'Transfer out',
  transfer_in: 'Transfer in',
};

function LedgerView({ batch }: { batch: Batch }) {
  const api = useApi();
  const ledger = useQuery({
    queryKey: ['stock', 'ledger', batch.id],
    queryFn: () => api.get<{ batch: Batch; data: Movement[] }>(`/api/v1/stock/batches/${batch.id}/ledger`),
  });
  if (ledger.isError) return <Alert>{errorMessage(ledger.error)}</Alert>;
  if (!ledger.data) return <Loading />;
  const b = ledger.data.batch;
  return (
    <div className="grid gap-3">
      <p className="text-sm text-slate-700">
        {artLabel(b)} · Batch {b.batchNo} · Expiry {fmtDate(b.expiryDate)} · {b.quantity} units now
      </p>
      <Table
        rows={ledger.data.data}
        rowKey={(m) => m.id}
        empty="No movements."
        columns={[
          { header: 'When', cell: (m) => fmtTime(m.at) },
          { header: 'Movement', cell: (m) => MOVEMENT_LABEL[m.kind] },
          { header: 'Document', cell: (m) => <span className="font-mono">{m.refNumber}</span> },
          { header: 'Change', cell: (m) => (m.quantity > 0 ? `+${m.quantity}` : m.quantity) },
          { header: 'Balance', cell: (m) => m.balanceAfter },
          { header: 'By', cell: (m) => m.by?.name ?? '—' },
        ]}
      />
    </div>
  );
}

function ReasonForm({
  note,
  action,
  onSubmit,
  onDone,
}: {
  note: string;
  action: string;
  onSubmit: (reason: string) => Promise<unknown>;
  onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const m = useMutation({ mutationFn: () => onSubmit(reason.trim()), onSuccess: onDone });
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">{note}</p>
      <Field label="Reason">
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={reason.trim().length < 3} onClick={() => m.mutate()}>
          {action}
        </Button>
      </div>
    </div>
  );
}

const ADJUST_LABEL: Record<(typeof ADJUSTMENT_KINDS)[number], string> = {
  count: 'Physical count correction',
  damage: 'Damaged (write off)',
  expiry: 'Expired (write off)',
};

function AdjustForm({ storeId, batch, onDone }: { storeId: string; batch: Batch; onDone: () => void }) {
  const api = useApi();
  const [kind, setKind] = useState<(typeof ADJUSTMENT_KINDS)[number]>(batch.expired ? 'expiry' : 'count');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const n = Number(quantity);
  const change = kind === 'count' ? n : -Math.abs(n);
  const m = useMutation({
    mutationFn: () =>
      api.post('/api/v1/stock-adjustments', {
        storeId,
        lines: [{ batchId: batch.id, kind, quantity: change, reason: reason.trim() }],
      }),
    onSuccess: onDone,
  });
  const valid = Number.isInteger(n) && n !== 0 && reason.trim().length >= 3 && batch.quantity + change >= 0;
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">
        {artLabel(batch)} · Batch {batch.batchNo} · {batch.quantity} units now
      </p>
      <Field label="Adjustment">
        {(f) => (
          <Select {...f} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            {ADJUSTMENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {ADJUST_LABEL[k]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label={kind === 'count' ? 'Change in units (negative to reduce)' : 'Units to write off'}>
        {(f) => (
          <Input
            {...f}
            inputMode="numeric"
            value={quantity}
            onChange={(e) =>
              setQuantity(kind === 'count' ? e.target.value.replace(/[^\d-]/g, '') : digits(e.target.value))
            }
          />
        )}
      </Field>
      <Field label="Reason">
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {n !== 0 && batch.quantity + change < 0 && (
        <Alert tone="warning">The batch has only {batch.quantity} units.</Alert>
      )}
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!valid} onClick={() => m.mutate()}>
          Post adjustment
        </Button>
      </div>
    </div>
  );
}

function ReorderForm({ storeId, item, onDone }: { storeId: string; item: StockItem; onDone: () => void }) {
  const api = useApi();
  const [level, setLevel] = useState(String(item.reorderLevel ?? ''));
  const m = useMutation({
    mutationFn: () =>
      api.put('/api/v1/reorder-levels', {
        storeId,
        ...articleBody(artKey(item)),
        reorderLevel: Number(level),
      }),
    onSuccess: onDone,
  });
  return (
    <div className="grid gap-4">
      <p className="text-sm text-slate-700">
        {artLabel(item)}: an alert shows when the available units fall below this level.
      </p>
      <Field label="Reorder level (units)">
        {(f) => (
          <Input
            {...f}
            inputMode="numeric"
            value={level}
            onChange={(e) => setLevel(digits(e.target.value))}
          />
        )}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={level === ''} onClick={() => m.mutate()}>
          Save
        </Button>
      </div>
    </div>
  );
}

// ================================================================================================ purchasing
const PO_STATUS: Record<
  PurchaseOrder['status'],
  { label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' | 'info' }
> = {
  draft: { label: 'Draft', tone: 'neutral' },
  submitted: { label: 'Submitted', tone: 'info' },
  approved: { label: 'Approved', tone: 'success' },
  partly_received: { label: 'Partly received', tone: 'warning' },
  closed: { label: 'Closed', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'danger' },
};

type PurchaseDialog =
  | { kind: 'po'; po: PurchaseOrder | null }
  | { kind: 'cancel'; po: PurchaseOrder }
  | { kind: 'close'; po: PurchaseOrder }
  | { kind: 'receive'; po: PurchaseOrder | null }
  | { kind: 'return' }
  | null;

/** Purchase orders, goods receipts and returns to vendors (R13-19 to R13-22). */
export function PurchasingPage() {
  return (
    <>
      <PageHeader
        title="Purchasing"
        description="Raise and approve purchase orders, receive goods into batches and return stock to vendors."
      />
      <StoreBar render={({ storeId }) => <PurchasingBody storeId={storeId} />} />
    </>
  );
}

function PurchasingBody({ storeId }: { storeId: string }) {
  const api = useApi();
  const access = useAccess();
  const pdf = usePdf();
  const invalidate = useInvalidateStock();
  const [dialog, setDialog] = useState<PurchaseDialog>(null);
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const pos = useQuery({
    queryKey: ['purchasing', 'pos', storeId],
    queryFn: () => api.get<{ data: PurchaseOrder[] }>('/api/v1/purchase-orders', { storeId }),
  });
  const grns = useQuery({
    queryKey: ['purchasing', 'grns', storeId, from, to],
    queryFn: () => api.get<{ data: GoodsReceipt[] }>('/api/v1/goods-receipts', { storeId, from, to }),
    enabled: !!from && !!to,
  });
  const returns = useQuery({
    queryKey: ['purchasing', 'returns', storeId, from, to],
    queryFn: () => api.get<{ data: PurchaseReturn[] }>('/api/v1/purchase-returns', { storeId, from, to }),
    enabled: !!from && !!to,
  });
  const act = useMutation({
    mutationFn: ({ po, action }: { po: PurchaseOrder; action: 'submit' | 'approve' }) =>
      api.post(`/api/v1/purchase-orders/${po.id}/${action}`, {}, { version: po.version }),
    onSuccess: invalidate,
  });
  const close = () => setDialog(null);
  const done = async () => {
    setDialog(null);
    await invalidate();
  };
  const link = (label: string, onClick: () => void) => (
    <button type="button" className="text-teal-700 hover:underline" onClick={onClick}>
      {label}
    </button>
  );
  return (
    <>
      <Card
        title="Purchase orders"
        actions={
          access.has('purchase:order') && (
            <Button className="px-2 py-1 text-xs" onClick={() => setDialog({ kind: 'po', po: null })}>
              New purchase order
            </Button>
          )
        }
      >
        {pdf.error && <Alert>{pdf.error}</Alert>}
        {act.isError && <Alert>{errorMessage(act.error)}</Alert>}
        {pos.isError && <Alert>{errorMessage(pos.error)}</Alert>}
        {!pos.data ? (
          <Loading />
        ) : (
          <Table
            rows={pos.data.data}
            rowKey={(p) => p.id}
            empty="No purchase orders."
            columns={[
              { header: 'PO', cell: (p) => <span className="font-mono">{p.number}</span> },
              { header: 'Vendor', cell: (p) => p.vendor.name },
              {
                header: 'Lines',
                cell: (p) => (
                  <span className="text-xs">
                    {p.lines.map((l) => `${artLabel(l)} ${l.receivedQuantity}/${l.quantity}`).join(', ')}
                  </span>
                ),
              },
              { header: 'Total', cell: (p) => formatMoney(p.totalMinor) },
              {
                header: 'Status',
                cell: (p) => <Badge tone={PO_STATUS[p.status].tone}>{PO_STATUS[p.status].label}</Badge>,
              },
              {
                header: '',
                cell: (p) => (
                  <span className="flex flex-wrap gap-2 text-xs">
                    {p.status === 'draft' && access.has('purchase:order') && (
                      <>
                        {link('Edit', () => setDialog({ kind: 'po', po: p }))}
                        {link('Submit', () => act.mutate({ po: p, action: 'submit' }))}
                      </>
                    )}
                    {p.status === 'submitted' &&
                      access.has('purchase:approve') &&
                      link('Approve', () => act.mutate({ po: p, action: 'approve' }))}
                    {['approved', 'partly_received'].includes(p.status) &&
                      access.has('stock:receive') &&
                      link('Receive', () => setDialog({ kind: 'receive', po: p }))}
                    {p.status === 'partly_received' &&
                      access.has('purchase:order') &&
                      link('Close', () => setDialog({ kind: 'close', po: p }))}
                    {['draft', 'submitted', 'approved'].includes(p.status) &&
                      access.has('purchase:order') &&
                      link('Cancel', () => setDialog({ kind: 'cancel', po: p }))}
                    {p.status !== 'draft' &&
                      link('PDF', () => void pdf.open(`/api/v1/purchase-orders/${p.id}/pdf`))}
                  </span>
                ),
              },
            ]}
          />
        )}
      </Card>
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <DateField label="From" value={from} onChange={setFrom} />
          <DateField label="To" value={to} onChange={setTo} />
        </div>
      </Card>
      <Card
        title="Goods receipts"
        actions={
          access.has('stock:receive') && (
            <Button className="px-2 py-1 text-xs" onClick={() => setDialog({ kind: 'receive', po: null })}>
              Receive without PO
            </Button>
          )
        }
      >
        {grns.isError && <Alert>{errorMessage(grns.error)}</Alert>}
        {!grns.data ? (
          <Loading />
        ) : (
          <Table
            rows={grns.data.data}
            rowKey={(g) => g.id}
            empty="No goods received in this period."
            columns={[
              { header: 'GRN', cell: (g) => <span className="font-mono">{g.number}</span> },
              { header: 'Received', cell: (g) => fmtTime(g.receivedAt) },
              { header: 'Vendor', cell: (g) => g.vendor.name },
              { header: 'Invoice', cell: (g) => `${g.vendorInvoiceNo} (${fmtDate(g.vendorInvoiceDate)})` },
              { header: 'PO', cell: (g) => g.purchaseOrder?.number ?? '—' },
              {
                header: 'Lines',
                cell: (g) => (
                  <span className="text-xs">
                    {g.lines
                      .map(
                        (l) =>
                          `${artLabel(l)} ${l.batchNo} × ${l.quantity}${l.freeQuantity ? ` + ${l.freeQuantity} free` : ''}`,
                      )
                      .join(', ')}
                  </span>
                ),
              },
              { header: 'Total', cell: (g) => formatMoney(g.totalMinor) },
            ]}
          />
        )}
      </Card>
      <Card
        title="Returns to vendors"
        actions={
          access.has('stock:receive') && (
            <Button className="px-2 py-1 text-xs" onClick={() => setDialog({ kind: 'return' })}>
              New return
            </Button>
          )
        }
      >
        {returns.isError && <Alert>{errorMessage(returns.error)}</Alert>}
        {!returns.data ? (
          <Loading />
        ) : (
          <Table
            rows={returns.data.data}
            rowKey={(r) => r.id}
            empty="No returns in this period."
            columns={[
              { header: 'Return', cell: (r) => <span className="font-mono">{r.number}</span> },
              { header: 'When', cell: (r) => fmtTime(r.returnedAt) },
              { header: 'Vendor', cell: (r) => r.vendor.name },
              {
                header: 'Lines',
                cell: (r) => (
                  <span className="text-xs">
                    {r.lines.map((l) => `${artLabel(l)} ${l.batchNo} × ${l.quantity}`).join(', ')}
                  </span>
                ),
              },
              { header: 'Reason', cell: (r) => r.reason },
              { header: 'Total', cell: (r) => formatMoney(r.totalMinor) },
            ]}
          />
        )}
      </Card>
      <Dialog
        open={dialog?.kind === 'po'}
        title={dialog?.kind === 'po' && dialog.po ? `Edit ${dialog.po.number}` : 'New purchase order'}
        onClose={close}
        wide
      >
        {dialog?.kind === 'po' && (
          <PurchaseOrderForm storeId={storeId} po={dialog.po} onDone={() => void done()} />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'cancel'} title="Cancel purchase order" onClose={close}>
        {dialog?.kind === 'cancel' && (
          <ReasonForm
            note={`Cancel ${dialog.po.number}. It stays on record as cancelled.`}
            action="Cancel purchase order"
            onSubmit={(reason) =>
              api.post(
                `/api/v1/purchase-orders/${dialog.po.id}/cancel`,
                { reason },
                { version: dialog.po.version },
              )
            }
            onDone={() => void done()}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'close'} title="Close purchase order" onClose={close}>
        {dialog?.kind === 'close' && (
          <ReasonForm
            note={`Close ${dialog.po.number} with the rest not received.`}
            action="Close purchase order"
            onSubmit={(reason) =>
              api.post(
                `/api/v1/purchase-orders/${dialog.po.id}/close`,
                { reason },
                { version: dialog.po.version },
              )
            }
            onDone={() => void done()}
          />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'receive'} title="Goods receipt" onClose={close} wide>
        {dialog?.kind === 'receive' && (
          <ReceiveForm storeId={storeId} po={dialog.po} onDone={() => void done()} />
        )}
      </Dialog>
      <Dialog open={dialog?.kind === 'return'} title="Return to vendor" onClose={close} wide>
        {dialog?.kind === 'return' && <VendorReturnForm storeId={storeId} onDone={() => void done()} />}
      </Dialog>
    </>
  );
}

function VendorSelect({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const vendors = useVendors();
  return (
    <Field label="Vendor">
      {(f) => (
        <Select {...f} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose a vendor</option>
          {(vendors.data?.data ?? [])
            .filter((v) => v.isActive || v.id === value)
            .map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} ({v.code})
              </option>
            ))}
        </Select>
      )}
    </Field>
  );
}

interface PoRow {
  key: number;
  medicineId: string;
  quantity: string;
  rate: string;
  tax: string;
}

function PurchaseOrderForm({
  storeId,
  po,
  onDone,
}: {
  storeId: string;
  po: PurchaseOrder | null;
  onDone: () => void;
}) {
  const api = useApi();
  const medicines = useMedicines();
  const items = useItems();
  const [vendorId, setVendorId] = useState(po?.vendor.id ?? '');
  const [expected, setExpected] = useState(po?.expectedDate ?? '');
  const [note, setNote] = useState(po?.note ?? '');
  const [rows, setRows] = useState<PoRow[]>(
    po?.lines.map((l) => ({
      key: l.lineNo,
      medicineId: artKey(l),
      quantity: String(l.quantity),
      rate: (l.rateMinor / 100).toFixed(2),
      tax: String(l.taxRateBp / 100),
    })) ?? [{ key: 1, medicineId: '', quantity: '', rate: '', tax: '12' }],
  );
  const lines = rows.filter((r) => r.medicineId && Number(r.quantity) > 0);
  const body = {
    vendorId,
    expectedDate: expected || undefined,
    note: note.trim() || undefined,
    lines: lines.map((r) => ({
      ...articleBody(r.medicineId),
      quantity: Number(r.quantity),
      rateMinor: toMinor(r.rate || '0'),
      taxRateBp: Math.round(Number(r.tax || 0) * 100),
    })),
  };
  const m = useMutation({
    mutationFn: () =>
      po
        ? api.patch(`/api/v1/purchase-orders/${po.id}`, body, po.version)
        : api.post('/api/v1/purchase-orders', { ...body, storeId }),
    onSuccess: onDone,
  });
  const set = (key: number, patch: Partial<PoRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  if (!medicines.data || !items.data) return <Loading />;
  const meds = activeMedicines(medicines.data.data);
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-3">
        <div className="min-w-64 flex-1">
          <VendorSelect value={vendorId} onChange={setVendorId} />
        </div>
        <DateField label="Expected by" value={expected} onChange={setExpected} />
      </div>
      {rows.map((r, i) => (
        <div key={r.key} className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <ArticleSelect
              label={`Article ${i + 1}`}
              value={r.medicineId}
              onChange={(id) => set(r.key, { medicineId: id })}
              medicines={meds}
              items={items.data.data}
            />
          </div>
          <div className="w-24">
            <Field label={`Units ${i + 1}`}>
              {(f) => (
                <Input
                  {...f}
                  inputMode="numeric"
                  value={r.quantity}
                  onChange={(e) => set(r.key, { quantity: digits(e.target.value) })}
                />
              )}
            </Field>
          </div>
          <div className="w-28">
            <Field label={`Rate ₹ ${i + 1}`}>
              {(f) => (
                <Input
                  {...f}
                  inputMode="decimal"
                  value={r.rate}
                  onChange={(e) => set(r.key, { rate: e.target.value })}
                />
              )}
            </Field>
          </div>
          <div className="w-24">
            <Field label={`GST % ${i + 1}`}>
              {(f) => (
                <Input
                  {...f}
                  inputMode="decimal"
                  value={r.tax}
                  onChange={(e) => set(r.key, { tax: e.target.value })}
                />
              )}
            </Field>
          </div>
          {rows.length > 1 && (
            <Button variant="secondary" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
              Remove
            </Button>
          )}
        </div>
      ))}
      <div>
        <Button
          variant="secondary"
          onClick={() =>
            setRows((rs) => [...rs, { key: Date.now(), medicineId: '', quantity: '', rate: '', tax: '12' }])
          }
        >
          Add line
        </Button>
      </div>
      <Field label="Note (optional)">
        {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button busy={m.isPending} disabled={!vendorId || !lines.length} onClick={() => m.mutate()}>
          {po ? 'Save draft' : 'Save as draft'}
        </Button>
      </div>
    </div>
  );
}

interface GrnRow {
  key: number;
  medicineId: string;
  poLineNo: number | null;
  batchNo: string;
  expiryDate: string;
  quantity: string;
  free: string;
  rate: string;
  tax: string;
  mrp: string;
}

function ReceiveForm({
  storeId,
  po,
  onDone,
}: {
  storeId: string;
  po: PurchaseOrder | null;
  onDone: () => void;
}) {
  const api = useApi();
  const medicines = useMedicines();
  const items = useItems();
  const [vendorId, setVendorId] = useState(po?.vendor.id ?? '');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(today());
  const [rows, setRows] = useState<GrnRow[]>(
    po
      ? po.lines
          .filter((l) => l.quantity > l.receivedQuantity)
          .map((l) => ({
            key: l.lineNo,
            medicineId: artKey(l),
            poLineNo: l.lineNo,
            batchNo: '',
            expiryDate: '',
            quantity: String(l.quantity - l.receivedQuantity),
            free: '0',
            rate: (l.rateMinor / 100).toFixed(2),
            tax: String(l.taxRateBp / 100),
            mrp: '',
          }))
      : [
          {
            key: 1,
            medicineId: '',
            poLineNo: null,
            batchNo: '',
            expiryDate: '',
            quantity: '',
            free: '0',
            rate: '',
            tax: '12',
            mrp: '',
          },
        ],
  );
  const lines = rows.filter((r) => r.medicineId && Number(r.quantity) > 0);
  const itemOf = (key: string) =>
    key.startsWith('i:') ? items.data?.data.find((x) => x.id === key.slice(2)) : undefined;
  // Medicines need batch, expiry and MRP; batch-tracked items a batch; other items are numbered by the receipt.
  const complete = lines.every((r) => {
    const item = itemOf(r.medicineId);
    if (!item) return r.batchNo.trim() && r.expiryDate && r.mrp && r.rate;
    return r.rate && (!item.batchTracked || r.batchNo.trim());
  });
  const m = useMutation({
    mutationFn: () =>
      api.post('/api/v1/goods-receipts', {
        storeId,
        vendorId,
        purchaseOrderId: po?.id,
        vendorInvoiceNo: invoiceNo.trim(),
        vendorInvoiceDate: invoiceDate,
        lines: lines.map((r) => {
          const item = r.medicineId.startsWith('i:');
          return {
            ...articleBody(r.medicineId),
            poLineNo: r.poLineNo ?? undefined,
            batchNo: r.batchNo.trim() || undefined,
            expiryDate: r.expiryDate || undefined,
            quantity: Number(r.quantity),
            freeQuantity: Number(r.free || 0),
            rateMinor: toMinor(r.rate),
            taxRateBp: Math.round(Number(r.tax || 0) * 100),
            mrpMinor: item ? undefined : toMinor(r.mrp),
          };
        }),
      }),
    onSuccess: onDone,
  });
  const set = (key: number, patch: Partial<GrnRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  if (!medicines.data || !items.data) return <Loading />;
  const meds = activeMedicines(medicines.data.data);
  const medName = (key: string) => {
    const item = itemOf(key);
    if (item) return `${item.name} (${item.unit})`;
    const x = medicines.data.data.find((y) => `m:${y.id}` === key);
    return x ? medicineLabel(x) : '';
  };
  return (
    <div className="grid gap-4">
      {po && (
        <p className="text-sm text-slate-700">
          Against {po.number}. Leave a line's units empty to receive it later.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <div className="min-w-64 flex-1">
          <VendorSelect value={vendorId} onChange={setVendorId} disabled={!!po} />
        </div>
        <div className="w-48">
          <Field label="Vendor invoice number">
            {(f) => <Input {...f} value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />}
          </Field>
        </div>
        <DateField label="Invoice date" value={invoiceDate} onChange={setInvoiceDate} />
      </div>
      {rows.map((r, i) => (
        <div key={r.key} className="grid gap-2 rounded border border-slate-200 p-3">
          {po ? (
            <p className="text-sm font-medium">{medName(r.medicineId) || `Line ${r.poLineNo}`}</p>
          ) : (
            <ArticleSelect
              label={`Article ${i + 1}`}
              value={r.medicineId}
              onChange={(id) => set(r.key, { medicineId: id })}
              medicines={meds}
              items={items.data.data}
            />
          )}
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-32">
              <Field label={`Batch ${i + 1}`}>
                {(f) => (
                  <Input {...f} value={r.batchNo} onChange={(e) => set(r.key, { batchNo: e.target.value })} />
                )}
              </Field>
            </div>
            <DateField
              label={`Expiry ${i + 1}`}
              value={r.expiryDate}
              onChange={(v) => set(r.key, { expiryDate: v })}
            />
            <div className="w-24">
              <Field label={`Units ${i + 1}`}>
                {(f) => (
                  <Input
                    {...f}
                    inputMode="numeric"
                    value={r.quantity}
                    onChange={(e) => set(r.key, { quantity: digits(e.target.value) })}
                  />
                )}
              </Field>
            </div>
            <div className="w-20">
              <Field label={`Free ${i + 1}`}>
                {(f) => (
                  <Input
                    {...f}
                    inputMode="numeric"
                    value={r.free}
                    onChange={(e) => set(r.key, { free: digits(e.target.value) })}
                  />
                )}
              </Field>
            </div>
            <div className="w-28">
              <Field label={`Rate ₹ ${i + 1}`}>
                {(f) => (
                  <Input
                    {...f}
                    inputMode="decimal"
                    value={r.rate}
                    onChange={(e) => set(r.key, { rate: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <div className="w-20">
              <Field label={`GST % ${i + 1}`}>
                {(f) => (
                  <Input
                    {...f}
                    inputMode="decimal"
                    value={r.tax}
                    onChange={(e) => set(r.key, { tax: e.target.value })}
                  />
                )}
              </Field>
            </div>
            {!r.medicineId.startsWith('i:') && (
              <div className="w-28">
                <Field label={`MRP ₹ ${i + 1}`}>
                  {(f) => (
                    <Input
                      {...f}
                      inputMode="decimal"
                      value={r.mrp}
                      onChange={(e) => set(r.key, { mrp: e.target.value })}
                    />
                  )}
                </Field>
              </div>
            )}
            {!po && rows.length > 1 && (
              <Button variant="secondary" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                Remove
              </Button>
            )}
          </div>
        </div>
      ))}
      {!po && (
        <div>
          <Button
            variant="secondary"
            onClick={() =>
              setRows((rs) => [
                ...rs,
                {
                  key: Date.now(),
                  medicineId: '',
                  poLineNo: null,
                  batchNo: '',
                  expiryDate: '',
                  quantity: '',
                  free: '0',
                  rate: '',
                  tax: '12',
                  mrp: '',
                },
              ])
            }
          >
            Add line
          </Button>
        </div>
      )}
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button
          busy={m.isPending}
          disabled={!vendorId || !invoiceNo.trim() || !invoiceDate || !lines.length || !complete}
          onClick={() => m.mutate()}
        >
          Post goods receipt
        </Button>
      </div>
    </div>
  );
}

function VendorReturnForm({ storeId, onDone }: { storeId: string; onDone: () => void }) {
  const api = useApi();
  const [vendorId, setVendorId] = useState('');
  const [reason, setReason] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({});
  const stock = useQuery({
    queryKey: ['stock', 'list', storeId, '', false],
    queryFn: () => api.get<{ data: StockItem[] }>('/api/v1/stock', { storeId }),
  });
  const batches = (stock.data?.data ?? []).flatMap((i) => i.batches).filter((b) => b.quantity > 0);
  const lines = batches
    .filter((b) => Number(qty[b.id] ?? 0) > 0)
    .map((b) => ({ batchId: b.id, quantity: Number(qty[b.id]) }));
  const over = batches.some((b) => Number(qty[b.id] ?? 0) > b.quantity);
  const m = useMutation({
    mutationFn: () =>
      api.post('/api/v1/purchase-returns', { storeId, vendorId, reason: reason.trim(), lines }),
    onSuccess: onDone,
  });
  if (stock.isError) return <Alert>{errorMessage(stock.error)}</Alert>;
  if (!stock.data) return <Loading />;
  return (
    <div className="grid gap-4">
      <VendorSelect value={vendorId} onChange={setVendorId} />
      <Table
        rows={batches}
        rowKey={(b) => b.id}
        empty="No stock to return."
        columns={[
          { header: 'Medicine', cell: (b) => artLabel(b) },
          { header: 'Batch', cell: (b) => <span className="font-mono">{b.batchNo}</span> },
          { header: 'Expiry', cell: (b) => fmtDate(b.expiryDate) },
          { header: 'Units', cell: (b) => b.quantity },
          { header: 'Status', cell: (b) => <BatchBadges b={b} /> },
          {
            header: 'Return',
            cell: (b) => (
              <Input
                aria-label={`Return units of batch ${b.batchNo}`}
                className="w-20"
                inputMode="numeric"
                value={qty[b.id] ?? ''}
                onChange={(e) => setQty((q) => ({ ...q, [b.id]: digits(e.target.value) }))}
              />
            ),
          },
        ]}
      />
      <Field label="Reason">
        {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {over && <Alert tone="warning">A batch has fewer units.</Alert>}
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button
          busy={m.isPending}
          disabled={!vendorId || !lines.length || over || reason.trim().length < 3}
          onClick={() => m.mutate()}
        >
          Post return
        </Button>
      </div>
    </div>
  );
}

// ================================================================================================ setup
/** Pharmacy stores per branch and the vendor master (R13-14, R13-19). */
export function PharmacySetupPage() {
  return (
    <>
      <PageHeader
        title="Pharmacy setup"
        description="Stores hold stock at a branch; vendors supply all branches."
      />
      <div className="grid gap-4">
        <StoresCard />
        <VendorsCard />
      </div>
    </>
  );
}

const STORE_KIND: Record<Store['kind'], string> = {
  pharmacy: 'Pharmacy',
  central: 'Central store',
  department: 'Department store',
  ot: 'OT store',
};

function StoresCard() {
  const api = useApi();
  const qc = useQueryClient();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Store['kind']>('pharmacy');
  const [departmentId, setDepartmentId] = useState('');
  const departments = useDepartments(branchId);
  const stores = useQuery({
    queryKey: ['stores', branchId],
    queryFn: () => api.get<{ data: Store[] }>('/api/v1/stores', { branchId }),
    enabled: !!branchId,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['stores'] });
  const create = useMutation({
    mutationFn: () =>
      api.post('/api/v1/stores', {
        branchId,
        code: code.trim(),
        name: name.trim(),
        kind,
        ...(kind === 'department' ? { departmentId } : {}),
      }),
    onSuccess: async () => {
      setCode('');
      setName('');
      setDepartmentId('');
      await refresh();
    },
  });
  const toggle = useMutation({
    mutationFn: (s: Store) => api.patch(`/api/v1/stores/${s.id}`, { isActive: !s.isActive }, s.version),
    onSuccess: refresh,
  });
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <Card title="Stores">
      <div className="grid gap-4">
        <div className="w-56">
          <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
        </div>
        {stores.isError && <Alert>{errorMessage(stores.error)}</Alert>}
        {toggle.isError && <Alert>{errorMessage(toggle.error)}</Alert>}
        <Table
          rows={stores.data?.data ?? []}
          rowKey={(s) => s.id}
          empty="No stores at this branch."
          columns={[
            { header: 'Code', cell: (s) => <span className="font-mono">{s.code}</span> },
            { header: 'Name', cell: (s) => s.name },
            { header: 'Kind', cell: (s) => STORE_KIND[s.kind] },
            { header: 'Department', cell: (s) => s.department?.name ?? '—' },
            {
              header: 'Status',
              cell: (s) => (s.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>),
            },
            {
              header: '',
              cell: (s) => (
                <button
                  type="button"
                  className="text-xs text-teal-700 hover:underline"
                  onClick={() => toggle.mutate(s)}
                >
                  {s.isActive ? 'Deactivate' : 'Activate'}
                </button>
              ),
            },
          ]}
        />
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-36">
            <Field label="Store code">
              {(f) => <Input {...f} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />}
            </Field>
          </div>
          <div className="min-w-60 flex-1">
            <Field label="Store name">
              {(f) => <Input {...f} value={name} onChange={(e) => setName(e.target.value)} />}
            </Field>
          </div>
          <div className="w-44">
            <Field label="Kind">
              {(f) => (
                <Select {...f} value={kind} onChange={(e) => setKind(e.target.value as Store['kind'])}>
                  {STORE_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {STORE_KIND[k]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          {kind === 'department' && (
            <div className="w-56">
              <Field label="Department">
                {(f) => (
                  <Select {...f} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
                    <option value="">Choose a department</option>
                    {(departments.data?.data ?? [])
                      .filter((d) => d.isActive)
                      .map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
            </div>
          )}
          <Button
            busy={create.isPending}
            disabled={
              !branchId || code.trim().length < 2 || !name.trim() || (kind === 'department' && !departmentId)
            }
            onClick={() => create.mutate()}
          >
            Add store
          </Button>
        </div>
        {create.isError && <Alert>{errorMessage(create.error)}</Alert>}
      </div>
    </Card>
  );
}

const EMPTY_VENDOR = {
  code: '',
  name: '',
  gstin: '',
  drugLicence: '',
  contactName: '',
  phone: '',
  email: '',
  address: '',
};

function VendorsCard() {
  const api = useApi();
  const qc = useQueryClient();
  const vendors = useVendors();
  const [editing, setEditing] = useState<Vendor | 'new' | null>(null);
  const toggle = useMutation({
    mutationFn: (v: Vendor) => api.patch(`/api/v1/vendors/${v.id}`, { isActive: !v.isActive }, v.version),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['purchasing', 'vendors'] }),
  });
  return (
    <Card
      title="Vendors"
      actions={
        <Button className="px-2 py-1 text-xs" onClick={() => setEditing('new')}>
          Add vendor
        </Button>
      }
    >
      {vendors.isError && <Alert>{errorMessage(vendors.error)}</Alert>}
      {toggle.isError && <Alert>{errorMessage(toggle.error)}</Alert>}
      {!vendors.data ? (
        <Loading />
      ) : (
        <Table
          rows={vendors.data.data}
          rowKey={(v) => v.id}
          empty="No vendors yet."
          columns={[
            { header: 'Code', cell: (v) => <span className="font-mono">{v.code}</span> },
            { header: 'Name', cell: (v) => v.name },
            { header: 'GSTIN', cell: (v) => v.gstin ?? '—' },
            { header: 'Drug licence', cell: (v) => v.drugLicence ?? '—' },
            { header: 'Contact', cell: (v) => [v.contactName, v.phone].filter(Boolean).join(' · ') || '—' },
            {
              header: 'Status',
              cell: (v) => (v.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>),
            },
            {
              header: '',
              cell: (v) => (
                <span className="flex gap-2 text-xs">
                  <button
                    type="button"
                    className="text-teal-700 hover:underline"
                    onClick={() => setEditing(v)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="text-teal-700 hover:underline"
                    onClick={() => toggle.mutate(v)}
                  >
                    {v.isActive ? 'Deactivate' : 'Activate'}
                  </button>
                </span>
              ),
            },
          ]}
        />
      )}
      <Dialog
        open={!!editing}
        title={editing === 'new' ? 'Add vendor' : 'Edit vendor'}
        onClose={() => setEditing(null)}
      >
        {editing && (
          <VendorForm
            vendor={editing === 'new' ? null : editing}
            onDone={async () => {
              setEditing(null);
              await qc.invalidateQueries({ queryKey: ['purchasing', 'vendors'] });
            }}
          />
        )}
      </Dialog>
    </Card>
  );
}

function VendorForm({ vendor, onDone }: { vendor: Vendor | null; onDone: () => void }) {
  const api = useApi();
  const [v, setV] = useState(
    vendor
      ? {
          code: vendor.code,
          name: vendor.name,
          gstin: vendor.gstin ?? '',
          drugLicence: vendor.drugLicence ?? '',
          contactName: vendor.contactName ?? '',
          phone: vendor.phone ?? '',
          email: vendor.email ?? '',
          address: vendor.address ?? '',
        }
      : EMPTY_VENDOR,
  );
  const opt = (s: string) => (s.trim() ? s.trim() : vendor ? null : undefined);
  const m = useMutation({
    mutationFn: () => {
      const fields = {
        name: v.name.trim(),
        gstin: opt(v.gstin),
        drugLicence: opt(v.drugLicence),
        contactName: opt(v.contactName),
        phone: opt(v.phone),
        email: opt(v.email),
        address: opt(v.address),
      };
      return vendor
        ? api.patch(`/api/v1/vendors/${vendor.id}`, fields, vendor.version)
        : api.post('/api/v1/vendors', { code: v.code.trim(), ...fields });
    },
    onSuccess: onDone,
  });
  const input = (key: keyof typeof v, label: string) => (
    <Field label={label}>
      {(f) => (
        <Input {...f} value={v[key]} onChange={(e) => setV((x) => ({ ...x, [key]: e.target.value }))} />
      )}
    </Field>
  );
  return (
    <div className="grid gap-3">
      {!vendor && input('code', 'Vendor code')}
      {input('name', 'Name')}
      {input('gstin', 'GSTIN (optional)')}
      {input('drugLicence', 'Drug licence number (optional)')}
      {input('contactName', 'Contact person (optional)')}
      {input('phone', 'Phone (optional)')}
      {input('email', 'Email (optional)')}
      {input('address', 'Address (optional)')}
      {m.isError && <Alert>{errorMessage(m.error)}</Alert>}
      <div>
        <Button
          busy={m.isPending}
          disabled={!v.name.trim() || (!vendor && v.code.trim().length < 2)}
          onClick={() => m.mutate()}
        >
          Save vendor
        </Button>
      </div>
    </div>
  );
}

// ================================================================================================ reports
const REPORT_LABEL: Record<StockReportKind, string> = {
  stock: 'Stock valuation',
  ledger: 'Stock movements',
  expiry: 'Expiry',
  reorder: 'Reorder',
  sales: 'Pharmacy sales',
  purchases: 'Purchases',
  h1_register: 'Schedule H1 register',
  consumption: 'Consumption by department',
  in_transit: 'Transfers in transit',
};
const DATED: StockReportKind[] = ['ledger', 'sales', 'purchases', 'h1_register', 'consumption'];

/** Stock and pharmacy reports with CSV download (R13-28). */
export function StockReportsPage() {
  const [kind, setKind] = useState<StockReportKind>('stock');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  return (
    <>
      <PageHeader
        title="Stock reports"
        description="Reports are computed from the stock ledger and issued bills when you run them."
      />
      <StoreBar render={({ storeId }) => <ReportBody storeId={storeId} kind={kind} from={from} to={to} />}>
        <div className="w-64">
          <Field label="Report">
            {(f) => (
              <Select {...f} value={kind} onChange={(e) => setKind(e.target.value as StockReportKind)}>
                {STOCK_REPORTS.map((k) => (
                  <option key={k} value={k}>
                    {REPORT_LABEL[k]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {DATED.includes(kind) && (
          <>
            <DateField label="From" value={from} onChange={setFrom} />
            <DateField label="To" value={to} onChange={setTo} />
          </>
        )}
      </StoreBar>
    </>
  );
}

function ReportBody({
  storeId,
  kind,
  from,
  to,
}: {
  storeId: string;
  kind: StockReportKind;
  from: string;
  to: string;
}) {
  const api = useApi();
  const [downloadError, setDownloadError] = useState('');
  const dated = DATED.includes(kind);
  const params: Record<string, string> = { storeId, ...(dated ? { from, to } : {}) };
  const report = useQuery({
    queryKey: ['stock', 'report', kind, params],
    queryFn: () => api.get<StockReport>(`/api/v1/stock-reports/${kind}`, params),
    enabled: !dated || (!!from && !!to),
  });
  const download = async () => {
    setDownloadError('');
    try {
      const qs = new URLSearchParams({ ...params, format: 'csv' });
      const blob = await api.blob(`/api/v1/stock-reports/${kind}?${qs}`);
      const url = URL.createObjectURL(new Blob([blob], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = dated ? `${kind}-${from}-to-${to}.csv` : `${kind}-${today()}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setDownloadError(errorMessage(err));
    }
  };
  const r = report.data;
  return (
    <>
      {downloadError && <Alert>{downloadError}</Alert>}
      {report.isError && <Alert>{errorMessage(report.error)}</Alert>}
      {report.isLoading ? (
        <Loading />
      ) : (
        r && (
          <Card
            title={r.title}
            actions={
              <Button variant="secondary" className="px-2 py-1 text-xs" onClick={() => void download()}>
                Download CSV
              </Button>
            }
          >
            <Table
              rows={(r.totals ? [...r.rows, { __total: 'Total', ...r.totals }] : r.rows).map((row, i) => ({
                ...row,
                __row: i,
              }))}
              rowKey={(row) => String(row.__row)}
              empty="Nothing to show."
              columns={r.columns.map((c, i) => ({
                header: c.label,
                cell: (row: Record<string, string | number | null>) =>
                  row.__total && i === 0 ? (
                    <strong>Total</strong>
                  ) : row.__total && c.type !== 'money' && c.type !== 'number' ? (
                    ''
                  ) : (
                    reportCell(row[c.key] ?? null, c.type)
                  ),
              }))}
            />
          </Card>
        )
      )}
    </>
  );
}
