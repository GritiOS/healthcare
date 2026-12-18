import type {
  AttendanceStatus,
  Employee,
  LeaveRequest,
  LeaveType,
  Member,
  PayComponent,
  WorkShift,
} from '@hms/contracts';
import { ATTENDANCE_STATUSES, CREDENTIAL_KINDS, EMPLOYMENT_TYPES } from '@hms/contracts';
import {
  Alert,
  ApiError,
  Badge,
  Button,
  Card,
  DescriptionList,
  errorMessage,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  useAccess,
  useApi,
} from '@hms/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ReactNode, useState } from 'react';
import { Page, useDepartments } from '../lib/data';
import {
  ATTENDANCE_STATUS,
  AttendanceDay,
  AttendanceMonth,
  Credential,
  CREDENTIAL_KIND,
  CREDENTIAL_STATE,
  day,
  days,
  EMPLOYMENT_TYPE,
  hhmm,
  isSunday,
  LEAVE_STATUS,
  LeaveBalances,
  minutes,
  mondayOf,
  MONTHS,
  Roster,
  small,
  useBranchTimeZone,
  useEmployees,
  useLeaveTypes,
  usePayComponents,
  useShifts,
  weekdayDay,
} from '../lib/hr';
import { addDays, browserToday } from '../lib/time';
import { BranchPicker, useBranchChoice } from './appointments';
import { ReasonDialog } from './common';
import { Tabs } from './diagnostics';
import { DialogForm } from './ipd';
import { PayStructureCard } from './payroll';

/**
 * Phase 15D (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md, R15-60 to R15-64): employees on the one person record with
 * their credentials, HR set-up (shifts, leave types, pay components), rosters, attendance with biometric import and
 * leave. Payroll is in payroll.tsx and staff self-service in my-hr.tsx.
 */

const textareaClass =
  'block w-full rounded-md border-0 bg-white px-3 py-2 font-mono text-sm text-slate-900 ring-1 ring-inset ring-slate-300 focus:ring-2 focus:ring-inset focus:ring-teal-700';
const thisYear = () => Number(browserToday().slice(0, 4));
const thisMonth = () => Number(browserToday().slice(5, 7));

/** Branch choice above an HR page; `extra` adds filters and actions next to it. */
function BranchBar({
  extra,
  children,
}: {
  extra?: (branchId: string) => ReactNode;
  children: (branchId: string) => ReactNode;
}) {
  const { branches, branchId, setBranchId, loading, error } = useBranchChoice();
  if (error) return <Alert>{errorMessage(error)}</Alert>;
  if (loading) return <Loading />;
  if (!branches.length) return <Alert tone="info">There is no branch you can work in.</Alert>;
  return (
    <div className="grid gap-4">
      <Card>
        <div className="flex flex-wrap items-end gap-4">
          <div className="w-56">
            <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
          </div>
          {branchId && extra?.(branchId)}
        </div>
      </Card>
      {branchId && children(branchId)}
    </div>
  );
}

/** A department filter that belongs to one branch: switching branch shows all departments again. */
function useDepartmentFilter() {
  const [state, setState] = useState({ branchId: '', departmentId: '' });
  return {
    of: (branchId: string) => (state.branchId === branchId ? state.departmentId : ''),
    set: (branchId: string, departmentId: string) => setState({ branchId, departmentId }),
  };
}

function DepartmentFilter({
  branchId,
  value,
  onChange,
}: {
  branchId: string;
  value: string;
  onChange: (id: string) => void;
}) {
  const departments = useDepartments(branchId);
  return (
    <div className="w-56">
      <Field label="Department">
        {(f) => (
          <Select {...f} value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">All departments</option>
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
  );
}

function DateInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="w-44">
      <Field label={label}>
        {(f) => <Input {...f} type="date" value={value} onChange={(e) => onChange(e.target.value)} />}
      </Field>
    </div>
  );
}

function MonthPicker({
  year,
  month,
  onChange,
}: {
  year: number;
  month: number;
  onChange: (year: number, month: number) => void;
}) {
  const years = [thisYear() - 1, thisYear(), thisYear() + 1];
  return (
    <div className="flex gap-2">
      <div className="w-36">
        <Field label="Month">
          {(f) => (
            <Select {...f} value={month} onChange={(e) => onChange(year, Number(e.target.value))}>
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <div className="w-28">
        <Field label="Year">
          {(f) => (
            <Select {...f} value={year} onChange={(e) => onChange(Number(e.target.value), month)}>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
    </div>
  );
}

/** Staff users (logins) of the organization, to link to an employee record. */
function useStaffUsers(enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: ['users', 'active', 'for-hr'],
    queryFn: () => api.get<Page<Member>>('/api/v1/users', { limit: 200, status: 'active' }),
    enabled,
  });
}

const employeeLabel = (e: { number: string; name: string }) => `${e.name} (${e.number})`;

// ================================================================================================ employees
/** Employees (R15-60): staff with a login are linked to their user; others are recorded by name (HR-01). */
export function EmployeesPage() {
  const access = useAccess();
  const department = useDepartmentFilter();
  const [status, setStatus] = useState('active');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState<string | null>(null);
  return (
    <>
      <PageHeader
        title="Employees"
        description="Staff records with registrations and licences. A staff member with a login is linked to their user, so their name and contact details are never copied; people without a login are added by name."
      />
      <BranchBar
        extra={(branchId) => (
          <>
            <DepartmentFilter
              branchId={branchId}
              value={department.of(branchId)}
              onChange={(id) => department.set(branchId, id)}
            />
            <div className="w-36">
              <Field label="Status">
                {(f) => (
                  <Select {...f} value={status} onChange={(e) => setStatus(e.target.value)}>
                    <option value="active">Working</option>
                    <option value="left">Left</option>
                    <option value="all">All</option>
                  </Select>
                )}
              </Field>
            </div>
            <div className="w-64">
              <Field label="Search">
                {(f) => (
                  <Input
                    {...f}
                    placeholder="Name, number or designation"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                )}
              </Field>
            </div>
            {access.has('employee:manage') && (
              <Button onClick={() => setAdding(branchId)}>Add employee</Button>
            )}
          </>
        )}
      >
        {(branchId) => (
          <>
            <EmployeeList
              branchId={branchId}
              departmentId={department.of(branchId)}
              status={status}
              search={search}
            />
            <ExpiringCredentials branchId={branchId} />
            {adding === branchId && <EmployeeDialog branchId={branchId} onClose={() => setAdding(null)} />}
          </>
        )}
      </BranchBar>
    </>
  );
}

function EmployeeList({
  branchId,
  departmentId,
  status,
  search,
}: {
  branchId: string;
  departmentId: string;
  status: string;
  search: string;
}) {
  const list = useEmployees({ branchId, departmentId: departmentId || undefined, status, search });
  return (
    <Card title="Staff">
      {list.isError && <Alert>{errorMessage(list.error)}</Alert>}
      {!list.data ? (
        !list.isError && <Loading />
      ) : (
        <Table
          rows={list.data.data}
          rowKey={(e) => e.id}
          empty="No employees match."
          columns={[
            { header: 'Number', cell: (e) => <span className="font-mono">{e.number}</span> },
            {
              header: 'Name',
              cell: (e) => (
                <Link to="/employees/$id" params={{ id: e.id }} className="text-teal-700 hover:underline">
                  {e.name}
                </Link>
              ),
            },
            { header: 'Designation', cell: (e) => e.designation },
            { header: 'Department', cell: (e) => e.department?.name ?? '—' },
            { header: 'Type', cell: (e) => EMPLOYMENT_TYPE[e.employmentType] },
            { header: 'Joined', cell: (e) => day(e.joinedOn) },
            {
              header: 'Login',
              cell: (e) => (e.membershipId ? <Badge tone="info">Staff user</Badge> : <Badge>No login</Badge>),
            },
            {
              header: 'Status',
              cell: (e) =>
                e.status === 'active' ? (
                  <Badge tone="success">Working</Badge>
                ) : (
                  <Badge>Left {day(e.leftOn)}</Badge>
                ),
            },
          ]}
        />
      )}
    </Card>
  );
}

/** Active registrations and licences of the branch's staff that expired or expire within the alert window (R15-61). */
function ExpiringCredentials({ branchId }: { branchId: string }) {
  const api = useApi();
  const q = useQuery({
    queryKey: ['employees', 'expiring', branchId],
    queryFn: () => api.get<{ data: Credential[] }>('/api/v1/employee-credentials/expiring', { branchId }),
  });
  if (q.isError) return <Alert>{errorMessage(q.error)}</Alert>;
  if (!q.data?.data.length) return null;
  return (
    <Card title="Registrations and licences expiring">
      <Table
        rows={q.data.data}
        rowKey={(c) => c.id}
        columns={[
          {
            header: 'Employee',
            cell: (c) => (
              <Link
                to="/employees/$id"
                params={{ id: c.employee.id }}
                className="text-teal-700 hover:underline"
              >
                {employeeLabel(c.employee)}
              </Link>
            ),
          },
          { header: 'Credential', cell: (c) => `${c.title}${c.number ? ` · ${c.number}` : ''}` },
          { header: 'Authority', cell: (c) => c.authority ?? '—' },
          { header: 'Expires', cell: (c) => day(c.expiresOn) },
          {
            header: 'State',
            cell: (c) => <Badge tone={CREDENTIAL_STATE[c.state][1]}>{CREDENTIAL_STATE[c.state][0]}</Badge>,
          },
        ]}
      />
    </Card>
  );
}

/** Adds an employee at a branch, or changes one. */
function EmployeeDialog({
  branchId,
  employee,
  onClose,
}: {
  branchId: string;
  employee?: Employee;
  onClose: () => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const own = !employee?.membershipId;
  const [withLogin, setWithLogin] = useState(false);
  const [v, setV] = useState({
    membershipId: '',
    fullName: employee && own ? employee.name : '',
    phone: (own && employee?.phone) || '',
    email: (own && employee?.email) || '',
    designation: employee?.designation ?? '',
    employmentType: employee?.employmentType ?? 'permanent',
    departmentId: employee?.department?.id ?? '',
    joinedOn: employee?.joinedOn ?? browserToday(),
    reportsTo: employee?.reportsTo?.id ?? '',
    bankAccount: '',
    bankIfsc: employee?.bank?.ifsc ?? '',
    bankName: employee?.bank?.name ?? '',
    emergencyContactName: employee?.emergencyContact.name ?? '',
    emergencyContactPhone: employee?.emergencyContact.phone ?? '',
  });
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));
  const branch = employee?.branch.id ?? branchId;
  const departments = useDepartments(branch);
  const colleagues = useEmployees({ branchId: branch });
  const users = useStaffUsers(!employee && access.has('user:view'));
  const opt = (s: string) => s.trim() || undefined;
  const orNull = (s: string) => s.trim() || null;
  return (
    <DialogForm
      title={employee ? `Change ${employee.name}` : 'Add an employee'}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        if (employee) {
          await api.patch<Employee>(
            `/api/v1/employees/${employee.id}`,
            {
              designation: v.designation,
              employmentType: v.employmentType,
              departmentId: orNull(v.departmentId),
              joinedOn: v.joinedOn,
              reportsTo: orNull(v.reportsTo),
              bankIfsc: orNull(v.bankIfsc),
              bankName: orNull(v.bankName),
              emergencyContactName: orNull(v.emergencyContactName),
              emergencyContactPhone: orNull(v.emergencyContactPhone),
              ...(v.bankAccount.trim() && { bankAccount: v.bankAccount.trim() }),
              ...(own && { fullName: v.fullName, phone: orNull(v.phone), email: orNull(v.email) }),
            },
            employee.version,
          );
        } else {
          await api.post<Employee>('/api/v1/employees', {
            ...(withLogin
              ? { membershipId: opt(v.membershipId) }
              : { fullName: v.fullName, phone: opt(v.phone), email: opt(v.email) }),
            branchId,
            designation: v.designation,
            employmentType: v.employmentType,
            joinedOn: v.joinedOn,
            departmentId: opt(v.departmentId),
            reportsTo: opt(v.reportsTo),
            bankAccount: opt(v.bankAccount),
            bankIfsc: opt(v.bankIfsc),
            bankName: opt(v.bankName),
            emergencyContactName: opt(v.emergencyContactName),
            emergencyContactPhone: opt(v.emergencyContactPhone),
          });
        }
        await qc.invalidateQueries({ queryKey: ['employees'] });
        onClose();
      }}
    >
      {(errors) => (
        <div className="grid gap-4 sm:grid-cols-2">
          {!employee && (
            <fieldset className="sm:col-span-2">
              <legend className="mb-2 text-sm font-medium text-slate-700">Login</legend>
              <div className="flex flex-wrap gap-4 text-sm">
                <label className="flex items-center gap-2">
                  <input type="radio" checked={!withLogin} onChange={() => setWithLogin(false)} />
                  No login (for example housekeeping staff)
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" checked={withLogin} onChange={() => setWithLogin(true)} />
                  Staff user with a login
                </label>
              </div>
            </fieldset>
          )}
          {!employee && withLogin ? (
            <div className="sm:col-span-2">
              <Field
                label="Staff user"
                error={errors.membershipId ?? (users.isError ? errorMessage(users.error) : undefined)}
                hint="Their name, email and phone come from their login."
              >
                {(f) => (
                  <Select
                    {...f}
                    value={v.membershipId}
                    onChange={(e) => set({ membershipId: e.target.value })}
                  >
                    <option value="">Choose a staff user</option>
                    {(users.data?.data ?? []).map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} · {u.email}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          ) : own ? (
            <>
              <div className="sm:col-span-2">
                <Field label="Full name" error={errors.fullName}>
                  {(f) => (
                    <Input {...f} value={v.fullName} onChange={(e) => set({ fullName: e.target.value })} />
                  )}
                </Field>
              </div>
              <Field label="Phone" error={errors.phone} hint="International format, e.g. +919876543210">
                {(f) => <Input {...f} value={v.phone} onChange={(e) => set({ phone: e.target.value })} />}
              </Field>
              <Field label="Email" error={errors.email}>
                {(f) => (
                  <Input
                    {...f}
                    type="email"
                    value={v.email}
                    onChange={(e) => set({ email: e.target.value })}
                  />
                )}
              </Field>
            </>
          ) : null}
          <Field label="Designation" error={errors.designation}>
            {(f) => (
              <Input {...f} value={v.designation} onChange={(e) => set({ designation: e.target.value })} />
            )}
          </Field>
          <Field label="Employment type" error={errors.employmentType}>
            {(f) => (
              <Select
                {...f}
                value={v.employmentType}
                onChange={(e) => set({ employmentType: e.target.value as Employee['employmentType'] })}
              >
                {EMPLOYMENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {EMPLOYMENT_TYPE[t]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Department (optional)" error={errors.departmentId}>
            {(f) => (
              <Select {...f} value={v.departmentId} onChange={(e) => set({ departmentId: e.target.value })}>
                <option value="">None</option>
                {(departments.data?.data ?? [])
                  .filter((d) => d.isActive || d.id === v.departmentId)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label="Joined on" error={errors.joinedOn}>
            {(f) => (
              <Input
                {...f}
                type="date"
                value={v.joinedOn}
                onChange={(e) => set({ joinedOn: e.target.value })}
              />
            )}
          </Field>
          <div className="sm:col-span-2">
            <Field label="Reports to (optional)" error={errors.reportsTo}>
              {(f) => (
                <Select {...f} value={v.reportsTo} onChange={(e) => set({ reportsTo: e.target.value })}>
                  <option value="">No one</option>
                  {(colleagues.data?.data ?? [])
                    .filter((c) => c.id !== employee?.id)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {employeeLabel(c)} · {c.designation}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
          </div>
          <Field
            label="Bank account number"
            error={errors.bankAccount}
            hint={
              employee?.bank
                ? `Leave empty to keep •••• ${employee.bank.accountLast4}.`
                : 'Stored encrypted; only the last four digits are shown.'
            }
          >
            {(f) => (
              <Input
                {...f}
                inputMode="numeric"
                autoComplete="off"
                value={v.bankAccount}
                onChange={(e) => set({ bankAccount: e.target.value.replace(/\D/g, '') })}
              />
            )}
          </Field>
          <Field label="IFSC" error={errors.bankIfsc}>
            {(f) => (
              <Input
                {...f}
                value={v.bankIfsc}
                onChange={(e) => set({ bankIfsc: e.target.value.toUpperCase() })}
              />
            )}
          </Field>
          <div className="sm:col-span-2">
            <Field label="Bank name" error={errors.bankName}>
              {(f) => <Input {...f} value={v.bankName} onChange={(e) => set({ bankName: e.target.value })} />}
            </Field>
          </div>
          <Field label="Emergency contact" error={errors.emergencyContactName}>
            {(f) => (
              <Input
                {...f}
                value={v.emergencyContactName}
                onChange={(e) => set({ emergencyContactName: e.target.value })}
              />
            )}
          </Field>
          <Field label="Emergency contact phone" error={errors.emergencyContactPhone}>
            {(f) => (
              <Input
                {...f}
                value={v.emergencyContactPhone}
                onChange={(e) => set({ emergencyContactPhone: e.target.value })}
              />
            )}
          </Field>
        </div>
      )}
    </DialogForm>
  );
}

type EmployeeDetail = { employee: Employee; credentials: Credential[] };

/** One employee: details, registrations and licences, leave balances and (for payroll staff) the pay structure. */
export function EmployeePage({ id }: { id: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const manage = access.has('employee:manage');
  const [dialog, setDialog] = useState<
    | { kind: 'edit' }
    | { kind: 'leaving' }
    | { kind: 'link' }
    | { kind: 'credential'; credential?: Credential }
    | null
  >(null);
  const q = useQuery({
    queryKey: ['employees', 'detail', id],
    queryFn: () => api.get<EmployeeDetail>(`/api/v1/employees/${id}`),
  });
  const close = () => setDialog(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['employees'] });
  if (q.isError) return <Alert>{errorMessage(q.error)}</Alert>;
  if (!q.data) return <Loading />;
  const { employee: e, credentials } = q.data;
  const working = e.status === 'active';
  return (
    <>
      <PageHeader
        title={`${e.name} · ${e.number}`}
        description={`${e.designation} · ${e.department?.name ?? e.branch.name}`}
        actions={
          <span className="flex flex-wrap items-center gap-2">
            {working ? <Badge tone="success">Working</Badge> : <Badge>Left {day(e.leftOn)}</Badge>}
            {manage && (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'edit' })}>
                Change details
              </Button>
            )}
            {manage && !e.membershipId && (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'link' })}>
                Link a login
              </Button>
            )}
            {manage && working && (
              <Button variant="secondary" onClick={() => setDialog({ kind: 'leaving' })}>
                Record leaving
              </Button>
            )}
          </span>
        }
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Details">
          <DescriptionList
            items={[
              ['Branch', e.branch.name],
              ['Department', e.department?.name ?? null],
              ['Employment type', EMPLOYMENT_TYPE[e.employmentType]],
              ['Joined', day(e.joinedOn)],
              ...(e.leftOn
                ? ([['Left', `${day(e.leftOn)} · ${e.leavingReason ?? ''}`]] as [string, string][])
                : []),
              ['Reports to', e.reportsTo ? employeeLabel(e.reportsTo) : null],
              ['Login', e.membershipId ? 'Staff user (name and contact from the login)' : 'No login'],
              ['Email', e.email],
              ['Phone', e.phone],
              [
                'Bank account',
                e.bank
                  ? [`•••• ${e.bank.accountLast4}`, e.bank.ifsc, e.bank.name].filter(Boolean).join(' · ')
                  : null,
              ],
              [
                'Emergency contact',
                [e.emergencyContact.name, e.emergencyContact.phone].filter(Boolean).join(' · ') || null,
              ],
            ]}
          />
        </Card>
        <Card
          title="Registrations and licences"
          actions={
            manage ? (
              <Button variant="secondary" className={small} onClick={() => setDialog({ kind: 'credential' })}>
                Add
              </Button>
            ) : undefined
          }
        >
          <Table
            rows={credentials}
            rowKey={(c) => c.id}
            empty="None recorded."
            columns={[
              {
                header: 'Credential',
                cell: (c) => (
                  <span>
                    {c.title}
                    <span className="block text-xs text-slate-500">
                      {[CREDENTIAL_KIND[c.kind], c.number, c.authority].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                ),
              },
              { header: 'Expires', cell: (c) => day(c.expiresOn) },
              {
                header: 'State',
                cell: (c) => (
                  <Badge tone={CREDENTIAL_STATE[c.state][1]}>{CREDENTIAL_STATE[c.state][0]}</Badge>
                ),
              },
              {
                header: '',
                cell: (c) =>
                  manage && (
                    <Button
                      variant="secondary"
                      className={small}
                      onClick={() => setDialog({ kind: 'credential', credential: c })}
                    >
                      Change
                    </Button>
                  ),
              },
            ]}
          />
        </Card>
        <LeaveBalancesCard employee={e} />
        {access.has('payroll:view') && <PayStructureCard employee={e} />}
      </div>
      {dialog?.kind === 'edit' && <EmployeeDialog branchId={e.branch.id} employee={e} onClose={close} />}
      {dialog?.kind === 'credential' && (
        <CredentialDialog employee={e} credential={dialog.credential} onClose={close} onDone={refresh} />
      )}
      {dialog?.kind === 'link' && <LinkDialog employee={e} onClose={close} onDone={refresh} />}
      {dialog?.kind === 'leaving' && <LeavingDialog employee={e} onClose={close} onDone={refresh} />}
    </>
  );
}

function LeavingDialog({
  employee,
  onClose,
  onDone,
}: {
  employee: Employee;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [leftOn, setLeftOn] = useState(browserToday());
  const [reason, setReason] = useState('');
  return (
    <DialogForm
      title={`Record leaving: ${employee.name}`}
      action="Record leaving"
      disabled={reason.trim().length < 3 || !leftOn}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(
          `/api/v1/employees/${employee.id}/leaving`,
          { leftOn, reason: reason.trim() },
          { version: employee.version },
        );
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Last working day" error={errors.leftOn}>
            {(f) => <Input {...f} type="date" value={leftOn} onChange={(e) => setLeftOn(e.target.value)} />}
          </Field>
          <Field label="Reason" error={errors.reason}>
            {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

function LinkDialog({
  employee,
  onClose,
  onDone,
}: {
  employee: Employee;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const users = useStaffUsers(true);
  const [membershipId, setMembershipId] = useState('');
  return (
    <DialogForm
      title={`Link a login: ${employee.name}`}
      action="Link"
      disabled={!membershipId}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(
          `/api/v1/employees/${employee.id}/link`,
          { membershipId },
          { version: employee.version },
        );
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <Field
          label="Staff user"
          error={errors.membershipId ?? (users.isError ? errorMessage(users.error) : undefined)}
          hint="Invite the person as a user first. Their name and contact details then come from the login."
        >
          {(f) => (
            <Select {...f} value={membershipId} onChange={(e) => setMembershipId(e.target.value)}>
              <option value="">Choose a staff user</option>
              {(users.data?.data ?? []).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} · {u.email}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </DialogForm>
  );
}

function CredentialDialog({
  employee,
  credential: c,
  onClose,
  onDone,
}: {
  employee: Employee;
  credential?: Credential;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [v, setV] = useState({
    kind: c?.kind ?? 'registration',
    title: c?.title ?? '',
    number: c?.number ?? '',
    authority: c?.authority ?? '',
    issuedOn: c?.issuedOn ?? '',
    expiresOn: c?.expiresOn ?? '',
    isActive: c?.isActive ?? true,
  });
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));
  return (
    <DialogForm
      title={c ? `Change ${c.title}` : `Add a registration or licence: ${employee.name}`}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        if (c)
          await api.patch(
            `/api/v1/employee-credentials/${c.id}`,
            {
              kind: v.kind,
              title: v.title,
              number: v.number.trim() || null,
              authority: v.authority.trim() || null,
              issuedOn: v.issuedOn || null,
              expiresOn: v.expiresOn || null,
              isActive: v.isActive,
            },
            c.version,
          );
        else
          await api.post(`/api/v1/employees/${employee.id}/credentials`, {
            kind: v.kind,
            title: v.title,
            number: v.number.trim() || undefined,
            authority: v.authority.trim() || undefined,
            issuedOn: v.issuedOn || undefined,
            expiresOn: v.expiresOn || undefined,
          });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Kind" error={errors.kind}>
            {(f) => (
              <Select
                {...f}
                value={v.kind}
                onChange={(e) => set({ kind: e.target.value as Credential['kind'] })}
              >
                {CREDENTIAL_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {CREDENTIAL_KIND[k]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Title" error={errors.title} hint="For example Nursing registration">
            {(f) => <Input {...f} value={v.title} onChange={(e) => set({ title: e.target.value })} />}
          </Field>
          <Field label="Number" error={errors.number}>
            {(f) => <Input {...f} value={v.number} onChange={(e) => set({ number: e.target.value })} />}
          </Field>
          <Field label="Issued by" error={errors.authority}>
            {(f) => <Input {...f} value={v.authority} onChange={(e) => set({ authority: e.target.value })} />}
          </Field>
          <Field label="Issued on" error={errors.issuedOn}>
            {(f) => (
              <Input
                {...f}
                type="date"
                value={v.issuedOn}
                onChange={(e) => set({ issuedOn: e.target.value })}
              />
            )}
          </Field>
          <Field label="Expires on" error={errors.expiresOn}>
            {(f) => (
              <Input
                {...f}
                type="date"
                value={v.expiresOn}
                onChange={(e) => set({ expiresOn: e.target.value })}
              />
            )}
          </Field>
          {c && (
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input
                type="checkbox"
                checked={v.isActive}
                onChange={(e) => set({ isActive: e.target.checked })}
              />
              Active (expiry alerts are sent for active credentials)
            </label>
          )}
        </div>
      )}
    </DialogForm>
  );
}

/** Calendar-year leave balances of an employee, with adjustments for opening balances and corrections (R15-64). */
function LeaveBalancesCard({ employee }: { employee: Employee }) {
  const api = useApi();
  const qc = useQueryClient();
  const access = useAccess();
  const [year, setYear] = useState(thisYear());
  const [adjusting, setAdjusting] = useState(false);
  const q = useQuery({
    queryKey: ['employees', 'leave-balances', employee.id, year],
    queryFn: () => api.get<LeaveBalances>(`/api/v1/employees/${employee.id}/leave-balances`, { year }),
  });
  const tracked = (q.data?.data ?? []).filter((b) => b.tracked);
  return (
    <Card
      title="Leave balances"
      actions={
        <span className="flex items-center gap-2">
          <Select
            aria-label="Leave year"
            className="w-24 py-1 text-xs"
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
          >
            {[thisYear() - 1, thisYear(), thisYear() + 1].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
          {access.has('attendance:manage') && tracked.length > 0 && (
            <Button variant="secondary" className={small} onClick={() => setAdjusting(true)}>
              Adjust
            </Button>
          )}
        </span>
      }
    >
      {q.isError && <Alert>{errorMessage(q.error)}</Alert>}
      {!q.data ? !q.isError && <Loading /> : <BalanceTable balances={q.data} />}
      {adjusting && (
        <DialogAdjustLeave
          employee={employee}
          year={year}
          types={tracked.map((b) => b.leaveType)}
          onClose={() => setAdjusting(false)}
          onDone={() => qc.invalidateQueries({ queryKey: ['employees', 'leave-balances', employee.id] })}
        />
      )}
    </Card>
  );
}

export function BalanceTable({ balances }: { balances: LeaveBalances }) {
  return (
    <Table
      rows={balances.data}
      rowKey={(b) => b.leaveType.id}
      empty="No leave types are set up."
      columns={[
        {
          header: 'Leave',
          cell: (b) => (
            <span>
              {b.leaveType.name} {!b.leaveType.isPaid && <Badge>Unpaid</Badge>}
            </span>
          ),
        },
        {
          header: 'Allowance',
          cell: (b) =>
            b.tracked
              ? [
                  `${b.entitled} a year`,
                  b.carried ? `+ ${b.carried} carried` : null,
                  b.adjusted ? `${b.adjusted > 0 ? '+' : '−'} ${Math.abs(b.adjusted)} adjusted` : null,
                ]
                  .filter(Boolean)
                  .join(' ')
              : 'No limit',
        },
        { header: 'Taken', cell: (b) => b.taken },
        { header: 'Pending', cell: (b) => b.pending },
        {
          header: 'Balance',
          cell: (b) => (b.tracked ? <span className="font-medium">{b.balance}</span> : '—'),
        },
      ]}
    />
  );
}

function DialogAdjustLeave({
  employee,
  year,
  types,
  onClose,
  onDone,
}: {
  employee: Employee;
  year: number;
  types: { id: string; name: string }[];
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [leaveTypeId, setLeaveTypeId] = useState(types[0]?.id ?? '');
  const [daysText, setDaysText] = useState('');
  const [reason, setReason] = useState('');
  const n = Number(daysText);
  return (
    <DialogForm
      title={`Adjust leave for ${year}: ${employee.name}`}
      action="Save"
      disabled={!leaveTypeId || !daysText || !Number.isFinite(n) || n === 0 || reason.trim().length < 3}
      onClose={onClose}
      onSubmit={async () => {
        await api.post(`/api/v1/employees/${employee.id}/leave-adjustments`, {
          leaveTypeId,
          year,
          days: n,
          reason: reason.trim(),
        });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <>
          <Field label="Leave type" error={errors.leaveTypeId}>
            {(f) => (
              <Select {...f} value={leaveTypeId} onChange={(e) => setLeaveTypeId(e.target.value)}>
                {types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Days" error={errors.days} hint="Whole or half days; a minus sign takes days away.">
            {(f) => (
              <Input
                {...f}
                inputMode="decimal"
                value={daysText}
                onChange={(e) => setDaysText(e.target.value.replace(/[^0-9.-]/g, ''))}
              />
            )}
          </Field>
          <Field
            label="Reason"
            error={errors.reason}
            hint="For example opening balance carried from the old system"
          >
            {(f) => <Input {...f} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </>
      )}
    </DialogForm>
  );
}

// ================================================================================================ set-up
/** HR set-up: shifts per branch, leave types and pay components. No statutory rule is included (P15-1). */
export function HrSetupPage() {
  const access = useAccess();
  return (
    <>
      <PageHeader
        title="HR set-up"
        description="Shifts for each branch, leave types and pay components. Nothing statutory is built in: enter your hospital's own rules."
      />
      <div className="grid gap-4">
        {access.has('roster:manage') ? (
          <ShiftsCard />
        ) : (
          <Alert tone="info">Shifts are shown to people who plan rosters.</Alert>
        )}
        <LeaveTypesCard />
        {access.has('payroll:view') ? (
          <PayComponentsCard />
        ) : (
          <Alert tone="info">Pay components are shown to payroll staff.</Alert>
        )}
      </div>
    </>
  );
}

function ShiftsCard() {
  const { branches, branchId, setBranchId } = useBranchChoice();
  const shifts = useShifts(branchId);
  const qc = useQueryClient();
  const [editing, setEditing] = useState<WorkShift | 'new' | null>(null);
  return (
    <Card
      title="Shifts"
      actions={
        branchId ? (
          <Button variant="secondary" className={small} onClick={() => setEditing('new')}>
            Add shift
          </Button>
        ) : undefined
      }
    >
      <div className="mb-4 w-56">
        <BranchPicker branches={branches} value={branchId} onChange={setBranchId} />
      </div>
      {shifts.isError && <Alert>{errorMessage(shifts.error)}</Alert>}
      {!shifts.data ? (
        !shifts.isError && branchId && <Loading />
      ) : (
        <Table
          rows={shifts.data.data}
          rowKey={(s) => s.id}
          empty="No shifts at this branch yet."
          columns={[
            { header: 'Code', cell: (s) => <span className="font-mono">{s.code}</span> },
            { header: 'Name', cell: (s) => s.name },
            {
              header: 'Hours',
              cell: (s) => `${s.startsAt}–${s.endsAt}${s.crossesMidnight ? ' (next day)' : ''}`,
            },
            { header: 'Length', cell: (s) => minutes(s.minutes) },
            { header: 'Late after', cell: (s) => `${s.lateGraceMinutes} min` },
            {
              header: 'Status',
              cell: (s) => (s.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>),
            },
            {
              header: '',
              cell: (s) => (
                <Button variant="secondary" className={small} onClick={() => setEditing(s)}>
                  Change
                </Button>
              ),
            },
          ]}
        />
      )}
      {editing && (
        <ShiftDialog
          branchId={branchId}
          shift={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onDone={() => qc.invalidateQueries({ queryKey: ['shifts'] })}
        />
      )}
    </Card>
  );
}

function ShiftDialog({
  branchId,
  shift,
  onClose,
  onDone,
}: {
  branchId: string;
  shift?: WorkShift;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [v, setV] = useState({
    code: shift?.code ?? '',
    name: shift?.name ?? '',
    startsAt: shift?.startsAt ?? '09:00',
    endsAt: shift?.endsAt ?? '17:00',
    lateGraceMinutes: String(shift?.lateGraceMinutes ?? 10),
    isActive: shift?.isActive ?? true,
  });
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));
  return (
    <DialogForm
      title={shift ? `Change shift ${shift.code}` : 'Add a shift'}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        const body = {
          code: v.code,
          name: v.name,
          startsAt: v.startsAt,
          endsAt: v.endsAt,
          lateGraceMinutes: Number(v.lateGraceMinutes || 0),
        };
        if (shift)
          await api.patch(`/api/v1/shifts/${shift.id}`, { ...body, isActive: v.isActive }, shift.version);
        else await api.post('/api/v1/shifts', { ...body, branchId });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Shift code" error={errors.code} hint="Up to 10 letters or digits, e.g. M or NIGHT">
            {(f) => (
              <Input {...f} value={v.code} onChange={(e) => set({ code: e.target.value.toUpperCase() })} />
            )}
          </Field>
          <Field label="Shift name" error={errors.name}>
            {(f) => <Input {...f} value={v.name} onChange={(e) => set({ name: e.target.value })} />}
          </Field>
          <Field label="Starts at" error={errors.startsAt}>
            {(f) => (
              <Input
                {...f}
                type="time"
                value={v.startsAt}
                onChange={(e) => set({ startsAt: e.target.value })}
              />
            )}
          </Field>
          <Field label="Ends at" error={errors.endsAt} hint="An end before the start is the next morning.">
            {(f) => (
              <Input {...f} type="time" value={v.endsAt} onChange={(e) => set({ endsAt: e.target.value })} />
            )}
          </Field>
          <Field label="Late after (minutes of grace)" error={errors.lateGraceMinutes}>
            {(f) => (
              <Input
                {...f}
                inputMode="numeric"
                value={v.lateGraceMinutes}
                onChange={(e) => set({ lateGraceMinutes: e.target.value.replace(/\D/g, '') })}
              />
            )}
          </Field>
          {shift && (
            <label className="flex items-center gap-2 self-end text-sm">
              <input
                type="checkbox"
                checked={v.isActive}
                onChange={(e) => set({ isActive: e.target.checked })}
              />
              Active
            </label>
          )}
        </div>
      )}
    </DialogForm>
  );
}

function LeaveTypesCard() {
  const access = useAccess();
  const types = useLeaveTypes();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<LeaveType | 'new' | null>(null);
  const configure = access.has('hr:configure');
  return (
    <Card
      title="Leave types"
      actions={
        configure ? (
          <Button variant="secondary" className={small} onClick={() => setEditing('new')}>
            Add leave type
          </Button>
        ) : undefined
      }
    >
      {types.isError && <Alert>{errorMessage(types.error)}</Alert>}
      {!types.data ? (
        !types.isError && <Loading />
      ) : (
        <Table
          rows={types.data.data}
          rowKey={(t) => t.id}
          empty="No leave types yet."
          columns={[
            { header: 'Code', cell: (t) => <span className="font-mono">{t.code}</span> },
            { header: 'Name', cell: (t) => t.name },
            {
              header: 'Days a year',
              cell: (t) =>
                t.yearlyDays > 0
                  ? `${t.yearlyDays}${t.prorated ? ' (prorated when joining or leaving)' : ''}`
                  : 'No balance kept',
            },
            {
              header: 'Carried forward up to',
              cell: (t) => (t.yearlyDays > 0 ? days(t.carryForwardMax) : '—'),
            },
            { header: 'Pay', cell: (t) => (t.isPaid ? 'Paid' : <Badge>Unpaid</Badge>) },
            {
              header: 'Status',
              cell: (t) => (t.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>),
            },
            {
              header: '',
              cell: (t) =>
                configure && (
                  <Button variant="secondary" className={small} onClick={() => setEditing(t)}>
                    Change
                  </Button>
                ),
            },
          ]}
        />
      )}
      {editing && (
        <LeaveTypeDialog
          type={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onDone={() => qc.invalidateQueries({ queryKey: ['leave-types'] })}
        />
      )}
    </Card>
  );
}

function LeaveTypeDialog({
  type,
  onClose,
  onDone,
}: {
  type?: LeaveType;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [v, setV] = useState({
    code: type?.code ?? '',
    name: type?.name ?? '',
    yearlyDays: String(type?.yearlyDays ?? ''),
    carryForwardMax: String(type?.carryForwardMax ?? 0),
    isPaid: type?.isPaid ?? true,
    prorated: type?.prorated ?? false,
    isActive: type?.isActive ?? true,
  });
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));
  const decimal = (s: string) => s.replace(/[^0-9.]/g, '');
  return (
    <DialogForm
      title={type ? `Change leave type ${type.code}` : 'Add a leave type'}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        const body = {
          code: v.code,
          name: v.name,
          yearlyDays: Number(v.yearlyDays || 0),
          carryForwardMax: Number(v.carryForwardMax || 0),
          isPaid: v.isPaid,
          prorated: v.prorated,
        };
        if (type)
          await api.patch(`/api/v1/leave-types/${type.id}`, { ...body, isActive: v.isActive }, type.version);
        else await api.post('/api/v1/leave-types', body);
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Leave code" error={errors.code} hint="For example CL, SL or LOP">
            {(f) => (
              <Input {...f} value={v.code} onChange={(e) => set({ code: e.target.value.toUpperCase() })} />
            )}
          </Field>
          <Field label="Leave name" error={errors.name}>
            {(f) => <Input {...f} value={v.name} onChange={(e) => set({ name: e.target.value })} />}
          </Field>
          <Field
            label="Days a year"
            error={errors.yearlyDays}
            hint="0 keeps no balance (for example unpaid leave)."
          >
            {(f) => (
              <Input
                {...f}
                inputMode="decimal"
                value={v.yearlyDays}
                onChange={(e) => set({ yearlyDays: decimal(e.target.value) })}
              />
            )}
          </Field>
          <Field label="Carry forward up to (days)" error={errors.carryForwardMax}>
            {(f) => (
              <Input
                {...f}
                inputMode="decimal"
                value={v.carryForwardMax}
                onChange={(e) => set({ carryForwardMax: decimal(e.target.value) })}
              />
            )}
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={v.isPaid} onChange={(e) => set({ isPaid: e.target.checked })} />
            Paid leave
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={v.prorated}
              onChange={(e) => set({ prorated: e.target.checked })}
            />
            Prorate in the year someone joins or leaves
          </label>
          {type && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={v.isActive}
                onChange={(e) => set({ isActive: e.target.checked })}
              />
              Active
            </label>
          )}
        </div>
      )}
    </DialogForm>
  );
}

function PayComponentsCard() {
  const access = useAccess();
  const components = usePayComponents();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<PayComponent | 'new' | null>(null);
  const configure = access.has('hr:configure');
  return (
    <Card
      title="Pay components"
      actions={
        configure ? (
          <Button variant="secondary" className={small} onClick={() => setEditing('new')}>
            Add pay component
          </Button>
        ) : undefined
      }
    >
      <p className="mb-4 text-sm text-slate-600">
        Earnings and deductions of your own. Statutory deductions such as PF, ESI, professional tax and TDS
        are not computed by the system; add them as components with the amounts your adviser gives you.
      </p>
      {components.isError && <Alert>{errorMessage(components.error)}</Alert>}
      {!components.data ? (
        !components.isError && <Loading />
      ) : (
        <Table
          rows={components.data.data}
          rowKey={(c) => c.id}
          empty="No pay components yet."
          columns={[
            { header: 'Code', cell: (c) => <span className="font-mono">{c.code}</span> },
            { header: 'Name', cell: (c) => c.name },
            {
              header: 'Kind',
              cell: (c) => (c.kind === 'earning' ? 'Earning' : <Badge tone="warning">Deduction</Badge>),
            },
            {
              header: 'Amount',
              cell: (c) =>
                c.calc === 'fixed'
                  ? 'Fixed monthly amount'
                  : `Percentage of ${c.percentOf.map((p) => p.code).join(' + ')}`,
            },
            { header: 'Loss of pay', cell: (c) => (c.prorated ? 'Reduced' : 'Not reduced') },
            { header: 'Order', cell: (c) => c.sortOrder },
            {
              header: 'Status',
              cell: (c) => (c.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>),
            },
            {
              header: '',
              cell: (c) =>
                configure && (
                  <Button variant="secondary" className={small} onClick={() => setEditing(c)}>
                    Change
                  </Button>
                ),
            },
          ]}
        />
      )}
      {editing && (
        <PayComponentDialog
          component={editing === 'new' ? undefined : editing}
          all={components.data?.data ?? []}
          onClose={() => setEditing(null)}
          onDone={() => qc.invalidateQueries({ queryKey: ['pay-components'] })}
        />
      )}
    </Card>
  );
}

function PayComponentDialog({
  component: c,
  all,
  onClose,
  onDone,
}: {
  component?: PayComponent;
  all: PayComponent[];
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const [v, setV] = useState({
    code: c?.code ?? '',
    name: c?.name ?? '',
    kind: c?.kind ?? 'earning',
    calc: c?.calc ?? 'fixed',
    percentOf: c?.percentOf.map((p) => p.id) ?? [],
    prorated: c?.prorated ?? true,
    sortOrder: String(c?.sortOrder ?? (all.length + 1) * 10),
    isActive: c?.isActive ?? true,
  });
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));
  const bases = all.filter((x) => x.calc === 'fixed' && x.isActive && x.id !== c?.id);
  return (
    <DialogForm
      title={c ? `Change pay component ${c.code}` : 'Add a pay component'}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        const body = {
          code: v.code,
          name: v.name,
          kind: v.kind,
          calc: v.calc,
          percentOf: v.calc === 'percent' ? v.percentOf : [],
          prorated: v.prorated,
          sortOrder: Number(v.sortOrder || 0),
        };
        if (c)
          await api.patch(`/api/v1/pay-components/${c.id}`, { ...body, isActive: v.isActive }, c.version);
        else await api.post('/api/v1/pay-components', body);
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Component code" error={errors.code} hint="For example BASIC, HRA or WELFARE">
            {(f) => (
              <Input {...f} value={v.code} onChange={(e) => set({ code: e.target.value.toUpperCase() })} />
            )}
          </Field>
          <Field label="Component name" error={errors.name}>
            {(f) => <Input {...f} value={v.name} onChange={(e) => set({ name: e.target.value })} />}
          </Field>
          <Field label="Kind" error={errors.kind}>
            {(f) => (
              <Select
                {...f}
                value={v.kind}
                onChange={(e) => set({ kind: e.target.value as PayComponent['kind'] })}
              >
                <option value="earning">Earning</option>
                <option value="deduction">Deduction</option>
              </Select>
            )}
          </Field>
          <Field label="Calculation" error={errors.calc}>
            {(f) => (
              <Select
                {...f}
                value={v.calc}
                onChange={(e) => set({ calc: e.target.value as PayComponent['calc'] })}
              >
                <option value="fixed">Fixed monthly amount</option>
                <option value="percent">Percentage of other components</option>
              </Select>
            )}
          </Field>
          {v.calc === 'percent' && (
            <fieldset className="sm:col-span-2">
              <legend className="mb-2 text-sm font-medium text-slate-700">Percentage of</legend>
              {bases.length ? (
                <div className="flex flex-wrap gap-4 text-sm">
                  {bases.map((b) => (
                    <label key={b.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={v.percentOf.includes(b.id)}
                        onChange={(e) =>
                          set({
                            percentOf: e.target.checked
                              ? [...v.percentOf, b.id]
                              : v.percentOf.filter((x) => x !== b.id),
                          })
                        }
                      />
                      {b.name} ({b.code})
                    </label>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-slate-500">Add a fixed component first.</p>
              )}
              {errors.percentOf && <p className="mt-1 text-sm text-red-700">{errors.percentOf}</p>}
            </fieldset>
          )}
          <Field label="Order on the payslip" error={errors.sortOrder}>
            {(f) => (
              <Input
                {...f}
                inputMode="numeric"
                value={v.sortOrder}
                onChange={(e) => set({ sortOrder: e.target.value.replace(/\D/g, '') })}
              />
            )}
          </Field>
          <div className="grid content-end gap-2 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={v.prorated}
                onChange={(e) => set({ prorated: e.target.checked })}
              />
              Reduced for loss-of-pay days
            </label>
            {c && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={v.isActive}
                  onChange={(e) => set({ isActive: e.target.checked })}
                />
                Active
              </label>
            )}
          </div>
        </div>
      )}
    </DialogForm>
  );
}

// ================================================================================================ rosters
/** Rosters (R15-62): a shift or a weekly off for each employee and day, planned a week at a time. */
export function RostersPage() {
  const department = useDepartmentFilter();
  const [week, setWeek] = useState(() => mondayOf(browserToday()));
  return (
    <>
      <PageHeader
        title="Rosters"
        description="Plan a shift or a weekly off for each employee, a week at a time. Nurse rosters are the rosters of the nursing departments. Late and overtime minutes in attendance follow the roster."
      />
      <BranchBar
        extra={(branchId) => (
          <>
            <DepartmentFilter
              branchId={branchId}
              value={department.of(branchId)}
              onChange={(id) => department.set(branchId, id)}
            />
            <DateInput label="Week starting" value={week} onChange={(d) => d && setWeek(mondayOf(d))} />
            <Button variant="secondary" onClick={() => setWeek(addDays(week, -7))}>
              Previous week
            </Button>
            <Button variant="secondary" onClick={() => setWeek(addDays(week, 7))}>
              Next week
            </Button>
          </>
        )}
      >
        {(branchId) => (
          <RosterGrid
            key={`${branchId}|${department.of(branchId)}|${week}`}
            branchId={branchId}
            departmentId={department.of(branchId)}
            from={week}
          />
        )}
      </BranchBar>
    </>
  );
}

const OFF = 'off';

function RosterGrid({
  branchId,
  departmentId,
  from,
}: {
  branchId: string;
  departmentId: string;
  from: string;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const dates = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const to = dates[dates.length - 1]!;
  const q = useQuery({
    queryKey: ['rosters', branchId, departmentId, from],
    queryFn: () =>
      api.get<Roster>('/api/v1/rosters', { branchId, departmentId: departmentId || undefined, from, to }),
  });
  const [cells, setCells] = useState<Record<string, string>>({});
  const [fill, setFill] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  if (q.isError) return <Alert>{errorMessage(q.error)}</Alert>;
  if (!q.data) return <Loading />;
  const { employees, shifts, entries } = q.data;
  const saved = new Map(
    entries.map((e) => [`${e.employeeId}|${e.date}`, e.weeklyOff ? OFF : (e.shift?.id ?? '')]),
  );
  const value = (k: string) => cells[k] ?? saved.get(k) ?? '';
  const changed = Object.entries(cells).filter(([k, v]) => v !== (saved.get(k) ?? ''));
  const usable = shifts.filter((s) => s.isActive);
  const fillEmpty = () => {
    const next = { ...cells };
    for (const e of employees)
      for (const d of dates) {
        const k = `${e.id}|${d}`;
        if (!value(k)) next[k] = isSunday(d) ? OFF : fill;
      }
    setCells(next);
  };
  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.put<{ saved: number; cleared: number }>('/api/v1/rosters', {
        entries: changed.map(([k, v]) => {
          const [employeeId, date] = k.split('|') as [string, string];
          return { employeeId, date, shiftId: v && v !== OFF ? v : null, weeklyOff: v === OFF };
        }),
      });
      await qc.invalidateQueries({ queryKey: ['rosters'] });
      setCells({});
      setMessage({ tone: 'success', text: `Roster saved: ${r.saved} days planned, ${r.cleared} cleared.` });
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card
      title={`Week of ${day(from)}`}
      actions={
        <Button busy={busy} disabled={!changed.length} onClick={() => void save()}>
          Save roster{changed.length ? ` (${changed.length})` : ''}
        </Button>
      }
    >
      {!usable.length && <Alert tone="info">Add shifts for this branch in HR set-up first.</Alert>}
      {usable.length > 0 && employees.length > 0 && (
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <div className="w-80">
            <Field label="Fill empty days with">
              {(f) => (
                <Select {...f} value={fill} onChange={(e) => setFill(e.target.value)}>
                  <option value="">Choose a shift</option>
                  {usable.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} · {s.name} ({s.startsAt}–{s.endsAt})
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Button variant="secondary" disabled={!fill} onClick={fillEmpty}>
            Fill (Sundays as weekly off)
          </Button>
        </div>
      )}
      {message && <Alert tone={message.tone === 'success' ? 'success' : 'error'}>{message.text}</Alert>}
      {!employees.length ? (
        <p className="py-6 text-center text-sm text-slate-500">No employees work here in this week.</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead>
              <tr>
                <th scope="col" className="px-2 py-2 text-left font-semibold text-slate-700">
                  Employee
                </th>
                {dates.map((d) => (
                  <th
                    key={d}
                    scope="col"
                    className={`px-2 py-2 text-left font-semibold ${isSunday(d) ? 'text-slate-500' : 'text-slate-700'}`}
                  >
                    {weekdayDay(d)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {employees.map((e) => (
                <tr key={e.id}>
                  <th scope="row" className="px-2 py-2 text-left font-normal text-slate-800">
                    {e.name}
                    <span className="block text-xs text-slate-500">
                      {e.number} · {e.designation}
                    </span>
                  </th>
                  {dates.map((d) => {
                    const k = `${e.id}|${d}`;
                    const edited = k in cells && cells[k] !== (saved.get(k) ?? '');
                    return (
                      <td key={d} className="px-1 py-1">
                        <Select
                          aria-label={`${e.name}, ${weekdayDay(d)}`}
                          className={`min-w-28 py-1 text-xs ${edited ? 'bg-amber-50' : ''}`}
                          value={value(k)}
                          onChange={(ev) => setCells({ ...cells, [k]: ev.target.value })}
                        >
                          <option value="">—</option>
                          <option value={OFF}>Weekly off</option>
                          {shifts
                            .filter((s) => s.isActive || s.id === value(k))
                            .map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.code}
                              </option>
                            ))}
                        </Select>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ================================================================================================ attendance
/** Attendance (R15-63): by hand for a day, a month's counts, and biometric or spreadsheet import. */
export function AttendancePage() {
  const department = useDepartmentFilter();
  const [tab, setTab] = useState<'day' | 'month' | 'import'>('day');
  return (
    <>
      <PageHeader
        title="Attendance"
        description="Mark attendance by hand or import a biometric export. Late and overtime minutes come from the roster. Attendance is final once the month's payroll is approved."
      />
      <BranchBar
        extra={(branchId) =>
          tab !== 'import' && (
            <DepartmentFilter
              branchId={branchId}
              value={department.of(branchId)}
              onChange={(id) => department.set(branchId, id)}
            />
          )
        }
      >
        {(branchId) => (
          <div>
            <Tabs
              tabs={[
                ['day', 'Day'],
                ['month', 'Month'],
                ['import', 'Import'],
              ]}
              value={tab}
              onChange={setTab}
            />
            {tab === 'day' && (
              <AttendanceDayView branchId={branchId} departmentId={department.of(branchId)} />
            )}
            {tab === 'month' && (
              <AttendanceMonthView branchId={branchId} departmentId={department.of(branchId)} />
            )}
            {tab === 'import' && <AttendanceImport branchId={branchId} />}
          </div>
        )}
      </BranchBar>
    </>
  );
}

type DayRow = AttendanceDay['data'][number];

function AttendanceDayView({ branchId, departmentId }: { branchId: string; departmentId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const tz = useBranchTimeZone(branchId);
  const [date, setDate] = useState(browserToday());
  const [marking, setMarking] = useState<DayRow | null>(null);
  const q = useQuery({
    queryKey: ['attendance', 'day', branchId, departmentId, date],
    queryFn: () =>
      api.get<AttendanceDay>('/api/v1/attendance/day', {
        branchId,
        departmentId: departmentId || undefined,
        date,
      }),
    enabled: !!date,
  });
  return (
    <Card
      title={`Attendance on ${day(date)}`}
      actions={<DateInput label="Date" value={date} onChange={setDate} />}
    >
      {q.isError && <Alert>{errorMessage(q.error)}</Alert>}
      {q.data?.locked && (
        <div className="mb-4">
          <Alert tone="info">Payroll for this month is approved, so its attendance is final.</Alert>
        </div>
      )}
      {!q.data ? (
        !q.isError && <Loading />
      ) : (
        <Table
          rows={q.data.data}
          rowKey={(r) => r.employee.id}
          empty="No employees work here on this day."
          columns={[
            {
              header: 'Employee',
              cell: (r) => (
                <span>
                  {r.employee.name}
                  <span className="block text-xs text-slate-500">
                    {r.employee.number} · {r.employee.designation}
                  </span>
                </span>
              ),
            },
            {
              header: 'Rostered',
              cell: (r) =>
                r.weeklyOff ? 'Weekly off' : r.rostered ? `${r.rostered.code} · ${r.rostered.name}` : '—',
            },
            {
              header: 'Leave',
              cell: (r) => (r.leave ? `${r.leave.type}${r.leave.halfDay ? ' (half day)' : ''}` : '—'),
            },
            {
              header: 'Status',
              cell: (r) =>
                r.entry ? (
                  <Badge tone={ATTENDANCE_STATUS[r.entry.status][1]}>
                    {ATTENDANCE_STATUS[r.entry.status][0]}
                  </Badge>
                ) : (
                  <span className="text-slate-500">Not marked</span>
                ),
            },
            { header: 'In', cell: (r) => hhmm(r.entry?.inAt ?? null, tz) || '—' },
            { header: 'Out', cell: (r) => hhmm(r.entry?.outAt ?? null, tz) || '—' },
            {
              header: 'Late',
              cell: (r) =>
                r.entry?.lateMinutes ? <Badge tone="warning">{minutes(r.entry.lateMinutes)}</Badge> : '—',
            },
            {
              header: 'Overtime',
              cell: (r) => (r.entry?.overtimeMinutes ? minutes(r.entry.overtimeMinutes) : '—'),
            },
            {
              header: 'Source',
              cell: (r) => (r.entry ? (r.entry.source === 'import' ? 'Imported' : 'By hand') : '—'),
            },
            {
              header: '',
              cell: (r) =>
                !q.data?.locked && (
                  <Button
                    variant="secondary"
                    className={small}
                    aria-label={`${r.entry ? 'Change' : 'Mark'} attendance of ${r.employee.name}`}
                    onClick={() => setMarking(r)}
                  >
                    {r.entry ? 'Change' : 'Mark'}
                  </Button>
                ),
            },
          ]}
        />
      )}
      {marking && (
        <AttendanceDialog
          row={marking}
          date={date}
          tz={tz}
          onClose={() => setMarking(null)}
          onDone={() => qc.invalidateQueries({ queryKey: ['attendance'] })}
        />
      )}
    </Card>
  );
}

function AttendanceDialog({
  row,
  date,
  tz,
  onClose,
  onDone,
}: {
  row: DayRow;
  date: string;
  tz: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const api = useApi();
  const entry = row.entry;
  const [status, setStatus] = useState<AttendanceStatus>(
    entry?.status ?? (row.leave && !row.leave.halfDay ? 'leave' : row.weeklyOff ? 'weekly_off' : 'present'),
  );
  const [inTime, setInTime] = useState(hhmm(entry?.inAt ?? null, tz));
  const [outTime, setOutTime] = useState(hhmm(entry?.outAt ?? null, tz));
  const [note, setNote] = useState(entry?.note ?? '');
  const timed = status === 'present' || status === 'half_day';
  return (
    <DialogForm
      title={`Attendance of ${row.employee.name} on ${day(date)}`}
      action="Save"
      onClose={onClose}
      onSubmit={async () => {
        if (entry)
          await api.patch(
            `/api/v1/attendance/${entry.id}`,
            {
              status,
              inTime: timed && inTime ? inTime : null,
              outTime: timed && outTime ? outTime : null,
              note: note.trim() || null,
            },
            entry.version,
          );
        else
          await api.post('/api/v1/attendance', {
            employeeId: row.employee.id,
            date,
            status,
            ...(timed && inTime && { inTime }),
            ...(timed && outTime && { outTime }),
            ...(note.trim() && { note: note.trim() }),
          });
        await onDone();
        onClose();
      }}
    >
      {(errors) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Status" error={errors.status}>
              {(f) => (
                <Select {...f} value={status} onChange={(e) => setStatus(e.target.value as AttendanceStatus)}>
                  {ATTENDANCE_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {ATTENDANCE_STATUS[s][0]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          {timed && (
            <>
              <Field label="In time" error={errors.inTime}>
                {(f) => (
                  <Input {...f} type="time" value={inTime} onChange={(e) => setInTime(e.target.value)} />
                )}
              </Field>
              <Field
                label="Out time"
                error={errors.outTime}
                hint="Before the in time means the next morning."
              >
                {(f) => (
                  <Input {...f} type="time" value={outTime} onChange={(e) => setOutTime(e.target.value)} />
                )}
              </Field>
            </>
          )}
          <div className="sm:col-span-2">
            <Field label="Note (optional)" error={errors.note}>
              {(f) => <Input {...f} value={note} onChange={(e) => setNote(e.target.value)} />}
            </Field>
          </div>
        </div>
      )}
    </DialogForm>
  );
}

function AttendanceMonthView({ branchId, departmentId }: { branchId: string; departmentId: string }) {
  const api = useApi();
  const [ym, setYm] = useState({ year: thisYear(), month: thisMonth() });
  const q = useQuery({
    queryKey: ['attendance', 'month', branchId, departmentId, ym.year, ym.month],
    queryFn: () =>
      api.get<AttendanceMonth>('/api/v1/attendance/month', {
        branchId,
        departmentId: departmentId || undefined,
        year: ym.year,
        month: ym.month,
      }),
  });
  return (
    <Card
      title={`Attendance in ${MONTHS[ym.month - 1]} ${ym.year}`}
      actions={
        <MonthPicker year={ym.year} month={ym.month} onChange={(year, month) => setYm({ year, month })} />
      }
    >
      {q.isError && <Alert>{errorMessage(q.error)}</Alert>}
      {!q.data ? (
        !q.isError && <Loading />
      ) : (
        <Table
          rows={q.data.data}
          rowKey={(r) => r.employee.id}
          empty="No employees worked here in this month."
          columns={[
            {
              header: 'Employee',
              cell: (r) => (
                <span>
                  {r.employee.name}
                  <span className="block text-xs text-slate-500">{r.employee.number}</span>
                </span>
              ),
            },
            { header: 'Present', cell: (r) => r.counts.present },
            { header: 'Half days', cell: (r) => r.counts.halfDay },
            { header: 'Absent', cell: (r) => r.counts.absent },
            { header: 'Leave', cell: (r) => r.counts.leave },
            { header: 'Weekly off', cell: (r) => r.counts.weeklyOff },
            { header: 'Holiday', cell: (r) => r.counts.holiday },
            { header: 'Not marked', cell: (r) => r.counts.unmarked },
            { header: 'Late days', cell: (r) => r.counts.lateDays },
            {
              header: 'Overtime',
              cell: (r) => (r.counts.overtimeMinutes ? minutes(r.counts.overtimeMinutes) : '—'),
            },
          ]}
        />
      )}
    </Card>
  );
}

function AttendanceImport({ branchId }: { branchId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const [csv, setCsv] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ created: number; updated: number } | null>(null);
  const [error, setError] = useState<{ text: string; lines: string[] } | null>(null);
  const rows = csv.split(/\r?\n/).filter((l) => l.trim()).length - 1;
  const run = async () => {
    setBusy(true);
    setResult(null);
    setError(null);
    try {
      setResult(
        await api.post<{ created: number; updated: number }>('/api/v1/attendance/import', { branchId, csv }),
      );
      await qc.invalidateQueries({ queryKey: ['attendance'] });
    } catch (err) {
      setError({
        text: errorMessage(err),
        lines: err instanceof ApiError ? (err.problem.errors ?? []).map((e) => e.message) : [],
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Import attendance">
      <div className="grid gap-4">
        <p className="text-sm text-slate-600">
          A CSV file from the biometric system or a spreadsheet. The first row names the columns{' '}
          <code>employee</code> (employee number), <code>date</code> (YYYY-MM-DD or DD/MM/YYYY),{' '}
          <code>status</code> (P, A, HD, L, WO or H) and, when known, <code>in</code> and <code>out</code>{' '}
          (HH:MM). Every row is checked first and nothing is saved while any row is wrong. A day already
          marked is replaced.
        </p>
        <Field label="CSV file">
          {(f) => (
            <Input
              {...f}
              type="file"
              accept=".csv,text/csv"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setCsv(await file.text());
                setResult(null);
                setError(null);
              }}
            />
          )}
        </Field>
        <Field
          label="Rows to import"
          hint="Paste rows here or check the file's contents. Header: employee,date,status,in,out"
        >
          {({ invalid: _invalid, ...f }) => (
            <textarea
              {...f}
              rows={8}
              className={textareaClass}
              value={csv}
              onChange={(e) => {
                setCsv(e.target.value);
                setResult(null);
              }}
            />
          )}
        </Field>
        <div>
          <Button busy={busy} disabled={rows < 1} onClick={() => void run()}>
            {rows > 0 ? `Import ${rows} ${rows === 1 ? 'row' : 'rows'}` : 'Import'}
          </Button>
        </div>
        {result && (
          <Alert tone="success">
            Attendance imported: {result.created} new and {result.updated} replaced{' '}
            {result.created + result.updated === 1 ? 'entry' : 'entries'}.
          </Alert>
        )}
        {error && (
          <Alert>
            {error.text}
            {error.lines.length > 0 && (
              <ul className="mt-2 list-disc pl-5">
                {error.lines.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            )}
          </Alert>
        )}
      </div>
    </Card>
  );
}

// ================================================================================================ leave
/** Leave requests (R15-64): approval by leave approvers and reporting managers; HR enters leave from paper forms. */
export function LeavePage() {
  const access = useAccess();
  const [status, setStatus] = useState('pending');
  const [entering, setEntering] = useState<string | null>(null);
  const approver = access.has('leave:approve');
  return (
    <>
      <PageHeader
        title="Leave"
        description="Leave requested by staff and leave entered by HR. Leave days are calendar days less rostered weekly offs; nobody approves their own leave."
      />
      <BranchBar
        extra={(branchId) => (
          <>
            {approver && (
              <div className="w-40">
                <Field label="Requests">
                  {(f) => (
                    <Select {...f} value={status} onChange={(e) => setStatus(e.target.value)}>
                      <option value="pending">Waiting for approval</option>
                      <option value="approved">Approved</option>
                      <option value="rejected">Rejected</option>
                      <option value="cancelled">Cancelled</option>
                      <option value="">All</option>
                    </Select>
                  )}
                </Field>
              </div>
            )}
            {access.has('attendance:manage') && (
              <Button onClick={() => setEntering(branchId)}>Enter leave</Button>
            )}
          </>
        )}
      >
        {(branchId) => (
          <>
            {approver ? (
              <LeaveRequests branchId={branchId} status={status} />
            ) : (
              <Alert tone="info">Leave you enter here waits for a leave approver.</Alert>
            )}
            {entering === branchId && (
              <EnterLeaveDialog branchId={branchId} onClose={() => setEntering(null)} />
            )}
          </>
        )}
      </BranchBar>
    </>
  );
}

/** Requests the caller may decide: as a leave approver over the employee, or as their reporting manager (M6). */
export function LeaveRequests({
  branchId,
  status,
  title = 'Leave requests',
  hideWhenEmpty = false,
}: {
  branchId: string;
  status: string;
  title?: string;
  hideWhenEmpty?: boolean;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const [acting, setActing] = useState<{ kind: 'reject' | 'cancel'; request: LeaveRequest } | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const q = useQuery({
    queryKey: ['leave-requests', branchId, status],
    queryFn: () =>
      api.get<{ data: LeaveRequest[] }>('/api/v1/leave-requests', { branchId, status: status || undefined }),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['leave-requests'] });
  if (hideWhenEmpty && !q.data?.data.length) return null;
  const approve = async (r: LeaveRequest) => {
    setBusy(r.id);
    setError('');
    try {
      await api.post(`/api/v1/leave-requests/${r.id}/approve`, {}, { version: r.version });
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  };
  return (
    <Card title={title}>
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {q.isError && <Alert>{errorMessage(q.error)}</Alert>}
      {!q.data ? (
        !q.isError && <Loading />
      ) : (
        <LeaveTable
          rows={q.data.data}
          actions={(r) => (
            <span className="flex flex-wrap gap-1">
              {r.status === 'pending' && (
                <>
                  <Button className={small} busy={busy === r.id} onClick={() => void approve(r)}>
                    Approve
                  </Button>
                  <Button
                    variant="secondary"
                    className={small}
                    onClick={() => setActing({ kind: 'reject', request: r })}
                  >
                    Reject
                  </Button>
                </>
              )}
              {(r.status === 'pending' || r.status === 'approved') && (
                <Button
                  variant="secondary"
                  className={small}
                  onClick={() => setActing({ kind: 'cancel', request: r })}
                >
                  Cancel
                </Button>
              )}
            </span>
          )}
        />
      )}
      <ReasonDialog
        title={
          acting
            ? `${acting.kind === 'reject' ? 'Reject' : 'Cancel'} leave of ${acting.request.employee.name}`
            : null
        }
        label={acting?.kind === 'reject' ? 'Reason for rejecting' : 'Reason for cancelling'}
        action={acting?.kind === 'reject' ? 'Reject' : 'Cancel leave'}
        danger
        onClose={() => setActing(null)}
        onSubmit={async (note) => {
          await api.post(
            `/api/v1/leave-requests/${acting!.request.id}/${acting!.kind}`,
            { note },
            { version: acting!.request.version },
          );
          await refresh();
        }}
      />
    </Card>
  );
}

export function LeaveTable({
  rows,
  actions,
  showEmployee = true,
}: {
  rows: LeaveRequest[];
  actions?: (r: LeaveRequest) => ReactNode;
  showEmployee?: boolean;
}) {
  return (
    <Table
      rows={rows}
      rowKey={(r) => r.id}
      empty="No leave requests."
      columns={[
        ...(showEmployee
          ? [
              {
                header: 'Employee',
                cell: (r: LeaveRequest) => (
                  <span>
                    {r.employee.name}
                    <span className="block text-xs text-slate-500">
                      {[r.employee.number, r.employee.department].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                ),
              },
            ]
          : []),
        {
          header: 'Leave',
          cell: (r) => (
            <span>
              {r.leaveType.name} {!r.leaveType.isPaid && <Badge>Unpaid</Badge>}
            </span>
          ),
        },
        {
          header: 'Dates',
          cell: (r) =>
            r.from === r.to
              ? `${day(r.from)}${r.halfDay ? ' (half day)' : ''}`
              : `${day(r.from)} – ${day(r.to)}`,
        },
        { header: 'Days', cell: (r) => r.days },
        { header: 'Reason', cell: (r) => r.reason },
        {
          header: 'Status',
          cell: (r) => (
            <span>
              <Badge tone={LEAVE_STATUS[r.status][1]}>{LEAVE_STATUS[r.status][0]}</Badge>
              {(r.decidedBy || r.decisionNote) && (
                <span className="mt-1 block text-xs text-slate-500">
                  {[r.decidedBy, r.decisionNote].filter(Boolean).join(': ')}
                </span>
              )}
            </span>
          ),
        },
        ...(actions ? [{ header: '', cell: actions }] : []),
      ]}
    />
  );
}

function EnterLeaveDialog({ branchId, onClose }: { branchId: string; onClose: () => void }) {
  const api = useApi();
  const qc = useQueryClient();
  const people = useEmployees({ branchId });
  const types = useLeaveTypes();
  const [v, setV] = useState({
    employeeId: '',
    leaveTypeId: '',
    from: browserToday(),
    to: browserToday(),
    halfDay: false,
    reason: '',
  });
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));
  const year = Number(v.from.slice(0, 4));
  const balances = useQuery({
    queryKey: ['employees', 'leave-balances', v.employeeId, year],
    queryFn: () => api.get<LeaveBalances>(`/api/v1/employees/${v.employeeId}/leave-balances`, { year }),
    enabled: !!v.employeeId && year > 1999,
  });
  const balance = balances.data?.data.find((b) => b.leaveType.id === v.leaveTypeId);
  return (
    <DialogForm
      title="Enter leave for an employee"
      action="Enter leave"
      disabled={!v.employeeId || !v.leaveTypeId || v.reason.trim().length < 3}
      onClose={onClose}
      onSubmit={async () => {
        await api.post('/api/v1/leave-requests', {
          employeeId: v.employeeId,
          leaveTypeId: v.leaveTypeId,
          from: v.from,
          to: v.halfDay ? v.from : v.to,
          halfDay: v.halfDay,
          reason: v.reason.trim(),
        });
        await qc.invalidateQueries({ queryKey: ['leave-requests'] });
        await qc.invalidateQueries({ queryKey: ['employees', 'leave-balances'] });
        onClose();
      }}
    >
      {(errors) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Employee" error={errors.employeeId}>
              {(f) => (
                <Select {...f} value={v.employeeId} onChange={(e) => set({ employeeId: e.target.value })}>
                  <option value="">Choose an employee</option>
                  {(people.data?.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {employeeLabel(p)} · {p.designation}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field
              label="Leave type"
              error={errors.leaveTypeId}
              hint={
                balance
                  ? balance.tracked
                    ? `Balance for ${year}: ${days(balance.balance)}, of which ${days(balance.pending)} requested and waiting.`
                    : 'This leave keeps no balance.'
                  : undefined
              }
            >
              {(f) => (
                <Select {...f} value={v.leaveTypeId} onChange={(e) => set({ leaveTypeId: e.target.value })}>
                  <option value="">Choose a leave type</option>
                  {(types.data?.data ?? [])
                    .filter((t) => t.isActive)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                        {t.isPaid ? '' : ' (unpaid)'}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
          </div>
          <Field label="From" error={errors.from}>
            {(f) => (
              <Input
                {...f}
                type="date"
                value={v.from}
                onChange={(e) =>
                  set({ from: e.target.value, to: v.to < e.target.value ? e.target.value : v.to })
                }
              />
            )}
          </Field>
          <Field label="To" error={errors.to}>
            {(f) => (
              <Input
                {...f}
                type="date"
                value={v.halfDay ? v.from : v.to}
                disabled={v.halfDay}
                onChange={(e) => set({ to: e.target.value })}
              />
            )}
          </Field>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input
              type="checkbox"
              checked={v.halfDay}
              onChange={(e) => set({ halfDay: e.target.checked, to: v.from })}
            />
            Half day (one day only)
          </label>
          <div className="sm:col-span-2">
            <Field label="Reason" error={errors.reason}>
              {(f) => <Input {...f} value={v.reason} onChange={(e) => set({ reason: e.target.value })} />}
            </Field>
          </div>
        </div>
      )}
    </DialogForm>
  );
}
