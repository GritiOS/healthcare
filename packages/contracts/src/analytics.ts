import { z } from 'zod';
import { emailSchema } from './common';

/** Phase 16A: management dashboard and scheduled reports (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §4–§5). */

const isoDate = z.iso.date();
const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;

export const ANALYTICS_SCOPES = ['organization', 'hospital', 'branch'] as const;
export type AnalyticsScope = (typeof ANALYTICS_SCOPES)[number];

const scopeFields = {
  scopeType: z.enum(ANALYTICS_SCOPES),
  /** The hospital or branch; the organization is the caller's own. */
  scopeId: z.uuid().optional(),
};
const scopeNeedsId = (v: { scopeType: AnalyticsScope; scopeId?: string }) =>
  v.scopeType === 'organization' || !!v.scopeId;

export const dashboardQuerySchema = z
  .object({ ...scopeFields, from: isoDate, to: isoDate, format: z.enum(['json', 'csv']).default('json') })
  .refine(scopeNeedsId, { path: ['scopeId'], message: 'Choose the hospital or branch.' })
  .refine((v) => v.to >= v.from, { path: ['to'], message: 'The end must be on or after the start.' })
  .refine((v) => days(v.from, v.to) <= 366, { path: ['to'], message: 'Choose at most 366 days.' });
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;

export const figuresSchema = z.object({
  activity: z.object({
    patientsRegistered: z.number().int(),
    opdVisits: z.number().int(),
    emergencyArrivals: z.number().int(),
    admissions: z.number().int(),
    discharges: z.number().int(),
    /** Of the discharges in the range. */
    averageStayDays: z.number().nullable(),
    bedOccupancyPercent: z.number().nullable(),
    surgeriesCompleted: z.number().int(),
  }),
  clinical: z.object({
    labResults: z.number().int(),
    /** Order to first verified result. */
    labMedianTurnaroundHours: z.number().nullable(),
    radiologyReports: z.number().int(),
    prescriptions: z.number().int(),
  }),
  money: z.object({
    /** Issued bills less credit notes issued in the range. */
    billedMinor: z.number().int(),
    /** Payments, advance deposits and payer settlements received, less refunds paid. */
    collectedMinor: z.number().int(),
    /** Current balances of the bills issued in the range. */
    patientDueMinor: z.number().int(),
    payerDueMinor: z.number().int(),
    pharmacySalesMinor: z.number().int(),
  }),
  staff: z.object({
    employeesWorking: z.number().int(),
    /** Present and half days over the working days marked. */
    attendanceRatePercent: z.number().nullable(),
    leaveDays: z.number(),
    /** Approved payroll runs of the months in the range; only with payroll access (HR-03). */
    payrollCostMinor: z.number().int().nullable(),
  }),
});
export type Figures = z.infer<typeof figuresSchema>;

const scopeRef = z.object({ type: z.enum(ANALYTICS_SCOPES), id: z.string(), name: z.string() });
export const dashboardSchema = z.object({
  scope: scopeRef,
  range: z.object({ from: z.string(), to: z.string(), days: z.number().int() }),
  previousRange: z.object({ from: z.string(), to: z.string() }),
  current: figuresSchema,
  previous: figuresSchema,
  trend: z.object({
    bucket: z.enum(['day', 'week']),
    points: z.array(
      z.object({
        date: z.string(),
        opdVisits: z.number().int(),
        admissions: z.number().int(),
        collectedMinor: z.number().int(),
      }),
    ),
  }),
  byDepartment: z.array(
    z.object({ id: z.string().nullable(), name: z.string(), billedMinor: z.number().int() }),
  ),
  /** Patient share as `self`; payer share by payer kind (insurer, tpa, corporate, government_scheme, other). */
  byPayer: z.array(z.object({ payer: z.string(), billedMinor: z.number().int() })),
  /** One row per hospital (organization scope) or branch (hospital scope). */
  comparison: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      opdVisits: z.number().int(),
      admissions: z.number().int(),
      billedMinor: z.number().int(),
      collectedMinor: z.number().int(),
    }),
  ),
});
export type Dashboard = z.infer<typeof dashboardSchema>;

// ------------------------------------------------------------------------------------------------ scheduled reports
export const REPORT_FREQUENCIES = ['daily', 'weekly', 'monthly'] as const;
export type ReportFrequency = (typeof REPORT_FREQUENCIES)[number];

export const reportScheduleInputSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    ...scopeFields,
    frequency: z.enum(REPORT_FREQUENCIES),
    recipients: z.array(emailSchema).min(1).max(20),
  })
  .refine(scopeNeedsId, { path: ['scopeId'], message: 'Choose the hospital or branch.' });
export type ReportScheduleInput = z.infer<typeof reportScheduleInputSchema>;
export const updateReportScheduleSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    frequency: z.enum(REPORT_FREQUENCIES),
    recipients: z.array(emailSchema).min(1).max(20),
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateReportScheduleInput = z.infer<typeof updateReportScheduleSchema>;
export const reportScheduleSchema = z.object({
  id: z.string(),
  name: z.string(),
  scope: scopeRef,
  frequency: z.enum(REPORT_FREQUENCIES),
  recipients: z.array(z.string()),
  isActive: z.boolean(),
  nextRunAt: z.string(),
  lastSentAt: z.string().nullable(),
  version: z.number().int(),
});
export type ReportSchedule = z.infer<typeof reportScheduleSchema>;
export const reportScheduleListSchema = z.object({ data: z.array(reportScheduleSchema) });
export const reportSendSchema = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  recipients: z.array(z.string()),
  sentAt: z.string(),
});
export const reportSendListSchema = z.object({ data: z.array(reportSendSchema) });
