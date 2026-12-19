import { z } from 'zod';
import { reasonSchema } from './common';
import {
  codeReferenceInputSchema,
  codeReferenceSchema,
  routeSchema,
  templateDefinitionSchema,
} from './master-data';

/**
 * Clinical documents (Phase 10, docs/phases/PHASE_10_EMR.md): vitals, consultation notes and template notes with
 * draft → signed → amended versions, addenda and entered-in-error. No clinical ranges are shipped (R10-3).
 */

const ref = z.object({ id: z.string(), name: z.string() });
const longText = z.string().trim().max(10_000);

// ------------------------------------------------------------------------------------------------ vitals
/** Measurements and their physical-plausibility limits (input checks, not clinical ranges). */
export const VITALS = {
  temperatureC: { label: 'Temperature', unit: '°C', min: 25, max: 45, step: 0.1 },
  pulsePerMin: { label: 'Pulse', unit: '/min', min: 0, max: 300, step: 1 },
  respiratoryRatePerMin: { label: 'Respiratory rate', unit: '/min', min: 0, max: 120, step: 1 },
  systolicMmHg: { label: 'BP systolic', unit: 'mmHg', min: 30, max: 300, step: 1 },
  diastolicMmHg: { label: 'BP diastolic', unit: 'mmHg', min: 10, max: 250, step: 1 },
  spo2Percent: { label: 'SpO₂', unit: '%', min: 0, max: 100, step: 1 },
  heightCm: { label: 'Height', unit: 'cm', min: 20, max: 260, step: 0.1 },
  weightKg: { label: 'Weight', unit: 'kg', min: 0.3, max: 500, step: 0.1 },
  bloodGlucoseMgDl: { label: 'Blood glucose (random)', unit: 'mg/dL', min: 10, max: 1500, step: 1 },
} as const;
export type VitalKey = keyof typeof VITALS;
export const VITAL_KEYS = Object.keys(VITALS) as VitalKey[];

const vitalValue = (k: VitalKey) => z.number().min(VITALS[k].min).max(VITALS[k].max).optional();
export const vitalsContentSchema = z
  .object({
    temperatureC: vitalValue('temperatureC'),
    pulsePerMin: vitalValue('pulsePerMin'),
    respiratoryRatePerMin: vitalValue('respiratoryRatePerMin'),
    systolicMmHg: vitalValue('systolicMmHg'),
    diastolicMmHg: vitalValue('diastolicMmHg'),
    spo2Percent: vitalValue('spo2Percent'),
    heightCm: vitalValue('heightCm'),
    weightKg: vitalValue('weightKg'),
    bloodGlucoseMgDl: vitalValue('bloodGlucoseMgDl'),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine((v) => VITAL_KEYS.some((k) => v[k] !== undefined), 'Enter at least one measurement.')
  .refine(
    (v) => v.systolicMmHg === undefined || v.diastolicMmHg === undefined || v.diastolicMmHg < v.systolicMmHg,
    { path: ['diastolicMmHg'], message: 'Diastolic must be below systolic.' },
  )
  .refine((v) => (v.systolicMmHg === undefined) === (v.diastolicMmHg === undefined), {
    path: ['diastolicMmHg'],
    message: 'Enter both blood pressure values.',
  });
export type VitalsContent = z.infer<typeof vitalsContentSchema>;
export const vitalRangesSchema = z.partialRecord(
  z.enum(VITAL_KEYS as [VitalKey, ...VitalKey[]]),
  z
    .object({ low: z.number().optional(), high: z.number().optional() })
    .refine(
      (r) => r.low === undefined || r.high === undefined || r.low <= r.high,
      'Low must not exceed high.',
    ),
);
export type VitalRanges = z.infer<typeof vitalRangesSchema>;
export const recordVitalsSchema = z.object({
  values: vitalsContentSchema,
  recordedAt: z.iso.datetime({ offset: true }).optional(),
});
export type RecordVitalsInput = z.infer<typeof recordVitalsSchema>;

// ------------------------------------------------------------------------------------------------ notes
export const consultationNoteContentSchema = z
  .object({
    complaints: z
      .array(
        z.object({
          text: z.string().trim().min(1).max(200),
          duration: z.string().trim().min(1).max(50).optional(),
        }),
      )
      .max(30)
      .default([]),
    hpi: longText.optional(),
    examination: longText.optional(),
    assessment: longText.optional(),
    plan: longText.optional(),
    followUpNote: longText.optional(),
  })
  .strict();
export type ConsultationNoteContent = z.infer<typeof consultationNoteContentSchema>;
/** Signing needs something written (a complaint or any section). */
export const hasConsultationContent = (c: ConsultationNoteContent) =>
  c.complaints.length > 0 || !!(c.hpi || c.examination || c.assessment || c.plan || c.followUpNote);

export const templateAnswerSchema = z
  .union([z.string(), z.number(), z.boolean(), z.array(z.string())])
  .nullable();
export const templateNoteContentSchema = z
  .object({ values: z.record(z.string(), templateAnswerSchema) })
  .strict();
export type TemplateNoteContent = z.infer<typeof templateNoteContentSchema>;

// ------------------------------------------------------------------------------------------ diagnosis (Phase 11)
/** R11-2: a coded entry (code-system version stored), a diagnosis-list term, or free text. */
export const DIAGNOSIS_TYPES = ['primary', 'secondary'] as const;
export const DIAGNOSIS_CERTAINTIES = ['provisional', 'confirmed', 'differential'] as const;
export const diagnosisEntryInputSchema = z
  .object({
    /** A code from a published code-system version. */
    code: codeReferenceInputSchema.optional(),
    /** A term from the organization's diagnosis list. */
    termId: z.uuid().optional(),
    /** Free text (required when neither code nor term is given; ignored otherwise). */
    text: z.string().trim().min(2).max(300).optional(),
    type: z.enum(DIAGNOSIS_TYPES),
    certainty: z.enum(DIAGNOSIS_CERTAINTIES),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine((e) => !!(e.code || e.termId || e.text), {
    path: ['text'],
    message: 'Choose a code or a term, or type the diagnosis.',
  });
/** Stored entry: the server resolves code and term to their display text. */
export const diagnosisEntrySchema = z.object({
  code: codeReferenceSchema.nullable(),
  termId: z.string().nullable(),
  display: z.string(),
  type: z.enum(DIAGNOSIS_TYPES),
  certainty: z.enum(DIAGNOSIS_CERTAINTIES),
  note: z.string().nullable(),
});
export type DiagnosisEntry = z.infer<typeof diagnosisEntrySchema>;
export const diagnosisContentSchema = z
  .object({ entries: z.array(diagnosisEntryInputSchema).max(30).default([]) })
  .strict();

// --------------------------------------------------------------------------------------- prescription (Phase 11)
export const MEDICINE_TIMINGS = [
  'before_food',
  'after_food',
  'with_food',
  'empty_stomach',
  'bedtime',
] as const;
/** R14-8: a dated note during an inpatient stay; many per admission. */
export const progressNoteContentSchema = z.object({ note: z.string().trim().min(1).max(10000) }).strict();
export type ProgressNoteContent = z.infer<typeof progressNoteContentSchema>;
/** R14-10: free-text sections the hospital fills; nothing is suggested by the product. */
export const DISCHARGE_SUMMARY_SECTIONS = [
  'diagnosis',
  'presentingComplaints',
  'course',
  'procedures',
  'investigations',
  'conditionAtDischarge',
  'medicinesAndAdvice',
  'followUp',
] as const;
export const dischargeSummaryContentSchema = z
  .object(
    Object.fromEntries(DISCHARGE_SUMMARY_SECTIONS.map((k) => [k, longText.optional()])) as Record<
      (typeof DISCHARGE_SUMMARY_SECTIONS)[number],
      z.ZodOptional<typeof longText>
    >,
  )
  .strict();
export type DischargeSummaryContent = z.infer<typeof dischargeSummaryContentSchema>;
/** R15-24: free-text sections of an operation note; nothing is suggested by the product. */
export const OPERATION_NOTE_SECTIONS = [
  'preoperativeDiagnosis',
  'postoperativeDiagnosis',
  'procedure',
  'findings',
  'steps',
  'specimens',
  'bloodLoss',
  'complications',
  'implants',
  'postoperativeInstructions',
] as const;
/** R15-24: free-text sections of an anaesthesia record (the hospital's own form is not reproduced). */
export const ANAESTHESIA_RECORD_SECTIONS = [
  'preAnaesthesiaAssessment',
  'technique',
  'airway',
  'drugs',
  'fluids',
  'monitoring',
  'events',
  'recovery',
] as const;
const sectionsSchema = <K extends string>(keys: readonly K[]) =>
  z
    .object({
      surgeryId: z.uuid(),
      ...(Object.fromEntries(keys.map((k) => [k, longText.optional()])) as Record<
        K,
        z.ZodOptional<typeof longText>
      >),
    })
    .strict();
export const operationNoteContentSchema = sectionsSchema(OPERATION_NOTE_SECTIONS);
export type OperationNoteContent = z.infer<typeof operationNoteContentSchema>;
export const anaesthesiaRecordContentSchema = sectionsSchema(ANAESTHESIA_RECORD_SECTIONS);
export type AnaesthesiaRecordContent = z.infer<typeof anaesthesiaRecordContentSchema>;
export const DURATION_UNITS = ['days', 'weeks', 'months'] as const;
/** R11-3. Nothing is suggested by the product: every value is typed or chosen by the doctor. */
export const prescriptionItemInputSchema = z
  .object({
    medicineId: z.uuid().optional(),
    genericName: z.string().trim().min(1).max(200),
    brandName: z.string().trim().min(1).max(200).optional(),
    form: z.string().trim().min(1).max(50).optional(),
    strength: z.string().trim().min(1).max(100).optional(),
    route: routeSchema.optional(),
    dose: z.string().trim().min(1).max(100).optional(),
    frequency: z.string().trim().min(1).max(100).optional(),
    timing: z.enum(MEDICINE_TIMINGS).optional(),
    duration: z
      .union([
        z.object({ value: z.number().int().min(1).max(999), unit: z.enum(DURATION_UNITS) }).strict(),
        z.literal('continue'),
      ])
      .optional(),
    quantity: z.string().trim().min(1).max(50).optional(),
    instructions: z.string().trim().min(1).max(300).optional(),
  })
  .strict();
export type PrescriptionItemInput = z.infer<typeof prescriptionItemInputSchema>;
export const prescriptionContentSchema = z
  .object({
    items: z.array(prescriptionItemInputSchema).max(40).default([]),
    advice: z.string().trim().max(2000).optional(),
    reviewDate: z.iso.date().optional(),
    /** Stored at signing when an allergy match was overridden (R11-5). */
    allergyOverride: z
      .object({ reason: z.string().trim().min(3).max(500), substances: z.array(z.string()) })
      .strict()
      .optional(),
  })
  .strict();
export type PrescriptionContent = z.infer<typeof prescriptionContentSchema>;
/** Safety-check results (R11-5): record matches, not clinical advice. */
export const prescriptionAlertSchema = z.object({
  kind: z.enum(['allergy', 'duplicate', 'allergy_status_unknown', 'controlled']),
  /** Index of the line, when the alert is about a line. */
  item: z.number().int().nullable(),
  message: z.string(),
  /** Allergy and controlled alerts stop signing; an allergy alert can be overridden with a reason. */
  blocking: z.boolean(),
});
export type PrescriptionAlert = z.infer<typeof prescriptionAlertSchema>;
export const signClinicalDocumentSchema = z.object({
  /** Reason for signing a prescription despite an allergy match (R11-5). */
  allergyReason: z.string().trim().min(3).max(500).optional(),
});
export type SignClinicalDocumentInput = z.infer<typeof signClinicalDocumentSchema>;

export const CLINICAL_DOCUMENT_KINDS = [
  'vitals',
  'consultation_note',
  'template_note',
  'diagnosis',
  'prescription',
  'progress_note',
  'discharge_summary',
  'operation_note',
  'anaesthesia_record',
] as const;
export type ClinicalDocumentKind = (typeof CLINICAL_DOCUMENT_KINDS)[number];
export const CLINICAL_DOCUMENT_STATUSES = [
  'draft',
  'final',
  'superseded',
  'discarded',
  'entered_in_error',
] as const;

export const createClinicalDocumentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('consultation_note'), content: consultationNoteContentSchema }),
  z.object({ kind: z.literal('diagnosis'), content: diagnosisContentSchema }),
  z.object({ kind: z.literal('prescription'), content: prescriptionContentSchema }),
  z.object({ kind: z.literal('progress_note'), content: progressNoteContentSchema }),
  z.object({ kind: z.literal('discharge_summary'), content: dischargeSummaryContentSchema }),
  z.object({ kind: z.literal('operation_note'), content: operationNoteContentSchema }),
  z.object({ kind: z.literal('anaesthesia_record'), content: anaesthesiaRecordContentSchema }),
  z.object({
    kind: z.literal('template_note'),
    templateVersionId: z.uuid(),
    content: templateNoteContentSchema,
  }),
]);
export type CreateClinicalDocumentInput = z.infer<typeof createClinicalDocumentSchema>;
/** Content is checked against the document's kind on the server. */
export const updateClinicalDocumentSchema = z.object({ content: z.record(z.string(), z.unknown()) });
export const amendClinicalDocumentSchema = z.object({
  reason: reasonSchema,
  content: z.record(z.string(), z.unknown()),
  /** Reason for an allergy match on an amended prescription (R11-5). */
  allergyReason: z.string().trim().min(3).max(500).optional(),
});
export type AmendClinicalDocumentInput = z.infer<typeof amendClinicalDocumentSchema>;
export const clinicalReasonSchema = z.object({ reason: reasonSchema });
export const addAddendumSchema = z.object({ text: z.string().trim().min(1).max(5000) });

export const clinicalAddendumSchema = z.object({
  id: z.string(),
  text: z.string(),
  author: ref,
  createdAt: z.string(),
});
export const clinicalDocumentSchema = z.object({
  id: z.string(),
  documentId: z.string(),
  versionNo: z.number().int(),
  kind: z.enum(CLINICAL_DOCUMENT_KINDS),
  title: z.string(),
  encounterId: z.string(),
  encounterNumber: z.string(),
  serviceDate: z.string(),
  patientId: z.string(),
  branchId: z.string(),
  template: z
    .object({
      id: z.string(),
      versionId: z.string(),
      name: z.string(),
      number: z.number().int(),
      definition: templateDefinitionSchema,
    })
    .nullable(),
  content: z.record(z.string(), z.unknown()),
  /** Vitals only: calculated BMI and flags from the organization's ranges (none when no ranges are set). */
  bmi: z.number().nullable(),
  flags: z.record(z.string(), z.enum(['low', 'high'])),
  recordedAt: z.string(),
  author: ref,
  status: z.enum(CLINICAL_DOCUMENT_STATUSES),
  amendReason: z.string().nullable(),
  signedAt: z.string().nullable(),
  contentSha256: z.string().nullable(),
  supersededAt: z.string().nullable(),
  discardReason: z.string().nullable(),
  errorReason: z.string().nullable(),
  errorAt: z.string().nullable(),
  addenda: z.array(clinicalAddendumSchema),
  /** Prescription number, given at the first signature (R11-4). */
  documentNumber: z.string().nullable(),
  /** Prescription drafts: safety checks against the patient's record (R11-5). */
  alerts: z.array(prescriptionAlertSchema),
  /** True when the signed-in user wrote it. */
  isMine: z.boolean(),
  /**
   * R16-22: a sensitive record outside the caller's treating team. Content, template, addenda and alerts are left
   * out until the caller declares a reason (break-glass).
   */
  restricted: z.boolean(),
  version: z.number().int(),
});
export type ClinicalDocument = z.infer<typeof clinicalDocumentSchema>;
export const clinicalDocumentListSchema = z.object({ data: z.array(clinicalDocumentSchema) });
export const clinicalDocumentHistorySchema = z.object({
  document: clinicalDocumentSchema,
  versions: z.array(clinicalDocumentSchema),
});
export const visitDocumentsQuerySchema = z.object({
  includeClosed: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export const patientClinicalQuerySchema = z.object({
  kind: z.enum(CLINICAL_DOCUMENT_KINDS).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export const clinicalSettingsSchema = z.object({
  temperatureUnit: z.enum(['C', 'F']),
  vitalRanges: vitalRangesSchema,
});
export type ClinicalSettings = z.infer<typeof clinicalSettingsSchema>;

/** Body Mass Index from height (cm) and weight (kg), one decimal; null when either is missing. */
export function bmiOf(v: { heightCm?: number; weightKg?: number }): number | null {
  if (!v.heightCm || !v.weightKg) return null;
  const m = v.heightCm / 100;
  return Math.round((v.weightKg / (m * m)) * 10) / 10;
}

/** Flags against organization-supplied ranges only (R10-3). */
export function vitalFlags(v: Partial<Record<VitalKey, number>>, ranges: VitalRanges) {
  const out: Record<string, 'low' | 'high'> = {};
  for (const k of VITAL_KEYS) {
    const value = v[k];
    const r = ranges[k];
    if (value === undefined || !r) continue;
    if (r.low !== undefined && value < r.low) out[k] = 'low';
    else if (r.high !== undefined && value > r.high) out[k] = 'high';
  }
  return out;
}

export const celsiusToFahrenheit = (c: number) => Math.round(((c * 9) / 5) * 10 + 320) / 10;
export const fahrenheitToCelsius = (f: number) => Math.round((((f - 32) * 5) / 9) * 10) / 10;
