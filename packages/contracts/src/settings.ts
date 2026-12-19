import { z } from 'zod';
import { vitalRangesSchema } from './clinical';
import { DocumentType, NumberingFormat, numberingFormatSchema } from './master-data';

/** Default number formats per document type (Phase 06); organizations change them in Settings. */
const NUMBERING_DEFAULTS: [
  DocumentType,
  string,
  string,
  NumberingFormat['reset'],
  NumberingFormat['series'],
][] = [
  ['patient', 'patient IDs (UHID)', 'UHID{SEQ:7}', 'never', 'organization'],
  ['appointment', 'appointments', '{BRANCH}/AP/{YY}{MM}/{SEQ:5}', 'monthly', 'branch'],
  ['visit', 'visits', '{BRANCH}/OP/{YY}{MM}/{SEQ:5}', 'monthly', 'branch'],
  ['prescription', 'prescriptions', '{BRANCH}/RX/{YY}/{SEQ:6}', 'yearly', 'branch'],
  ['lab_order', 'lab orders', '{BRANCH}/LAB/{YY}{MM}/{SEQ:5}', 'monthly', 'branch'],
  ['service_order', 'radiology and procedure orders', '{BRANCH}/OR/{YY}{MM}/{SEQ:5}', 'monthly', 'branch'],
  ['specimen', 'lab specimens', '{BRANCH}/SP/{YY}{MM}/{SEQ:6}', 'monthly', 'branch'],
  ['bill', 'bills', '{HOSPITAL}/BL/{FY}/{SEQ:6}', 'financial_year', 'hospital'],
  ['receipt', 'receipts', '{HOSPITAL}/RC/{FY}/{SEQ:6}', 'financial_year', 'hospital'],
  ['credit_note', 'credit notes', '{HOSPITAL}/CN/{FY}/{SEQ:6}', 'financial_year', 'hospital'],
  ['refund', 'refunds', '{HOSPITAL}/RF/{FY}/{SEQ:6}', 'financial_year', 'hospital'],
  ['deposit', 'deposit receipts', '{HOSPITAL}/DP/{FY}/{SEQ:6}', 'financial_year', 'hospital'],
  ['pharmacy_bill', 'pharmacy bills', '{HOSPITAL}/PH/{FY}/{SEQ:6}', 'financial_year', 'hospital'],
  ['purchase_order', 'purchase orders', '{HOSPITAL}/PO/{FY}/{SEQ:5}', 'financial_year', 'hospital'],
  ['goods_receipt', 'goods receipts', '{HOSPITAL}/GRN/{FY}/{SEQ:5}', 'financial_year', 'hospital'],
  ['purchase_return', 'purchase returns', '{HOSPITAL}/PR/{FY}/{SEQ:5}', 'financial_year', 'hospital'],
  ['stock_adjustment', 'stock adjustments', '{HOSPITAL}/ADJ/{FY}/{SEQ:5}', 'financial_year', 'hospital'],
  ['admission', 'admissions', '{HOSPITAL}/IP/{FY}/{SEQ:5}', 'financial_year', 'hospital'],
  ['ward_supply', 'ward medicine supplies', '{HOSPITAL}/WS/{FY}/{SEQ:6}', 'financial_year', 'hospital'],
  ['preauth', 'pre-authorizations', '{HOSPITAL}/PA/{FY}/{SEQ:5}', 'financial_year', 'hospital'],
  ['claim', 'insurance claims', '{HOSPITAL}/CL/{FY}/{SEQ:5}', 'financial_year', 'hospital'],
  ['surgery', 'surgeries', '{HOSPITAL}/OT/{FY}/{SEQ:5}', 'financial_year', 'hospital'],
  ['ot_supply', 'OT consumable issues', '{HOSPITAL}/OTS/{FY}/{SEQ:6}', 'financial_year', 'hospital'],
  ['indent', 'store indents', '{HOSPITAL}/IND/{FY}/{SEQ:6}', 'financial_year', 'hospital'],
  ['stock_transfer', 'stock transfers', '{HOSPITAL}/STR/{FY}/{SEQ:5}', 'financial_year', 'hospital'],
  ['asset', 'assets', '{HOSPITAL}/AST/{SEQ:5}', 'never', 'hospital'],
  ['asset_ticket', 'breakdown tickets', '{HOSPITAL}/BRK/{FY}/{SEQ:5}', 'financial_year', 'hospital'],
  ['ambulance_trip', 'ambulance trips', '{HOSPITAL}/AMB/{FY}/{SEQ:5}', 'financial_year', 'hospital'],
  ['employee', 'employee numbers', 'EMP{SEQ:5}', 'never', 'organization'],
  ['payroll_run', 'payroll runs', '{BRANCH}/PAY/{FY}/{SEQ:3}', 'financial_year', 'branch'],
];

export const settingScopeTypeSchema = z.enum(['organization', 'hospital', 'branch']);
export type SettingScopeType = z.infer<typeof settingScopeTypeSchema>;

const isValidTimeZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export interface SettingDefinition<T extends z.ZodType = z.ZodType> {
  key: string;
  description: string;
  scopes: readonly SettingScopeType[];
  schema: T;
  defaultValue: z.infer<T>;
}

const define = <T extends z.ZodType>(d: SettingDefinition<T>): SettingDefinition<T> => d;

/**
 * Registry of tenant settings. Adding a key here is the only way to introduce a new setting.
 * Defaults are platform defaults; tenants override them per scope.
 */
export const SETTING_DEFINITIONS = [
  define({
    key: 'general.timeZone',
    description: 'IANA time zone used to display times.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.string().refine(isValidTimeZone, 'Unknown time zone.'),
    defaultValue: 'Asia/Kolkata',
  }),
  define({
    key: 'general.locale',
    description: 'Default language and region for the user interface and printouts.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.enum(['en-IN']),
    defaultValue: 'en-IN',
  }),
  define({
    key: 'general.dateFormat',
    description: 'Date display format.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.enum(['DD/MM/YYYY', 'DD-MM-YYYY', 'YYYY-MM-DD']),
    defaultValue: 'DD/MM/YYYY',
  }),
  define({
    key: 'general.currency',
    description: 'ISO 4217 currency for all amounts of the organization.',
    scopes: ['organization'],
    schema: z.enum(['INR']),
    defaultValue: 'INR',
  }),
  define({
    key: 'finance.financialYearStartMonth',
    description: 'Month (1–12) in which the financial year starts; used for numbering and reports.',
    scopes: ['organization', 'hospital'],
    schema: z.number().int().min(1).max(12),
    defaultValue: 4,
  }),
  define({
    key: 'patients.historyVisibility',
    description:
      'organization: clinical users see a patient’s history from all hospitals; hospital: other hospitals’ history only through explicit sharing (ADR-0012).',
    scopes: ['organization'],
    schema: z.enum(['organization', 'hospital']),
    defaultValue: 'organization',
  }),
  define({
    key: 'security.mfaRequired',
    description: 'Require an authenticator app (MFA) for every user of the organization (AR-06).',
    scopes: ['organization'],
    schema: z.boolean(),
    defaultValue: false,
  }),
  define({
    key: 'appointments.slotCapacity',
    description:
      'Appointments that may share one slot before booking needs an overbook with a reason (AP-01).',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(1).max(50),
    defaultValue: 1,
  }),
  define({
    key: 'appointments.overbookPerSession',
    description: 'Overbooked appointments allowed per doctor session (AP-01). 0 turns overbooking off.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(0).max(50),
    defaultValue: 2,
  }),
  define({
    key: 'appointments.bookingHorizonDays',
    description: 'How many days ahead staff can book.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(1).max(365),
    defaultValue: 90,
  }),
  define({
    key: 'appointments.noShowGraceMinutes',
    description:
      'Minutes after the session ends before an appointment without check-in is marked no-show (AP-07).',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(0).max(720),
    defaultValue: 60,
  }),
  define({
    key: 'queue.order',
    description:
      'Queue order: arrival (check-in time) or appointments first, then walk-ins. Priority patients always go first.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.enum(['arrival', 'appointments_first']),
    defaultValue: 'arrival',
  }),
  define({
    key: 'notifications.emailEnabled',
    description: 'Send appointment emails to patients.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.boolean(),
    defaultValue: true,
  }),
  define({
    key: 'notifications.appointmentReminderHours',
    description: 'Hours before an appointment to send a reminder. 0 turns reminders off.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(0).max(168),
    defaultValue: 24,
  }),
  define({
    key: 'booking.onlineEnabled',
    description: 'Show this branch on the public online booking page.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.boolean(),
    defaultValue: false,
  }),
  define({
    key: 'booking.autoConfirm',
    description: 'Online bookings are confirmed at once; when off they wait for the front desk to confirm.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.boolean(),
    defaultValue: true,
  }),
  define({
    key: 'booking.maxDaysAhead',
    description: 'How many days ahead patients can book online.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(1).max(180),
    defaultValue: 30,
  }),
  define({
    key: 'booking.minNoticeHours',
    description: 'Online bookings must start at least this many hours from now.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(0).max(168),
    defaultValue: 2,
  }),
  define({
    key: 'booking.cancelCutoffHours',
    description: 'Patients can cancel online up to this many hours before the appointment.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(0).max(168),
    defaultValue: 2,
  }),
  define({
    key: 'booking.maxActivePerContact',
    description: 'Upcoming online bookings allowed per email address.',
    scopes: ['organization'],
    schema: z.number().int().min(1).max(20),
    defaultValue: 3,
  }),
  define({
    key: 'opd.payBeforeConsult',
    description: 'The consultation cannot start while the visit has unbilled or unpaid charges (OP-10).',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.boolean(),
    defaultValue: false,
  }),
  define({
    key: 'opd.freeFollowUpScope',
    description:
      'A free follow-up counts visits with the same doctor or with the same department (visit type follow-up days).',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.enum(['doctor', 'department']),
    defaultValue: 'doctor',
  }),
  define({
    key: 'opd.closeUnseenVisits',
    description: 'Visits never seen by a doctor are cancelled ("not seen") after their day ends.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.boolean(),
    defaultValue: true,
  }),
  define({
    key: 'clinical.temperatureUnit',
    description: 'Unit for entering and showing temperature; values are stored in °C (R10-3).',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.enum(['C', 'F']),
    defaultValue: 'C',
  }),
  define({
    key: 'clinical.vitalRanges',
    description:
      'Your organization’s ranges per vital sign (low, high), used only to flag values. None are supplied with the product.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: vitalRangesSchema,
    defaultValue: {},
  }),
  define({
    key: 'diagnosis.codingRequired',
    description:
      'Free-text diagnoses are refused when a diagnosis is signed; each entry needs a code or a list term.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.boolean(),
    defaultValue: false,
  }),
  define({
    key: 'prescription.showDiagnosis',
    description: 'Print the visit’s diagnoses on the prescription.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.boolean(),
    defaultValue: true,
  }),
  define({
    key: 'print.paperSize',
    description: 'Paper size for printed prescriptions.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.enum(['A4', 'A5']),
    defaultValue: 'A4',
  }),
  define({
    key: 'print.footerNote',
    description:
      'Text printed at the foot of prescriptions (for example clinic timings or an emergency number).',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.string().trim().max(300),
    defaultValue: '',
  }),
  define({
    key: 'lab.allowSelfVerification',
    description:
      'The person who entered a lab result may also verify and release it (one-person laboratories).',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.boolean(),
    defaultValue: true,
  }),
  define({
    key: 'lab.criticalNotify',
    description:
      'Email the advising doctor when a result with a critical value is released (the message has no patient details).',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.boolean(),
    defaultValue: true,
  }),
  define({
    key: 'billing.discountLimitPercent',
    description:
      'Largest discount, as a percentage of the bill, that billing staff may give without an approval.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(0).max(100),
    defaultValue: 10,
  }),
  define({
    key: 'pharmacy.nearExpiryDays',
    description: 'Batches expiring within this many days are shown as near expiry.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(1).max(730),
    defaultValue: 90,
  }),
  define({
    key: 'pharmacy.returnDays',
    description: 'Medicines can be returned by customers within this many days of the sale.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(0).max(365),
    defaultValue: 30,
  }),
  define({
    key: 'purchase.allowSelfApproval',
    description: 'The person who raised a purchase order may also approve it.',
    scopes: ['organization', 'hospital'],
    schema: z.boolean(),
    defaultValue: true,
  }),
  define({
    key: 'ipd.checkoutTime',
    description: 'The discharge day is charged for the bed when the patient leaves after this time (HH:MM).',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use HH:MM.'),
    defaultValue: '12:00',
  }),
  define({
    key: 'ipd.dischargeClearances',
    description: 'What must be complete before a patient is discharged.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.array(z.enum(['summary', 'billing', 'nursing', 'pharmacy'])).max(4),
    defaultValue: ['summary', 'billing', 'nursing', 'pharmacy'] as (
      'summary' | 'billing' | 'nursing' | 'pharmacy'
    )[],
  }),
  define({
    key: 'nursing.lateEntryMinutes',
    description:
      'A medication or charting entry is marked late when it is recorded more than this many minutes after the time it describes.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.number().int().min(5).max(1440),
    defaultValue: 60,
  }),
  define({
    key: 'report.footerNote',
    description: 'Text printed at the foot of lab and radiology reports.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.string().trim().max(300),
    defaultValue: '',
  }),
  define({
    key: 'retention.outpatientYears',
    description:
      'Years to keep the records of patients seen only as outpatients in everyday use, from their last visit (0: no limit). No statutory period is shipped.',
    scopes: ['organization'],
    schema: z.number().int().min(0).max(100),
    defaultValue: 0,
  }),
  define({
    key: 'retention.inpatientYears',
    description:
      'Years to keep the records of patients who were admitted in everyday use, from their last visit (0: no limit).',
    scopes: ['organization'],
    schema: z.number().int().min(0).max(100),
    defaultValue: 0,
  }),
  define({
    key: 'retention.medicoLegalYears',
    description:
      'Years to keep the records of medico-legal cases in everyday use, from their last visit (0: no limit).',
    scopes: ['organization'],
    schema: z.number().int().min(0).max(100),
    defaultValue: 0,
  }),
  define({
    key: 'hr.credentialAlertDays',
    description: 'Staff registrations and licences expiring within this many days are alerted by email.',
    scopes: ['organization', 'hospital'],
    schema: z.number().int().min(1).max(365),
    defaultValue: 30,
  }),
  define({
    key: 'hr.alertEmail',
    description: 'HR mailbox that receives credential expiry alerts (empty: only the employee is alerted).',
    scopes: ['organization', 'hospital'],
    schema: z.union([z.literal(''), z.email().max(254)]),
    defaultValue: '',
  }),
  define({
    key: 'payroll.unmarkedDays',
    description: 'How payroll counts a day with no attendance entry and no leave: paid or loss of pay.',
    scopes: ['organization', 'hospital', 'branch'],
    schema: z.enum(['paid', 'loss_of_pay']),
    defaultValue: 'paid',
  }),
  ...NUMBERING_DEFAULTS.map(([type, label, template, reset, series]) =>
    define({
      key: `numbering.${type}` as const,
      description: `Number format for ${label}. Placeholders: {SEQ:n}, {YYYY}, {YY}, {MM}, {FY}, {HOSPITAL}, {BRANCH}.`,
      scopes: ['organization', 'hospital', 'branch'],
      schema: numberingFormatSchema,
      defaultValue: { template, reset, series } as NumberingFormat,
    }),
  ),
] as const;

export type SettingKey = (typeof SETTING_DEFINITIONS)[number]['key'];

export const settingDefinitionByKey: ReadonlyMap<string, SettingDefinition> = new Map(
  SETTING_DEFINITIONS.map((d) => [d.key, d as SettingDefinition]),
);

export const settingsQuerySchema = z.object({
  scopeType: settingScopeTypeSchema.default('organization'),
  scopeId: z.uuid().optional(),
});

export const putSettingSchema = z.object({
  scopeType: settingScopeTypeSchema,
  scopeId: z.uuid().optional(),
  value: z.unknown(),
});
export type PutSettingInput = z.infer<typeof putSettingSchema>;

export const effectiveSettingSchema = z.object({
  key: z.string(),
  value: z.unknown(),
  source: z.enum(['default', 'organization', 'hospital', 'branch']),
  sourceScopeId: z.string().nullable(),
  overrideVersion: z.number().int().nullable(),
});
export const effectiveSettingsSchema = z.object({
  scopeType: settingScopeTypeSchema,
  scopeId: z.string(),
  data: z.array(effectiveSettingSchema),
});
