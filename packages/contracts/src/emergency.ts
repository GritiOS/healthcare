import { z } from 'zod';
import { reasonSchema } from './common';

/** Phase 14C: emergency department (docs/phases/PHASE_14_IPD_NURSING.md §11–§13). */

const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });
const isoDate = z.iso.date();
const dateTime = z.iso.datetime({ offset: true });
const atLeastOne = (v: object) => Object.keys(v).length > 0;

// ------------------------------------------------------------------------------------------------ triage categories (R14-41)
export const triageCategorySchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  /** Display colour, `#RRGGBB`. */
  colour: z.string(),
  /** Board order: lower first. */
  sortOrder: z.number().int(),
  /** Minutes from arrival within which the patient should be seen. */
  targetMinutes: z.number().int(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type TriageCategory = z.infer<typeof triageCategorySchema>;
export const triageCategoryListSchema = z.object({ data: z.array(triageCategorySchema) });
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour such as #D32F2F.');
export const createTriageCategorySchema = z.object({
  code: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/, 'Letters, digits and hyphens, up to 20.'),
  name: text(60),
  colour,
  sortOrder: z.number().int().min(0).max(99),
  targetMinutes: z.number().int().min(0).max(1440),
});
export type CreateTriageCategoryInput = z.infer<typeof createTriageCategorySchema>;
export const updateTriageCategorySchema = z
  .object({
    name: text(60),
    colour,
    sortOrder: z.number().int().min(0).max(99),
    targetMinutes: z.number().int().min(0).max(1440),
    isActive: z.boolean(),
  })
  .partial()
  .refine(atLeastOne, 'Provide at least one field.');
export type UpdateTriageCategoryInput = z.infer<typeof updateTriageCategorySchema>;

// ------------------------------------------------------------------------------------------------ cases (R14-40, R14-42)
export const ARRIVAL_MODES = ['walk_in', 'ambulance', 'police', 'referred', 'other'] as const;
export const EMERGENCY_STATUSES = [
  'waiting',
  'triaged',
  'under_treatment',
  'awaiting_disposition',
  'disposed',
  'cancelled',
] as const;
export type EmergencyStatus = (typeof EMERGENCY_STATUSES)[number];
export const OPEN_EMERGENCY_STATUSES = [
  'waiting',
  'triaged',
  'under_treatment',
  'awaiting_disposition',
] as const;
export const DISPOSITIONS = ['admitted', 'referred', 'discharged', 'death', 'lama'] as const;
export type Disposition = (typeof DISPOSITIONS)[number];

export const mlcSchema = z.object({
  mlcNumber: z.string().nullable(),
  policeStation: z.string().nullable(),
  policeIntimatedAt: z.string().nullable(),
  policeOfficer: z.string().nullable(),
  note: z.string().nullable(),
  markedAt: z.string(),
  markedBy: ref.nullable(),
});
export type MlcDetails = z.infer<typeof mlcSchema>;

export const emergencyCaseSchema = z.object({
  id: z.string(),
  /** The emergency visit's number (`numbering.visit`). */
  number: z.string(),
  encounterId: z.string(),
  branchId: z.string(),
  patient: z.object({
    id: z.string(),
    name: z.string(),
    uhid: z.string(),
    sex: z.string(),
    isUnknown: z.boolean(),
    birthDate: z.string().nullable(),
  }),
  arrivalMode: z.enum(ARRIVAL_MODES),
  broughtBy: z.string().nullable(),
  complaint: z.string(),
  arrivedAt: z.string(),
  status: z.enum(EMERGENCY_STATUSES),
  triage: z
    .object({
      category: z.object({
        id: z.string(),
        code: z.string(),
        name: z.string(),
        colour: z.string(),
        sortOrder: z.number().int(),
        targetMinutes: z.number().int(),
      }),
      at: z.string(),
    })
    .nullable(),
  /** Minutes since arrival (to disposition, or to now). */
  minutesSinceArrival: z.number().int(),
  /** Still waiting for a doctor past the triage target. */
  overTarget: z.boolean(),
  bay: z.object({ id: z.string(), code: z.string(), ward: z.string() }).nullable(),
  doctor: ref.nullable(),
  isMlc: z.boolean(),
  /** MLC details, only for holders of `mlc:access` (R14-44). */
  mlc: mlcSchema.nullable(),
  disposition: z
    .object({
      kind: z.enum(DISPOSITIONS),
      at: z.string(),
      by: ref.nullable(),
      note: z.string().nullable(),
      referredTo: z.string().nullable(),
      deathAt: z.string().nullable(),
      admission: z.object({ id: z.string(), number: z.string() }).nullable(),
    })
    .nullable(),
  cancelReason: z.string().nullable(),
  version: z.number().int(),
});
export type EmergencyCase = z.infer<typeof emergencyCaseSchema>;
export const emergencyCaseListSchema = z.object({ data: z.array(emergencyCaseSchema) });
export const emergencyListQuerySchema = z.object({
  branchId: z.uuid(),
  /** `open`: not yet disposed or cancelled (the default). */
  status: z.enum([...EMERGENCY_STATUSES, 'open', 'all']).default('open'),
  from: isoDate.optional(),
  to: isoDate.optional(),
  patientId: z.uuid().optional(),
  /** The case of an emergency visit. */
  encounterId: z.uuid().optional(),
});
export type EmergencyListQuery = z.infer<typeof emergencyListQuerySchema>;

export const EMERGENCY_EVENT_KINDS = [
  'registered',
  'triaged',
  'bay',
  'doctor',
  'status',
  'mlc_marked',
  'mlc_amended',
  'disposed',
  'cancelled',
] as const;
export const emergencyEventSchema = z.object({
  id: z.string(),
  kind: z.enum(EMERGENCY_EVENT_KINDS),
  summary: z.string(),
  reason: z.string().nullable(),
  at: z.string(),
  by: ref.nullable(),
});
export const emergencyDetailSchema = z.object({
  case: emergencyCaseSchema,
  /** History; MLC events only for holders of `mlc:access`. */
  events: z.array(emergencyEventSchema),
});
export type EmergencyDetail = z.infer<typeof emergencyDetailSchema>;

export const emergencyBoardSchema = z.object({
  counts: z.record(z.enum(OPEN_EMERGENCY_STATUSES), z.number().int()),
  /** Open cases: by triage order (untriaged first), then arrival. */
  cases: z.array(emergencyCaseSchema),
  bays: z.array(
    z.object({
      id: z.string(),
      code: z.string(),
      ward: z.string(),
      status: z.string(),
      caseId: z.string().nullable(),
    }),
  ),
});
export type EmergencyBoard = z.infer<typeof emergencyBoardSchema>;
export const emergencyBoardQuerySchema = z.object({ branchId: z.uuid() });

/** R14-40: a known patient, or an unknown one registered with a temporary name. */
export const registerEmergencySchema = z
  .object({
    branchId: z.uuid(),
    patientId: z.uuid().optional(),
    unknown: z
      .object({
        sex: z.enum(['male', 'female', 'other', 'unknown']),
        /** Apparent age in years. */
        approximateAge: z.number().int().min(0).max(120).optional(),
        /** Distinguishing note added to the temporary name, e.g. "red shirt". */
        description: z.string().trim().max(60).optional(),
      })
      .optional(),
    arrivalMode: z.enum(ARRIVAL_MODES),
    broughtBy: text(200).optional(),
    complaint: text(500),
    /** Defaults to now. */
    arrivedAt: dateTime.optional(),
    /** Optional triage at registration. */
    triageCategoryId: z.uuid().optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.patientId === !v.unknown)
      ctx.addIssue({
        code: 'custom',
        path: ['patientId'],
        message: 'Choose a patient or register an unknown patient.',
      });
  });
export type RegisterEmergencyInput = z.infer<typeof registerEmergencySchema>;

export const triageSchema = z.object({ categoryId: z.uuid(), note: z.string().trim().max(500).optional() });
export type TriageInput = z.infer<typeof triageSchema>;
export const assignBaySchema = z.object({ bayId: z.uuid().nullable() });
export const assignEmergencyDoctorSchema = z.object({ doctorId: z.uuid() });
export const emergencyStatusSchema = z.object({
  status: z.enum(['under_treatment', 'awaiting_disposition']),
});

// ------------------------------------------------------------------------------------------------ MLC (R14-44)
const mlcFields = {
  mlcNumber: text(40),
  policeStation: text(200),
  policeIntimatedAt: dateTime,
  policeOfficer: text(200),
  note: z.string().trim().max(2000),
};
export const markMlcSchema = z.object({
  mlcNumber: mlcFields.mlcNumber.optional(),
  policeStation: mlcFields.policeStation.optional(),
  policeIntimatedAt: mlcFields.policeIntimatedAt.optional(),
  policeOfficer: mlcFields.policeOfficer.optional(),
  note: mlcFields.note.optional(),
});
export type MarkMlcInput = z.infer<typeof markMlcSchema>;
/** An amendment states its reason; a null clears a field. */
export const amendMlcSchema = z
  .object({
    mlcNumber: mlcFields.mlcNumber.nullable(),
    policeStation: mlcFields.policeStation.nullable(),
    policeIntimatedAt: mlcFields.policeIntimatedAt.nullable(),
    policeOfficer: mlcFields.policeOfficer.nullable(),
    note: mlcFields.note.nullable(),
  })
  .partial()
  .extend({ reason: reasonSchema })
  .refine((v) => Object.keys(v).length > 1, 'Change at least one field.');
export type AmendMlcInput = z.infer<typeof amendMlcSchema>;

// ------------------------------------------------------------------------------------------------ disposition (R14-43)
const note = z.string().trim().max(2000).optional();
export const disposeSchema = z.discriminatedUnion('disposition', [
  z.object({
    disposition: z.literal('admitted'),
    doctorId: z.uuid(),
    departmentId: z.uuid(),
    bedId: z.uuid().optional(),
    /** P14-3: the hospital's own consent form was signed. */
    consentObtained: z.boolean(),
    attendant: z
      .object({ name: text(120), relation: text(60).optional(), phone: text(20).optional() })
      .optional(),
    note,
  }),
  z.object({ disposition: z.literal('referred'), referredTo: text(200), note }),
  z.object({ disposition: z.literal('discharged'), note }),
  z.object({ disposition: z.literal('death'), deathAt: dateTime, note }),
  /** P14-3: the patient or attendant signed the hospital's own LAMA form. */
  z.object({ disposition: z.literal('lama'), lamaAcknowledged: z.literal(true), note }),
]);
export type DisposeInput = z.infer<typeof disposeSchema>;
