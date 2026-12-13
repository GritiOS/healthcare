import { z } from 'zod';
import { reasonSchema } from './common';

/** Phase 15B: operation theatre (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md §7–§9). Money is in paise. */

const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });
const coded = z.object({ id: z.string(), code: z.string(), name: z.string() });
const code = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/, 'Use letters, digits and dashes (up to 20).');
const instant = z.iso.datetime({ offset: true });
const isoDate = z.iso.date();
const atLeastOne = (v: object) => Object.keys(v).length > 0;

// ------------------------------------------------------------------------------------------------ set-up (R15-20, R15-23)
export const theatreSchema = z.object({
  id: z.string(),
  branchId: z.string(),
  code: z.string(),
  name: z.string(),
  /** Theatre charge posted when a surgery here is completed (R15-26). */
  service: coded.nullable(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type Theatre = z.infer<typeof theatreSchema>;
export const theatreListSchema = z.object({ data: z.array(theatreSchema) });
export const theatreListQuerySchema = z.object({ branchId: z.uuid() });
export const createTheatreSchema = z.object({
  branchId: z.uuid(),
  code,
  name: text(200),
  serviceId: z.uuid().nullable().optional(),
});
export type CreateTheatreInput = z.infer<typeof createTheatreSchema>;
export const updateTheatreSchema = z
  .object({ name: text(200), serviceId: z.uuid().nullable(), isActive: z.boolean() })
  .partial()
  .refine(atLeastOne, 'Nothing to change.');
export type UpdateTheatreInput = z.infer<typeof updateTheatreSchema>;

export const anaesthesiaTypeSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  /** Anaesthesia service proposed when a surgery under this type is completed. */
  service: coded.nullable(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type AnaesthesiaType = z.infer<typeof anaesthesiaTypeSchema>;
export const anaesthesiaTypeListSchema = z.object({ data: z.array(anaesthesiaTypeSchema) });
export const createAnaesthesiaTypeSchema = z.object({
  code,
  name: text(200),
  serviceId: z.uuid().nullable().optional(),
});
export type CreateAnaesthesiaTypeInput = z.infer<typeof createAnaesthesiaTypeSchema>;
export const updateAnaesthesiaTypeSchema = z
  .object({ name: text(200), serviceId: z.uuid().nullable(), isActive: z.boolean() })
  .partial()
  .refine(atLeastOne, 'Nothing to change.');
export type UpdateAnaesthesiaTypeInput = z.infer<typeof updateAnaesthesiaTypeSchema>;

export const otChecklistItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  sortOrder: z.number().int(),
  isMandatory: z.boolean(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type OtChecklistItem = z.infer<typeof otChecklistItemSchema>;
export const otChecklistItemListSchema = z.object({ data: z.array(otChecklistItemSchema) });
export const createOtChecklistItemSchema = z.object({
  label: text(200),
  sortOrder: z.number().int().min(0).max(999).default(0),
  isMandatory: z.boolean().default(true),
});
export type CreateOtChecklistItemInput = z.infer<typeof createOtChecklistItemSchema>;
export const updateOtChecklistItemSchema = z
  .object({
    label: text(200),
    sortOrder: z.number().int().min(0).max(999),
    isMandatory: z.boolean(),
    isActive: z.boolean(),
  })
  .partial()
  .refine(atLeastOne, 'Nothing to change.');
export type UpdateOtChecklistItemInput = z.infer<typeof updateOtChecklistItemSchema>;

// ------------------------------------------------------------------------------------------------ packages (R15-26)
export const packageSchema = z.object({
  package: coded,
  /** Services included in the package; quantity null means any quantity. */
  items: z.array(z.object({ service: coded, quantity: z.number().int().nullable() })),
});
export type ServicePackage = z.infer<typeof packageSchema>;
export const setPackageItemsSchema = z.object({
  items: z
    .array(z.object({ serviceId: z.uuid(), quantity: z.number().int().min(1).max(1000).nullable() }))
    .max(100)
    .refine((l) => new Set(l.map((i) => i.serviceId)).size === l.length, 'Each service only once.'),
});
export type SetPackageItemsInput = z.infer<typeof setPackageItemsSchema>;

// ------------------------------------------------------------------------------------------------ surgeries (R15-21 … R15-24)
export const SURGERY_SIDES = ['left', 'right', 'bilateral', 'not_applicable'] as const;
export const SURGERY_URGENCIES = ['elective', 'urgent', 'emergency'] as const;
export const SURGERY_STATUSES = ['requested', 'scheduled', 'in_progress', 'completed', 'cancelled'] as const;
export type SurgeryStatus = (typeof SURGERY_STATUSES)[number];
export const SURGERY_TIMES = [
  'inTheatreAt',
  'anaesthesiaStartAt',
  'incisionAt',
  'closureAt',
  'outOfTheatreAt',
] as const;
export type SurgeryTime = (typeof SURGERY_TIMES)[number];

export const surgerySummarySchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  encounter: z.object({ id: z.string(), number: z.string(), type: z.string(), status: z.string() }),
  patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }),
  procedureName: z.string(),
  procedureService: coded.nullable(),
  side: z.enum(SURGERY_SIDES),
  urgency: z.enum(SURGERY_URGENCIES),
  plannedMinutes: z.number().int(),
  surgeon: ref,
  assistant: ref.nullable(),
  anaesthetist: ref.nullable(),
  anaesthesiaType: ref.nullable(),
  package: coded.nullable(),
  notes: z.string().nullable(),
  status: z.enum(SURGERY_STATUSES),
  theatre: coded.nullable(),
  scheduledStart: z.string().nullable(),
  scheduledEnd: z.string().nullable(),
  consent: z.object({ at: z.string(), by: ref, documentId: z.string().nullable() }).nullable(),
  times: z.object(
    Object.fromEntries(SURGERY_TIMES.map((k) => [k, z.string().nullable()])) as Record<
      SurgeryTime,
      z.ZodNullable<z.ZodString>
    >,
  ),
  /** Pre-operative checklist progress (active items). */
  checklist: z.object({ done: z.number().int(), total: z.number().int(), mandatoryOpen: z.number().int() }),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  cancelReason: z.string().nullable(),
  createdAt: z.string(),
  version: z.number().int(),
});
export type SurgerySummary = z.infer<typeof surgerySummarySchema>;
export const surgeryListSchema = z.object({ data: z.array(surgerySummarySchema) });
export const surgeryListQuerySchema = z.object({
  branchId: z.uuid(),
  /** OT list of a local day (scheduled start); without it, every surgery matching the other filters. */
  date: isoDate.optional(),
  theatreId: z.uuid().optional(),
  status: z.enum(SURGERY_STATUSES).optional(),
  encounterId: z.uuid().optional(),
  patientId: z.uuid().optional(),
});

export const SURGERY_EVENT_KINDS = [
  'requested',
  'updated',
  'scheduled',
  'rescheduled',
  'checklist',
  'consent',
  'started',
  'times',
  'completed',
  'cancelled',
] as const;
export const surgeryEventSchema = z.object({
  id: z.string(),
  kind: z.enum(SURGERY_EVENT_KINDS),
  details: z.record(z.string(), z.unknown()),
  reason: z.string().nullable(),
  recordedAt: z.string(),
  recordedBy: ref.nullable(),
});
export const surgeryChecklistEntrySchema = z.object({
  item: z.object({ id: z.string(), label: z.string(), isMandatory: z.boolean(), isActive: z.boolean() }),
  done: z.object({ at: z.string(), by: ref, note: z.string().nullable() }).nullable(),
});
export const surgeryDocumentSchema = z.object({
  /** Current version id (clinical documents API). */
  id: z.string(),
  documentId: z.string(),
  kind: z.enum(['operation_note', 'anaesthesia_record']),
  status: z.string(),
  versionNo: z.number().int(),
  author: ref,
  recordedAt: z.string(),
  version: z.number().int(),
});
export const surgeryChargeSchema = z.object({
  chargeId: z.string(),
  role: z.enum(['package', 'theatre', 'procedure', 'anaesthesia', 'other']),
  inPackage: z.boolean(),
  description: z.string(),
  quantity: z.number().int(),
  amountMinor: z.number().int(),
  status: z.string(),
});

// ------------------------------------------------------------------------------------------------ consumables (R15-25)
export const otSupplyLineSchema = z.object({
  id: z.string(),
  lineNo: z.number().int(),
  item: ref,
  batch: z.object({ id: z.string(), batchNumber: z.string(), expiryDate: z.string() }),
  quantity: z.number().int(),
  returnedQuantity: z.number().int(),
  mrpMinor: z.number().int(),
  taxRateBp: z.number().int(),
  isImplant: z.boolean(),
  serialNumber: z.string().nullable(),
  chargeId: z.string().nullable(),
  chargeStatus: z.enum(['unbilled', 'billed', 'cancelled']).nullable(),
  returns: z.array(
    z.object({
      id: z.string(),
      quantity: z.number().int(),
      reason: z.string(),
      returnedAt: z.string(),
      returnedBy: ref,
    }),
  ),
});
export const otSupplySchema = z.object({
  id: z.string(),
  number: z.string(),
  surgeryId: z.string(),
  store: ref,
  issuedAt: z.string(),
  issuedBy: ref,
  lines: z.array(otSupplyLineSchema),
});
export type OtSupply = z.infer<typeof otSupplySchema>;
export const issueOtSupplySchema = z.object({
  storeId: z.uuid(),
  lines: z
    .array(
      z
        .object({
          /** An item of the pharmacy and stores item master. */
          medicineId: z.uuid(),
          quantity: z.number().int().min(1).max(10_000),
          /** A chosen batch; otherwise first-expiry-first-out. */
          batchId: z.uuid().optional(),
          isImplant: z.boolean().default(false),
          serialNumber: text(100).optional(),
        })
        .refine((l) => !l.isImplant || (l.serialNumber && l.quantity === 1), {
          path: ['serialNumber'],
          message: 'An implant is issued one at a time with its serial number.',
        }),
    )
    .min(1)
    .max(50),
});
export type IssueOtSupplyInput = z.infer<typeof issueOtSupplySchema>;
export const returnOtSupplySchema = z.object({
  quantity: z.number().int().min(1).max(10_000),
  reason: reasonSchema,
});
export type ReturnOtSupplyInput = z.infer<typeof returnOtSupplySchema>;

export const surgeryDetailSchema = z.object({
  surgery: surgerySummarySchema,
  checklist: z.array(surgeryChecklistEntrySchema),
  documents: z.array(surgeryDocumentSchema),
  supplies: z.array(otSupplySchema),
  charges: z.array(surgeryChargeSchema),
  events: z.array(surgeryEventSchema),
});
export type SurgeryDetail = z.infer<typeof surgeryDetailSchema>;

const team = {
  surgeonId: z.uuid(),
  assistantId: z.uuid().nullable().optional(),
  anaesthetistId: z.uuid().nullable().optional(),
  anaesthesiaTypeId: z.uuid().nullable().optional(),
};
export const createSurgerySchema = z
  .object({
    encounterId: z.uuid(),
    procedureServiceId: z.uuid().optional(),
    procedureName: text(200).optional(),
    side: z.enum(SURGERY_SIDES),
    urgency: z.enum(SURGERY_URGENCIES),
    plannedMinutes: z.number().int().min(5).max(1440),
    ...team,
    packageServiceId: z.uuid().nullable().optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .refine((v) => v.procedureServiceId || v.procedureName, {
    path: ['procedureName'],
    message: 'Choose a procedure or type its name.',
  });
export type CreateSurgeryInput = z.infer<typeof createSurgerySchema>;
export const updateSurgerySchema = z
  .object({
    procedureServiceId: z.uuid().nullable(),
    procedureName: text(200),
    side: z.enum(SURGERY_SIDES),
    urgency: z.enum(SURGERY_URGENCIES),
    plannedMinutes: z.number().int().min(5).max(1440),
    surgeonId: z.uuid(),
    assistantId: z.uuid().nullable(),
    anaesthetistId: z.uuid().nullable(),
    anaesthesiaTypeId: z.uuid().nullable(),
    packageServiceId: z.uuid().nullable(),
    notes: z.string().trim().max(2000).nullable(),
  })
  .partial()
  .refine(atLeastOne, 'Nothing to change.');
export type UpdateSurgeryInput = z.infer<typeof updateSurgerySchema>;
export const scheduleSurgerySchema = z.object({
  theatreId: z.uuid(),
  start: instant,
  /** Needed when moving a booked surgery. */
  reason: reasonSchema.optional(),
});
export type ScheduleSurgeryInput = z.infer<typeof scheduleSurgerySchema>;
export const surgeryChecklistInputSchema = z.object({
  itemId: z.uuid(),
  note: z.string().trim().max(500).optional(),
});
export const surgeryConsentSchema = z.object({
  /** The hospital's own signed consent form was obtained (P15-4); optionally its scanned copy. */
  documentId: z.uuid().nullable().optional(),
  note: z.string().trim().max(500).optional(),
});
export const surgeryTimesSchema = z
  .object(
    Object.fromEntries(SURGERY_TIMES.map((k) => [k, instant.nullable()])) as Record<
      SurgeryTime,
      z.ZodNullable<typeof instant>
    >,
  )
  .partial()
  .refine(atLeastOne, 'Nothing to change.');
export type SurgeryTimesInput = z.infer<typeof surgeryTimesSchema>;
export const SURGERY_CHARGE_ROLES = ['theatre', 'procedure', 'anaesthesia', 'other'] as const;
export const completeSurgerySchema = z.object({
  /** OT charges to post (R15-26); the package charge, if any, is added by the server. */
  charges: z
    .array(
      z.object({
        serviceId: z.uuid(),
        role: z.enum(SURGERY_CHARGE_ROLES),
        quantity: z.number().int().min(1).max(100).default(1),
        /** Doctor credited for revenue share. */
        doctorId: z.uuid().nullable().optional(),
      }),
    )
    .max(30)
    .default([]),
});
export type CompleteSurgeryInput = z.infer<typeof completeSurgerySchema>;

// ------------------------------------------------------------------------------------------------ OT register (R15-27)
export const otRegisterQuerySchema = z.object({
  branchId: z.uuid(),
  from: isoDate,
  to: isoDate,
  format: z.enum(['json', 'csv']).default('json'),
});
export const otRegisterSchema = z.object({
  branchId: z.string(),
  from: z.string(),
  to: z.string(),
  rows: z.array(
    z.object({
      id: z.string(),
      number: z.string(),
      date: z.string(),
      patient: z.string(),
      uhid: z.string(),
      procedure: z.string(),
      side: z.string(),
      urgency: z.string(),
      theatre: z.string(),
      surgeon: z.string(),
      anaesthetist: z.string(),
      anaesthesia: z.string(),
      inTheatreAt: z.string().nullable(),
      outOfTheatreAt: z.string().nullable(),
      minutes: z.number().int().nullable(),
      status: z.enum(SURGERY_STATUSES),
    }),
  ),
});
export type OtRegister = z.infer<typeof otRegisterSchema>;
