import type { Indent, Item, Store, Transfer } from '@hms/contracts';
import {
  Alert,
  Badge,
  Button,
  Card,
  errorMessage,
  Field,
  formatMoney,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  useAccess,
  useApi,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useDepartments } from '../lib/data';
import { BranchPicker, useBranchChoice } from './appointments';
import { ReasonDialog } from './common';
import { DialogForm } from './ipd';
import { medicineLabel, StoreBar } from './pharmacy';
import { useMedicines } from './prescribing';

/**
 * Phase 15C (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md, R15-40 to R15-43): the general item master, indents from
 * departments to stores and transfers between stores.
 */

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
type Art = {
  medicine: { id: string; name: string; strength: string | null; form: string } | null;
  item: { id: string; code: string; name: string; unit: string } | null;
};
export const articleLabel = (a: Art) =>
  a.medicine
    ? [a.medicine.name, a.medicine.strength, a.medicine.form].filter(Boolean).join(' · ')
    : a.item
      ? `${a.item.name} (${a.item.unit})`
      : '';
const articleBody = (key: string) =>
  key.startsWith('i:') ? { itemId: key.slice(2) } : { medicineId: key.slice(2) };
const at = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const digits = (v: string) => v.replace(/\D/g, '');
const small = 'px-2 py-1 text-xs';

function useItems(includeInactive = false) {
  const api = useApi();
  return useQuery({
    queryKey: ['items', includeInactive ? 'all' : 'active'],
    queryFn: () =>
      api.get<{ data: Item[] }>('/api/v1/items', includeInactive ? { includeInactive: 'true' } : {}),
    staleTime: 30_000,
  });
}

/** Medicines and general items in one list, values `m:<id>` and `i:<id>`. */
function ArticlePicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (key: string) => void;
}) {
  const medicines = useMedicines();
  const items = useItems();
  const meds = (medicines.data?.data ?? []).filter(
    (m) => m.isActive && m.schedule !== 'X' && m.schedule !== 'narcotic',
  );
  return (
    <Field label={label}>
      {(f) => (
        <Select {...f} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose an item or medicine</option>
          <optgroup label="General items">
            {(items.data?.data ?? []).map((x) => (
              <option key={x.id} value={`i:${x.id}`}>
                {x.name} ({x.unit})
              </option>
            ))}
          </optgroup>
          <optgroup label="Medicines">
            {meds.map((m) => (
              <option key={m.id} value={`m:${m.id}`}>
                {medicineLabel(m)}
              </option>
            ))}
          </optgroup>
        </Select>
      )}
    </Field>
  );
}

interface LineRow {
  key: number;
  article: string;
  quantity: string;
}

function LinesEditor({
  rows,
  setRows,
}: {
  rows: LineRow[];
  setRows: (f: (rs: LineRow[]) => LineRow[]) => void;
}) {
  const set = (key: number, patch: Partial<LineRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <div className="grid gap-3">
      {rows.map((r, i) => (
        <div key={r.key} className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1">
            <ArticlePicker
              label={`Article ${i + 1}`}
              value={r.article}
              onChange={(v) => set(r.key, { article: v })}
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
          onClick={() => setRows((rs) => [...rs, { key: Date.now(), article: '', quantity: '' }])}
        >
          Add line
        </Button>
      </div>
    </div>
  );
}
const readyLines = (rows: LineRow[]) =>
  rows
    .filter((r) => r.article && Number(r.quantity) > 0)
    .map((r) => ({ ...articleBody(r.article), quantity: Number(r.quantity) }));

// ================================================================================================ items
const EMPTY_ITEM = {
  code: '',
  name: '',
  unit: '',
  category: '',
  hsnCode: '',
  taxCodeId: '',
  batchTracked: false,
};

/** General item master (R15-40): consumables, linen, stationery and spares used by the hospital. */
export function ItemsPage() {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const items = useItems(true);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Item | 'new' | null>(null);
  const taxCodes = useQuery({
    queryKey: ['masters', 'tax-codes'],
    queryFn: () =>
      api.get<{ data: { id: string; code: string; name: string; isActive: boolean }[] }>(
        '/api/v1/masters/tax-codes',
      ),
  });
  const [v, setV] = useState(EMPTY_ITEM);
  const canEdit = access.has('master:edit');
  const open = (item: Item | 'new') => {
    setEditing(item);
    setV(
      item === 'new'
        ? EMPTY_ITEM
        : {
            code: item.code,
            name: item.name,
            unit: item.unit,
            category: item.category ?? '',
            hsnCode: item.hsnCode ?? '',
            taxCodeId: item.taxCode?.id ?? '',
            batchTracked: item.batchTracked,
          },
    );
  };
  const rows = (items.data?.data ?? []).filter((i) =>
    `${i.code} ${i.name} ${i.category ?? ''}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const refresh = () => qc.invalidateQueries({ queryKey: ['items'] });
  return (
    <>
      <PageHeader
        title="General items"
        description="Consumables, linen, stationery and spares that stores keep besides medicines. Medicines stay in the pharmacy master."
        actions={canEdit ? <Button onClick={() => open('new')}>Add item</Button> : undefined}
      />
      <Card
        actions={
          <div className="w-64">
            <Input
              aria-label="Search items"
              placeholder="Search items"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        }
      >
        {items.isError && <Alert>{errorMessage(items.error)}</Alert>}
        {!items.data ? (
          <Loading />
        ) : (
          <Table
            rows={rows}
            rowKey={(i) => i.id}
            empty="No items yet."
            columns={[
              { header: 'Code', cell: (i) => <span className="font-mono">{i.code}</span> },
              { header: 'Name', cell: (i) => i.name },
              { header: 'Unit', cell: (i) => i.unit },
              { header: 'Category', cell: (i) => i.category ?? '—' },
              { header: 'HSN', cell: (i) => i.hsnCode ?? '—' },
              { header: 'Batches', cell: (i) => (i.batchTracked ? 'Tracked' : 'By receipt') },
              {
                header: 'Status',
                cell: (i) => (i.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>),
              },
              {
                header: '',
                cell: (i) =>
                  canEdit && (
                    <Button variant="secondary" className={small} onClick={() => open(i)}>
                      Edit
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Card>
      {editing && (
        <DialogForm
          title={editing === 'new' ? 'Add a general item' : `Edit ${editing.name}`}
          action="Save"
          onClose={() => setEditing(null)}
          disabled={!v.code.trim() || !v.name.trim() || !v.unit.trim()}
          onSubmit={async () => {
            const body = {
              name: v.name.trim(),
              unit: v.unit.trim(),
              category: v.category.trim() || null,
              hsnCode: v.hsnCode.trim() || null,
              taxCodeId: v.taxCodeId || null,
              batchTracked: v.batchTracked,
            };
            if (editing === 'new')
              await api.post('/api/v1/items', { ...body, code: v.code.trim().toUpperCase() });
            else await api.patch(`/api/v1/items/${editing.id}`, body, editing.version);
            await refresh();
            setEditing(null);
          }}
        >
          {(errors) => (
            <>
              <div className="flex gap-3">
                <div className="w-40">
                  <Field label="Code" error={errors.code}>
                    {(f) => (
                      <Input
                        {...f}
                        disabled={editing !== 'new'}
                        value={v.code}
                        onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase() })}
                      />
                    )}
                  </Field>
                </div>
                <div className="flex-1">
                  <Field label="Name" error={errors.name}>
                    {(f) => (
                      <Input {...f} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
                    )}
                  </Field>
                </div>
              </div>
              <div className="flex gap-3">
                <div className="w-32">
                  <Field label="Unit" error={errors.unit}>
                    {(f) => (
                      <Input
                        {...f}
                        placeholder="box"
                        value={v.unit}
                        onChange={(e) => setV({ ...v, unit: e.target.value })}
                      />
                    )}
                  </Field>
                </div>
                <div className="flex-1">
                  <Field label="Category (optional)">
                    {(f) => (
                      <Input
                        {...f}
                        value={v.category}
                        onChange={(e) => setV({ ...v, category: e.target.value })}
                      />
                    )}
                  </Field>
                </div>
                <div className="w-32">
                  <Field label="HSN (optional)" error={errors.hsnCode}>
                    {(f) => (
                      <Input
                        {...f}
                        value={v.hsnCode}
                        onChange={(e) => setV({ ...v, hsnCode: digits(e.target.value) })}
                      />
                    )}
                  </Field>
                </div>
              </div>
              <Field label="Tax code (optional)" error={errors.taxCodeId}>
                {(f) => (
                  <Select
                    {...f}
                    value={v.taxCodeId}
                    onChange={(e) => setV({ ...v, taxCodeId: e.target.value })}
                  >
                    <option value="">None</option>
                    {(taxCodes.data?.data ?? [])
                      .filter((x) => x.isActive)
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.code} · {x.name}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={v.batchTracked}
                  onChange={(e) => setV({ ...v, batchTracked: e.target.checked })}
                />
                Track the supplier's batch numbers (otherwise each receipt line is its own batch)
              </label>
            </>
          )}
        </DialogForm>
      )}
    </>
  );
}

// ================================================================================================ indents
const INDENT_STATUS: Record<Indent['status'], [string, Tone]> = {
  submitted: ['Submitted', 'info'],
  partly_issued: ['Partly issued', 'warning'],
  issued: ['Issued', 'success'],
  closed: ['Closed', 'neutral'],
  rejected: ['Rejected', 'danger'],
  cancelled: ['Withdrawn', 'neutral'],
};
const indentLines = (i: Indent) =>
  i.lines.map((l) => `${articleLabel(l)} ${l.issuedQuantity}/${l.quantity}`).join(', ');

/** Indents (R15-42): departments ask a store for stock; the store issues, closes or rejects. */
export function IndentsPage() {
  const access = useAccess();
  const issuer = access.has('indent:issue');
  const requester = access.has('indent:create');
  const [view, setView] = useState<'store' | 'department'>(issuer ? 'store' : 'department');
  return (
    <>
      <PageHeader
        title="Indents"
        description="A department asks a store for stock; the store issues it, first expiry first, in full or in part."
      />
      {issuer && requester && (
        <div className="mb-4 flex gap-2">
          <Button variant={view === 'store' ? 'primary' : 'secondary'} onClick={() => setView('store')}>
            Store
          </Button>
          <Button
            variant={view === 'department' ? 'primary' : 'secondary'}
            onClick={() => setView('department')}
          >
            My department
          </Button>
        </div>
      )}
      {view === 'store' && issuer ? (
        <StoreBar render={({ storeId }) => <StoreIndents storeId={storeId} />} />
      ) : (
        <DepartmentIndents />
      )}
    </>
  );
}

function StoreIndents({ storeId }: { storeId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const [open, setOpen] = useState(true);
  const [issuing, setIssuing] = useState<Indent | null>(null);
  const [closing, setClosing] = useState<Indent | null>(null);
  const list = useQuery({
    queryKey: ['indents', 'store', storeId, open],
    queryFn: () =>
      api.get<{ data: Indent[] }>('/api/v1/indents', { storeId, ...(open ? { open: 'true' } : {}) }),
  });
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['indents'] }),
      qc.invalidateQueries({ queryKey: ['stock'] }),
    ]);
  return (
    <Card
      title="Indents to this store"
      actions={
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={open} onChange={(e) => setOpen(e.target.checked)} />
          Open only
        </label>
      }
    >
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {!list.data ? (
        <Loading />
      ) : (
        <IndentTable
          rows={list.data.data}
          actions={(i) =>
            ['submitted', 'partly_issued'].includes(i.status) && (
              <span className="flex gap-2">
                <Button className={small} onClick={() => setIssuing(i)}>
                  Issue
                </Button>
                <Button variant="secondary" className={small} onClick={() => setClosing(i)}>
                  {i.status === 'submitted' ? 'Reject' : 'Close'}
                </Button>
              </span>
            )
          }
        />
      )}
      {issuing && <IssueDialog indent={issuing} onClose={() => setIssuing(null)} onDone={refresh} />}
      <ReasonDialog
        title={closing ? `${closing.status === 'submitted' ? 'Reject' : 'Close'} ${closing.number}` : null}
        action={closing?.status === 'submitted' ? 'Reject indent' : 'Close indent'}
        onClose={() => setClosing(null)}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/indents/${closing!.id}/close`, { reason }, { version: closing!.version });
          await refresh();
        }}
      />
    </Card>
  );
}

function IndentTable({ rows, actions }: { rows: Indent[]; actions: (i: Indent) => React.ReactNode }) {
  return (
    <Table
      rows={rows}
      rowKey={(i) => i.id}
      empty="No indents."
      columns={[
        { header: 'Indent', cell: (i) => <span className="font-mono text-xs">{i.number}</span> },
        { header: 'For', cell: (i) => i.department?.name ?? i.ward?.name ?? '—' },
        { header: 'Store', cell: (i) => i.store.name },
        { header: 'Lines (issued/asked)', cell: (i) => <span className="text-xs">{indentLines(i)}</span> },
        { header: 'Raised', cell: (i) => `${at(i.requestedAt)} · ${i.requestedBy?.name ?? ''}` },
        {
          header: 'Status',
          cell: (i) => (
            <span className="grid gap-1">
              <Badge tone={INDENT_STATUS[i.status][1]}>{INDENT_STATUS[i.status][0]}</Badge>
              {i.closeReason && <span className="text-xs text-slate-600">{i.closeReason}</span>}
            </span>
          ),
        },
        { header: '', cell: actions },
      ]}
    />
  );
}

function IssueDialog({
  indent,
  onClose,
  onDone,
}: {
  indent: Indent;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [qty, setQty] = useState<Record<string, string>>(
    Object.fromEntries(indent.lines.map((l) => [l.id, String(Math.max(0, l.quantity - l.issuedQuantity))])),
  );
  const lines = indent.lines
    .filter((l) => Number(qty[l.id] || 0) > 0)
    .map((l) => ({ indentLineId: l.id, quantity: Number(qty[l.id]) }));
  return (
    <DialogForm
      title={`Issue against ${indent.number}`}
      action="Issue stock"
      disabled={!lines.length}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/indents/${indent.id}/issue`, { lines }, { version: indent.version });
        await onDone();
        onClose();
      }}
    >
      {() => (
        <>
          <p className="text-sm text-slate-700">
            Batches are taken first expiry first. Leave a line at 0 to issue it later.
          </p>
          {indent.lines.map((l) => (
            <div key={l.id} className="flex items-end gap-3">
              <p className="flex-1 text-sm">
                {articleLabel(l)} · asked {l.quantity}, issued {l.issuedQuantity}
              </p>
              <div className="w-24">
                <Field label={`Issue ${l.lineNo}`}>
                  {(f) => (
                    <Input
                      {...f}
                      inputMode="numeric"
                      value={qty[l.id] ?? ''}
                      onChange={(e) => setQty({ ...qty, [l.id]: digits(e.target.value) })}
                    />
                  )}
                </Field>
              </div>
            </div>
          ))}
        </>
      )}
    </DialogForm>
  );
}

function DepartmentIndents() {
  const api = useApi();
  const qc = useQueryClient();
  const { branches, branchId, setBranchId, loading } = useBranchChoice();
  const departments = useDepartments(branchId);
  const [chosen, setChosen] = useState('');
  const active = (departments.data?.data ?? []).filter((d) => d.isActive);
  const departmentId = active.some((d) => d.id === chosen) ? chosen : (active[0]?.id ?? '');
  const [raising, setRaising] = useState(false);
  const [withdrawing, setWithdrawing] = useState<Indent | null>(null);
  const list = useQuery({
    queryKey: ['indents', 'department', departmentId],
    queryFn: () => api.get<{ data: Indent[] }>('/api/v1/indents', { departmentId }),
    enabled: !!departmentId,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['indents'] });
  if (loading) return <Loading />;
  return (
    <>
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          <div className="w-64">
            <Field label="Department">
              {(f) => (
                <Select {...f} value={departmentId} onChange={(e) => setChosen(e.target.value)}>
                  {active.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Button disabled={!departmentId} onClick={() => setRaising(true)}>
            New indent
          </Button>
        </div>
      </Card>
      <Card title="Indents of this department">
        {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
        {!list.data ? (
          <Loading />
        ) : (
          <IndentTable
            rows={list.data.data}
            actions={(i) =>
              i.status === 'submitted' && (
                <Button variant="secondary" className={small} onClick={() => setWithdrawing(i)}>
                  Withdraw
                </Button>
              )
            }
          />
        )}
      </Card>
      {raising && (
        <NewIndentDialog
          branchId={branchId}
          departmentId={departmentId}
          onClose={() => setRaising(false)}
          onDone={refresh}
        />
      )}
      <ReasonDialog
        title={withdrawing ? `Withdraw ${withdrawing.number}` : null}
        action="Withdraw indent"
        onClose={() => setWithdrawing(null)}
        onSubmit={async (reason) => {
          await api.post(
            `/api/v1/indents/${withdrawing!.id}/cancel`,
            { reason },
            { version: withdrawing!.version },
          );
          await refresh();
        }}
      />
    </>
  );
}

function NewIndentDialog({
  branchId,
  departmentId,
  onClose,
  onDone,
}: {
  branchId: string;
  departmentId: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const stores = useQuery({
    queryKey: ['indents', 'stores', branchId],
    queryFn: () => api.get<{ data: Store[] }>('/api/v1/indents/stores', { branchId }),
  });
  const [storeId, setStoreId] = useState('');
  const [note, setNote] = useState('');
  const [rows, setRows] = useState<LineRow[]>([{ key: 1, article: '', quantity: '' }]);
  const lines = readyLines(rows);
  return (
    <DialogForm
      title="New indent"
      action="Send to the store"
      disabled={!storeId || !lines.length}
      onClose={onClose}
      onSubmit={async () => {
        await api.post('/api/v1/indents', { storeId, departmentId, note: note.trim() || undefined, lines });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Store" error={errors.storeId}>
            {(f) => (
              <Select {...f} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
                <option value="">Choose a store</option>
                {(stores.data?.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <LinesEditor rows={rows} setRows={setRows} />
          <Field label="Note (optional)">
            {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ================================================================================================ transfers
/** Transfers between stores (R15-43): dispatched (in transit) and received, with any shortage recorded. */
export function TransfersPage() {
  return (
    <>
      <PageHeader
        title="Store transfers"
        description="Send stock to another store of the organization. It stays in transit until the receiving store counts it in."
      />
      <StoreBar render={({ storeId }) => <TransfersBody storeId={storeId} />} />
    </>
  );
}

function TransfersBody({ storeId }: { storeId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const [sending, setSending] = useState(false);
  const [receiving, setReceiving] = useState<Transfer | null>(null);
  const list = useQuery({
    queryKey: ['transfers', storeId],
    queryFn: () => api.get<{ data: Transfer[] }>('/api/v1/transfers', { storeId }),
  });
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['transfers'] }),
      qc.invalidateQueries({ queryKey: ['stock'] }),
    ]);
  return (
    <Card title="Transfers" actions={<Button onClick={() => setSending(true)}>Send stock</Button>}>
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {!list.data ? (
        <Loading />
      ) : (
        <Table
          rows={list.data.data}
          rowKey={(x) => x.id}
          empty="No transfers into or out of this store."
          columns={[
            { header: 'Transfer', cell: (x) => <span className="font-mono text-xs">{x.number}</span> },
            {
              header: 'Direction',
              cell: (x) => (x.fromStore.id === storeId ? `To ${x.toStore.name}` : `From ${x.fromStore.name}`),
            },
            {
              header: 'Lines',
              cell: (x) => (
                <span className="text-xs">
                  {x.lines
                    .map(
                      (l) =>
                        `${articleLabel(l)} ${l.batchNo} × ${l.quantity}` +
                        (l.discrepancyQuantity
                          ? ` (${l.discrepancyQuantity} short: ${l.discrepancyReason})`
                          : ''),
                    )
                    .join(', ')}
                </span>
              ),
            },
            { header: 'Value', cell: (x) => formatMoney(x.valueMinor) },
            { header: 'Sent', cell: (x) => at(x.dispatchedAt) },
            {
              header: 'Status',
              cell: (x) =>
                x.status === 'received' ? (
                  <Badge tone="success">Received {at(x.receivedAt)}</Badge>
                ) : (
                  <Badge tone="warning">In transit</Badge>
                ),
            },
            {
              header: '',
              cell: (x) =>
                x.status === 'in_transit' &&
                x.toStore.id === storeId && (
                  <Button className={small} onClick={() => setReceiving(x)}>
                    Receive
                  </Button>
                ),
            },
          ]}
        />
      )}
      {sending && <SendDialog fromStoreId={storeId} onClose={() => setSending(false)} onDone={refresh} />}
      {receiving && (
        <ReceiveDialog transfer={receiving} onClose={() => setReceiving(null)} onDone={refresh} />
      )}
    </Card>
  );
}

function SendDialog({
  fromStoreId,
  onClose,
  onDone,
}: {
  fromStoreId: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const { branches, branchId, setBranchId } = useBranchChoice();
  const stores = useQuery({
    queryKey: ['stores', branchId],
    queryFn: () => api.get<{ data: Store[] }>('/api/v1/stores', { branchId }),
    enabled: !!branchId,
  });
  const [toStoreId, setToStoreId] = useState('');
  const [note, setNote] = useState('');
  const [rows, setRows] = useState<LineRow[]>([{ key: 1, article: '', quantity: '' }]);
  const lines = readyLines(rows);
  return (
    <DialogForm
      title="Send stock to another store"
      action="Dispatch"
      disabled={!toStoreId || !lines.length}
      onClose={onClose}
      onSubmit={async () => {
        await api.post('/api/v1/transfers', {
          fromStoreId,
          toStoreId,
          note: note.trim() || undefined,
          lines,
        });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <div className="flex gap-3">
            <div className="w-56">
              <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
            </div>
            <div className="flex-1">
              <Field label="To store" error={errors.toStoreId}>
                {(f) => (
                  <Select {...f} value={toStoreId} onChange={(e) => setToStoreId(e.target.value)}>
                    <option value="">Choose a store</option>
                    {(stores.data?.data ?? [])
                      .filter((s) => s.isActive && s.id !== fromStoreId)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.code})
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
            </div>
          </div>
          <LinesEditor rows={rows} setRows={setRows} />
          <Field label="Note (optional)">
            {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

function ReceiveDialog({
  transfer,
  onClose,
  onDone,
}: {
  transfer: Transfer;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [got, setGot] = useState<Record<string, { qty: string; reason: string }>>(
    Object.fromEntries(transfer.lines.map((l) => [l.id, { qty: String(l.quantity), reason: '' }])),
  );
  const short = transfer.lines.filter((l) => Number(got[l.id]?.qty || 0) < l.quantity);
  return (
    <DialogForm
      title={`Receive ${transfer.number}`}
      action="Receive into this store"
      disabled={short.some((l) => (got[l.id]?.reason.trim().length ?? 0) < 3)}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(
          `/api/v1/transfers/${transfer.id}/receive`,
          {
            lines: transfer.lines.map((l) => {
              const g = got[l.id]!;
              const qty = Number(g.qty || 0);
              return {
                lineId: l.id,
                receivedQuantity: qty,
                ...(qty < l.quantity ? { discrepancyReason: g.reason.trim() } : {}),
              };
            }),
          },
          { version: transfer.version },
        );
        await onDone();
        onClose();
      }}
    >
      {() => (
        <>
          <p className="text-sm text-slate-700">
            From {transfer.fromStore.name}. Count what arrived; give a reason for anything short.
          </p>
          {transfer.lines.map((l) => (
            <div key={l.id} className="grid gap-2 rounded border border-slate-200 p-3">
              <p className="text-sm font-medium">
                {articleLabel(l)} · batch {l.batchNo} · sent {l.quantity}
              </p>
              <div className="flex flex-wrap items-end gap-3">
                <div className="w-28">
                  <Field label={`Received ${l.lineNo}`}>
                    {(f) => (
                      <Input
                        {...f}
                        inputMode="numeric"
                        value={got[l.id]?.qty ?? ''}
                        onChange={(e) =>
                          setGot({ ...got, [l.id]: { ...got[l.id]!, qty: digits(e.target.value) } })
                        }
                      />
                    )}
                  </Field>
                </div>
                {Number(got[l.id]?.qty || 0) < l.quantity && (
                  <div className="min-w-64 flex-1">
                    <Field label={`Reason for the shortage ${l.lineNo}`}>
                      {(f) => (
                        <Input
                          {...f}
                          value={got[l.id]?.reason ?? ''}
                          onChange={(e) =>
                            setGot({ ...got, [l.id]: { ...got[l.id]!, reason: e.target.value } })
                          }
                        />
                      )}
                    </Field>
                  </div>
                )}
              </div>
            </div>
          ))}
        </>
      )}
    </DialogForm>
  );
}
