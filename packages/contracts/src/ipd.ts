import { z } from 'zod';
import { reasonSchema } from './common';

/** Phase 14A: wards, beds and IPD (docs/phases/PHASE_14_IPD_NURSING.md §4–§7). */

const isoDate = z.iso.date();
const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });
const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, 'Use 2–20 letters, digits or hyphens.');
const bedCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, 'Use 1–20 letters, digits or hyphens.');
const atLeastOne = (v: object) => Object.keys(v).length > 0;

// ------------------------------------------------------------------------------------------------ bed categories (R14-1)
export const bedCategorySchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  service: z.object({ id: z.string(), code: z.string(), name: z.string() }),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type BedCategory = z.infer<typeof bedCategorySchema>;
export const bedCategoryListSchema = z.object({ data: z.array(bedCategorySchema) });
export const createBedCategorySchema = z.object({ code, name: text(120), serviceId: z.uuid() });
export type CreateBedCategoryInput = z.infer<typeof createBedCategorySchema>;
export const updateBedCategorySchema = z
  .object({ name: text(120), serviceId: z.uuid(), isActive: z.boolean() })
  .partial()
  .refine(atLeastOne, 'Provide at least one field.');
export type UpdateBedCategoryInput = z.infer<typeof updateBedCategorySchema>;

// ------------------------------------------------------------------------------------------------ wards (R14-2)
export const WARD_KINDS = ['inpatient', 'emergency'] as const;
export type WardKind = (typeof WARD_KINDS)[number];
export const wardSchema = z.object({
  id: z.string(),
  hospitalId: z.string(),
  branchId: z.string(),
  department: ref.nullable(),
  /** `emergency`: the bays of the emergency department (R14-42); they never hold admissions. */
  kind: z.enum(WARD_KINDS),
  code: z.string(),
  name: z.string(),
  isActive: z.boolean(),
  /** Active beds in the ward. */
  beds: z.number().int(),
  version: z.number().int(),
});
export type Ward = z.infer<typeof wardSchema>;
export const wardListQuerySchema = z.object({ branchId: z.uuid() });
export const wardListSchema = z.object({ data: z.array(wardSchema) });
export const createWardSchema = z.object({
  branchId: z.uuid(),
  departmentId: z.uuid().optional(),
  kind: z.enum(WARD_KINDS).default('inpatient'),
  code,
  name: text(120),
});
export type CreateWardInput = z.infer<typeof createWardSchema>;
export const updateWardSchema = z
  .object({ name: text(120), departmentId: z.uuid().nullable(), isActive: z.boolean() })
  .partial()
  .refine(atLeastOne, 'Provide at least one field.');
export type UpdateWardInput = z.infer<typeof updateWardSchema>;

// ------------------------------------------------------------------------------------------------ beds (R14-2, R14-3)
export const BED_STATUSES = ['available', 'reserved', 'occupied', 'cleaning', 'blocked'] as const;
export type BedStatus = (typeof BED_STATUSES)[number];
export const bedSchema = z.object({
  id: z.string(),
  ward: z.object({ id: z.string(), code: z.string(), name: z.string() }),
  code: z.string(),
  room: z.string().nullable(),
  category: ref,
  status: z.enum(BED_STATUSES),
  blockReason: z.string().nullable(),
  isActive: z.boolean(),
  statusChangedAt: z.string(),
  /** The admission holding the bed (reserved or occupied). */
  admission: z
    .object({
      id: z.string(),
      number: z.string(),
      patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }),
      doctor: ref,
      admittedAt: z.string(),
    })
    .nullable(),
  /** The emergency case in the bay (emergency wards). */
  emergencyCase: z.object({ id: z.string(), number: z.string() }).nullable(),
  version: z.number().int(),
});
export type Bed = z.infer<typeof bedSchema>;
export const bedListQuerySchema = z.object({
  branchId: z.uuid(),
  wardId: z.uuid().optional(),
  status: z.enum(BED_STATUSES).optional(),
  categoryId: z.uuid().optional(),
});
export const bedListSchema = z.object({ data: z.array(bedSchema) });
export const createBedSchema = z.object({
  wardId: z.uuid(),
  code: bedCode,
  room: text(40).optional(),
  categoryId: z.uuid(),
});
export type CreateBedInput = z.infer<typeof createBedSchema>;
export const updateBedSchema = z
  .object({ room: text(40).nullable(), categoryId: z.uuid(), isActive: z.boolean() })
  .partial()
  .refine(atLeastOne, 'Provide at least one field.');
export type UpdateBedInput = z.infer<typeof updateBedSchema>;
export const blockBedSchema = z.object({ reason: reasonSchema });

/** Bed board: every ward of the branch with its beds (R14-13). */
export const bedBoardSchema = z.object({
  branchId: z.string(),
  counts: z.record(z.enum(BED_STATUSES), z.number().int()),
  wards: z.array(
    z.object({
      id: z.string(),
      code: z.string(),
      name: z.string(),
      department: ref.nullable(),
      beds: z.array(bedSchema),
    }),
  ),
});
export type BedBoard = z.infer<typeof bedBoardSchema>;

// ------------------------------------------------------------------------------------------------ admission requests (R14-4)
export const ADMISSION_REQUEST_STATUSES = ['requested', 'admitted', 'cancelled'] as const;
export const admissionRequestSchema = z.object({
  id: z.string(),
  branchId: z.string(),
  patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }),
  encounter: z.object({ id: z.string(), number: z.string() }),
  requestedBy: ref,
  doctor: ref,
  department: ref,
  bedCategory: ref.nullable(),
  expectedDate: z.string(),
  reason: z.string(),
  estimateNote: z.string().nullable(),
  status: z.enum(ADMISSION_REQUEST_STATUSES),
  admission: z.object({ id: z.string(), number: z.string() }).nullable(),
  cancelReason: z.string().nullable(),
  createdAt: z.string(),
  version: z.number().int(),
});
export type AdmissionRequest = z.infer<typeof admissionRequestSchema>;
export const admissionRequestListQuerySchema = z.object({
  branchId: z.uuid(),
  status: z.enum(ADMISSION_REQUEST_STATUSES).optional(),
});
export const admissionRequestListSchema = z.object({ data: z.array(admissionRequestSchema) });
export const createAdmissionRequestSchema = z.object({
  /** The OPD or direct visit on which admission is advised. */
  encounterId: z.uuid(),
  /** Treating doctor; defaults to the visit's doctor. */
  doctorId: z.uuid().optional(),
  /** Defaults to the doctor's department. */
  departmentId: z.uuid().optional(),
  bedCategoryId: z.uuid().optional(),
  expectedDate: isoDate,
  reason: z.string().trim().min(3).max(1000),
  estimateNote: text(1000).optional(),
});
export type CreateAdmissionRequestInput = z.infer<typeof createAdmissionRequestSchema>;

// ------------------------------------------------------------------------------------------------ admissions (R14-5)
export const ADMISSION_STATUSES = ['admitted', 'discharge_initiated', 'discharged', 'cancelled'] as const;
export type AdmissionStatus = (typeof ADMISSION_STATUSES)[number];
export const DISCHARGE_TYPES = ['normal', 'on_request', 'dama', 'referred', 'absconded', 'death'] as const;
export type DischargeType = (typeof DISCHARGE_TYPES)[number];
export const DISCHARGE_CLEARANCES = ['summary', 'billing', 'nursing', 'pharmacy'] as const;
export type DischargeClearance = (typeof DISCHARGE_CLEARANCES)[number];

const attendantSchema = z.object({
  name: text(120),
  relation: text(60).optional(),
  phone: text(20).optional(),
});
export const admitSchema = z.object({
  branchId: z.uuid(),
  patientId: z.uuid(),
  /** Admit against a pending request (its visit becomes the source). */
  requestId: z.uuid().optional(),
  /** Treating doctor (also recorded as the admitting doctor). */
  doctorId: z.uuid(),
  departmentId: z.uuid(),
  bedId: z.uuid().optional(),
  admittedAt: z.iso.datetime({ offset: true }).optional(),
  expectedDischargeDate: isoDate.optional(),
  attendant: attendantSchema.optional(),
  /** P14-3: the hospital's own consent form was signed. */
  consentObtained: z.boolean(),
  reason: text(500).optional(),
});
export type AdmitInput = z.infer<typeof admitSchema>;
export const updateAdmissionSchema = z
  .object({ expectedDischargeDate: isoDate.nullable(), attendant: attendantSchema.nullable() })
  .partial()
  .refine(atLeastOne, 'Provide at least one field.');
export type UpdateAdmissionInput = z.infer<typeof updateAdmissionSchema>;
export const assignBedSchema = z.object({ bedId: z.uuid() });
export const transferBedSchema = z.object({ bedId: z.uuid(), reason: reasonSchema });
export const transferDoctorSchema = z.object({ doctorId: z.uuid(), reason: reasonSchema });
export const transferDepartmentSchema = z.object({ departmentId: z.uuid(), reason: reasonSchema });

export const initiateDischargeSchema = z
  .object({
    type: z.enum(DISCHARGE_TYPES),
    expectedAt: z.iso.datetime({ offset: true }).optional(),
    referredTo: text(300).optional(),
    /** DAMA/LAMA: the patient or attendant signed the hospital's acknowledgement (P14-3). */
    damaAcknowledged: z.boolean().optional(),
    deathAt: z.iso.datetime({ offset: true }).optional(),
    note: text(1000).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'referred' && !v.referredTo)
      ctx.addIssue({ code: 'custom', path: ['referredTo'], message: 'Enter where the patient is referred.' });
    if (v.type === 'dama' && v.damaAcknowledged === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['damaAcknowledged'],
        message: 'Record whether the acknowledgement was signed.',
      });
    if (v.type === 'death' && !v.deathAt)
      ctx.addIssue({ code: 'custom', path: ['deathAt'], message: 'Enter the time of death.' });
  });
export type InitiateDischargeInput = z.infer<typeof initiateDischargeSchema>;
export const allowDueSchema = z.object({ amountMinor: z.number().int().min(1), reason: reasonSchema });

const bedRef = z.object({
  id: z.string(),
  code: z.string(),
  ward: z.object({ id: z.string(), code: z.string(), name: z.string() }),
  category: ref,
});
export const admissionSchema = z.object({
  id: z.string(),
  number: z.string(),
  hospitalId: z.string(),
  branchId: z.string(),
  encounter: z.object({ id: z.string(), number: z.string() }),
  patient: z.object({
    id: z.string(),
    name: z.string(),
    uhid: z.string(),
    sex: z.string(),
    birthDate: z.string().nullable(),
    birthDateEstimated: z.boolean(),
  }),
  /** Treating doctor and department (the encounter's). */
  doctor: ref,
  department: ref,
  admittingDoctor: ref,
  source: z.enum(['request', 'direct', 'emergency']),
  requestId: z.string().nullable(),
  sourceEncounter: z.object({ id: z.string(), number: z.string() }).nullable(),
  admittedAt: z.string(),
  expectedDischargeDate: z.string().nullable(),
  attendant: z
    .object({ name: z.string(), relation: z.string().nullable(), phone: z.string().nullable() })
    .nullable(),
  consentObtained: z.boolean(),
  status: z.enum(ADMISSION_STATUSES),
  bed: bedRef.extend({ since: z.string() }).nullable(),
  discharge: z
    .object({
      type: z.enum(DISCHARGE_TYPES),
      initiatedAt: z.string(),
      initiatedBy: ref,
      expectedAt: z.string().nullable(),
      referredTo: z.string().nullable(),
      damaAcknowledged: z.boolean().nullable(),
      deathAt: z.string().nullable(),
      note: z.string().nullable(),
    })
    .nullable(),
  dueAllowed: z.object({ amountMinor: z.number().int(), reason: z.string(), by: ref }).nullable(),
  dischargedAt: z.string().nullable(),
  cancelReason: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  /** Whole or part days since admission (to discharge, or to now). */
  lengthOfStayDays: z.number().int(),
  version: z.number().int(),
});
export type Admission = z.infer<typeof admissionSchema>;
export const admissionListQuerySchema = z.object({
  branchId: z.uuid().optional(),
  patientId: z.uuid().optional(),
  /** The admission of one inpatient visit. */
  encounterId: z.uuid().optional(),
  /** `open`: admitted or discharge initiated. */
  status: z.enum(['open', ...ADMISSION_STATUSES]).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export type AdmissionListQuery = z.infer<typeof admissionListQuerySchema>;
export const admissionListSchema = z.object({ data: z.array(admissionSchema) });

export const ADMISSION_EVENT_KINDS = [
  'admitted',
  'bed_assigned',
  'bed_transfer',
  'doctor_transfer',
  'department_transfer',
  'discharge_initiated',
  'discharge_revoked',
  'due_allowed',
  'pharmacy_cleared',
  'discharged',
  'cancelled',
] as const;
export const admissionEventSchema = z.object({
  id: z.string(),
  kind: z.enum(ADMISSION_EVENT_KINDS),
  at: z.string(),
  by: ref.nullable(),
  /** Human-readable summary, e.g. "Bed GW-1 → PR-2". */
  summary: z.string(),
  reason: z.string().nullable(),
});
export const bedStaySchema = z.object({
  id: z.string(),
  bed: bedRef,
  fromAt: z.string(),
  toAt: z.string().nullable(),
});
export const clearanceSchema = z.object({
  key: z.enum(DISCHARGE_CLEARANCES),
  met: z.boolean(),
  detail: z.string(),
});
export const admissionBillingSchema = z.object({
  unbilledMinor: z.number().int(),
  billedMinor: z.number().int(),
  paidMinor: z.number().int(),
  /** Billed and not yet paid. */
  balanceMinor: z.number().int(),
  /** Deposits not yet applied to bills. */
  depositMinor: z.number().int(),
  /** Bed days posted as charges. */
  bedDays: z.number().int(),
});
export const admissionDetailSchema = z.object({
  admission: admissionSchema,
  stays: z.array(bedStaySchema),
  events: z.array(admissionEventSchema),
  billing: admissionBillingSchema,
  /** Clearances the branch requires, once a discharge is initiated (R14-11). */
  clearances: z.array(clearanceSchema),
});
export type AdmissionDetail = z.infer<typeof admissionDetailSchema>;
export const postBedChargesResultSchema = z.object({ posted: z.number().int() });

// ------------------------------------------------------------------------------------------------ reports (R14-14)
export const IPD_REPORTS = ['census', 'movement', 'occupancy', 'length_of_stay'] as const;
export type IpdReportKind = (typeof IPD_REPORTS)[number];
export const ipdReportQuerySchema = z.object({
  branchId: z.uuid(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  format: z.enum(['json', 'csv']).default('json'),
});
export type IpdReportQuery = z.infer<typeof ipdReportQuerySchema>;
export const ipdReportSchema = z.object({
  kind: z.enum(IPD_REPORTS),
  title: z.string(),
  branchId: z.string(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  columns: z.array(
    z.object({ key: z.string(), label: z.string(), type: z.enum(['text', 'number', 'date', 'percent']) }),
  ),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
  totals: z.record(z.string(), z.number()).nullable(),
});
export type IpdReport = z.infer<typeof ipdReportSchema>;
