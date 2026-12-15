import type {
  Asset,
  AssetDetail,
  HousekeepingTask,
  PatientSummary,
  Schedule,
  Service,
  Ticket,
  Trip,
  Vendor,
  Visit,
} from '@hms/contracts';
import { ASSET_KINDS, OPEN_ENCOUNTER_STATUSES } from '@hms/contracts';
import {
  Alert,
  Badge,
  Button,
  Card,
  DescriptionList,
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
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useDepartments } from '../lib/data';
import { BranchPicker, useBranchChoice } from './appointments';
import { ReasonDialog } from './common';
import { DateField } from './finance';
import { DialogForm } from './ipd';
import { PatientPicker } from './patient-picker';

/**
 * Phase 15C (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md, R15-44 to R15-47): the asset register and maintenance,
 * breakdown reporting, housekeeping tasks and ambulance trips.
 */

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
const small = 'px-2 py-1 text-xs';
const today = () => new Date().toLocaleDateString('en-CA');
const day = (iso: string | null) =>
  iso ? new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '—';
const at = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const digits = (v: string) => v.replace(/\D/g, '');

const KIND: Record<Asset['kind'], string> = {
  equipment: 'Medical equipment',
  ambulance: 'Ambulance',
  vehicle: 'Other vehicle',
  furniture: 'Furniture',
  it: 'IT equipment',
  other: 'Other',
};
const ASSET_STATUS: Record<Asset['status'], [string, Tone]> = {
  in_use: ['In use', 'success'],
  under_repair: ['Under repair', 'danger'],
  condemned: ['Condemned', 'neutral'],
};
const TICKET_STATUS: Record<Ticket['status'], [string, Tone]> = {
  open: ['Open', 'danger'],
  resolved: ['Resolved', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};
const WORK_KIND = {
  breakdown: 'Repair',
  preventive: 'Preventive maintenance',
  calibration: 'Calibration',
  other: 'Other',
};

const location = (a: Asset) =>
  [a.department?.name, a.ward?.name, a.theatre?.name, a.locationNote].filter(Boolean).join(' · ') || '—';

function BranchBar({ children }: { children: (branchId: string) => React.ReactNode }) {
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <>
      <Card>
        <div className="w-56">
          <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
        </div>
      </Card>
      {branchId && children(branchId)}
    </>
  );
}

// ================================================================================================ assets
/** Asset register, maintenance due and breakdown tickets (R15-44, R15-45). */
export function AssetsPage() {
  const access = useAccess();
  const register = access.has('asset:view');
  return (
    <>
      <PageHeader
        title={register ? 'Assets' : 'Report a breakdown'}
        description={
          register
            ? 'Equipment, vehicles and other assets with their location, warranty, maintenance and repairs.'
            : 'Tell the biomedical or maintenance team that equipment in your area is not working.'
        }
      />
      <BranchBar>
        {(branchId) => (register ? <Register branchId={branchId} /> : <ReportList branchId={branchId} />)}
      </BranchBar>
    </>
  );
}

function TicketDialog({
  asset,
  onClose,
  onDone,
}: {
  asset: Asset;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [problem, setProblem] = useState('');
  const [out, setOut] = useState(true);
  return (
    <DialogForm
      title={`Report a breakdown: ${asset.name}`}
      action="Report"
      disabled={problem.trim().length < 3}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/assets/${asset.id}/tickets`, { problem: problem.trim(), outOfService: out });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="What is wrong" error={errors.problem}>
            {(f) => <Input {...f} value={problem} onChange={(e) => setProblem(e.target.value)} />}
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={out} onChange={(e) => setOut(e.target.checked)} />
            Out of service until repaired
          </label>
        </>
      )}
    </DialogForm>
  );
}

function ReportList({ branchId }: { branchId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [reporting, setReporting] = useState<Asset | null>(null);
  const [sent, setSent] = useState('');
  const list = useQuery({
    queryKey: ['assets', 'reportable', branchId, search],
    queryFn: () =>
      api.get<{ data: Asset[] }>('/api/v1/assets/reportable', {
        branchId,
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
  });
  return (
    <Card
      title="Equipment in your area"
      actions={
        <div className="w-64">
          <Input
            aria-label="Search assets"
            placeholder="Search assets"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      }
    >
      {sent && <Alert tone="success">{sent}</Alert>}
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {!list.data ? (
        <Loading />
      ) : (
        <Table
          rows={list.data.data.filter((a) => a.status !== 'condemned')}
          rowKey={(a) => a.id}
          empty="No assets in your area."
          columns={[
            { header: 'Asset', cell: (a) => `${a.name} (${a.number})` },
            { header: 'Location', cell: location },
            {
              header: 'Status',
              cell: (a) => <Badge tone={ASSET_STATUS[a.status][1]}>{ASSET_STATUS[a.status][0]}</Badge>,
            },
            {
              header: '',
              cell: (a) => (
                <Button className={small} onClick={() => setReporting(a)}>
                  Report a breakdown
                </Button>
              ),
            },
          ]}
        />
      )}
      {reporting && (
        <TicketDialog
          asset={reporting}
          onClose={() => setReporting(null)}
          onDone={async () => {
            setSent(`Reported a breakdown of ${reporting.name}.`);
            await qc.invalidateQueries({ queryKey: ['assets'] });
          }}
        />
      )}
    </Card>
  );
}

function Register({ branchId }: { branchId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const list = useQuery({
    queryKey: ['assets', 'register', branchId, kind, status, search],
    queryFn: () =>
      api.get<{ data: Asset[] }>('/api/v1/assets', {
        branchId,
        ...(kind ? { kind } : {}),
        ...(status ? { status } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
  });
  const due = useQuery({
    queryKey: ['assets', 'due', branchId],
    queryFn: () => api.get<{ data: Schedule[] }>('/api/v1/assets/maintenance-due', { branchId }),
  });
  const tickets = useQuery({
    queryKey: ['assets', 'tickets', branchId],
    queryFn: () => api.get<{ data: Ticket[] }>('/api/v1/asset-tickets', { branchId, status: 'open' }),
  });
  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Open breakdowns">
          {!tickets.data ? (
            <Loading />
          ) : (
            <Table
              rows={tickets.data.data}
              rowKey={(t) => t.id}
              empty="No open breakdowns."
              columns={[
                { header: 'Ticket', cell: (t) => <span className="font-mono text-xs">{t.number}</span> },
                {
                  header: 'Asset',
                  cell: (t) => (
                    <Link
                      to="/assets/$id"
                      params={{ id: t.asset.id }}
                      className="text-sky-700 hover:underline"
                    >
                      {t.asset.name}
                    </Link>
                  ),
                },
                { header: 'Problem', cell: (t) => t.problem },
                { header: 'Raised', cell: (t) => `${at(t.raisedAt)} · ${t.raisedBy?.name ?? ''}` },
              ]}
            />
          )}
        </Card>
        <Card title="Maintenance and calibration due (30 days)">
          {!due.data ? (
            <Loading />
          ) : (
            <Table
              rows={due.data.data}
              rowKey={(s) => s.id}
              empty="Nothing due."
              columns={[
                {
                  header: 'Asset',
                  cell: (s) => (
                    <Link
                      to="/assets/$id"
                      params={{ id: s.asset.id }}
                      className="text-sky-700 hover:underline"
                    >
                      {s.asset.name}
                    </Link>
                  ),
                },
                { header: 'Work', cell: (s) => WORK_KIND[s.kind] },
                {
                  header: 'Due',
                  cell: (s) => (
                    <span className="flex items-center gap-2">
                      {day(s.nextDue)}
                      {s.overdue && <Badge tone="danger">Overdue</Badge>}
                    </span>
                  ),
                },
              ]}
            />
          )}
        </Card>
      </div>
      <Card
        title="Asset register"
        actions={
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-40">
              <Select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="">All kinds</option>
                {ASSET_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND[k]}
                  </option>
                ))}
              </Select>
            </div>
            <div className="w-36">
              <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">Any status</option>
                <option value="in_use">In use</option>
                <option value="under_repair">Under repair</option>
                <option value="condemned">Condemned</option>
              </Select>
            </div>
            <div className="w-56">
              <Input
                aria-label="Search assets"
                placeholder="Search assets"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            {access.has('asset:manage') && <Button onClick={() => setAdding(true)}>Add asset</Button>}
          </div>
        }
      >
        {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
        {!list.data ? (
          <Loading />
        ) : (
          <Table
            rows={list.data.data}
            rowKey={(a) => a.id}
            empty="No assets match."
            columns={[
              { header: 'Number', cell: (a) => <span className="font-mono text-xs">{a.number}</span> },
              {
                header: 'Asset',
                cell: (a) => (
                  <Link to="/assets/$id" params={{ id: a.id }} className="text-sky-700 hover:underline">
                    {a.name}
                  </Link>
                ),
              },
              { header: 'Kind', cell: (a) => KIND[a.kind] },
              { header: 'Location', cell: location },
              { header: 'Warranty', cell: (a) => day(a.warrantyUntil) },
              { header: 'Next maintenance', cell: (a) => day(a.nextDue) },
              {
                header: 'Status',
                cell: (a) => (
                  <span className="flex items-center gap-2">
                    <Badge tone={ASSET_STATUS[a.status][1]}>{ASSET_STATUS[a.status][0]}</Badge>
                    {a.openTickets > 0 && <Badge tone="warning">{a.openTickets} open</Badge>}
                  </span>
                ),
              },
            ]}
          />
        )}
      </Card>
      {adding && (
        <AssetForm
          branchId={branchId}
          asset={null}
          onClose={() => setAdding(false)}
          onDone={() => qc.invalidateQueries({ queryKey: ['assets'] })}
        />
      )}
    </>
  );
}

function useVendorList(enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: ['purchasing', 'vendors'],
    queryFn: () => api.get<{ data: Vendor[] }>('/api/v1/vendors'),
    enabled,
    staleTime: 30_000,
  });
}

function AssetForm({
  branchId,
  asset,
  onClose,
  onDone,
}: {
  branchId: string;
  asset: Asset | null;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const access = useAccess();
  const departments = useDepartments(branchId);
  const vendors = useVendorList(access.has('stock:view'));
  const [v, setV] = useState({
    name: asset?.name ?? '',
    kind: asset?.kind ?? ('equipment' as Asset['kind']),
    category: asset?.category ?? '',
    departmentId: asset?.department?.id ?? '',
    locationNote: asset?.locationNote ?? '',
    serialNo: asset?.serialNo ?? '',
    make: asset?.make ?? '',
    model: asset?.model ?? '',
    registrationNo: asset?.registrationNo ?? '',
    vendorId: asset?.vendor?.id ?? '',
    purchaseDate: asset?.purchaseDate ?? '',
    cost: asset?.costMinor != null ? (asset.costMinor / 100).toFixed(2) : '',
    warrantyUntil: asset?.warrantyUntil ?? '',
    amcUntil: asset?.amcUntil ?? '',
  });
  const text = (key: keyof typeof v, label: string, error?: string) => (
    <Field label={label} error={error}>
      {(f) => <Input {...f} value={String(v[key])} onChange={(e) => setV({ ...v, [key]: e.target.value })} />}
    </Field>
  );
  return (
    <DialogForm
      title={asset ? `Edit ${asset.name}` : 'Add an asset'}
      action="Save"
      disabled={!v.name.trim()}
      onClose={onClose}
      onSubmit={async () => {
        const body = {
          name: v.name.trim(),
          kind: v.kind,
          category: v.category.trim() || null,
          departmentId: v.departmentId || null,
          locationNote: v.locationNote.trim() || null,
          serialNo: v.serialNo.trim() || null,
          make: v.make.trim() || null,
          model: v.model.trim() || null,
          registrationNo: v.registrationNo.trim().toUpperCase() || null,
          vendorId: v.vendorId || null,
          purchaseDate: v.purchaseDate || null,
          costMinor: v.cost ? toMinor(v.cost) : null,
          warrantyUntil: v.warrantyUntil || null,
          amcUntil: v.amcUntil || null,
        };
        if (asset) await api.patch(`/api/v1/assets/${asset.id}`, body, asset.version);
        else await api.post('/api/v1/assets', { ...body, branchId });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <div className="flex gap-3">
            <div className="flex-1">{text('name', 'Name', errors.name)}</div>
            <div className="w-48">
              <Field label="Kind">
                {(f) => (
                  <Select
                    {...f}
                    disabled={!!asset}
                    value={v.kind}
                    onChange={(e) => setV({ ...v, kind: e.target.value as Asset['kind'] })}
                  >
                    {ASSET_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {KIND[k]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          </div>
          <div className="flex gap-3">
            <div className="flex-1">{text('category', 'Category (optional)')}</div>
            <div className="flex-1">
              <Field label="Department (optional)" error={errors.departmentId}>
                {(f) => (
                  <Select
                    {...f}
                    value={v.departmentId}
                    onChange={(e) => setV({ ...v, departmentId: e.target.value })}
                  >
                    <option value="">None</option>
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
          </div>
          {text('locationNote', 'Location note (optional)')}
          <div className="flex gap-3">
            <div className="flex-1">{text('serialNo', 'Serial number')}</div>
            <div className="flex-1">{text('make', 'Make')}</div>
            <div className="flex-1">{text('model', 'Model')}</div>
          </div>
          {(v.kind === 'ambulance' || v.kind === 'vehicle') && text('registrationNo', 'Registration number')}
          <div className="flex flex-wrap gap-3">
            {vendors.data && (
              <div className="min-w-48 flex-1">
                <Field label="Vendor (optional)" error={errors.vendorId}>
                  {(f) => (
                    <Select
                      {...f}
                      value={v.vendorId}
                      onChange={(e) => setV({ ...v, vendorId: e.target.value })}
                    >
                      <option value="">None</option>
                      {vendors.data.data
                        .filter((x) => x.isActive)
                        .map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                    </Select>
                  )}
                </Field>
              </div>
            )}
            <DateField
              label="Purchased on"
              value={v.purchaseDate}
              onChange={(d) => setV({ ...v, purchaseDate: d })}
            />
            <div className="w-32">{text('cost', 'Cost ₹', errors.costMinor)}</div>
          </div>
          <div className="flex flex-wrap gap-3">
            <DateField
              label="Warranty until"
              value={v.warrantyUntil}
              onChange={(d) => setV({ ...v, warrantyUntil: d })}
            />
            <DateField label="AMC until" value={v.amcUntil} onChange={(d) => setV({ ...v, amcUntil: d })} />
          </div>
          {(errors.warrantyUntil || errors.amcUntil) && (
            <Alert>{errors.warrantyUntil ?? errors.amcUntil}</Alert>
          )}
        </>
      )}
    </DialogForm>
  );
}

/** One asset: details, schedules, tickets and its work history. */
export function AssetPage({ id }: { id: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const manage = access.has('asset:manage');
  const [dialog, setDialog] = useState<
    | { kind: 'edit' }
    | { kind: 'schedule' }
    | { kind: 'ticket' }
    | { kind: 'work'; ticket?: Ticket }
    | { kind: 'condemn' }
    | { kind: 'cancelTicket'; ticket: Ticket }
    | { kind: 'stopSchedule'; schedule: Schedule }
    | null
  >(null);
  const detail = useQuery({
    queryKey: ['assets', 'detail', id],
    queryFn: () => api.get<AssetDetail>(`/api/v1/assets/${id}`),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['assets'] });
  const close = () => setDialog(null);
  if (detail.isError) return <Alert>{errorMessage(detail.error)}</Alert>;
  if (!detail.data) return <Loading />;
  const { asset, schedules, tickets, work } = detail.data;
  const live = asset.status !== 'condemned';
  return (
    <>
      <PageHeader
        title={`${asset.name} · ${asset.number}`}
        description={`${KIND[asset.kind]} · ${location(asset)}`}
        actions={
          <span className="flex flex-wrap gap-2">
            <Badge tone={ASSET_STATUS[asset.status][1]}>{ASSET_STATUS[asset.status][0]}</Badge>
            {live && (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'ticket' })}>
                Report a breakdown
              </Button>
            )}
            {live && manage && (
              <>
                <Button variant="secondary" onClick={() => setDialog({ kind: 'edit' })}>
                  Edit
                </Button>
                <Button onClick={() => setDialog({ kind: 'work' })}>Record work</Button>
                <Button variant="secondary" onClick={() => setDialog({ kind: 'condemn' })}>
                  Condemn
                </Button>
              </>
            )}
          </span>
        }
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Details">
          <DescriptionList
            items={[
              ['Category', asset.category],
              ['Serial number', asset.serialNo],
              ['Make and model', [asset.make, asset.model].filter(Boolean).join(' ') || null],
              ['Registration', asset.registrationNo],
              ['Vendor', asset.vendor?.name],
              [
                'Purchased',
                `${day(asset.purchaseDate)}${asset.costMinor != null ? ` · ${formatMoney(asset.costMinor)}` : ''}`,
              ],
              ['Warranty until', day(asset.warrantyUntil)],
              ['AMC until', day(asset.amcUntil)],
              ...(asset.condemnedAt
                ? ([['Condemned', `${at(asset.condemnedAt)} · ${asset.condemnReason}`]] as [string, string][])
                : []),
            ]}
          />
        </Card>
        <Card
          title="Maintenance schedules"
          actions={
            live && manage ? (
              <Button variant="secondary" className={small} onClick={() => setDialog({ kind: 'schedule' })}>
                Add schedule
              </Button>
            ) : undefined
          }
        >
          <Table
            rows={schedules}
            rowKey={(s) => s.id}
            empty="No schedules."
            columns={[
              { header: 'Work', cell: (s) => WORK_KIND[s.kind] },
              { header: 'Every', cell: (s) => `${s.everyDays} days` },
              { header: 'Last done', cell: (s) => day(s.lastDone) },
              {
                header: 'Next due',
                cell: (s) =>
                  s.isActive ? (
                    <span className="flex items-center gap-2">
                      {day(s.nextDue)}
                      {s.overdue && <Badge tone="danger">Overdue</Badge>}
                    </span>
                  ) : (
                    <Badge>Stopped</Badge>
                  ),
              },
              {
                header: '',
                cell: (s) =>
                  s.isActive &&
                  live &&
                  manage && (
                    <Button
                      variant="secondary"
                      className={small}
                      onClick={() => setDialog({ kind: 'stopSchedule', schedule: s })}
                    >
                      Stop
                    </Button>
                  ),
              },
            ]}
          />
        </Card>
      </div>
      <Card title="Breakdown tickets">
        <Table
          rows={tickets}
          rowKey={(t) => t.id}
          empty="No breakdowns reported."
          columns={[
            { header: 'Ticket', cell: (t) => <span className="font-mono text-xs">{t.number}</span> },
            { header: 'Problem', cell: (t) => `${t.problem}${t.outOfService ? ' (out of service)' : ''}` },
            { header: 'Raised', cell: (t) => `${at(t.raisedAt)} · ${t.raisedBy?.name ?? ''}` },
            {
              header: 'Status',
              cell: (t) => (
                <span className="grid gap-1">
                  <Badge tone={TICKET_STATUS[t.status][1]}>{TICKET_STATUS[t.status][0]}</Badge>
                  {t.cancelReason && <span className="text-xs text-slate-600">{t.cancelReason}</span>}
                </span>
              ),
            },
            {
              header: '',
              cell: (t) =>
                t.status === 'open' &&
                manage && (
                  <span className="flex gap-2">
                    <Button className={small} onClick={() => setDialog({ kind: 'work', ticket: t })}>
                      Record repair
                    </Button>
                    <Button
                      variant="secondary"
                      className={small}
                      onClick={() => setDialog({ kind: 'cancelTicket', ticket: t })}
                    >
                      Cancel
                    </Button>
                  </span>
                ),
            },
          ]}
        />
      </Card>
      <Card title="Work history">
        <Table
          rows={work}
          rowKey={(w) => w.id}
          empty="No work recorded."
          columns={[
            { header: 'Date', cell: (w) => day(w.doneOn) },
            { header: 'Work', cell: (w) => `${WORK_KIND[w.kind]}${w.ticket ? ` · ${w.ticket.number}` : ''}` },
            { header: 'Action', cell: (w) => `${w.action}${w.parts ? ` · parts: ${w.parts}` : ''}` },
            { header: 'Vendor', cell: (w) => w.vendor?.name ?? '—' },
            { header: 'Cost', cell: (w) => formatMoney(w.costMinor) },
            { header: 'Downtime', cell: (w) => (w.downtimeMinutes ? `${w.downtimeMinutes} min` : '—') },
            { header: 'By', cell: (w) => w.recordedBy?.name ?? '—' },
          ]}
        />
      </Card>
      {dialog?.kind === 'edit' && (
        <AssetForm branchId={asset.branchId} asset={asset} onClose={close} onDone={refresh} />
      )}
      {dialog?.kind === 'ticket' && <TicketDialog asset={asset} onClose={close} onDone={refresh} />}
      {dialog?.kind === 'schedule' && <ScheduleDialog assetId={asset.id} onClose={close} onDone={refresh} />}
      {dialog?.kind === 'work' && (
        <WorkDialog
          asset={asset}
          ticket={dialog.ticket}
          openTickets={tickets.filter((t) => t.status === 'open')}
          onClose={close}
          onDone={refresh}
        />
      )}
      <ReasonDialog
        title={dialog?.kind === 'condemn' ? `Condemn ${asset.name}` : null}
        action="Condemn asset"
        danger
        onClose={close}
        onSubmit={async (reason) => {
          await api.post(`/api/v1/assets/${asset.id}/condemn`, { reason }, { version: asset.version });
          await refresh();
        }}
      />
      <ReasonDialog
        title={dialog?.kind === 'cancelTicket' ? `Cancel ${dialog.ticket.number}` : null}
        action="Cancel ticket"
        onClose={close}
        onSubmit={async (reason) => {
          if (dialog?.kind !== 'cancelTicket') return;
          await api.post(
            `/api/v1/asset-tickets/${dialog.ticket.id}/cancel`,
            { reason },
            { version: dialog.ticket.version },
          );
          await refresh();
        }}
      />
      {dialog?.kind === 'stopSchedule' && (
        <DialogForm
          title={`Stop the ${WORK_KIND[dialog.schedule.kind].toLowerCase()} schedule`}
          action="Stop schedule"
          onClose={close}
          onSubmit={async () => {
            await api.patch(
              `/api/v1/asset-schedules/${dialog.schedule.id}`,
              { isActive: false },
              dialog.schedule.version,
            );
            await refresh();
            close();
          }}
        >
          {() => <p className="text-sm">It will no longer appear in the due list.</p>}
        </DialogForm>
      )}
    </>
  );
}

function ScheduleDialog({
  assetId,
  onClose,
  onDone,
}: {
  assetId: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [kind, setKind] = useState<'preventive' | 'calibration'>('preventive');
  const [every, setEvery] = useState('90');
  const [first, setFirst] = useState('');
  return (
    <DialogForm
      title="Add a maintenance schedule"
      action="Add schedule"
      disabled={!Number(every)}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/assets/${assetId}/schedules`, {
          kind,
          everyDays: Number(every),
          ...(first ? { nextDue: first } : {}),
        });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Work">
            {(f) => (
              <Select {...f} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="preventive">Preventive maintenance</option>
                <option value="calibration">Calibration</option>
              </Select>
            )}
          </Field>
          <div className="flex gap-3">
            <div className="w-32">
              <Field label="Every (days)" error={errors.everyDays}>
                {(f) => (
                  <Input
                    {...f}
                    inputMode="numeric"
                    value={every}
                    onChange={(e) => setEvery(digits(e.target.value))}
                  />
                )}
              </Field>
            </div>
            <DateField label="First due (optional)" value={first} onChange={setFirst} />
          </div>
        </>
      )}
    </DialogForm>
  );
}

function WorkDialog({
  asset,
  ticket,
  openTickets,
  onClose,
  onDone,
}: {
  asset: Asset;
  ticket?: Ticket;
  openTickets: Ticket[];
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const access = useAccess();
  const vendors = useVendorList(access.has('stock:view'));
  const [v, setV] = useState({
    kind: (ticket ? 'breakdown' : 'preventive') as keyof typeof WORK_KIND,
    ticketId: ticket?.id ?? '',
    doneOn: today(),
    action: '',
    parts: '',
    cost: '',
    vendorId: '',
    downtime: '',
  });
  return (
    <DialogForm
      title={`Record work on ${asset.name}`}
      action="Save"
      disabled={v.action.trim().length < 3 || (v.kind === 'breakdown' && !v.ticketId)}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/assets/${asset.id}/work`, {
          kind: v.kind,
          ...(v.kind === 'breakdown' ? { ticketId: v.ticketId } : {}),
          doneOn: v.doneOn,
          action: v.action.trim(),
          parts: v.parts.trim() || undefined,
          costMinor: v.cost ? toMinor(v.cost) : 0,
          vendorId: v.vendorId || undefined,
          downtimeMinutes: Number(v.downtime || 0),
        });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <div className="flex flex-wrap gap-3">
            <div className="w-56">
              <Field label="Work">
                {(f) => (
                  <Select
                    {...f}
                    value={v.kind}
                    onChange={(e) => setV({ ...v, kind: e.target.value as typeof v.kind })}
                  >
                    {Object.entries(WORK_KIND).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            {v.kind === 'breakdown' && (
              <div className="min-w-56 flex-1">
                <Field label="Ticket" error={errors.ticketId}>
                  {(f) => (
                    <Select
                      {...f}
                      value={v.ticketId}
                      onChange={(e) => setV({ ...v, ticketId: e.target.value })}
                    >
                      <option value="">Choose the ticket</option>
                      {openTickets.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.number} · {t.problem}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
            )}
            <DateField label="Done on" value={v.doneOn} onChange={(d) => setV({ ...v, doneOn: d })} />
          </div>
          <Field label="What was done" error={errors.action}>
            {(f) => (
              <Input {...f} value={v.action} onChange={(e) => setV({ ...v, action: e.target.value })} />
            )}
          </Field>
          <Field label="Parts (optional)">
            {(f) => <Input {...f} value={v.parts} onChange={(e) => setV({ ...v, parts: e.target.value })} />}
          </Field>
          <div className="flex flex-wrap gap-3">
            <div className="w-32">
              <Field label="Cost ₹">
                {(f) => (
                  <Input
                    {...f}
                    inputMode="decimal"
                    value={v.cost}
                    onChange={(e) => setV({ ...v, cost: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <div className="w-36">
              <Field label="Downtime (minutes)">
                {(f) => (
                  <Input
                    {...f}
                    inputMode="numeric"
                    value={v.downtime}
                    onChange={(e) => setV({ ...v, downtime: digits(e.target.value) })}
                  />
                )}
              </Field>
            </div>
            {vendors.data && (
              <div className="min-w-48 flex-1">
                <Field label="Vendor (optional)">
                  {(f) => (
                    <Select
                      {...f}
                      value={v.vendorId}
                      onChange={(e) => setV({ ...v, vendorId: e.target.value })}
                    >
                      <option value="">None</option>
                      {vendors.data.data
                        .filter((x) => x.isActive)
                        .map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                    </Select>
                  )}
                </Field>
              </div>
            )}
          </div>
        </>
      )}
    </DialogForm>
  );
}

// ================================================================================================ housekeeping
const TASK_STATUS: Record<HousekeepingTask['status'], [string, Tone]> = {
  open: ['Waiting', 'warning'],
  in_progress: ['In progress', 'info'],
  done: ['Done', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};
const taskPlace = (t: HousekeepingTask) =>
  t.bed ? `Bed ${t.bed.code} · ${t.bed.ward.name}` : [t.ward?.name, t.area].filter(Boolean).join(' · ');

/** Housekeeping tasks (R15-46): beds left by patients and areas raised by hand. */
export function HousekeepingPage() {
  return (
    <>
      <PageHeader
        title="Housekeeping"
        description="Beds a patient has left appear here for cleaning; finishing the task makes the bed available."
      />
      <BranchBar>{(branchId) => <HousekeepingBody branchId={branchId} />}</BranchBar>
    </>
  );
}

function HousekeepingBody({ branchId }: { branchId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const manage = access.has('housekeeping:manage');
  const [date, setDate] = useState(today());
  const [adding, setAdding] = useState(false);
  const [cancelling, setCancelling] = useState<HousekeepingTask | null>(null);
  const [error, setError] = useState('');
  const open = useQuery({
    queryKey: ['housekeeping', branchId, 'open'],
    queryFn: () =>
      api.get<{ data: HousekeepingTask[] }>('/api/v1/housekeeping-tasks', { branchId, open: 'true' }),
    refetchInterval: 30_000,
  });
  const done = useQuery({
    queryKey: ['housekeeping', branchId, 'day', date],
    queryFn: () =>
      api.get<{ data: HousekeepingTask[]; averageTurnaroundMinutes: number | null }>(
        '/api/v1/housekeeping-tasks',
        {
          branchId,
          from: date,
          to: date,
        },
      ),
  });
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['housekeeping'] }),
      qc.invalidateQueries({ queryKey: ['beds'] }),
    ]);
  const run = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <>
      <Card
        title="To do"
        actions={manage ? <Button onClick={() => setAdding(true)}>Raise a task</Button> : undefined}
      >
        {error && <Alert>{error}</Alert>}
        {!open.data ? (
          <Loading />
        ) : (
          <Table
            rows={open.data.data}
            rowKey={(t) => t.id}
            empty="Nothing waiting."
            columns={[
              { header: 'Where', cell: taskPlace },
              {
                header: 'Task',
                cell: (t) => (t.kind === 'bed_cleaning' ? 'Bed cleaning' : (t.description ?? 'Cleaning')),
              },
              { header: 'Raised', cell: (t) => at(t.createdAt) },
              { header: 'Assigned to', cell: (t) => t.assignedTo?.name ?? '—' },
              {
                header: 'Status',
                cell: (t) => <Badge tone={TASK_STATUS[t.status][1]}>{TASK_STATUS[t.status][0]}</Badge>,
              },
              {
                header: '',
                cell: (t) =>
                  manage && (
                    <span className="flex gap-2">
                      {t.status === 'open' && (
                        <Button
                          variant="secondary"
                          className={small}
                          onClick={() =>
                            run(() =>
                              api.post(
                                `/api/v1/housekeeping-tasks/${t.id}/start`,
                                {},
                                { version: t.version },
                              ),
                            )
                          }
                        >
                          Start
                        </Button>
                      )}
                      <Button
                        className={small}
                        onClick={() =>
                          run(() =>
                            api.post(`/api/v1/housekeeping-tasks/${t.id}/done`, {}, { version: t.version }),
                          )
                        }
                      >
                        Done
                      </Button>
                      {t.kind !== 'bed_cleaning' && (
                        <Button variant="secondary" className={small} onClick={() => setCancelling(t)}>
                          Cancel
                        </Button>
                      )}
                    </span>
                  ),
              },
            ]}
          />
        )}
      </Card>
      <Card title="Done on the day" actions={<DateField label="Day" value={date} onChange={setDate} />}>
        {!done.data ? (
          <Loading />
        ) : (
          <>
            <p className="mb-3 text-sm text-slate-700">
              Average turnaround:{' '}
              {done.data.averageTurnaroundMinutes === null
                ? '—'
                : `${done.data.averageTurnaroundMinutes} minutes`}
            </p>
            <Table
              rows={done.data.data.filter((t) => t.status === 'done' || t.status === 'cancelled')}
              rowKey={(t) => t.id}
              empty="Nothing finished on this day."
              columns={[
                { header: 'Where', cell: taskPlace },
                { header: 'Raised', cell: (t) => at(t.createdAt) },
                {
                  header: 'Done',
                  cell: (t) => (t.status === 'cancelled' ? `Cancelled: ${t.cancelReason}` : at(t.doneAt)),
                },
                { header: 'By', cell: (t) => t.doneBy?.name ?? '—' },
                {
                  header: 'Turnaround',
                  cell: (t) => (t.turnaroundMinutes === null ? '—' : `${t.turnaroundMinutes} min`),
                },
              ]}
            />
          </>
        )}
      </Card>
      {adding && <AreaTaskDialog branchId={branchId} onClose={() => setAdding(false)} onDone={refresh} />}
      <ReasonDialog
        title={cancelling ? `Cancel the task at ${taskPlace(cancelling)}` : null}
        action="Cancel task"
        onClose={() => setCancelling(null)}
        onSubmit={async (reason) => {
          await api.post(
            `/api/v1/housekeeping-tasks/${cancelling!.id}/cancel`,
            { reason },
            { version: cancelling!.version },
          );
          await refresh();
        }}
      />
    </>
  );
}

function AreaTaskDialog({
  branchId,
  onClose,
  onDone,
}: {
  branchId: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [area, setArea] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState<'area_cleaning' | 'other'>('area_cleaning');
  return (
    <DialogForm
      title="Raise a housekeeping task"
      action="Raise task"
      disabled={!area.trim()}
      onClose={onClose}
      onSubmit={async () => {
        await api.post('/api/v1/housekeeping-tasks', {
          branchId,
          kind,
          area: area.trim(),
          description: description.trim() || undefined,
        });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Task">
            {(f) => (
              <Select {...f} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="area_cleaning">Area cleaning</option>
                <option value="other">Other</option>
              </Select>
            )}
          </Field>
          <Field label="Area" error={errors.area}>
            {(f) => (
              <Input
                {...f}
                placeholder="Ward 3 corridor"
                value={area}
                onChange={(e) => setArea(e.target.value)}
              />
            )}
          </Field>
          <Field label="Details (optional)">
            {(f) => <Input {...f} value={description} onChange={(e) => setDescription(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ================================================================================================ ambulance
const TRIP_STATUS: Record<Trip['status'], [string, Tone]> = {
  scheduled: ['Booked', 'info'],
  on_trip: ['On trip', 'warning'],
  completed: ['Completed', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};

/** Ambulance trips (R15-47): booked, started and completed with odometer readings; charged on the visit. */
export function AmbulancePage() {
  return (
    <>
      <PageHeader
        title="Ambulance"
        description="Book trips, record the odometer at start and end, and charge the trip to the patient's visit."
      />
      <BranchBar>{(branchId) => <AmbulanceBody branchId={branchId} />}</BranchBar>
    </>
  );
}

function AmbulanceBody({ branchId }: { branchId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const manage = access.has('ambulance:manage');
  const [date, setDate] = useState(today());
  const [booking, setBooking] = useState(false);
  const [reading, setReading] = useState<{ trip: Trip; end: boolean } | null>(null);
  const [cancelling, setCancelling] = useState<Trip | null>(null);
  const trips = useQuery({
    queryKey: ['ambulance', branchId, date],
    queryFn: () => api.get<{ data: Trip[] }>('/api/v1/ambulance-trips', { branchId, date }),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['ambulance'] });
  return (
    <Card
      title="Trips"
      actions={
        <div className="flex items-end gap-3">
          <DateField label="Day" value={date} onChange={setDate} />
          {manage && <Button onClick={() => setBooking(true)}>Book a trip</Button>}
        </div>
      }
    >
      {trips.isError && <Alert>{errorMessage(trips.error)}</Alert>}
      {!trips.data ? (
        <Loading />
      ) : (
        <Table
          rows={trips.data.data}
          rowKey={(x) => x.id}
          empty="No trips on this day."
          columns={[
            { header: 'Trip', cell: (x) => <span className="font-mono text-xs">{x.number}</span> },
            {
              header: 'Vehicle',
              cell: (x) =>
                `${x.vehicle.name}${x.vehicle.registrationNo ? ` · ${x.vehicle.registrationNo}` : ''}`,
            },
            { header: 'Patient', cell: (x) => (x.patient ? `${x.patient.name} (${x.patient.uhid})` : '—') },
            { header: 'Route', cell: (x) => `${x.pickup} → ${x.dropoff}` },
            { header: 'Driver', cell: (x) => x.driver?.name ?? x.driverName ?? '—' },
            { header: 'Booked for', cell: (x) => at(x.scheduledAt) },
            { header: 'Distance', cell: (x) => (x.distanceKm === null ? '—' : `${x.distanceKm} km`) },
            { header: 'Charge', cell: (x) => (x.charge ? formatMoney(x.charge.amountMinor) : '—') },
            {
              header: 'Status',
              cell: (x) => <Badge tone={TRIP_STATUS[x.status][1]}>{TRIP_STATUS[x.status][0]}</Badge>,
            },
            {
              header: '',
              cell: (x) =>
                manage &&
                (x.status === 'scheduled' || x.status === 'on_trip') && (
                  <span className="flex gap-2">
                    <Button
                      className={small}
                      onClick={() => setReading({ trip: x, end: x.status === 'on_trip' })}
                    >
                      {x.status === 'scheduled' ? 'Start' : 'Complete'}
                    </Button>
                    <Button variant="secondary" className={small} onClick={() => setCancelling(x)}>
                      Cancel
                    </Button>
                  </span>
                ),
            },
          ]}
        />
      )}
      {booking && <TripDialog branchId={branchId} onClose={() => setBooking(false)} onDone={refresh} />}
      {reading && (
        <OdometerDialog
          trip={reading.trip}
          end={reading.end}
          onClose={() => setReading(null)}
          onDone={refresh}
        />
      )}
      <ReasonDialog
        title={cancelling ? `Cancel ${cancelling.number}` : null}
        action="Cancel trip"
        onClose={() => setCancelling(null)}
        onSubmit={async (reason) => {
          await api.post(
            `/api/v1/ambulance-trips/${cancelling!.id}/cancel`,
            { reason },
            { version: cancelling!.version },
          );
          await refresh();
        }}
      />
    </Card>
  );
}

function OdometerDialog({
  trip,
  end,
  onClose,
  onDone,
}: {
  trip: Trip;
  end: boolean;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [km, setKm] = useState('');
  const [charge, setCharge] = useState(true);
  const chargeable = !!trip.service && !!trip.encounter;
  return (
    <DialogForm
      title={`${end ? 'Complete' : 'Start'} ${trip.number}`}
      action={end ? 'Complete trip' : 'Start trip'}
      disabled={!km}
      onClose={onClose}
      onSubmit={async () => {
        if (end)
          await api.post(
            `/api/v1/ambulance-trips/${trip.id}/complete`,
            { endOdometer: Number(km), charge: chargeable && charge },
            { version: trip.version },
          );
        else
          await api.post(
            `/api/v1/ambulance-trips/${trip.id}/start`,
            { startOdometer: Number(km) },
            { version: trip.version },
          );
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Odometer (km)" error={errors.startOdometer ?? errors.endOdometer}>
            {(f) => (
              <Input {...f} inputMode="numeric" value={km} onChange={(e) => setKm(digits(e.target.value))} />
            )}
          </Field>
          {end && trip.startOdometer !== null && (
            <p className="text-sm text-slate-600">Started at {trip.startOdometer} km.</p>
          )}
          {end && chargeable && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={charge} onChange={(e) => setCharge(e.target.checked)} />
              Charge {trip.service!.name} to visit {trip.encounter!.number}
            </label>
          )}
        </>
      )}
    </DialogForm>
  );
}

function TripDialog({
  branchId,
  onClose,
  onDone,
}: {
  branchId: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const vehicles = useQuery({
    queryKey: ['assets', 'ambulances', branchId],
    queryFn: () => api.get<{ data: Asset[] }>('/api/v1/assets/reportable', { branchId, kind: 'ambulance' }),
  });
  const services = useQuery({
    queryKey: ['masters', 'services', 'all'],
    queryFn: () => api.get<{ data: Service[] }>('/api/v1/masters/services', { limit: 500 }),
  });
  const [patient, setPatient] = useState<PatientSummary | null>(null);
  const visits = useQuery({
    queryKey: ['visits', 'patient', patient?.id],
    queryFn: () => api.get<{ data: Visit[] }>('/api/v1/visits', { patientId: patient!.id }),
    enabled: !!patient,
  });
  const openVisits = (visits.data?.data ?? []).filter((v) =>
    (OPEN_ENCOUNTER_STATUSES as readonly string[]).includes(v.status),
  );
  const [v, setV] = useState({
    vehicleId: '',
    encounterId: '',
    pickup: '',
    dropoff: '',
    driverName: '',
    when: new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16),
    serviceId: '',
    note: '',
  });
  const ready = (vehicles.data?.data ?? []).filter((a) => a.status === 'in_use');
  return (
    <DialogForm
      title="Book an ambulance trip"
      action="Book trip"
      disabled={!v.vehicleId || !v.pickup.trim() || !v.dropoff.trim() || !v.when}
      onClose={onClose}
      onSubmit={async () => {
        await api.post('/api/v1/ambulance-trips', {
          branchId,
          vehicleId: v.vehicleId,
          ...(patient ? { patientId: patient.id } : {}),
          ...(patient && v.encounterId ? { encounterId: v.encounterId } : {}),
          pickup: v.pickup.trim(),
          dropoff: v.dropoff.trim(),
          driverName: v.driverName.trim() || undefined,
          scheduledAt: new Date(v.when).toISOString(),
          serviceId: v.serviceId || undefined,
          note: v.note.trim() || undefined,
        });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Ambulance" error={errors.vehicleId}>
            {(f) => (
              <Select {...f} value={v.vehicleId} onChange={(e) => setV({ ...v, vehicleId: e.target.value })}>
                <option value="">Choose an ambulance</option>
                {ready.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.registrationNo ? ` · ${a.registrationNo}` : ''}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <PatientPicker
            label="Patient (optional): UHID, mobile or name"
            selected={patient}
            onSelect={setPatient}
          />
          {patient && (
            <Field label="Charge to visit (optional)">
              {(f) => (
                <Select
                  {...f}
                  value={v.encounterId}
                  onChange={(e) => setV({ ...v, encounterId: e.target.value })}
                >
                  <option value="">No visit</option>
                  {openVisits.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.number}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <div className="flex gap-3">
            <div className="flex-1">
              <Field label="Pick up from" error={errors.pickup}>
                {(f) => (
                  <Input {...f} value={v.pickup} onChange={(e) => setV({ ...v, pickup: e.target.value })} />
                )}
              </Field>
            </div>
            <div className="flex-1">
              <Field label="Drop at" error={errors.dropoff}>
                {(f) => (
                  <Input {...f} value={v.dropoff} onChange={(e) => setV({ ...v, dropoff: e.target.value })} />
                )}
              </Field>
            </div>
          </div>
          <div className="flex gap-3">
            <div className="flex-1">
              <Field label="Driver (optional)">
                {(f) => (
                  <Input
                    {...f}
                    value={v.driverName}
                    onChange={(e) => setV({ ...v, driverName: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <div className="w-56">
              <Field label="When">
                {(f) => (
                  <Input
                    {...f}
                    type="datetime-local"
                    value={v.when}
                    onChange={(e) => setV({ ...v, when: e.target.value })}
                  />
                )}
              </Field>
            </div>
          </div>
          <Field label="Charge service (optional)" error={errors.serviceId}>
            {(f) => (
              <Select {...f} value={v.serviceId} onChange={(e) => setV({ ...v, serviceId: e.target.value })}>
                <option value="">None</option>
                {(services.data?.data ?? [])
                  .filter((s) => s.isActive)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        </>
      )}
    </DialogForm>
  );
}
