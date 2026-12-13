import { z } from 'zod';
import { reasonSchema } from './common';

/** Phase 14B: nursing and inpatient medication (docs/phases/PHASE_14_IPD_NURSING.md §8–§10). */

const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });
const isoDate = z.iso.date();
const dateTime = z.iso.datetime({ offset: true });
const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use HH:MM.');
const atLeastOne = (v: object) => Object.keys(v).length > 0;

/** Who marked an entry as entered in error, and why (NU-03: nothing is edited or deleted). */
const errorMark = {
  errorAt: z.string().nullable(),
  errorBy: ref.nullable(),
  errorReason: z.string().nullable(),
};

// ------------------------------------------------------------------------------------------------ frequencies (R14-20)
export const medicationFrequencySchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  /** Local administration times (HH:MM), in order. */
  times: z.array(z.string()),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type MedicationFrequency = z.infer<typeof medicationFrequencySchema>;
export const medicationFrequencyListSchema = z.object({ data: z.array(medicationFrequencySchema) });
const timesSchema = z
  .array(hhmm)
  .min(1)
  .max(24)
  .transform((t) => [...new Set(t)].sort());
export const createMedicationFrequencySchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/, 'Use 1–20 letters, digits or hyphens.'),
  name: text(120),
  times: timesSchema,
});
export type CreateMedicationFrequencyInput = z.infer<typeof createMedicationFrequencySchema>;
export const updateMedicationFrequencySchema = z
  .object({ name: text(120), times: timesSchema, isActive: z.boolean() })
  .partial()
  .refine(atLeastOne, 'Provide at least one field.');
export type UpdateMedicationFrequencyInput = z.infer<typeof updateMedicationFrequencySchema>;

// ------------------------------------------------------------------------------------------------ medication orders (R14-20)
export const MEDICATION_ORDER_STATUSES = ['active', 'stopped', 'completed'] as const;
export type MedicationOrderStatus = (typeof MEDICATION_ORDER_STATUSES)[number];

export const medicationOrderSchema = z.object({
  id: z.string(),
  admissionId: z.string(),
  /** The medicine master entry; null for a medicine written by name (cannot be supplied from stock). */
  medicineId: z.string().nullable(),
  medicineName: z.string(),
  dose: z.string(),
  route: z.string(),
  frequency: z
    .object({ id: z.string(), code: z.string(), name: z.string(), times: z.array(z.string()) })
    .nullable(),
  prn: z.boolean(),
  prnIndication: z.string().nullable(),
  startAt: z.string(),
  endAt: z.string().nullable(),
  instructions: z.string().nullable(),
  replacesOrderId: z.string().nullable(),
  orderedBy: ref,
  orderedAt: z.string(),
  status: z.enum(MEDICATION_ORDER_STATUSES),
  stoppedAt: z.string().nullable(),
  stoppedBy: ref.nullable(),
  stopReason: z.string().nullable(),
  /** Units supplied by the pharmacy for this order, net of returns. */
  suppliedQuantity: z.number().int(),
});
export type MedicationOrder = z.infer<typeof medicationOrderSchema>;
export const medicationOrderListSchema = z.object({ data: z.array(medicationOrderSchema) });

const medicationOrderFields = z.object({
  medicineId: z.uuid().optional(),
  /** Required when no medicine is chosen from the master. */
  medicineName: text(200).optional(),
  dose: text(60),
  route: text(40),
  frequencyId: z.uuid().optional(),
  prn: z.boolean().default(false),
  prnIndication: text(200).optional(),
  /** Defaults to now. */
  startAt: dateTime.optional(),
  endAt: dateTime.optional(),
  /** Alternative to `endAt`: the order ends this many days after it starts. */
  durationDays: z.number().int().min(1).max(365).optional(),
  instructions: z.string().trim().max(500).optional(),
});
const checkOrder = <T extends z.infer<typeof medicationOrderFields>>(o: T, ctx: z.RefinementCtx) => {
  if (!o.medicineId && !o.medicineName)
    ctx.addIssue({ code: 'custom', message: 'Choose a medicine.', path: ['medicineId'] });
  if (o.prn && !o.prnIndication)
    ctx.addIssue({
      code: 'custom',
      message: 'Give the indication for an as-needed order.',
      path: ['prnIndication'],
    });
  if (!o.prn && o.prnIndication)
    ctx.addIssue({
      code: 'custom',
      message: 'Only as-needed orders take an indication.',
      path: ['prnIndication'],
    });
  if (!o.prn && !o.frequencyId)
    ctx.addIssue({ code: 'custom', message: 'Choose a frequency.', path: ['frequencyId'] });
  if (o.endAt && o.durationDays)
    ctx.addIssue({
      code: 'custom',
      message: 'Give an end time or a duration, not both.',
      path: ['durationDays'],
    });
};
export const medicationOrderInputSchema = medicationOrderFields.superRefine(checkOrder);
export type MedicationOrderInput = z.infer<typeof medicationOrderInputSchema>;
/** An order set: one or more orders written together. */
export const createMedicationOrdersSchema = z.object({
  orders: z.array(medicationOrderInputSchema).min(1).max(30),
});
export type CreateMedicationOrdersInput = z.infer<typeof createMedicationOrdersSchema>;
/** A change stops the order and starts a new one that replaces it (NU-03). */
export const changeMedicationOrderSchema = medicationOrderFields
  .extend({ reason: reasonSchema })
  .superRefine(checkOrder);
export type ChangeMedicationOrderInput = z.infer<typeof changeMedicationOrderSchema>;
export const stopMedicationOrderSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------------ MAR (R14-21)
export const ADMINISTRATION_OUTCOMES = ['given', 'held', 'refused', 'omitted'] as const;
export type AdministrationOutcome = (typeof ADMINISTRATION_OUTCOMES)[number];

export const administrationSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  /** The scheduled dose; null for an as-needed dose. */
  scheduledAt: z.string().nullable(),
  outcome: z.enum(ADMINISTRATION_OUTCOMES),
  actualAt: z.string(),
  recordedAt: z.string(),
  dose: z.string().nullable(),
  batch: z.object({ id: z.string(), batchNumber: z.string() }).nullable(),
  reason: z.string().nullable(),
  /** Minutes between the actual time and the time it was recorded, when beyond `nursing.lateEntryMinutes`. */
  lateMinutes: z.number().int().nullable(),
  recordedBy: ref,
  ...errorMark,
});
export type Administration = z.infer<typeof administrationSchema>;

export const DOSE_STATES = ['upcoming', 'due', 'overdue', ...ADMINISTRATION_OUTCOMES] as const;
export type DoseState = (typeof DOSE_STATES)[number];
export const scheduledDoseSchema = z.object({
  scheduledAt: z.string(),
  state: z.enum(DOSE_STATES),
  /** The current (not in error) record for this dose. */
  administrationId: z.string().nullable(),
});
export type ScheduledDose = z.infer<typeof scheduledDoseSchema>;
export const marSchema = z.object({
  from: z.string(),
  to: z.string(),
  orders: z.array(
    z.object({
      order: medicationOrderSchema,
      doses: z.array(scheduledDoseSchema),
      /** Every record for the order in the period, including PRN doses and entries in error. */
      administrations: z.array(administrationSchema),
    }),
  ),
});
export type Mar = z.infer<typeof marSchema>;
export const marQuerySchema = z.object({
  /** Local date in the branch's time zone; defaults to today. */
  date: isoDate.optional(),
  days: z.coerce.number().int().min(1).max(7).default(1),
});
export type MarQuery = z.infer<typeof marQuerySchema>;

export const recordAdministrationSchema = z
  .object({
    orderId: z.uuid(),
    /** The scheduled dose; omit for an as-needed dose. */
    scheduledAt: dateTime.optional(),
    outcome: z.enum(ADMINISTRATION_OUTCOMES),
    /** Defaults to now. */
    actualAt: dateTime.optional(),
    dose: text(60).optional(),
    batchId: z.uuid().optional(),
    reason: reasonSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.outcome === 'given' && !v.dose)
      ctx.addIssue({ code: 'custom', message: 'Give the dose given.', path: ['dose'] });
    if (v.outcome !== 'given' && !v.reason)
      ctx.addIssue({ code: 'custom', message: 'Give the reason.', path: ['reason'] });
    if (v.outcome !== 'given' && (v.dose || v.batchId))
      ctx.addIssue({ code: 'custom', message: 'Only a given dose has a dose and batch.', path: ['dose'] });
  });
export type RecordAdministrationInput = z.infer<typeof recordAdministrationSchema>;
export const markErrorSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------------ ward supply (R14-22)
export const wardSupplyReturnSchema = z.object({
  id: z.string(),
  quantity: z.number().int(),
  reason: z.string(),
  returnedAt: z.string(),
  returnedBy: ref,
});
export const wardSupplyLineSchema = z.object({
  id: z.string(),
  lineNo: z.number().int(),
  orderId: z.string(),
  medicine: z.object({ id: z.string(), name: z.string() }),
  batch: z.object({ id: z.string(), batchNumber: z.string(), expiryDate: z.string() }),
  quantity: z.number().int(),
  returnedQuantity: z.number().int(),
  mrpMinor: z.number().int(),
  taxRateBp: z.number().int(),
  /** The line's current charge: unbilled lines can still be returned. */
  chargeId: z.string().nullable(),
  chargeStatus: z.enum(['unbilled', 'billed', 'cancelled']).nullable(),
  returns: z.array(wardSupplyReturnSchema),
});
export type WardSupplyLine = z.infer<typeof wardSupplyLineSchema>;
export const wardSupplySchema = z.object({
  id: z.string(),
  number: z.string(),
  admissionId: z.string(),
  store: ref,
  issuedAt: z.string(),
  issuedBy: ref,
  lines: z.array(wardSupplyLineSchema),
});
export type WardSupply = z.infer<typeof wardSupplySchema>;
export const wardSupplyListSchema = z.object({ data: z.array(wardSupplySchema) });
export const issueWardSupplySchema = z.object({
  storeId: z.uuid(),
  lines: z
    .array(z.object({ orderId: z.uuid(), quantity: z.number().int().min(1).max(10_000) }))
    .min(1)
    .max(50),
});
export type IssueWardSupplyInput = z.infer<typeof issueWardSupplySchema>;
export const returnWardSupplySchema = z.object({
  quantity: z.number().int().min(1).max(10_000),
  reason: reasonSchema,
});
export type ReturnWardSupplyInput = z.infer<typeof returnWardSupplySchema>;

/** The pharmacy's work list: active orders on admitted patients that name a master medicine. */
export const wardSupplyQueueSchema = z.object({
  data: z.array(
    z.object({
      admission: z.object({
        id: z.string(),
        number: z.string(),
        patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }),
        bed: z.object({ code: z.string(), ward: z.string() }).nullable(),
      }),
      order: medicationOrderSchema,
    }),
  ),
});
export const wardSupplyQueueQuerySchema = z.object({ branchId: z.uuid().optional() });

// ------------------------------------------------------------------------------------------------ intake and output (R14-23)
export const INTAKE_ROUTES = ['oral', 'iv', 'tube', 'blood', 'other'] as const;
export const OUTPUT_ROUTES = ['urine', 'drain', 'vomit', 'stool', 'tube', 'other'] as const;
export const intakeOutputSchema = z.object({
  id: z.string(),
  kind: z.enum(['intake', 'output']),
  route: z.string(),
  volumeMl: z.number().int(),
  note: z.string().nullable(),
  actualAt: z.string(),
  recordedAt: z.string(),
  lateMinutes: z.number().int().nullable(),
  recordedBy: ref,
  ...errorMark,
});
export type IntakeOutputEntry = z.infer<typeof intakeOutputSchema>;
export const intakeOutputBalanceSchema = z.object({
  /** Local date in the branch's time zone. */
  date: z.string(),
  intakeMl: z.number().int(),
  outputMl: z.number().int(),
  balanceMl: z.number().int(),
});
export const intakeOutputListSchema = z.object({
  data: z.array(intakeOutputSchema),
  /** 24-hour balance per day, newest first; entries in error are left out. */
  balances: z.array(intakeOutputBalanceSchema),
});
export const recordIntakeOutputSchema = z
  .object({
    kind: z.enum(['intake', 'output']),
    route: z.enum(['oral', 'iv', 'tube', 'blood', 'urine', 'drain', 'vomit', 'stool', 'other']),
    volumeMl: z.number().int().min(0).max(10_000),
    note: z.string().trim().max(300).optional(),
    actualAt: dateTime.optional(),
  })
  .refine(
    (v) =>
      v.kind === 'intake'
        ? (INTAKE_ROUTES as readonly string[]).includes(v.route)
        : (OUTPUT_ROUTES as readonly string[]).includes(v.route),
    { message: 'This route does not fit the kind.', path: ['route'] },
  );
export type RecordIntakeOutputInput = z.infer<typeof recordIntakeOutputSchema>;

// ------------------------------------------------------------------------------------------------ nursing notes (R14-23)
export const NURSING_NOTE_KINDS = ['assessment', 'care_plan', 'note'] as const;
export type NursingNoteKind = (typeof NURSING_NOTE_KINDS)[number];
export const nursingNoteSchema = z.object({
  id: z.string(),
  kind: z.enum(NURSING_NOTE_KINDS),
  text: z.string(),
  actualAt: z.string(),
  recordedAt: z.string(),
  lateMinutes: z.number().int().nullable(),
  recordedBy: ref,
  ...errorMark,
});
export type NursingNote = z.infer<typeof nursingNoteSchema>;
export const nursingNoteListSchema = z.object({ data: z.array(nursingNoteSchema) });
export const createNursingNoteSchema = z.object({
  kind: z.enum(NURSING_NOTE_KINDS),
  text: text(10_000),
  actualAt: dateTime.optional(),
});
export type CreateNursingNoteInput = z.infer<typeof createNursingNoteSchema>;

// ------------------------------------------------------------------------------------------------ handovers (R14-23)
export const SHIFTS = ['morning', 'evening', 'night'] as const;
export type Shift = (typeof SHIFTS)[number];
export const handoverSchema = z.object({
  id: z.string(),
  wardId: z.string(),
  shiftDate: z.string(),
  shift: z.enum(SHIFTS),
  note: z.string(),
  writtenAt: z.string(),
  writtenBy: ref,
});
export type Handover = z.infer<typeof handoverSchema>;
export const handoverListSchema = z.object({ data: z.array(handoverSchema) });
export const handoverListQuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export const createHandoverSchema = z.object({
  shiftDate: isoDate,
  shift: z.enum(SHIFTS),
  note: text(10_000),
});
export type CreateHandoverInput = z.infer<typeof createHandoverSchema>;

// ------------------------------------------------------------------------------------------------ station board (R14-24)
export const NURSING_TASK_KINDS = ['dose', 'collection'] as const;
export const nursingTaskSchema = z.object({
  kind: z.enum(NURSING_TASK_KINDS),
  label: z.string(),
  /** Scheduled time of a dose, or when the specimen was ordered. */
  at: z.string(),
  overdue: z.boolean(),
  /** The medication order or lab order the task comes from. */
  refId: z.string(),
});
export type NursingTask = z.infer<typeof nursingTaskSchema>;
export const stationBoardSchema = z.object({
  ward: z.object({ id: z.string(), code: z.string(), name: z.string() }),
  generatedAt: z.string(),
  patients: z.array(
    z.object({
      admission: z.object({ id: z.string(), number: z.string() }),
      patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }),
      bed: z.object({ id: z.string(), code: z.string() }).nullable(),
      tasks: z.array(nursingTaskSchema),
    }),
  ),
  /** Handovers written for the ward today (local date). */
  handoversToday: z.array(handoverSchema),
});
export type StationBoard = z.infer<typeof stationBoardSchema>;
export const stationBoardQuerySchema = z.object({
  /** Tasks up to this many hours ahead. */
  hoursAhead: z.coerce.number().int().min(0).max(24).default(2),
});
