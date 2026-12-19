import { z } from 'zod';
import { emailSchema, phoneSchema, reasonSchema } from './common';

/** Phase 15D: HR (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md §13–§15). */

const isoDate = z.iso.date();
const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });
const money = z.number().int();
const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use HH:MM.');
const shortCode = (max: number) =>
  z
    .string()
    .trim()
    .toUpperCase()
    .regex(new RegExp(`^[A-Z0-9][A-Z0-9-]{0,${max - 1}}$`), `Use up to ${max} letters, digits or hyphens.`);
/** Days in half-day steps. */
const days = (min: number, max: number) =>
  z
    .number()
    .min(min)
    .max(max)
    .refine((v) => Number.isInteger(v * 2), 'Use whole or half days.');

// ------------------------------------------------------------------------------------------------ employees (R15-60)
export const EMPLOYMENT_TYPES = [
  'permanent',
  'contract',
  'probation',
  'trainee',
  'consultant',
  'part_time',
] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

const bankAccount = z
  .string()
  .trim()
  .regex(/^[0-9]{6,18}$/, 'Use 6–18 digits.');
const ifsc = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Use an 11-character IFSC.');
const employeeFields = {
  branchId: z.uuid(),
  departmentId: z.uuid().nullable(),
  designation: z.string().trim().min(2).max(80),
  employmentType: z.enum(EMPLOYMENT_TYPES),
  joinedOn: isoDate,
  reportsTo: z.uuid().nullable(),
  bankAccount: bankAccount.nullable(),
  bankIfsc: ifsc.nullable(),
  bankName: z.string().trim().min(2).max(100).nullable(),
  emergencyContactName: z.string().trim().min(2).max(120).nullable(),
  emergencyContactPhone: phoneSchema.nullable(),
};
/** Staff with a login are linked by membership (HR-01); others are given a name. */
export const createEmployeeSchema = z
  .object({
    membershipId: z.uuid().optional(),
    fullName: z.string().trim().min(2).max(120).optional(),
    phone: phoneSchema.optional(),
    email: emailSchema.optional(),
    branchId: employeeFields.branchId,
    designation: employeeFields.designation,
    employmentType: employeeFields.employmentType,
    joinedOn: employeeFields.joinedOn,
    departmentId: z.uuid().optional(),
    reportsTo: z.uuid().optional(),
    bankAccount: bankAccount.optional(),
    bankIfsc: ifsc.optional(),
    bankName: employeeFields.bankName.unwrap().optional(),
    emergencyContactName: employeeFields.emergencyContactName.unwrap().optional(),
    emergencyContactPhone: phoneSchema.optional(),
  })
  .refine((v) => !!v.membershipId !== !!v.fullName, {
    path: ['fullName'],
    message: 'Choose a staff user, or give the name of someone without a login.',
  })
  .refine((v) => !v.membershipId || (!v.phone && !v.email), {
    path: ['phone'],
    message: 'Contact details of staff users come from their login.',
  });
export type CreateEmployeeInput = z.infer<typeof createEmployeeSchema>;
export const updateEmployeeSchema = z
  .object({
    ...employeeFields,
    fullName: z.string().trim().min(2).max(120),
    phone: phoneSchema.nullable(),
    email: emailSchema.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateEmployeeInput = z.infer<typeof updateEmployeeSchema>;
export const employeeLeavingSchema = z.object({ leftOn: isoDate, reason: reasonSchema });
export const linkEmployeeSchema = z.object({ membershipId: z.uuid() });

export const employeeSchema = z.object({
  id: z.string(),
  number: z.string(),
  membershipId: z.string().nullable(),
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  branch: ref,
  department: ref.nullable(),
  designation: z.string(),
  employmentType: z.enum(EMPLOYMENT_TYPES),
  joinedOn: z.string(),
  leftOn: z.string().nullable(),
  leavingReason: z.string().nullable(),
  status: z.enum(['active', 'left']),
  reportsTo: z.object({ id: z.string(), number: z.string(), name: z.string() }).nullable(),
  /** Masked: only the last four digits (HR-03). */
  bank: z
    .object({ accountLast4: z.string(), ifsc: z.string().nullable(), name: z.string().nullable() })
    .nullable(),
  emergencyContact: z.object({ name: z.string().nullable(), phone: z.string().nullable() }),
  version: z.number().int(),
});
export type Employee = z.infer<typeof employeeSchema>;
export const employeeListQuerySchema = z.object({
  branchId: z.uuid().optional(),
  departmentId: z.uuid().optional(),
  status: z.enum(['active', 'left', 'all']).default('active'),
  q: z.string().trim().max(80).optional(),
});
export const employeeListSchema = z.object({ data: z.array(employeeSchema) });

// ------------------------------------------------------------------------------------------------ credentials (R15-61)
export const CREDENTIAL_KINDS = ['registration', 'licence', 'certification', 'other'] as const;
const credentialFields = {
  kind: z.enum(CREDENTIAL_KINDS),
  title: z.string().trim().min(2).max(120),
  number: text(60).nullable(),
  authority: z.string().trim().min(2).max(120).nullable(),
  issuedOn: isoDate.nullable(),
  expiresOn: isoDate.nullable(),
};
export const credentialInputSchema = z
  .object(credentialFields)
  .partial({ number: true, authority: true, issuedOn: true, expiresOn: true })
  .refine((v) => !v.issuedOn || !v.expiresOn || v.expiresOn >= v.issuedOn, {
    path: ['expiresOn'],
    message: 'The expiry must be after the issue date.',
  });
export type CredentialInput = z.infer<typeof credentialInputSchema>;
export const updateCredentialSchema = z
  .object({ ...credentialFields, isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateCredentialInput = z.infer<typeof updateCredentialSchema>;
export const credentialSchema = z.object({
  id: z.string(),
  employee: z.object({ id: z.string(), number: z.string(), name: z.string() }),
  kind: z.enum(CREDENTIAL_KINDS),
  title: z.string(),
  number: z.string().nullable(),
  authority: z.string().nullable(),
  issuedOn: z.string().nullable(),
  expiresOn: z.string().nullable(),
  /** `expiring` within the alert window (hr.credentialAlertDays). */
  state: z.enum(['valid', 'expiring', 'expired', 'no_expiry', 'inactive']),
  isActive: z.boolean(),
  version: z.number().int(),
});
export const credentialListSchema = z.object({ data: z.array(credentialSchema) });
export const expiringCredentialsQuerySchema = z.object({ branchId: z.uuid() });
export const employeeDetailSchema = z.object({
  employee: employeeSchema,
  credentials: z.array(credentialSchema),
});

// ------------------------------------------------------------------------------------------------ shifts and rosters (R15-62)
const shiftFields = {
  code: shortCode(10),
  name: z.string().trim().min(1).max(60),
  startsAt: hhmm,
  endsAt: hhmm,
  lateGraceMinutes: z.number().int().min(0).max(120),
};
export const shiftInputSchema = z
  .object({ branchId: z.uuid(), ...shiftFields })
  .partial({ lateGraceMinutes: true })
  .refine((v) => v.startsAt !== v.endsAt, {
    path: ['endsAt'],
    message: 'The shift must end at another time.',
  });
export type ShiftInput = z.infer<typeof shiftInputSchema>;
export const updateShiftSchema = z
  .object({ ...shiftFields, isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateShiftInput = z.infer<typeof updateShiftSchema>;
export const shiftSchema = z.object({
  id: z.string(),
  branchId: z.string(),
  code: z.string(),
  name: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  crossesMidnight: z.boolean(),
  minutes: z.number().int(),
  lateGraceMinutes: z.number().int(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type WorkShift = z.infer<typeof shiftSchema>;
export const shiftListQuerySchema = z.object({ branchId: z.uuid() });
export const shiftListSchema = z.object({ data: z.array(shiftSchema) });

export const rosterQuerySchema = z
  .object({ branchId: z.uuid(), departmentId: z.uuid().optional(), from: isoDate, to: isoDate })
  .refine((v) => v.to >= v.from, { path: ['to'], message: 'The end must be on or after the start.' })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 41, {
    path: ['to'],
    message: 'Show at most six weeks.',
  });
const rosterEntrySchema = z.object({
  employeeId: z.string(),
  date: z.string(),
  shift: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  weeklyOff: z.boolean(),
});
export const rosterSchema = z.object({
  employees: z.array(
    z.object({ id: z.string(), number: z.string(), name: z.string(), designation: z.string() }),
  ),
  shifts: z.array(shiftSchema),
  entries: z.array(rosterEntrySchema),
});
/** One cell: a shift, a weekly off, or neither (the entry is cleared). */
export const putRosterSchema = z.object({
  entries: z
    .array(
      z
        .object({
          employeeId: z.uuid(),
          date: isoDate,
          shiftId: z.uuid().nullable().optional(),
          weeklyOff: z.boolean().optional(),
        })
        .refine((v) => !(v.shiftId && v.weeklyOff), {
          path: ['weeklyOff'],
          message: 'A day is a shift or a weekly off.',
        }),
    )
    .min(1)
    .max(2000),
});
export type PutRosterInput = z.infer<typeof putRosterSchema>;
export const rosterResultSchema = z.object({ saved: z.number().int(), cleared: z.number().int() });

// ------------------------------------------------------------------------------------------------ attendance (R15-63)
export const ATTENDANCE_STATUSES = [
  'present',
  'absent',
  'half_day',
  'leave',
  'weekly_off',
  'holiday',
] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];
const attendanceFields = {
  status: z.enum(ATTENDANCE_STATUSES),
  /** Local times; an out time before the in time is the next morning. */
  inTime: hhmm.nullable(),
  outTime: hhmm.nullable(),
  note: z.string().trim().max(300).nullable(),
};
export const attendanceInputSchema = z
  .object({ employeeId: z.uuid(), date: isoDate, ...attendanceFields })
  .partial({ inTime: true, outTime: true, note: true });
export type AttendanceInput = z.infer<typeof attendanceInputSchema>;
export const updateAttendanceSchema = z
  .object(attendanceFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateAttendanceInput = z.infer<typeof updateAttendanceSchema>;
export const attendanceEntrySchema = z.object({
  id: z.string(),
  date: z.string(),
  status: z.enum(ATTENDANCE_STATUSES),
  shift: z.object({ id: z.string(), code: z.string() }).nullable(),
  inAt: z.string().nullable(),
  outAt: z.string().nullable(),
  lateMinutes: z.number().int(),
  overtimeMinutes: z.number().int(),
  source: z.enum(['manual', 'import', 'device']),
  note: z.string().nullable(),
  version: z.number().int(),
});
export type AttendanceEntry = z.infer<typeof attendanceEntrySchema>;
export const attendanceDayQuerySchema = z.object({
  branchId: z.uuid(),
  departmentId: z.uuid().optional(),
  date: isoDate,
});
export const attendanceDaySchema = z.object({
  date: z.string(),
  /** The month's payroll run is approved: entries are final. */
  locked: z.boolean(),
  data: z.array(
    z.object({
      employee: z.object({ id: z.string(), number: z.string(), name: z.string(), designation: z.string() }),
      rostered: z.object({ code: z.string(), name: z.string() }).nullable(),
      weeklyOff: z.boolean(),
      leave: z.object({ id: z.string(), type: z.string(), halfDay: z.boolean() }).nullable(),
      entry: attendanceEntrySchema.nullable(),
    }),
  ),
});
export const attendanceMonthQuerySchema = z.object({
  branchId: z.uuid(),
  departmentId: z.uuid().optional(),
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce.number().int().min(1).max(12),
});
const monthCounts = z.object({
  present: z.number(),
  absent: z.number(),
  halfDay: z.number(),
  leave: z.number(),
  weeklyOff: z.number(),
  holiday: z.number(),
  unmarked: z.number(),
  lateDays: z.number(),
  overtimeMinutes: z.number(),
});
export const attendanceMonthSchema = z.object({
  data: z.array(
    z.object({
      employee: z.object({ id: z.string(), number: z.string(), name: z.string() }),
      counts: monthCounts,
    }),
  ),
});
export const attendanceImportSchema = z.object({
  branchId: z.uuid(),
  /** CSV with a header: employee, date, status, in, out (biometric export, R15-63). */
  csv: z.string().min(1).max(1_000_000),
});
export const attendanceImportResultSchema = z.object({
  created: z.number().int(),
  updated: z.number().int(),
});
export const myAttendanceQuerySchema = attendanceMonthQuerySchema.pick({ year: true, month: true });
export const myAttendanceSchema = z.object({
  counts: monthCounts,
  data: z.array(attendanceEntrySchema),
});

// ------------------------------------------------------------------------------------------------ leave (R15-64)
const leaveTypeFields = {
  code: shortCode(10),
  name: z.string().trim().min(2).max(60),
  yearlyDays: days(0, 366),
  carryForwardMax: days(0, 366),
  isPaid: z.boolean(),
  /** Q-3: the yearly allowance is prorated by whole months for the year someone joins or leaves. */
  prorated: z.boolean(),
};
export const leaveTypeInputSchema = z
  .object(leaveTypeFields)
  .partial({ carryForwardMax: true, isPaid: true, prorated: true });
export type LeaveTypeInput = z.infer<typeof leaveTypeInputSchema>;
export const updateLeaveTypeSchema = z
  .object({ ...leaveTypeFields, isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateLeaveTypeInput = z.infer<typeof updateLeaveTypeSchema>;
export const leaveTypeSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  yearlyDays: z.number(),
  carryForwardMax: z.number(),
  isPaid: z.boolean(),
  prorated: z.boolean(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type LeaveType = z.infer<typeof leaveTypeSchema>;
export const leaveTypeListSchema = z.object({ data: z.array(leaveTypeSchema) });

export const LEAVE_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export const ownLeaveRequestInputSchema = z
  .object({
    leaveTypeId: z.uuid(),
    from: isoDate,
    to: isoDate,
    halfDay: z.boolean().default(false),
    reason: reasonSchema,
  })
  .refine((v) => v.to >= v.from, { path: ['to'], message: 'The last day must be on or after the first.' })
  .refine((v) => !v.halfDay || v.from === v.to, { path: ['halfDay'], message: 'A half day is one day.' });
export type OwnLeaveRequestInput = z.infer<typeof ownLeaveRequestInputSchema>;
export const leaveRequestInputSchema = z
  .object({
    employeeId: z.uuid(),
    leaveTypeId: z.uuid(),
    from: isoDate,
    to: isoDate,
    halfDay: z.boolean().default(false),
    reason: reasonSchema,
  })
  .refine((v) => v.to >= v.from, { path: ['to'], message: 'The last day must be on or after the first.' })
  .refine((v) => !v.halfDay || v.from === v.to, { path: ['halfDay'], message: 'A half day is one day.' });
export type LeaveRequestInput = z.infer<typeof leaveRequestInputSchema>;
export const leaveRequestSchema = z.object({
  id: z.string(),
  employee: z.object({
    id: z.string(),
    number: z.string(),
    name: z.string(),
    department: z.string().nullable(),
  }),
  leaveType: z.object({ id: z.string(), code: z.string(), name: z.string(), isPaid: z.boolean() }),
  from: z.string(),
  to: z.string(),
  halfDay: z.boolean(),
  days: z.number(),
  reason: z.string(),
  status: z.enum(LEAVE_STATUSES),
  decidedAt: z.string().nullable(),
  decidedBy: z.string().nullable(),
  decisionNote: z.string().nullable(),
  createdAt: z.string(),
  version: z.number().int(),
});
export type LeaveRequest = z.infer<typeof leaveRequestSchema>;
export const leaveRequestListQuerySchema = z.object({
  branchId: z.uuid(),
  status: z.enum(LEAVE_STATUSES).optional(),
  employeeId: z.uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export const leaveRequestListSchema = z.object({ data: z.array(leaveRequestSchema) });
export const leaveDecisionSchema = z.object({ note: reasonSchema.optional() });
export const leaveRejectSchema = z.object({ note: reasonSchema });
/** An approver cancelling a request gives the reason (m10). */
export const leaveCancelSchema = z.object({ note: reasonSchema });
export const leaveBalanceQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});
export const leaveBalanceSchema = z.object({
  leaveType: z.object({ id: z.string(), code: z.string(), name: z.string(), isPaid: z.boolean() }),
  /** False for types without a yearly allowance (for example unpaid leave): no balance is kept. */
  tracked: z.boolean(),
  entitled: z.number(),
  carried: z.number(),
  adjusted: z.number(),
  taken: z.number(),
  pending: z.number(),
  balance: z.number(),
});
export const leaveBalancesSchema = z.object({ year: z.number().int(), data: z.array(leaveBalanceSchema) });
export const leaveAdjustmentInputSchema = z.object({
  leaveTypeId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
  days: days(-366, 366).refine((v) => v !== 0, 'Use a non-zero number of days.'),
  reason: reasonSchema,
});
export type LeaveAdjustmentInput = z.infer<typeof leaveAdjustmentInputSchema>;
export const myLeaveSchema = z.object({
  balances: leaveBalancesSchema,
  requests: z.array(leaveRequestSchema),
  leaveTypes: z.array(leaveTypeSchema),
});

// ------------------------------------------------------------------------------------------------ payroll (R15-65, P15-1)
export const PAY_COMPONENT_KINDS = ['earning', 'deduction'] as const;
const payComponentFields = {
  code: shortCode(12),
  name: z.string().trim().min(2).max(60),
  kind: z.enum(PAY_COMPONENT_KINDS),
  calc: z.enum(['fixed', 'percent']),
  /** For a percentage: the fixed components it is a percentage of. */
  percentOf: z.array(z.uuid()).max(20),
  prorated: z.boolean(),
  sortOrder: z.number().int().min(0).max(1000),
};
export const payComponentInputSchema = z
  .object(payComponentFields)
  .partial({ percentOf: true, prorated: true, sortOrder: true })
  .refine((v) => (v.calc === 'percent') === (v.percentOf ?? []).length > 0, {
    path: ['percentOf'],
    message: 'A percentage names the components it is taken of; a fixed amount names none.',
  });
export type PayComponentInput = z.infer<typeof payComponentInputSchema>;
export const updatePayComponentSchema = z
  .object({ ...payComponentFields, isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdatePayComponentInput = z.infer<typeof updatePayComponentSchema>;
export const payComponentSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(PAY_COMPONENT_KINDS),
  calc: z.enum(['fixed', 'percent']),
  percentOf: z.array(z.object({ id: z.string(), code: z.string() })),
  prorated: z.boolean(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type PayComponent = z.infer<typeof payComponentSchema>;
export const payComponentListSchema = z.object({ data: z.array(payComponentSchema) });

export const payStructureSchema = z.object({
  employee: z.object({ id: z.string(), number: z.string(), name: z.string() }),
  lines: z.array(
    z.object({
      component: z.object({
        id: z.string(),
        code: z.string(),
        name: z.string(),
        kind: z.enum(PAY_COMPONENT_KINDS),
        calc: z.enum(['fixed', 'percent']),
      }),
      amountMinor: money.nullable(),
      rateBp: z.number().int().nullable(),
      /** The monthly amount for a full month. */
      monthlyMinor: money,
    }),
  ),
  grossMinor: money,
  deductionsMinor: money,
  netMinor: money,
});
export const putPayStructureSchema = z.object({
  lines: z
    .array(
      z
        .object({
          componentId: z.uuid(),
          amountMinor: z.number().int().min(0).max(100_000_000_000).optional(),
          rateBp: z.number().int().min(1).max(100_000).optional(),
        })
        .refine((v) => (v.amountMinor === undefined) !== (v.rateBp === undefined), {
          path: ['amountMinor'],
          message: 'Give an amount for a fixed component or a rate for a percentage.',
        }),
    )
    .max(50),
});
export type PutPayStructureInput = z.infer<typeof putPayStructureSchema>;

export const PAYROLL_STATUSES = ['draft', 'approved', 'cancelled'] as const;
export const payrollRunInputSchema = z.object({
  branchId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
});
export type PayrollRunInput = z.infer<typeof payrollRunInputSchema>;
export const payrollRunSchema = z.object({
  id: z.string(),
  number: z.string(),
  branch: ref,
  year: z.number().int(),
  month: z.number().int(),
  status: z.enum(PAYROLL_STATUSES),
  employees: z.number().int(),
  grossMinor: money,
  deductionsMinor: money,
  netMinor: money,
  computedAt: z.string().nullable(),
  approvedAt: z.string().nullable(),
  approvedBy: z.string().nullable(),
  cancelReason: z.string().nullable(),
  version: z.number().int(),
});
export type PayrollRun = z.infer<typeof payrollRunSchema>;
export const payrollRunListQuerySchema = z.object({
  branchId: z.uuid(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});
export const payrollRunListSchema = z.object({ data: z.array(payrollRunSchema) });
const payslipLineSchema = z.object({
  code: z.string().nullable(),
  name: z.string(),
  kind: z.enum(PAY_COMPONENT_KINDS),
  amountMinor: money,
  adjustment: z.boolean(),
});
export const payslipSchema = z.object({
  id: z.string(),
  runId: z.string(),
  runNumber: z.string(),
  year: z.number().int(),
  month: z.number().int(),
  status: z.enum(PAYROLL_STATUSES),
  employee: z.object({ id: z.string(), number: z.string(), name: z.string() }),
  designation: z.string(),
  department: z.string().nullable(),
  bankAccountLast4: z.string().nullable(),
  daysInMonth: z.number().int(),
  paidDays: z.number(),
  lopDays: z.number(),
  grossMinor: money,
  deductionsMinor: money,
  netMinor: money,
  lines: z.array(payslipLineSchema),
});
export type Payslip = z.infer<typeof payslipSchema>;
export const payrollAdjustmentInputSchema = z.object({
  employeeId: z.uuid(),
  kind: z.enum(PAY_COMPONENT_KINDS),
  label: z.string().trim().min(2).max(60),
  amountMinor: z.number().int().min(1).max(100_000_000_000),
  reason: reasonSchema,
});
export type PayrollAdjustmentInput = z.infer<typeof payrollAdjustmentInputSchema>;
export const payrollAdjustmentSchema = z.object({
  id: z.string(),
  employee: z.object({ id: z.string(), number: z.string(), name: z.string() }),
  kind: z.enum(PAY_COMPONENT_KINDS),
  label: z.string(),
  amountMinor: money,
  reason: z.string(),
});
export const payrollRunDetailSchema = z.object({
  run: payrollRunSchema,
  payslips: z.array(payslipSchema),
  adjustments: z.array(payrollAdjustmentSchema),
  /** Employees working at the branch in the month without a payslip in this run: no pay set, or paid by another run. */
  withoutPayslip: z.array(z.object({ id: z.string(), number: z.string(), name: z.string() })),
});
export const payrollCancelSchema = z.object({ reason: reasonSchema });
export const myPayslipsSchema = z.object({ data: z.array(payslipSchema.omit({ lines: true })) });
export const myEmployeeSchema = z.object({
  employee: employeeSchema.nullable(),
  credentials: z.array(credentialSchema),
});
export const myRosterQuerySchema = z
  .object({ from: isoDate, to: isoDate })
  .refine((v) => v.to >= v.from && (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 41, {
    path: ['to'],
    message: 'Show at most six weeks from the start.',
  });
export const myRosterSchema = z.object({ entries: z.array(rosterEntrySchema) });
