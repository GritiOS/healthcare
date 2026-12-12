import { z } from 'zod';
import { reasonSchema } from './common';
import { templateDefinitionSchema } from './master-data';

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

export const CLINICAL_DOCUMENT_KINDS = ['vitals', 'consultation_note', 'template_note'] as const;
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
  /** True when the signed-in user wrote it. */
  isMine: z.boolean(),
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
