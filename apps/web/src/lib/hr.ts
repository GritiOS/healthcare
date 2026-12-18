import type {
  AttendanceStatus,
  Employee,
  EmploymentType,
  LeaveType,
  PayComponent,
  PayrollRun,
  WorkShift,
} from '@hms/contracts';
import {
  attendanceDaySchema,
  attendanceMonthSchema,
  credentialSchema,
  leaveBalancesSchema,
  myAttendanceSchema,
  myEmployeeSchema,
  myLeaveSchema,
  myPayslipsSchema,
  myRosterSchema,
  payrollRunDetailSchema,
  payStructureSchema,
  rosterSchema,
} from '@hms/contracts';
import { useApi } from '@hms/ui';
import { useQuery } from '@tanstack/react-query';
import type { z } from 'zod';

/** Shared types, labels and data hooks of the HR screens (Phase 15D, PHASE_15_HOSPITAL_OPERATIONS.md §13–§15). */

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
export type Credential = z.infer<typeof credentialSchema>;
export type Roster = z.infer<typeof rosterSchema>;
export type AttendanceDay = z.infer<typeof attendanceDaySchema>;
export type AttendanceMonth = z.infer<typeof attendanceMonthSchema>;
export type LeaveBalances = z.infer<typeof leaveBalancesSchema>;
export type PayStructure = z.infer<typeof payStructureSchema>;
export type PayrollRunDetail = z.infer<typeof payrollRunDetailSchema>;
export type MyEmployee = z.infer<typeof myEmployeeSchema>;
export type MyRoster = z.infer<typeof myRosterSchema>;
export type MyAttendance = z.infer<typeof myAttendanceSchema>;
export type MyLeave = z.infer<typeof myLeaveSchema>;
export type MyPayslips = z.infer<typeof myPayslipsSchema>;

export const EMPLOYMENT_TYPE: Record<EmploymentType, string> = {
  permanent: 'Permanent',
  contract: 'Contract',
  probation: 'Probation',
  trainee: 'Trainee',
  consultant: 'Consultant',
  part_time: 'Part time',
};

export const CREDENTIAL_KIND: Record<Credential['kind'], string> = {
  registration: 'Registration',
  licence: 'Licence',
  certification: 'Certification',
  other: 'Other',
};

export const CREDENTIAL_STATE: Record<Credential['state'], [string, Tone]> = {
  valid: ['Valid', 'success'],
  expiring: ['Expiring soon', 'warning'],
  expired: ['Expired', 'danger'],
  no_expiry: ['No expiry', 'neutral'],
  inactive: ['Inactive', 'neutral'],
};

export const ATTENDANCE_STATUS: Record<AttendanceStatus, [string, Tone]> = {
  present: ['Present', 'success'],
  absent: ['Absent', 'danger'],
  half_day: ['Half day', 'warning'],
  leave: ['Leave', 'info'],
  weekly_off: ['Weekly off', 'neutral'],
  holiday: ['Holiday', 'neutral'],
};

export const LEAVE_STATUS: Record<'pending' | 'approved' | 'rejected' | 'cancelled', [string, Tone]> = {
  pending: ['Pending', 'warning'],
  approved: ['Approved', 'success'],
  rejected: ['Rejected', 'danger'],
  cancelled: ['Cancelled', 'neutral'],
};

export const PAYROLL_STATUS: Record<PayrollRun['status'], [string, Tone]> = {
  draft: ['Draft', 'warning'],
  approved: ['Approved', 'success'],
  cancelled: ['Cancelled', 'neutral'],
};

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
export const period = (year: number, month: number) => `${MONTHS[month - 1]} ${year}`;

export const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const small = 'px-2 py-1 text-xs';
export const digits = (v: string) => v.replace(/\D/g, '');

/** A calendar date (YYYY-MM-DD) for people. */
export const day = (date: string | null | undefined) =>
  date
    ? new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', dateStyle: 'medium' }).format(
        new Date(`${date.slice(0, 10)}T00:00:00Z`),
      )
    : '—';
/** Short weekday and day of month, for roster columns. */
export const weekdayDay = (date: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric' }).format(
    new Date(`${date}T00:00:00Z`),
  );
export const isSunday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
/** Local HH:MM of an instant in a time zone. */
export const hhmm = (iso: string | null, tz: string) =>
  iso
    ? new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(iso))
    : '';
export const minutes = (n: number) =>
  n < 60 ? `${n} min` : n % 60 ? `${Math.floor(n / 60)} h ${n % 60} min` : `${n / 60} h`;
export const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** The Monday of the week holding `date`. */
export const mondayOf = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

/** The branch's time zone (setting `general.timeZone`); the browser's while it loads or when it cannot be read. */
export function useBranchTimeZone(branchId: string | undefined) {
  const api = useApi();
  const q = useQuery({
    queryKey: ['settings', 'branch', branchId, 'general.timeZone'],
    queryFn: () =>
      api.get<{ data: { key: string; value: unknown }[] }>('/api/v1/settings', {
        scopeType: 'branch',
        scopeId: branchId,
      }),
    enabled: !!branchId,
    staleTime: 300_000,
    retry: false,
  });
  const tz = q.data?.data.find((s) => s.key === 'general.timeZone')?.value;
  return typeof tz === 'string' && tz ? tz : LOCAL_TZ;
}

export function useEmployees(q: {
  branchId?: string;
  departmentId?: string;
  status?: string;
  search?: string;
}) {
  const api = useApi();
  return useQuery({
    queryKey: ['employees', 'list', q],
    queryFn: () =>
      api.get<{ data: Employee[] }>('/api/v1/employees', {
        branchId: q.branchId,
        departmentId: q.departmentId,
        status: q.status ?? 'active',
        q: q.search?.trim() || undefined,
      }),
    enabled: q.branchId !== '',
  });
}

export function useShifts(branchId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['shifts', branchId],
    queryFn: () => api.get<{ data: WorkShift[] }>('/api/v1/shifts', { branchId }),
    enabled: !!branchId && enabled,
  });
}

export function useLeaveTypes() {
  const api = useApi();
  return useQuery({
    queryKey: ['leave-types'],
    queryFn: () => api.get<{ data: LeaveType[] }>('/api/v1/leave-types'),
    staleTime: 30_000,
  });
}

export function usePayComponents(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ['pay-components'],
    queryFn: () => api.get<{ data: PayComponent[] }>('/api/v1/pay-components'),
    enabled,
    staleTime: 30_000,
  });
}

/** "₹" amounts typed by a person: digits with up to two decimals. */
export const moneyInput = (v: string) => v.replace(/[^0-9.]/g, '').replace(/(\.\d{0,2}).*$/, '$1');
/** Percentages typed by a person (up to two decimals) → basis points. */
export const toBasisPoints = (percent: string) => Math.round(Number(percent) * 100);
export const fromBasisPoints = (bp: number) => String(bp / 100);
