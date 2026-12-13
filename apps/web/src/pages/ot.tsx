import type {
  AnaesthesiaType,
  ClinicalDocument,
  OtChecklistItem,
  OtSupply,
  Service,
  ServicePackage,
  SurgeryDetail,
  SurgerySummary,
  SurgeryTime,
  Theatre,
} from '@hms/contracts';
import {
  ANAESTHESIA_RECORD_SECTIONS,
  OPERATION_NOTE_SECTIONS,
  SURGERY_SIDES,
  SURGERY_TIMES,
  SURGERY_URGENCIES,
} from '@hms/contracts';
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
  useAccess,
  useApi,
  useAuth,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { addDays, browserToday, dateTimeIn, timeIn } from '../lib/time';
import { BranchPicker, useBranchChoice } from './appointments';
import { ReasonDialog } from './common';
import { DateField } from './finance';
import { DialogForm, useDoctors } from './ipd';
import { medicineLabel, useStoreChoice } from './pharmacy';
import { useMedicines } from './prescribing';

/**
 * Phase 15B (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md §7–§9): OT set-up, the OT list, surgery requests from a
 * visit, the surgery page (booking, checklist and consent, times, notes, consumables, completion) and the register.
 */

type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const at = (iso: string | null) => (iso ? dateTimeIn(iso, LOCAL_TZ) : '—');
const clock = (iso: string | null) => (iso ? timeIn(iso, LOCAL_TZ) : '—');
/** ISO instant → value of a datetime-local input in the browser's zone. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);
const small = 'px-2 py-1 text-xs';

export const SURGERY_STATUS: Record<SurgerySummary['status'], [string, Tone]> = {
  requested: ['Requested', 'info'],
  scheduled: ['Booked', 'warning'],
  in_progress: ['In theatre', 'danger'],
  completed: ['Completed', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};
const SIDE: Record<(typeof SURGERY_SIDES)[number], string> = {
  left: 'Left',
  right: 'Right',
  bilateral: 'Bilateral',
  not_applicable: 'Not applicable',
};
const URGENCY: Record<(typeof SURGERY_URGENCIES)[number], string> = {
  elective: 'Elective',
  urgent: 'Urgent',
  emergency: 'Emergency',
};
const TIME_LABEL: Record<SurgeryTime, string> = {
  inTheatreAt: 'In theatre',
  anaesthesiaStartAt: 'Anaesthesia start',
  incisionAt: 'Incision',
  closureAt: 'Closure',
  outOfTheatreAt: 'Out of theatre',
};
const EVENT_LABEL: Record<string, string> = {
  requested: 'Requested',
  updated: 'Changed',
  scheduled: 'Booked',
  rescheduled: 'Moved',
  checklist: 'Checklist item done',
  consent: 'Consent recorded',
  started: 'Started',
  times: 'Times recorded',
  completed: 'Completed',
  cancelled: 'Cancelled',
};
const ROLE_LABEL: Record<string, string> = {
  package: 'Package',
  theatre: 'Theatre',
  procedure: 'Procedure',
  anaesthesia: 'Anaesthesia',
  other: 'Other',
};
const NOTE_SECTIONS = {
  operation_note: OPERATION_NOTE_SECTIONS.map((k) => [
    k,
    {
      preoperativeDiagnosis: 'Pre-operative diagnosis',
      postoperativeDiagnosis: 'Post-operative diagnosis',
      procedure: 'Procedure performed',
      findings: 'Findings',
      steps: 'Steps',
      specimens: 'Specimens',
      bloodLoss: 'Blood loss',
      complications: 'Complications',
      implants: 'Implants',
      postoperativeInstructions: 'Post-operative instructions',
    }[k],
  ]) as [string, string][],
  anaesthesia_record: ANAESTHESIA_RECORD_SECTIONS.map((k) => [
    k,
    {
      preAnaesthesiaAssessment: 'Pre-anaesthesia assessment',
      technique: 'Technique',
      airway: 'Airway',
      drugs: 'Drugs',
      fluids: 'Fluids',
      monitoring: 'Monitoring',
      events: 'Events',
      recovery: 'Recovery',
    }[k],
  ]) as [string, string][],
};
const NOTE_TITLE = { operation_note: 'Operation note', anaesthesia_record: 'Anaesthesia record' };

const StatusBadge = ({ status }: { status: SurgerySummary['status'] }) => {
  const [label, tone] = SURGERY_STATUS[status];
  return <Badge tone={tone}>{label}</Badge>;
};

function useInvalidateOt() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [
        'surgeries',
        'surgery',
        'theatres',
        'anaesthesia-types',
        'ot-checklist',
        'package',
        'visit-billing',
      ].map((k) => qc.invalidateQueries({ queryKey: [k] })),
    );
}

function useTheatres(branchId: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['theatres', branchId],
    queryFn: () => api.get<{ data: Theatre[] }>('/api/v1/theatres', { branchId }),
    enabled: !!branchId,
  });
}
function useAnaesthesiaTypes() {
  const api = useApi();
  return useQuery({
    queryKey: ['anaesthesia-types'],
    queryFn: () => api.get<{ data: AnaesthesiaType[] }>('/api/v1/anaesthesia-types'),
    staleTime: 30_000,
  });
}
function useChecklistItems() {
  const api = useApi();
  return useQuery({
    queryKey: ['ot-checklist'],
    queryFn: () => api.get<{ data: OtChecklistItem[] }>('/api/v1/ot-checklist-items'),
  });
}
function useServices() {
  const api = useApi();
  return useQuery({
    queryKey: ['masters', 'services', 'full'],
    queryFn: () => api.get<{ data: Service[] }>('/api/v1/masters/services', { limit: 500 }),
    staleTime: 30_000,
  });
}
const serviceOptions = (list: Service[] | undefined, kind?: string) =>
  (list ?? [])
    .filter((s) => s.isActive && (!kind || s.kind === kind))
    .map((s) => (
      <option key={s.id} value={s.id}>
        {s.name} ({s.code})
      </option>
    ));

// ------------------------------------------------------------------------------------------------ set-up
export function OtSetupPage() {
  const access = useAccess();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const theatres = useTheatres(branchId);
  const anaesthesia = useAnaesthesiaTypes();
  const items = useChecklistItems();
  const services = useServices();
  const [dialog, setDialog] = useState<
    | { kind: 'theatre'; theatre: Theatre | null }
    | { kind: 'anaesthesia'; type: AnaesthesiaType | null }
    | { kind: 'item'; item: OtChecklistItem | null }
    | null
  >(null);
  const configure = access.has('ot:configure');
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  const edit = (onClick: () => void) =>
    configure && (
      <Button variant="secondary" className={small} onClick={onClick}>
        Edit
      </Button>
    );
  return (
    <>
      <PageHeader
        title="OT set-up"
        description="Theatres, anaesthesia types, the pre-operative checklist and package rules. Nothing is shipped: enter the hospital's own lists."
      />
      <div className="grid gap-6">
        <Card
          title="Theatres"
          actions={
            configure && (
              <Button className={small} onClick={() => setDialog({ kind: 'theatre', theatre: null })}>
                Add theatre
              </Button>
            )
          }
        >
          <div className="mb-4 w-64">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          {theatres.isError ? (
            <Alert>{errorMessage(theatres.error)}</Alert>
          ) : (
            <Table
              rows={theatres.data?.data ?? []}
              rowKey={(x) => x.id}
              empty="No theatres at this branch."
              columns={[
                { header: 'Code', cell: (x) => <span className="font-mono">{x.code}</span> },
                { header: 'Name', cell: (x) => x.name },
                { header: 'Theatre charge', cell: (x) => x.service?.name ?? '—' },
                {
                  header: 'Status',
                  cell: (x) => (x.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>),
                },
                { header: '', cell: (x) => edit(() => setDialog({ kind: 'theatre', theatre: x })) },
              ]}
            />
          )}
        </Card>
        <Card
          title="Anaesthesia types"
          actions={
            configure && (
              <Button className={small} onClick={() => setDialog({ kind: 'anaesthesia', type: null })}>
                Add type
              </Button>
            )
          }
        >
          <Table
            rows={anaesthesia.data?.data ?? []}
            rowKey={(x) => x.id}
            empty="No anaesthesia types yet."
            columns={[
              { header: 'Code', cell: (x) => <span className="font-mono">{x.code}</span> },
              { header: 'Name', cell: (x) => x.name },
              { header: 'Charge proposed', cell: (x) => x.service?.name ?? '—' },
              {
                header: 'Status',
                cell: (x) => (x.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>),
              },
              { header: '', cell: (x) => edit(() => setDialog({ kind: 'anaesthesia', type: x })) },
            ]}
          />
        </Card>
        <Card
          title="Pre-operative checklist"
          actions={
            configure && (
              <Button className={small} onClick={() => setDialog({ kind: 'item', item: null })}>
                Add item
              </Button>
            )
          }
        >
          <p className="mb-3 text-sm text-slate-600">
            A surgery starts only when consent is recorded and every active mandatory item is done.
          </p>
          <Table
            rows={items.data?.data ?? []}
            rowKey={(x) => x.id}
            empty="No checklist items yet."
            columns={[
              { header: 'Order', cell: (x) => x.sortOrder },
              { header: 'Item', cell: (x) => x.label },
              { header: 'Mandatory', cell: (x) => (x.isMandatory ? 'Yes' : 'Optional') },
              {
                header: 'Status',
                cell: (x) => (x.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>),
              },
              { header: '', cell: (x) => edit(() => setDialog({ kind: 'item', item: x })) },
            ]}
          />
        </Card>
        <PackagesCard services={services.data?.data ?? []} canEdit={access.has('master:edit')} />
      </div>
      {dialog?.kind === 'theatre' && (
        <TheatreDialog
          branchId={branchId}
          theatre={dialog.theatre}
          services={services.data?.data}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'anaesthesia' && (
        <AnaesthesiaDialog
          type={dialog.type}
          services={services.data?.data}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'item' && <ChecklistItemDialog item={dialog.item} onClose={() => setDialog(null)} />}
    </>
  );
}

function TheatreDialog({
  branchId,
  theatre,
  services,
  onClose,
}: {
  branchId: string;
  theatre: Theatre | null;
  services: Service[] | undefined;
  onClose: () => void;
}) {
  const api = useApi();
  const invalidate = useInvalidateOt();
  const [v, setV] = useState({
    code: theatre?.code ?? '',
    name: theatre?.name ?? '',
    serviceId: theatre?.service?.id ?? '',
    isActive: theatre?.isActive ?? true,
  });
  return (
    <DialogForm
      title={theatre ? `Edit ${theatre.name}` : 'Add theatre'}
      action={theatre ? 'Save' : 'Add theatre'}
      onClose={onClose}
      disabled={!v.name.trim() || (!theatre && !v.code.trim())}
      onSubmit={async () => {
        const fields = { name: v.name.trim(), serviceId: v.serviceId || null };
        if (theatre)
          await api.patch(
            `/api/v1/theatres/${theatre.id}`,
            { ...fields, isActive: v.isActive },
            theatre.version,
          );
        else await api.post('/api/v1/theatres', { branchId, code: v.code.trim(), ...fields });
        await invalidate();
        onClose();
      }}
    >
      {(errors) => (
        <>
          {!theatre && (
            <Field label="Code" error={errors.code}>
              {(f) => <Input {...f} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} />}
            </Field>
          )}
          <Field label="Name" error={errors.name}>
            {(f) => <Input {...f} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
          </Field>
          <Field label="Theatre charge (posted at completion)" error={errors.serviceId}>
            {(f) => (
              <Select {...f} value={v.serviceId} onChange={(e) => setV({ ...v, serviceId: e.target.value })}>
                <option value="">None</option>
                {serviceOptions(services)}
              </Select>
            )}
          </Field>
          {theatre && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={v.isActive}
                onChange={(e) => setV({ ...v, isActive: e.target.checked })}
              />
              Active
            </label>
          )}
        </>
      )}
    </DialogForm>
  );
}

function AnaesthesiaDialog({
  type,
  services,
  onClose,
}: {
  type: AnaesthesiaType | null;
  services: Service[] | undefined;
  onClose: () => void;
}) {
  const api = useApi();
  const invalidate = useInvalidateOt();
  const [v, setV] = useState({
    code: type?.code ?? '',
    name: type?.name ?? '',
    serviceId: type?.service?.id ?? '',
    isActive: type?.isActive ?? true,
  });
  return (
    <DialogForm
      title={type ? `Edit ${type.name}` : 'Add anaesthesia type'}
      action={type ? 'Save' : 'Add type'}
      onClose={onClose}
      disabled={!v.name.trim() || (!type && !v.code.trim())}
      onSubmit={async () => {
        const fields = { name: v.name.trim(), serviceId: v.serviceId || null };
        if (type)
          await api.patch(
            `/api/v1/anaesthesia-types/${type.id}`,
            { ...fields, isActive: v.isActive },
            type.version,
          );
        else await api.post('/api/v1/anaesthesia-types', { code: v.code.trim(), ...fields });
        await invalidate();
        onClose();
      }}
    >
      {(errors) => (
        <>
          {!type && (
            <Field label="Code" error={errors.code}>
              {(f) => <Input {...f} value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} />}
            </Field>
          )}
          <Field label="Name" error={errors.name}>
            {(f) => <Input {...f} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}
          </Field>
          <Field label="Anaesthesia charge proposed at completion" error={errors.serviceId}>
            {(f) => (
              <Select {...f} value={v.serviceId} onChange={(e) => setV({ ...v, serviceId: e.target.value })}>
                <option value="">None</option>
                {serviceOptions(services)}
              </Select>
            )}
          </Field>
          {type && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={v.isActive}
                onChange={(e) => setV({ ...v, isActive: e.target.checked })}
              />
              Active
            </label>
          )}
        </>
      )}
    </DialogForm>
  );
}

function ChecklistItemDialog({ item, onClose }: { item: OtChecklistItem | null; onClose: () => void }) {
  const api = useApi();
  const invalidate = useInvalidateOt();
  const [v, setV] = useState({
    label: item?.label ?? '',
    sortOrder: String(item?.sortOrder ?? 0),
    isMandatory: item?.isMandatory ?? true,
    isActive: item?.isActive ?? true,
  });
  return (
    <DialogForm
      title={item ? 'Edit checklist item' : 'Add checklist item'}
      action={item ? 'Save' : 'Add item'}
      onClose={onClose}
      disabled={!v.label.trim()}
      onSubmit={async () => {
        const fields = {
          label: v.label.trim(),
          sortOrder: Number(v.sortOrder) || 0,
          isMandatory: v.isMandatory,
        };
        if (item)
          await api.patch(
            `/api/v1/ot-checklist-items/${item.id}`,
            { ...fields, isActive: v.isActive },
            item.version,
          );
        else await api.post('/api/v1/ot-checklist-items', fields);
        await invalidate();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Item" error={errors.label}>
            {(f) => <Input {...f} value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} />}
          </Field>
          <Field label="Order" error={errors.sortOrder}>
            {(f) => (
              <Input
                {...f}
                type="number"
                min={0}
                value={v.sortOrder}
                onChange={(e) => setV({ ...v, sortOrder: e.target.value })}
              />
            )}
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={v.isMandatory}
              onChange={(e) => setV({ ...v, isMandatory: e.target.checked })}
            />
            Mandatory before the surgery starts
          </label>
          {item && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={v.isActive}
                onChange={(e) => setV({ ...v, isActive: e.target.checked })}
              />
              Active
            </label>
          )}
        </>
      )}
    </DialogForm>
  );
}

function PackagesCard({ services, canEdit }: { services: Service[]; canEdit: boolean }) {
  const api = useApi();
  const invalidate = useInvalidateOt();
  const packages = services.filter((s) => s.kind === 'package');
  const [packageId, setPackageId] = useState('');
  const chosen = packageId || packages[0]?.id || '';
  const pkg = useQuery({
    queryKey: ['package', chosen],
    queryFn: () => api.get<ServicePackage>(`/api/v1/packages/${chosen}`),
    enabled: !!chosen,
  });
  const [editing, setEditing] = useState(false);
  return (
    <Card
      title="Packages"
      actions={
        canEdit &&
        pkg.data && (
          <Button className={small} onClick={() => setEditing(true)}>
            Edit included services
          </Button>
        )
      }
    >
      {packages.length === 0 ? (
        <p className="text-sm text-slate-600">
          Add a service of kind “package” in Master data to set its rules.
        </p>
      ) : (
        <div className="grid gap-4">
          <div className="w-80">
            <Field label="Package">
              {(f) => (
                <Select {...f} value={chosen} onChange={(e) => setPackageId(e.target.value)}>
                  {packages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.code})
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <p className="text-sm text-slate-600">
            At completion the package is charged once; included services are posted at zero up to the included
            quantity and the excess at tariff. Consumables are charged outside the package.
          </p>
          <Table
            rows={pkg.data?.items ?? []}
            rowKey={(i) => i.service.id}
            empty="No services included yet."
            columns={[
              { header: 'Service', cell: (i) => `${i.service.name} (${i.service.code})` },
              { header: 'Included quantity', cell: (i) => i.quantity ?? 'Any' },
            ]}
          />
        </div>
      )}
      {editing && pkg.data && (
        <PackageDialog
          pkg={pkg.data}
          services={services.filter((s) => s.isActive && s.kind !== 'package')}
          onClose={() => setEditing(false)}
          onDone={invalidate}
        />
      )}
    </Card>
  );
}

function PackageDialog({
  pkg,
  services,
  onClose,
  onDone,
}: {
  pkg: ServicePackage;
  services: Service[];
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [rows, setRows] = useState(
    pkg.items.map((i) => ({
      serviceId: i.service.id,
      quantity: i.quantity === null ? '' : String(i.quantity),
    })),
  );
  return (
    <DialogForm
      title={`Services in ${pkg.package.name}`}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        await api.put(`/api/v1/packages/${pkg.package.id}`, {
          items: rows
            .filter((r) => r.serviceId)
            .map((r) => ({ serviceId: r.serviceId, quantity: r.quantity ? Number(r.quantity) : null })),
        });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <div className="grid gap-3">
          {rows.map((r, i) => (
            <div key={i} className="flex items-end gap-2">
              <div className="flex-1">
                <Field label={`Service ${i + 1}`} error={errors[`items.${i}.serviceId`]}>
                  {(f) => (
                    <Select
                      {...f}
                      value={r.serviceId}
                      onChange={(e) =>
                        setRows(rows.map((x, j) => (j === i ? { ...x, serviceId: e.target.value } : x)))
                      }
                    >
                      <option value="">Choose…</option>
                      {serviceOptions(services)}
                    </Select>
                  )}
                </Field>
              </div>
              <div className="w-32">
                <Field label="Quantity (blank = any)">
                  {(f) => (
                    <Input
                      {...f}
                      type="number"
                      min={1}
                      value={r.quantity}
                      onChange={(e) =>
                        setRows(rows.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))
                      }
                    />
                  )}
                </Field>
              </div>
              <Button
                type="button"
                variant="secondary"
                className={small}
                onClick={() => setRows(rows.filter((_, j) => j !== i))}
              >
                Remove
              </Button>
            </div>
          ))}
          <div>
            <Button
              type="button"
              variant="secondary"
              className={small}
              onClick={() => setRows([...rows, { serviceId: '', quantity: '' }])}
            >
              Add service
            </Button>
          </div>
        </div>
      )}
    </DialogForm>
  );
}

// ------------------------------------------------------------------------------------------------ OT list (R15-22)
export function OtListPage() {
  const api = useApi();
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  const theatres = useTheatres(branchId);
  const [date, setDate] = useState(browserToday());
  const [theatreId, setTheatreId] = useState('');
  const day = useQuery({
    queryKey: ['surgeries', 'day', branchId, date, theatreId],
    queryFn: () =>
      api.get<{ data: SurgerySummary[] }>('/api/v1/surgeries', {
        branchId,
        date,
        theatreId: theatreId || undefined,
      }),
    enabled: !!branchId,
  });
  const waiting = useQuery({
    queryKey: ['surgeries', 'requested', branchId],
    queryFn: () =>
      api.get<{ data: SurgerySummary[] }>('/api/v1/surgeries', { branchId, status: 'requested' }),
    enabled: !!branchId,
  });
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  return (
    <>
      <PageHeader
        title="Operation theatre"
        description="The OT list of a day and the requests waiting to be booked."
      />
      <div className="grid gap-6">
        <Card title="OT list">
          <div className="mb-4 flex flex-wrap items-end gap-4">
            <div className="w-56">
              <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
            </div>
            <DateField label="Date" value={date} onChange={setDate} />
            <div className="w-48">
              <Field label="Theatre">
                {(f) => (
                  <Select {...f} value={theatreId} onChange={(e) => setTheatreId(e.target.value)}>
                    <option value="">All theatres</option>
                    {(theatres.data?.data ?? []).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <Button variant="secondary" onClick={() => setDate(addDays(date, -1))}>
              Previous day
            </Button>
            <Button variant="secondary" onClick={() => setDate(addDays(date, 1))}>
              Next day
            </Button>
          </div>
          {day.isError ? (
            <Alert>{errorMessage(day.error)}</Alert>
          ) : !day.data ? (
            <Loading />
          ) : (
            <SurgeryTable rows={day.data.data} empty="Nothing booked on this day." booked />
          )}
        </Card>
        <Card title="Waiting to be booked">
          {waiting.data ? (
            <SurgeryTable rows={waiting.data.data} empty="No requests waiting." />
          ) : waiting.isError ? (
            <Alert>{errorMessage(waiting.error)}</Alert>
          ) : (
            <Loading />
          )}
        </Card>
        <OtRegisterCard branchId={branchId} />
      </div>
    </>
  );
}

function SurgeryTable({ rows, empty, booked }: { rows: SurgerySummary[]; empty: string; booked?: boolean }) {
  return (
    <Table
      rows={rows}
      rowKey={(s) => s.id}
      empty={empty}
      columns={[
        ...(booked
          ? [
              {
                header: 'Time',
                cell: (s: SurgerySummary) =>
                  s.scheduledStart ? `${clock(s.scheduledStart)} – ${clock(s.scheduledEnd)}` : '—',
              },
              { header: 'Theatre', cell: (s: SurgerySummary) => s.theatre?.name ?? '—' },
            ]
          : [{ header: 'Urgency', cell: (s: SurgerySummary) => URGENCY[s.urgency] }]),
        {
          header: 'Surgery',
          cell: (s) => (
            <Link
              to="/surgeries/$id"
              params={{ id: s.id }}
              className="font-medium text-sky-700 hover:underline"
            >
              {s.number}
            </Link>
          ),
        },
        {
          header: 'Patient',
          cell: (s) => (
            <span>
              {s.patient.name} <span className="text-xs text-slate-500">{s.patient.uhid}</span>
            </span>
          ),
        },
        { header: 'Procedure', cell: (s) => `${s.procedureName} (${SIDE[s.side]})` },
        { header: 'Surgeon', cell: (s) => s.surgeon.name },
        { header: 'Anaesthetist', cell: (s) => s.anaesthetist?.name ?? '—' },
        {
          header: 'Checklist',
          cell: (s) => (
            <span className={s.checklist.mandatoryOpen ? 'text-amber-700' : ''}>
              {s.checklist.done}/{s.checklist.total}
              {s.consent ? ' · consent' : ''}
            </span>
          ),
        },
        { header: 'Status', cell: (s) => <StatusBadge status={s.status} /> },
      ]}
    />
  );
}

function OtRegisterCard({ branchId }: { branchId: string }) {
  const api = useApi();
  const [to, setTo] = useState(browserToday());
  const [from, setFrom] = useState(addDays(browserToday(), -29));
  const [error, setError] = useState('');
  const download = async () => {
    setError('');
    try {
      const qs = new URLSearchParams({ branchId, from, to, format: 'csv' });
      const blob = await api.blob(`/api/v1/surgeries/register?${qs}`);
      const url = URL.createObjectURL(new Blob([blob], { type: 'text/csv' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `ot-register-${from}-to-${to}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Card title="OT register">
      <div className="flex flex-wrap items-end gap-4">
        <DateField label="From" value={from} onChange={setFrom} />
        <DateField label="To" value={to} onChange={setTo} />
        <Button variant="secondary" onClick={() => void download()}>
          Download CSV
        </Button>
      </div>
      {error && (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ request from a visit (R15-21)
/** Surgeries of a visit, with a request button for surgeons (visit page and inpatient chart). */
export function VisitSurgeriesCard({
  visitId,
  branchId,
  open,
}: {
  visitId: string;
  branchId: string;
  open: boolean;
}) {
  const api = useApi();
  const access = useAccess();
  const [requesting, setRequesting] = useState(false);
  const list = useQuery({
    queryKey: ['surgeries', 'visit', visitId],
    queryFn: () =>
      api.get<{ data: SurgerySummary[] }>('/api/v1/surgeries', { branchId, encounterId: visitId }),
    retry: false,
  });
  if (list.isError) return null;
  return (
    <Card
      title="Surgeries"
      actions={
        open &&
        access.has('surgery:request') && (
          <Button variant="secondary" className={small} onClick={() => setRequesting(true)}>
            Request surgery
          </Button>
        )
      }
    >
      {!list.data ? (
        <Loading />
      ) : (
        <Table
          rows={list.data.data}
          rowKey={(s) => s.id}
          empty="No surgery requested on this visit."
          columns={[
            {
              header: 'Surgery',
              cell: (s) => (
                <Link to="/surgeries/$id" params={{ id: s.id }} className="text-sky-700 hover:underline">
                  {s.number}
                </Link>
              ),
            },
            { header: 'Procedure', cell: (s) => s.procedureName },
            { header: 'When', cell: (s) => (s.scheduledStart ? at(s.scheduledStart) : '—') },
            { header: 'Status', cell: (s) => <StatusBadge status={s.status} /> },
          ]}
        />
      )}
      {requesting && <RequestDialog visitId={visitId} onClose={() => setRequesting(false)} />}
    </Card>
  );
}

function RequestDialog({ visitId, onClose }: { visitId: string; onClose: () => void }) {
  const api = useApi();
  const { me } = useAuth();
  const invalidate = useInvalidateOt();
  const doctors = useDoctors();
  const services = useServices();
  const anaesthesia = useAnaesthesiaTypes();
  const mine = me?.workplace?.membershipId ?? '';
  const active = (doctors.data?.data ?? []).filter((d) => d.status === 'active');
  const [v, setV] = useState({
    procedureServiceId: '',
    procedureName: '',
    side: 'not_applicable',
    urgency: 'elective',
    plannedMinutes: '60',
    surgeonId: '',
    anaesthetistId: '',
    anaesthesiaTypeId: '',
    packageServiceId: '',
    notes: '',
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) =>
    setV({ ...v, [k]: e.target.value });
  // The signed-in doctor is the default surgeon once the doctors list has loaded.
  const surgeonId = v.surgeonId || (active.some((d) => d.membershipId === mine) ? mine : '');
  const doctorOptions = active.map((d) => (
    <option key={d.membershipId} value={d.membershipId}>
      {d.name}
    </option>
  ));
  return (
    <DialogForm
      title="Request surgery"
      action="Request"
      onClose={onClose}
      disabled={!surgeonId || (!v.procedureServiceId && !v.procedureName.trim())}
      onSubmit={async () => {
        await api.post('/api/v1/surgeries', {
          encounterId: visitId,
          procedureServiceId: v.procedureServiceId || undefined,
          procedureName: v.procedureName.trim() || undefined,
          side: v.side,
          urgency: v.urgency,
          plannedMinutes: Number(v.plannedMinutes),
          surgeonId,
          anaesthetistId: v.anaesthetistId || null,
          anaesthesiaTypeId: v.anaesthesiaTypeId || null,
          packageServiceId: v.packageServiceId || null,
          notes: v.notes.trim() || undefined,
        });
        await invalidate();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Procedure" error={errors.procedureServiceId}>
            {(f) => (
              <Select {...f} value={v.procedureServiceId} onChange={set('procedureServiceId')}>
                <option value="">Not in the service list</option>
                {serviceOptions(services.data?.data, 'procedure')}
              </Select>
            )}
          </Field>
          {!v.procedureServiceId && (
            <Field label="Procedure name" error={errors.procedureName}>
              {(f) => <Input {...f} value={v.procedureName} onChange={set('procedureName')} />}
            </Field>
          )}
          <div className="grid grid-cols-3 gap-3">
            <Field label="Side" error={errors.side}>
              {(f) => (
                <Select {...f} value={v.side} onChange={set('side')}>
                  {SURGERY_SIDES.map((s) => (
                    <option key={s} value={s}>
                      {SIDE[s]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Urgency" error={errors.urgency}>
              {(f) => (
                <Select {...f} value={v.urgency} onChange={set('urgency')}>
                  {SURGERY_URGENCIES.map((s) => (
                    <option key={s} value={s}>
                      {URGENCY[s]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Planned minutes" error={errors.plannedMinutes}>
              {(f) => (
                <Input
                  {...f}
                  type="number"
                  min={5}
                  value={v.plannedMinutes}
                  onChange={set('plannedMinutes')}
                />
              )}
            </Field>
          </div>
          <Field label="Surgeon" error={errors.surgeonId}>
            {(f) => (
              <Select {...f} value={surgeonId} onChange={set('surgeonId')}>
                <option value="">Choose…</option>
                {doctorOptions}
              </Select>
            )}
          </Field>
          <Field label="Anaesthetist" error={errors.anaesthetistId}>
            {(f) => (
              <Select {...f} value={v.anaesthetistId} onChange={set('anaesthetistId')}>
                <option value="">Not yet chosen</option>
                {doctorOptions}
              </Select>
            )}
          </Field>
          <Field label="Anaesthesia" error={errors.anaesthesiaTypeId}>
            {(f) => (
              <Select {...f} value={v.anaesthesiaTypeId} onChange={set('anaesthesiaTypeId')}>
                <option value="">Not yet chosen</option>
                {(anaesthesia.data?.data ?? [])
                  .filter((a) => a.isActive)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label="Package" error={errors.packageServiceId}>
            {(f) => (
              <Select {...f} value={v.packageServiceId} onChange={set('packageServiceId')}>
                <option value="">No package</option>
                {serviceOptions(services.data?.data, 'package')}
              </Select>
            )}
          </Field>
          <Field label="Notes" error={errors.notes}>
            {(f) => <Input {...f} value={v.notes} onChange={set('notes')} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ------------------------------------------------------------------------------------------------ surgery page
type Dialogs = 'book' | 'cancel' | 'consent' | 'issue' | 'complete' | null;

export function SurgeryPage({ id }: { id: string }) {
  const api = useApi();
  const access = useAccess();
  const invalidate = useInvalidateOt();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [error, setError] = useState('');
  const detail = useQuery({
    queryKey: ['surgery', id],
    queryFn: () => api.get<SurgeryDetail>(`/api/v1/surgeries/${id}`),
  });
  if (detail.isError) return <Alert>{errorMessage(detail.error)}</Alert>;
  if (!detail.data) return <Loading />;
  const d = detail.data;
  const s = d.surgery;
  const bookable = s.status === 'requested' || s.status === 'scheduled';
  const run = (fn: () => Promise<unknown>) => {
    setError('');
    fn()
      .then(invalidate)
      .catch((e) => setError(errorMessage(e)));
  };
  return (
    <>
      <PageHeader
        title={`Surgery ${s.number}`}
        description={`${s.patient.name} · ${s.patient.uhid} · visit ${s.encounter.number}`}
        actions={
          <span className="flex flex-wrap gap-2">
            {bookable && access.has('ot:schedule') && (
              <Button variant="secondary" onClick={() => setDialog('book')}>
                {s.status === 'scheduled' ? 'Move booking' : 'Book theatre'}
              </Button>
            )}
            {s.status === 'scheduled' && access.has('ot:record') && (
              <Button
                onClick={() =>
                  run(() => api.post(`/api/v1/surgeries/${id}/start`, {}, { version: s.version }))
                }
              >
                Start surgery
              </Button>
            )}
            {s.status === 'in_progress' && access.has('ot:record') && (
              <Button onClick={() => setDialog('complete')}>Complete surgery</Button>
            )}
            {bookable && access.has('ot:schedule') && (
              <Button variant="secondary" onClick={() => setDialog('cancel')}>
                Cancel
              </Button>
            )}
          </span>
        }
      />
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Surgery" actions={<StatusBadge status={s.status} />}>
          <DescriptionList
            items={[
              ['Procedure', `${s.procedureName}${s.procedureService ? ` (${s.procedureService.code})` : ''}`],
              ['Side', SIDE[s.side]],
              ['Urgency', URGENCY[s.urgency]],
              ['Planned', `${s.plannedMinutes} minutes`],
              ['Surgeon', s.surgeon.name],
              ['Anaesthetist', s.anaesthetist?.name ?? '—'],
              ['Anaesthesia', s.anaesthesiaType?.name ?? '—'],
              ['Package', s.package?.name ?? '—'],
              [
                'Theatre',
                s.theatre
                  ? `${s.theatre.name}, ${at(s.scheduledStart)} – ${clock(s.scheduledEnd)}`
                  : 'Not booked',
              ],
              [
                'Visit',
                <Link
                  key="v"
                  to="/visits/$id"
                  params={{ id: s.encounter.id }}
                  className="text-sky-700 hover:underline"
                >
                  {s.encounter.number}
                </Link>,
              ],
              ['Notes', s.notes ?? '—'],
              ...(s.cancelReason ? ([['Cancelled', s.cancelReason]] as [string, string][]) : []),
            ]}
          />
        </Card>
        <ChecklistCard detail={d} onRun={run} onConsent={() => setDialog('consent')} />
        <TimesCard detail={d} />
        <NotesCard detail={d} />
        <SuppliesCard detail={d} onIssue={() => setDialog('issue')} />
        <Card title="OT charges" className="lg:col-span-2">
          <Table
            rows={d.charges}
            rowKey={(c) => c.chargeId}
            empty={
              s.status === 'completed' ? 'No OT charges posted.' : 'Posted when the surgery is completed.'
            }
            columns={[
              { header: 'Role', cell: (c) => ROLE_LABEL[c.role] },
              { header: 'Description', cell: (c) => c.description },
              { header: 'Qty', cell: (c) => c.quantity },
              { header: 'Amount', cell: (c) => formatMoney(c.amountMinor) },
              { header: 'Package', cell: (c) => (c.inPackage ? 'Included' : '') },
            ]}
          />
        </Card>
        <Card title="History" className="lg:col-span-2">
          <ol className="grid gap-2 text-sm">
            {d.events.map((e) => (
              <li key={e.id}>
                <span className="font-medium">{EVENT_LABEL[e.kind] ?? e.kind}</span> · {at(e.recordedAt)}
                {e.recordedBy ? ` · ${e.recordedBy.name}` : ''}
                {e.reason ? <span className="text-slate-600"> — {e.reason}</span> : null}
              </li>
            ))}
          </ol>
        </Card>
      </div>
      {dialog === 'book' && <BookDialog surgery={s} onClose={() => setDialog(null)} />}
      {dialog === 'cancel' && (
        <ReasonDialog
          title="Cancel surgery"
          action="Cancel surgery"
          onClose={() => setDialog(null)}
          onSubmit={async (reason) => {
            await api.post(`/api/v1/surgeries/${id}/cancel`, { reason }, { version: s.version });
            await invalidate();
            setDialog(null);
          }}
        />
      )}
      {dialog === 'consent' && <ConsentDialog surgery={s} onClose={() => setDialog(null)} />}
      {dialog === 'issue' && <IssueDialog surgery={s} onClose={() => setDialog(null)} />}
      {dialog === 'complete' && <CompleteDialog surgery={s} onClose={() => setDialog(null)} />}
    </>
  );
}

function BookDialog({ surgery: s, onClose }: { surgery: SurgerySummary; onClose: () => void }) {
  const api = useApi();
  const invalidate = useInvalidateOt();
  const theatres = useTheatres(s.branchId);
  const moving = s.status === 'scheduled';
  const [v, setV] = useState({
    theatreId: s.theatre?.id ?? '',
    start: toLocalInput(s.scheduledStart),
    reason: '',
  });
  return (
    <DialogForm
      title={moving ? 'Move booking' : 'Book theatre'}
      action={moving ? 'Move' : 'Book'}
      onClose={onClose}
      disabled={!v.theatreId || !v.start || (moving && v.reason.trim().length < 3)}
      onSubmit={async () => {
        await api.post(
          `/api/v1/surgeries/${s.id}/schedule`,
          {
            theatreId: v.theatreId,
            start: fromLocalInput(v.start),
            reason: moving ? v.reason.trim() : undefined,
          },
          { version: s.version },
        );
        await invalidate();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Theatre" error={errors.theatreId}>
            {(f) => (
              <Select {...f} value={v.theatreId} onChange={(e) => setV({ ...v, theatreId: e.target.value })}>
                <option value="">Choose…</option>
                {(theatres.data?.data ?? [])
                  .filter((t) => t.isActive)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label={`Start (${s.plannedMinutes} minutes planned)`} error={errors.start}>
            {(f) => (
              <Input
                {...f}
                type="datetime-local"
                value={v.start}
                onChange={(e) => setV({ ...v, start: e.target.value })}
              />
            )}
          </Field>
          {moving && (
            <Field label="Reason for moving" error={errors.reason}>
              {(f) => (
                <Input {...f} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} />
              )}
            </Field>
          )}
        </>
      )}
    </DialogForm>
  );
}

function ChecklistCard({
  detail: d,
  onRun,
  onConsent,
}: {
  detail: SurgeryDetail;
  onRun: (fn: () => Promise<unknown>) => void;
  onConsent: () => void;
}) {
  const api = useApi();
  const access = useAccess();
  const s = d.surgery;
  const editable = (s.status === 'requested' || s.status === 'scheduled') && access.has('ot:record');
  return (
    <Card title="Pre-operative checklist">
      <ul className="grid gap-2 text-sm">
        <li className="flex items-center justify-between gap-3">
          <span>
            <span className="font-medium">Consent</span> <Badge tone="danger">Required</Badge>
            {s.consent && (
              <span className="ml-2 text-slate-600">
                Recorded {at(s.consent.at)} by {s.consent.by.name}
              </span>
            )}
          </span>
          {!s.consent && editable && (
            <Button variant="secondary" className={small} onClick={onConsent}>
              Record consent
            </Button>
          )}
        </li>
        {d.checklist.map((c) => (
          <li key={c.item.id} className="flex items-center justify-between gap-3">
            <span>
              <span className="font-medium">{c.item.label}</span>{' '}
              {c.item.isMandatory ? <Badge tone="danger">Required</Badge> : <Badge>Optional</Badge>}
              {c.done && (
                <span className="ml-2 text-slate-600">
                  Done {at(c.done.at)} by {c.done.by.name}
                  {c.done.note ? ` — ${c.done.note}` : ''}
                </span>
              )}
            </span>
            {!c.done && editable && c.item.isActive && (
              <Button
                variant="secondary"
                className={small}
                aria-label={`Mark ${c.item.label} done`}
                onClick={() =>
                  onRun(() => api.post(`/api/v1/surgeries/${s.id}/checklist`, { itemId: c.item.id }))
                }
              >
                Mark done
              </Button>
            )}
          </li>
        ))}
      </ul>
      {s.status === 'scheduled' && (s.checklist.mandatoryOpen > 0 || !s.consent) && (
        <p className="mt-3 text-xs text-amber-700">
          The surgery starts only after consent and every required item are done.
        </p>
      )}
    </Card>
  );
}

function ConsentDialog({ surgery: s, onClose }: { surgery: SurgerySummary; onClose: () => void }) {
  const api = useApi();
  const invalidate = useInvalidateOt();
  const [note, setNote] = useState('');
  return (
    <DialogForm
      title="Record consent"
      action="Record consent"
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/surgeries/${s.id}/consent`, { note: note.trim() || undefined });
        await invalidate();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <p className="text-sm text-slate-600">
            Confirm that the hospital’s own signed consent form for this surgery was obtained. A scanned copy
            can be kept in the patient’s documents.
          </p>
          <Field label="Note" error={errors.note}>
            {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

function TimesCard({ detail: d }: { detail: SurgeryDetail }) {
  const api = useApi();
  const access = useAccess();
  const invalidate = useInvalidateOt();
  const s = d.surgery;
  const editable = s.status === 'in_progress' && access.has('ot:record');
  const [v, setV] = useState<Record<SurgeryTime, string>>(
    () =>
      Object.fromEntries(SURGERY_TIMES.map((k) => [k, toLocalInput(s.times[k])])) as Record<
        SurgeryTime,
        string
      >,
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!editable)
    return (
      <Card title="Times">
        <DescriptionList items={SURGERY_TIMES.map((k) => [TIME_LABEL[k], at(s.times[k])])} />
      </Card>
    );
  const changed = SURGERY_TIMES.filter((k) => v[k] !== toLocalInput(s.times[k]));
  return (
    <Card title="Times">
      <form
        className="grid gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            await api.post(
              `/api/v1/surgeries/${s.id}/times`,
              Object.fromEntries(changed.map((k) => [k, fromLocalInput(v[k])])),
              { version: s.version },
            );
            await invalidate();
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        {SURGERY_TIMES.map((k) => (
          <div key={k} className="flex items-end gap-2">
            <div className="flex-1">
              <Field label={TIME_LABEL[k]}>
                {(f) => (
                  <Input
                    {...f}
                    type="datetime-local"
                    value={v[k]}
                    onChange={(e) => setV({ ...v, [k]: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <Button
              type="button"
              variant="secondary"
              className={small}
              onClick={() => setV({ ...v, [k]: toLocalInput(new Date().toISOString()) })}
            >
              Now
            </Button>
          </div>
        ))}
        {error && <Alert>{error}</Alert>}
        <div>
          <Button type="submit" busy={busy} disabled={changed.length === 0}>
            Save times
          </Button>
        </div>
      </form>
    </Card>
  );
}

function NotesCard({ detail: d }: { detail: SurgeryDetail }) {
  return (
    <Card title="Operation note and anaesthesia record">
      <div className="grid gap-6">
        {(['operation_note', 'anaesthesia_record'] as const).map((kind) => (
          <SurgeryNote key={kind} detail={d} kind={kind} />
        ))}
      </div>
    </Card>
  );
}

function SurgeryNote({
  detail: d,
  kind,
}: {
  detail: SurgeryDetail;
  kind: 'operation_note' | 'anaesthesia_record';
}) {
  const api = useApi();
  const access = useAccess();
  const invalidate = useInvalidateOt();
  const qc = useQueryClient();
  const s = d.surgery;
  const current = d.documents.find((x) => x.kind === kind);
  const doc = useQuery({
    queryKey: ['clinical-document', current?.id],
    queryFn: () => api.get<{ document: ClinicalDocument }>(`/api/v1/clinical-documents/${current!.id}`),
    enabled: !!current,
  });
  const [editing, setEditing] = useState<Record<string, string> | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sections = NOTE_SECTIONS[kind];
  const canWrite =
    access.has('clinical_document:write') && ['scheduled', 'in_progress', 'completed'].includes(s.status);
  const content = (doc.data?.document.content ?? {}) as Record<string, string>;
  const refresh = () =>
    Promise.all([invalidate(), qc.invalidateQueries({ queryKey: ['clinical-document'] })]);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await refresh();
      setEditing(null);
      setReason('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const clean = (v: Record<string, string>) => {
    const out: Record<string, string> = { surgeryId: s.id };
    for (const [k] of sections) if (v[k]?.trim()) out[k] = v[k].trim();
    return out;
  };
  const amend = current?.status === 'final';
  return (
    <section aria-label={NOTE_TITLE[kind]} className="grid gap-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold text-slate-900">
          {NOTE_TITLE[kind]}{' '}
          {current &&
            (current.status === 'final' ? (
              <Badge tone="success">Signed · version {current.versionNo}</Badge>
            ) : (
              <Badge tone="warning">Draft</Badge>
            ))}
        </h3>
        {canWrite && !editing && (
          <Button
            variant="secondary"
            className={small}
            disabled={!!current && !doc.data}
            onClick={() => setEditing(current ? { ...content } : {})}
          >
            {!current ? 'Write' : amend ? 'Amend' : 'Edit'}
          </Button>
        )}
      </div>
      {current && (
        <p className="text-xs text-slate-500">
          By {current.author.name} · {at(current.recordedAt)}
        </p>
      )}
      {editing ? (
        <div className="grid gap-3">
          {sections.map(([k, label]) => (
            <Field key={k} label={label}>
              {(p) => (
                <textarea
                  id={p.id}
                  aria-describedby={p['aria-describedby']}
                  rows={2}
                  className="block w-full rounded-md px-3 py-2 text-sm ring-1 ring-slate-300"
                  value={editing[k] ?? ''}
                  onChange={(e) => setEditing({ ...editing, [k]: e.target.value })}
                />
              )}
            </Field>
          ))}
          {amend && (
            <Field label="Reason for the amendment">
              {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
            </Field>
          )}
          {error && <Alert>{error}</Alert>}
          <div className="flex flex-wrap gap-2">
            {amend ? (
              <Button
                busy={busy}
                disabled={reason.trim().length < 3}
                onClick={() =>
                  void act(() =>
                    api.post(
                      `/api/v1/clinical-documents/${current!.id}/amend`,
                      { reason: reason.trim(), content: clean(editing) },
                      { version: current!.version },
                    ),
                  )
                }
              >
                Save amendment
              </Button>
            ) : (
              <>
                <Button
                  variant="secondary"
                  busy={busy}
                  onClick={() =>
                    void act(async () => {
                      if (current)
                        await api.patch(
                          `/api/v1/clinical-documents/${current.id}`,
                          { content: clean(editing) },
                          current.version,
                        );
                      else
                        await api.post(`/api/v1/visits/${s.encounter.id}/documents`, {
                          kind,
                          content: clean(editing),
                        });
                    })
                  }
                >
                  Save draft
                </Button>
                <Button
                  busy={busy}
                  onClick={() =>
                    void act(async () => {
                      const saved = current
                        ? await api.patch<{ id: string; version: number }>(
                            `/api/v1/clinical-documents/${current.id}`,
                            { content: clean(editing) },
                            current.version,
                          )
                        : await api.post<{ id: string; version: number }>(
                            `/api/v1/visits/${s.encounter.id}/documents`,
                            { kind, content: clean(editing) },
                          );
                      await api.post(
                        `/api/v1/clinical-documents/${saved.id}/sign`,
                        {},
                        { version: saved.version },
                      );
                    })
                  }
                >
                  Sign
                </Button>
              </>
            )}
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Close
            </Button>
          </div>
        </div>
      ) : current ? (
        doc.data ? (
          <dl className="grid gap-2 text-sm">
            {sections
              .filter(([k]) => content[k])
              .map(([k, label]) => (
                <div key={k}>
                  <dt className="font-medium text-slate-700">{label}</dt>
                  <dd className="whitespace-pre-wrap">{content[k]}</dd>
                </div>
              ))}
          </dl>
        ) : (
          <Loading />
        )
      ) : (
        <p className="text-sm text-slate-500">Not written yet.</p>
      )}
    </section>
  );
}

function SuppliesCard({ detail: d, onIssue }: { detail: SurgeryDetail; onIssue: () => void }) {
  const api = useApi();
  const access = useAccess();
  const invalidate = useInvalidateOt();
  const [returning, setReturning] = useState<OtSupply['lines'][number] | null>(null);
  const s = d.surgery;
  const lines = d.supplies.flatMap((x) => x.lines.map((l) => ({ ...l, supply: x })));
  return (
    <Card
      title="Consumables and implants"
      className="lg:col-span-2"
      actions={
        ['scheduled', 'in_progress', 'completed'].includes(s.status) &&
        access.has('ot_supply:issue') && (
          <Button variant="secondary" className={small} onClick={onIssue}>
            Issue from store
          </Button>
        )
      }
    >
      <Table
        rows={lines}
        rowKey={(l) => l.id}
        empty="Nothing issued."
        columns={[
          { header: 'Issue', cell: (l) => l.supply.number },
          {
            header: 'Item',
            cell: (l) => (
              <span>
                {l.item.name}
                {l.isImplant && (
                  <span className="ml-1 text-xs text-slate-600">Implant · serial {l.serialNumber}</span>
                )}
              </span>
            ),
          },
          { header: 'Batch', cell: (l) => `${l.batch.batchNumber} · exp ${l.batch.expiryDate}` },
          {
            header: 'Qty',
            cell: (l) => (l.returnedQuantity ? `${l.quantity} (${l.returnedQuantity} back)` : l.quantity),
          },
          { header: 'MRP', cell: (l) => formatMoney(l.mrpMinor) },
          { header: 'Charge', cell: (l) => l.chargeStatus ?? 'Returned' },
          {
            header: '',
            cell: (l) =>
              access.has('ot_supply:issue') &&
              l.chargeStatus === 'unbilled' &&
              l.quantity > l.returnedQuantity && (
                <Button variant="secondary" className={small} onClick={() => setReturning(l)}>
                  Return
                </Button>
              ),
          },
        ]}
      />
      {returning && (
        <ReturnDialog
          line={returning}
          onClose={() => setReturning(null)}
          onSubmit={async (quantity, reason) => {
            await api.post(`/api/v1/ot-supply-lines/${returning.id}/return`, { quantity, reason });
            await invalidate();
            setReturning(null);
          }}
        />
      )}
    </Card>
  );
}

function ReturnDialog({
  line,
  onClose,
  onSubmit,
}: {
  line: OtSupply['lines'][number];
  onClose: () => void;
  onSubmit: (quantity: number, reason: string) => Promise<void>;
}) {
  const [quantity, setQuantity] = useState(String(line.quantity - line.returnedQuantity));
  const [reason, setReason] = useState('');
  return (
    <DialogForm
      title={`Return ${line.item.name}`}
      action="Return to store"
      onClose={onClose}
      disabled={reason.trim().length < 3 || !Number(quantity)}
      onSubmit={() => onSubmit(Number(quantity), reason.trim())}
    >
      {(errors) => (
        <>
          <Field label="Quantity" error={errors.quantity}>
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
          <Field label="Reason" error={errors.reason}>
            {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

function IssueDialog({ surgery: s, onClose }: { surgery: SurgerySummary; onClose: () => void }) {
  const api = useApi();
  const invalidate = useInvalidateOt();
  const { stores, storeId, setStoreId } = useStoreChoice(s.branchId);
  const items = useMedicines();
  const [rows, setRows] = useState([{ medicineId: '', quantity: '1', isImplant: false, serialNumber: '' }]);
  const set = (i: number, patch: Partial<(typeof rows)[number]>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <DialogForm
      title="Issue consumables and implants"
      action="Issue"
      onClose={onClose}
      disabled={!storeId || rows.some((r) => !r.medicineId || !Number(r.quantity))}
      onSubmit={async () => {
        await api.post(`/api/v1/surgeries/${s.id}/supplies`, {
          storeId,
          lines: rows.map((r) => ({
            medicineId: r.medicineId,
            quantity: r.isImplant ? 1 : Number(r.quantity),
            isImplant: r.isImplant,
            serialNumber: r.isImplant ? r.serialNumber.trim() || undefined : undefined,
          })),
        });
        await invalidate();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Store">
            {(f) => (
              <Select {...f} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
                {stores.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {rows.map((r, i) => (
            <fieldset key={i} className="grid gap-2 rounded-md p-3 ring-1 ring-slate-200">
              <Field
                label={`Item ${i + 1}`}
                error={errors[`lines.${i}.medicineId`] ?? errors[`lines.${i}.quantity`]}
              >
                {(f) => (
                  <Select
                    {...f}
                    value={r.medicineId}
                    onChange={(e) => set(i, { medicineId: e.target.value })}
                  >
                    <option value="">Choose…</option>
                    {(items.data?.data ?? [])
                      .filter((m) => m.isActive)
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {medicineLabel(m)}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <div className="flex flex-wrap items-end gap-3">
                <div className="w-28">
                  <Field label="Quantity">
                    {(f) => (
                      <Input
                        {...f}
                        type="number"
                        min={1}
                        disabled={r.isImplant}
                        value={r.isImplant ? '1' : r.quantity}
                        onChange={(e) => set(i, { quantity: e.target.value })}
                      />
                    )}
                  </Field>
                </div>
                <label className="flex items-center gap-2 pb-2 text-sm">
                  <input
                    type="checkbox"
                    checked={r.isImplant}
                    onChange={(e) => set(i, { isImplant: e.target.checked })}
                  />
                  Implant
                </label>
                {r.isImplant && (
                  <div className="flex-1">
                    <Field label="Serial number" error={errors[`lines.${i}.serialNumber`]}>
                      {(f) => (
                        <Input
                          {...f}
                          value={r.serialNumber}
                          onChange={(e) => set(i, { serialNumber: e.target.value })}
                        />
                      )}
                    </Field>
                  </div>
                )}
              </div>
            </fieldset>
          ))}
          <div>
            <Button
              type="button"
              variant="secondary"
              className={small}
              onClick={() =>
                setRows([...rows, { medicineId: '', quantity: '1', isImplant: false, serialNumber: '' }])
              }
            >
              Add item
            </Button>
          </div>
        </>
      )}
    </DialogForm>
  );
}

/** Completion proposes the theatre charge, the procedure (credited to the surgeon) and the anaesthesia charge. */
function CompleteDialog({ surgery: s, onClose }: { surgery: SurgerySummary; onClose: () => void }) {
  const api = useApi();
  const invalidate = useInvalidateOt();
  const theatres = useTheatres(s.branchId);
  const anaesthesia = useAnaesthesiaTypes();
  const services = useServices();
  const theatre = theatres.data?.data.find((t) => t.id === s.theatre?.id);
  const aType = anaesthesia.data?.data.find((a) => a.id === s.anaesthesiaType?.id);
  const proposed = [
    theatre?.service && {
      key: 'theatre',
      serviceId: theatre.service.id,
      label: theatre.service.name,
      role: 'theatre',
      doctorId: null,
    },
    s.procedureService && {
      key: 'procedure',
      serviceId: s.procedureService.id,
      label: s.procedureService.name,
      role: 'procedure',
      doctorId: s.surgeon.id,
    },
    aType?.service && {
      key: 'anaesthesia',
      serviceId: aType.service.id,
      label: aType.service.name,
      role: 'anaesthesia',
      doctorId: s.anaesthetist?.id ?? null,
    },
  ].filter(Boolean) as {
    key: string;
    serviceId: string;
    label: string;
    role: string;
    doctorId: string | null;
  }[];
  const [skip, setSkip] = useState<string[]>([]);
  const [extra, setExtra] = useState('');
  if (!theatres.data || !anaesthesia.data) return null;
  return (
    <DialogForm
      title="Complete surgery"
      action="Complete and post charges"
      onClose={onClose}
      onSubmit={async () => {
        const charges = proposed
          .filter((p) => !skip.includes(p.key))
          .map((p) => ({ serviceId: p.serviceId, role: p.role, doctorId: p.doctorId }));
        if (extra) charges.push({ serviceId: extra, role: 'other', doctorId: null });
        await api.post(`/api/v1/surgeries/${s.id}/complete`, { charges }, { version: s.version });
        await invalidate();
        onClose();
      }}
    >
      {() => (
        <>
          <p className="text-sm text-slate-600">
            Completion needs the out-of-theatre time and a signed operation note. Charges are posted to visit{' '}
            {s.encounter.number}
            {s.package
              ? `; the package ${s.package.name} is charged once and covers its included services`
              : ''}
            .
          </p>
          {proposed.length === 0 && (
            <p className="text-sm">No OT charge is set up for this theatre or anaesthesia.</p>
          )}
          {proposed.map((p) => (
            <label key={p.key} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={!skip.includes(p.key)}
                onChange={(e) =>
                  setSkip(e.target.checked ? skip.filter((k) => k !== p.key) : [...skip, p.key])
                }
              />
              {ROLE_LABEL[p.role]}: {p.label}
            </label>
          ))}
          <Field label="Another OT service (optional)">
            {(f) => (
              <Select {...f} value={extra} onChange={(e) => setExtra(e.target.value)}>
                <option value="">None</option>
                {serviceOptions(services.data?.data)}
              </Select>
            )}
          </Field>
        </>
      )}
    </DialogForm>
  );
}
