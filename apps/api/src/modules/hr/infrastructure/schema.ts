import {
  bigint,
  boolean,
  date,
  integer,
  numeric,
  pgSchema,
  text,
  time,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AttendanceStatus, EmploymentType } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

/** Phase 15D HR (migration 0019). */
const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const day = (name: string) => date(name, { mode: 'string' });
const money = (name: string) => bigint(name, { mode: 'number' });
const days = (name: string) => numeric(name, { precision: 5, scale: 1, mode: 'number' });
const base = () => ({ id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });

export const employees = app.table('employees', {
  ...base(),
  number: text('number').notNull(),
  membershipId: uuid('membership_id'),
  fullName: text('full_name'),
  phone: text('phone'),
  email: text('email'),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  departmentId: uuid('department_id'),
  designation: text('designation').notNull(),
  employmentType: text('employment_type').$type<EmploymentType>().notNull(),
  joinedOn: day('joined_on').notNull(),
  leftOn: day('left_on'),
  leavingReason: text('leaving_reason'),
  reportsTo: uuid('reports_to'),
  bankAccountEnc: text('bank_account_enc'),
  bankAccountLast4: text('bank_account_last4'),
  bankIfsc: text('bank_ifsc'),
  bankName: text('bank_name'),
  emergencyContactName: text('emergency_contact_name'),
  emergencyContactPhone: text('emergency_contact_phone'),
  ...standardColumns(),
});
export type EmployeeRow = typeof employees.$inferSelect;

export const employeeCredentials = app.table('employee_credentials', {
  ...base(),
  employeeId: uuid('employee_id').notNull(),
  kind: text('kind').$type<'registration' | 'licence' | 'certification' | 'other'>().notNull(),
  title: text('title').notNull(),
  number: text('number'),
  authority: text('authority'),
  issuedOn: day('issued_on'),
  expiresOn: day('expires_on'),
  alertedFor: day('alerted_for'),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type CredentialRow = typeof employeeCredentials.$inferSelect;

export const shifts = app.table('shifts', {
  ...base(),
  branchId: uuid('branch_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  startsAt: time('starts_at').notNull(),
  endsAt: time('ends_at').notNull(),
  lateGraceMinutes: integer('late_grace_minutes').notNull().default(10),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type ShiftRow = typeof shifts.$inferSelect;

export const rosterEntries = app.table('roster_entries', {
  ...base(),
  employeeId: uuid('employee_id').notNull(),
  workDate: day('work_date').notNull(),
  shiftId: uuid('shift_id'),
  weeklyOff: boolean('weekly_off').notNull().default(false),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});
export type RosterRow = typeof rosterEntries.$inferSelect;

export const attendance = app.table('attendance', {
  ...base(),
  employeeId: uuid('employee_id').notNull(),
  workDate: day('work_date').notNull(),
  status: text('status').$type<AttendanceStatus>().notNull(),
  shiftId: uuid('shift_id'),
  inAt: ts('in_at'),
  outAt: ts('out_at'),
  lateMinutes: integer('late_minutes').notNull().default(0),
  overtimeMinutes: integer('overtime_minutes').notNull().default(0),
  source: text('source').$type<'manual' | 'import' | 'device'>().notNull(),
  note: text('note'),
  ...standardColumns(),
});
export type AttendanceRow = typeof attendance.$inferSelect;

export const leaveTypes = app.table('leave_types', {
  ...base(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  yearlyDays: days('yearly_days').notNull(),
  carryForwardMax: days('carry_forward_max').notNull().default(0),
  isPaid: boolean('is_paid').notNull().default(true),
  prorated: boolean('prorated').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type LeaveTypeRow = typeof leaveTypes.$inferSelect;

export const leaveAdjustments = app.table('leave_adjustments', {
  ...base(),
  employeeId: uuid('employee_id').notNull(),
  leaveTypeId: uuid('leave_type_id').notNull(),
  year: integer('year').notNull(),
  days: days('days').notNull(),
  reason: text('reason').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by').notNull(),
});

export type LeaveStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export const leaveRequests = app.table('leave_requests', {
  ...base(),
  employeeId: uuid('employee_id').notNull(),
  leaveTypeId: uuid('leave_type_id').notNull(),
  fromDate: day('from_date').notNull(),
  toDate: day('to_date').notNull(),
  halfDay: boolean('half_day').notNull().default(false),
  days: days('days').notNull(),
  reason: text('reason').notNull(),
  status: text('status').$type<LeaveStatus>().notNull().default('pending'),
  decidedAt: ts('decided_at'),
  decidedBy: uuid('decided_by'),
  decisionNote: text('decision_note'),
  ...standardColumns(),
});
export type LeaveRequestRow = typeof leaveRequests.$inferSelect;

export const payComponents = app.table('pay_components', {
  ...base(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind').$type<'earning' | 'deduction'>().notNull(),
  calc: text('calc').$type<'fixed' | 'percent'>().notNull(),
  percentOf: uuid('percent_of').array().notNull().default([]),
  prorated: boolean('prorated').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type PayComponentRow = typeof payComponents.$inferSelect;

export const employeePay = app.table('employee_pay', {
  ...base(),
  employeeId: uuid('employee_id').notNull(),
  componentId: uuid('component_id').notNull(),
  amountMinor: money('amount_minor'),
  rateBp: integer('rate_bp'),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type EmployeePayRow = typeof employeePay.$inferSelect;

export type PayrollStatus = 'draft' | 'approved' | 'cancelled';
export const payrollRuns = app.table('payroll_runs', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  year: integer('year').notNull(),
  month: integer('month').notNull(),
  status: text('status').$type<PayrollStatus>().notNull().default('draft'),
  employees: integer('employees').notNull().default(0),
  grossMinor: money('gross_minor').notNull().default(0),
  deductionsMinor: money('deductions_minor').notNull().default(0),
  netMinor: money('net_minor').notNull().default(0),
  computedAt: ts('computed_at'),
  computedBy: uuid('computed_by'),
  approvedAt: ts('approved_at'),
  approvedBy: uuid('approved_by'),
  cancelReason: text('cancel_reason'),
  ...standardColumns(),
});
export type PayrollRunRow = typeof payrollRuns.$inferSelect;

export const payrollAdjustments = app.table('payroll_adjustments', {
  ...base(),
  runId: uuid('run_id').notNull(),
  employeeId: uuid('employee_id').notNull(),
  kind: text('kind').$type<'earning' | 'deduction'>().notNull(),
  label: text('label').notNull(),
  amountMinor: money('amount_minor').notNull(),
  reason: text('reason').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by').notNull(),
});
export type PayrollAdjustmentRow = typeof payrollAdjustments.$inferSelect;

export const payslips = app.table('payslips', {
  ...base(),
  runId: uuid('run_id').notNull(),
  employeeId: uuid('employee_id').notNull(),
  employeeName: text('employee_name').notNull(),
  employeeNumber: text('employee_number').notNull(),
  designation: text('designation').notNull(),
  departmentName: text('department_name'),
  bankAccountLast4: text('bank_account_last4'),
  daysInMonth: integer('days_in_month').notNull(),
  paidDays: numeric('paid_days', { precision: 4, scale: 1, mode: 'number' }).notNull(),
  lopDays: numeric('lop_days', { precision: 4, scale: 1, mode: 'number' }).notNull(),
  grossMinor: money('gross_minor').notNull(),
  deductionsMinor: money('deductions_minor').notNull(),
  netMinor: money('net_minor').notNull(),
});
export type PayslipRow = typeof payslips.$inferSelect;

export const payslipLines = app.table('payslip_lines', {
  ...base(),
  payslipId: uuid('payslip_id').notNull(),
  lineNo: integer('line_no').notNull(),
  componentId: uuid('component_id'),
  adjustmentId: uuid('adjustment_id'),
  code: text('code'),
  name: text('name').notNull(),
  kind: text('kind').$type<'earning' | 'deduction'>().notNull(),
  amountMinor: money('amount_minor').notNull(),
});
export type PayslipLineRow = typeof payslipLines.$inferSelect;
