import { z } from 'zod';
import { reasonSchema } from './common';
import { serviceOrderSchema } from './orders';
import { PATIENT_SEXES } from './patients';

/**
 * Laboratory and radiology (Phase 12, docs/phases/PHASE_12_LABORATORY_RADIOLOGY.md): investigation definitions,
 * modalities, specimens, versioned results. No clinical content is shipped: parameters, ranges, limits and report
 * sections come from the organization (D-08).
 */

const ref = z.object({ id: z.string(), name: z.string() });
const INVESTIGATION_KINDS = ['lab', 'radiology'] as const;
export type InvestigationKind = (typeof INVESTIGATION_KINDS)[number];

// ------------------------------------------------------------------------------------------- definitions (R12-2)
export const LAB_PARAMETER_TYPES = ['numeric', 'text', 'choice'] as const;
export const RANGE_SEXES = ['any', 'male', 'female'] as const;
/** Up to 150 years in days. */
const ageDays = z.number().int().min(0).max(54_750);
const finite = z.number().finite().min(-1e9).max(1e9);

export const referenceRangeSchema = z
  .object({
    sex: z.enum(RANGE_SEXES).default('any'),
    ageFromDays: ageDays.optional(),
    ageToDays: ageDays.optional(),
    low: finite.optional(),
    high: finite.optional(),
    /** Printed as the range, e.g. "Negative" or "< 200". */
    text: z.string().trim().min(1).max(100).optional(),
  })
  .strict()
  .refine((r) => r.low !== undefined || r.high !== undefined || r.text !== undefined, {
    message: 'Give a low limit, a high limit or a text.',
  })
  .refine((r) => r.low === undefined || r.high === undefined || r.low <= r.high, {
    message: 'The low limit is above the high limit.',
    path: ['high'],
  })
  .refine((r) => r.ageFromDays === undefined || r.ageToDays === undefined || r.ageFromDays <= r.ageToDays, {
    message: 'The age range is reversed.',
    path: ['ageToDays'],
  });
export type ReferenceRange = z.infer<typeof referenceRangeSchema>;

export const labParameterSchema = z
  .object({
    code: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,19}$/, 'Use capital letters, digits, - and _.'),
    name: z.string().trim().min(1).max(100),
    type: z.enum(LAB_PARAMETER_TYPES),
    unit: z.string().trim().min(1).max(30).optional(),
    decimals: z.number().int().min(0).max(4).optional(),
    choices: z.array(z.string().trim().min(1).max(60)).min(2).max(20).optional(),
    ranges: z.array(referenceRangeSchema).max(20).default([]),
    criticalLow: finite.optional(),
    criticalHigh: finite.optional(),
    /** Flag a change larger than this percentage from the patient's previous released value (R12-6). */
    deltaPercent: z.number().min(1).max(1000).optional(),
  })
  .strict()
  .superRefine((p, ctx) => {
    if (p.type === 'choice' && !p.choices)
      ctx.addIssue({ code: 'custom', path: ['choices'], message: 'A choice parameter needs choices.' });
    if (p.type !== 'choice' && p.choices)
      ctx.addIssue({ code: 'custom', path: ['choices'], message: 'Only choice parameters have choices.' });
    if (p.type !== 'numeric') {
      for (const k of ['decimals', 'criticalLow', 'criticalHigh', 'deltaPercent'] as const)
        if (p[k] !== undefined)
          ctx.addIssue({ code: 'custom', path: [k], message: 'Only numeric parameters have this.' });
      p.ranges.forEach((r, i) => {
        if (r.low !== undefined || r.high !== undefined)
          ctx.addIssue({ code: 'custom', path: ['ranges', i], message: 'Use a text range for this type.' });
      });
    }
    if (p.criticalLow !== undefined && p.criticalHigh !== undefined && p.criticalLow >= p.criticalHigh)
      ctx.addIssue({ code: 'custom', path: ['criticalHigh'], message: 'Critical limits are reversed.' });
  });
export type LabParameter = z.infer<typeof labParameterSchema>;

export const labDefinitionSchema = z
  .object({
    kind: z.literal('lab'),
    sampleType: z.string().trim().min(1).max(100),
    container: z.string().trim().min(1).max(100).optional(),
    method: z.string().trim().min(1).max(200).optional(),
    parameters: z.array(labParameterSchema).min(1).max(60),
  })
  .strict()
  .superRefine((d, ctx) => {
    const seen = new Set<string>();
    d.parameters.forEach((p, i) => {
      if (seen.has(p.code))
        ctx.addIssue({ code: 'custom', path: ['parameters', i, 'code'], message: 'Codes must be unique.' });
      seen.add(p.code);
    });
  });
export type LabDefinition = z.infer<typeof labDefinitionSchema>;

export const reportSectionSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/, 'Use lower-case letters, digits and _.'),
    label: z.string().trim().min(1).max(100),
    defaultText: z.string().trim().min(1).max(4000).optional(),
  })
  .strict();
export const radiologyDefinitionSchema = z
  .object({
    kind: z.literal('radiology'),
    preparation: z.string().trim().min(1).max(2000).optional(),
    durationMinutes: z.number().int().min(5).max(480).optional(),
    sections: z.array(reportSectionSchema).min(1).max(20),
  })
  .strict()
  .superRefine((d, ctx) => {
    const seen = new Set<string>();
    d.sections.forEach((s, i) => {
      if (seen.has(s.key))
        ctx.addIssue({ code: 'custom', path: ['sections', i, 'key'], message: 'Keys must be unique.' });
      seen.add(s.key);
    });
  });
export type RadiologyDefinition = z.infer<typeof radiologyDefinitionSchema>;

export const investigationDefinitionBodySchema = z.discriminatedUnion('kind', [
  labDefinitionSchema,
  radiologyDefinitionSchema,
]);
export type InvestigationDefinitionBody = z.infer<typeof investigationDefinitionBodySchema>;
export const putDefinitionSchema = z.object({ definition: investigationDefinitionBodySchema });

export const investigationDefinitionSchema = z.object({
  id: z.string(),
  serviceId: z.string(),
  kind: z.enum(INVESTIGATION_KINDS),
  number: z.number().int(),
  status: z.enum(['draft', 'published', 'retired']),
  definition: investigationDefinitionBodySchema,
  publishedAt: z.string().nullable(),
  version: z.number().int(),
});
export type InvestigationDefinition = z.infer<typeof investigationDefinitionSchema>;
export const investigationDefinitionListSchema = z.object({ data: z.array(investigationDefinitionSchema) });

export const investigationServiceSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(INVESTIGATION_KINDS),
  isActive: z.boolean(),
  published: z.object({ id: z.string(), number: z.number().int() }).nullable(),
  draft: z.object({ id: z.string(), number: z.number().int() }).nullable(),
});
export const investigationServiceListSchema = z.object({ data: z.array(investigationServiceSchema) });
export const investigationServiceQuerySchema = z.object({ kind: z.enum(INVESTIGATION_KINDS).optional() });

// --------------------------------------------------------------------------------------------- modalities (R12-11)
export const createModalitySchema = z
  .object({
    branchId: z.uuid(),
    code: z.string().regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, 'Use 2–20 capital letters, digits or -.'),
    name: z.string().trim().min(1).max(100),
    modalityType: z.string().trim().min(1).max(100),
    slotMinutes: z.number().int().min(5).max(480).default(15),
  })
  .strict();
export const updateModalitySchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    modalityType: z.string().trim().min(1).max(100).optional(),
    slotMinutes: z.number().int().min(5).max(480).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
export const modalitySchema = z.object({
  id: z.string(),
  branchId: z.string(),
  code: z.string(),
  name: z.string(),
  modalityType: z.string(),
  slotMinutes: z.number().int(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type Modality = z.infer<typeof modalitySchema>;
export const modalityListSchema = z.object({ data: z.array(modalitySchema) });
export const modalityQuerySchema = z.object({ branchId: z.uuid().optional() });
export const modalityScheduleQuerySchema = z.object({ date: z.iso.date() });

// --------------------------------------------------------------------------------------------- worklists
export const investigationWorklistQuerySchema = z.object({
  branchId: z.uuid(),
  /** Comma-separated statuses; default: everything not cancelled or reported. */
  status: z.string().max(200).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  search: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export const investigationPatientSchema = z.object({
  id: z.string(),
  uhid: z.string(),
  name: z.string(),
  sex: z.enum(PATIENT_SEXES),
  ageText: z.string().nullable(),
});
export const investigationWorklistItemSchema = serviceOrderSchema.extend({
  patient: investigationPatientSchema,
  overdue: z.boolean(),
  /** The version in work (draft or entered), if any. */
  working: z.object({ id: z.string(), status: z.string(), versionNumber: z.number().int() }).nullable(),
});
export type InvestigationWorklistItem = z.infer<typeof investigationWorklistItemSchema>;
export const investigationWorklistSchema = z.object({ data: z.array(investigationWorklistItemSchema) });

// --------------------------------------------------------------------------------------------- specimens (R12-4)
export const collectSchema = z
  .object({
    orderIds: z.array(z.uuid()).min(1).max(30),
    collectedAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();
export const rejectSpecimenSchema = z.object({ reason: reasonSchema });
export const sendOutSchema = z.object({ externalLab: z.string().trim().min(1).max(200) }).strict();
export const specimenSchema = z.object({
  id: z.string(),
  number: z.string(),
  patientId: z.string(),
  encounterId: z.string(),
  branchId: z.string(),
  sampleType: z.string(),
  status: z.enum(['collected', 'received', 'rejected']),
  collectedAt: z.string(),
  collectedBy: ref,
  receivedAt: z.string().nullable(),
  receivedBy: ref.nullable(),
  rejectedAt: z.string().nullable(),
  rejectReason: z.string().nullable(),
  orders: z.array(z.object({ id: z.string(), number: z.string(), serviceName: z.string() })),
  version: z.number().int(),
});
export type Specimen = z.infer<typeof specimenSchema>;
export const specimenListSchema = z.object({ data: z.array(specimenSchema) });
export const labelQuerySchema = z.object({
  ids: z
    .string()
    .min(36)
    .max(37 * 30),
});

// --------------------------------------------------------------------------------------------- radiology steps
export const scheduleOrderSchema = z
  .object({ modalityId: z.uuid(), start: z.iso.datetime({ offset: true }) })
  .strict();
export const modalityBookingSchema = z.object({
  orderId: z.string(),
  orderNumber: z.string(),
  serviceName: z.string(),
  patientName: z.string(),
  start: z.string(),
  end: z.string(),
  status: z.string(),
});
/** Bookings of a modality on a date; times are shown in the branch time zone. */
export const modalityScheduleSchema = z.object({
  timeZone: z.string(),
  data: z.array(modalityBookingSchema),
});

// --------------------------------------------------------------------------------------------- attachments (R12-10)
export const uploadAttachmentSchema = z.object({ title: z.string().trim().min(1).max(200) });
export const orderAttachmentSchema = z.object({
  id: z.string(),
  documentId: z.string(),
  patientId: z.string(),
  title: z.string(),
  category: z.string(),
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
  status: z.string(),
  createdAt: z.string(),
});
export type OrderAttachment = z.infer<typeof orderAttachmentSchema>;
export const orderAttachmentListSchema = z.object({ data: z.array(orderAttachmentSchema) });

// --------------------------------------------------------------------------------------------- results (R12-5)
export const LAB_FLAGS = ['low', 'high', 'critical_low', 'critical_high', 'abnormal'] as const;
export type LabFlag = (typeof LAB_FLAGS)[number];

export const labResultInputSchema = z
  .object({
    kind: z.literal('lab'),
    values: z
      .array(
        z
          .object({
            code: z.string().min(1).max(20),
            value: z.union([z.number().finite(), z.string().trim().max(500)]).nullable(),
            comment: z.string().trim().min(1).max(300).optional(),
          })
          .strict(),
      )
      .max(60),
    comment: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();
export const radiologyResultInputSchema = z
  .object({
    kind: z.literal('radiology'),
    sections: z
      .array(z.object({ key: z.string().min(1).max(30), text: z.string().trim().max(8000) }).strict())
      .max(20),
    impression: z.string().trim().max(4000),
    imageLink: z
      .url({ protocol: /^https$/, message: 'Use an https:// link.' })
      .max(2000)
      .optional(),
  })
  .strict();
export const resultInputSchema = z.discriminatedUnion('kind', [
  labResultInputSchema,
  radiologyResultInputSchema,
]);
export type ResultInput = z.infer<typeof resultInputSchema>;
export const createResultSchema = z.object({ content: resultInputSchema, reason: reasonSchema.optional() });
export const updateResultSchema = z.object({ content: resultInputSchema });
export const acknowledgeResultSchema = z.object({ note: z.string().trim().min(1).max(500).optional() });

/** Stored lab content: values with the definition's labels, the range used and the flags (R12-6). */
export const labResultValueSchema = z.object({
  code: z.string(),
  name: z.string(),
  type: z.enum(LAB_PARAMETER_TYPES),
  unit: z.string().nullable(),
  value: z.union([z.number(), z.string()]).nullable(),
  display: z.string(),
  range: z.string().nullable(),
  flag: z.enum(LAB_FLAGS).nullable(),
  delta: z.object({ previous: z.number(), previousAt: z.string(), changePercent: z.number() }).nullable(),
  comment: z.string().nullable(),
});
export type LabResultValue = z.infer<typeof labResultValueSchema>;
export const labResultContentSchema = z.object({
  kind: z.literal('lab'),
  sampleType: z.string().nullable(),
  method: z.string().nullable(),
  values: z.array(labResultValueSchema),
  comment: z.string().nullable(),
});
export const radiologyResultContentSchema = z.object({
  kind: z.literal('radiology'),
  sections: z.array(z.object({ key: z.string(), label: z.string(), text: z.string() })),
  impression: z.string(),
  imageLink: z.string().nullable(),
});
export const resultContentSchema = z.discriminatedUnion('kind', [
  labResultContentSchema,
  radiologyResultContentSchema,
]);
export type ResultContent = z.infer<typeof resultContentSchema>;

export const RESULT_STATUSES = ['draft', 'entered', 'final', 'superseded'] as const;
export const investigationResultSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  orderNumber: z.string(),
  serviceName: z.string(),
  encounterId: z.string(),
  patientId: z.string(),
  kind: z.enum(INVESTIGATION_KINDS),
  versionNumber: z.number().int(),
  status: z.enum(RESULT_STATUSES),
  content: resultContentSchema,
  hasAbnormal: z.boolean(),
  hasCritical: z.boolean(),
  correctionReason: z.string().nullable(),
  definitionNumber: z.number().int().nullable(),
  enteredBy: ref.nullable(),
  enteredAt: z.string().nullable(),
  verifiedBy: ref.nullable(),
  verifiedAt: z.string().nullable(),
  contentHash: z.string().nullable(),
  acknowledgement: z.object({ by: ref, at: z.string(), note: z.string().nullable() }).nullable(),
  version: z.number().int(),
});
export type InvestigationResult = z.infer<typeof investigationResultSchema>;
export const investigationResultListSchema = z.object({ data: z.array(investigationResultSchema) });
export const patientResultsQuerySchema = z.object({
  kind: z.enum(INVESTIGATION_KINDS).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

/** The form a result is entered against: the published definition or the free-text fallback (R12-2). */
export const resultFormSchema = z.object({
  order: serviceOrderSchema,
  patient: investigationPatientSchema,
  definition: investigationDefinitionBodySchema,
  definitionNumber: z.number().int().nullable(),
  /** Patient's age in days on the collection (or order) date, for range selection. */
  ageDays: z.number().int().nullable(),
  /** Previous released numeric values per parameter code, for delta checks. */
  previous: z.record(z.string(), z.object({ value: z.number(), at: z.string() })),
  versions: z.array(investigationResultSchema),
});
export type ResultForm = z.infer<typeof resultFormSchema>;

// --------------------------------------------------------------------------------------------- flags (R12-6)
/** The reference range that applies to a patient: sex-specific before "any", the narrowest age band first. */
export function pickRange(
  ranges: readonly ReferenceRange[],
  sex: string,
  ageDays: number | null,
): ReferenceRange | null {
  const fits = ranges.filter((r) => {
    if (r.sex !== 'any' && r.sex !== sex) return false;
    if (ageDays === null) return r.ageFromDays === undefined && r.ageToDays === undefined;
    if (r.ageFromDays !== undefined && ageDays < r.ageFromDays) return false;
    if (r.ageToDays !== undefined && ageDays > r.ageToDays) return false;
    return true;
  });
  const span = (r: ReferenceRange) => (r.ageToDays ?? 54_750) - (r.ageFromDays ?? 0);
  fits.sort((a, b) => (a.sex === 'any' ? 1 : 0) - (b.sex === 'any' ? 1 : 0) || span(a) - span(b));
  return fits[0] ?? null;
}

export function rangeText(r: ReferenceRange | null): string | null {
  if (!r) return null;
  if (r.text) return r.text;
  if (r.low !== undefined && r.high !== undefined) return `${r.low} – ${r.high}`;
  if (r.low !== undefined) return `≥ ${r.low}`;
  if (r.high !== undefined) return `≤ ${r.high}`;
  return null;
}

/** Compares a value with the organization's limits; this is a record comparison, not an interpretation. */
export function labFlag(
  p: LabParameter,
  value: number | string | null,
  range: ReferenceRange | null,
): LabFlag | null {
  if (value === null || value === '') return null;
  if (p.type !== 'numeric' || typeof value !== 'number') {
    if (range?.text && typeof value === 'string' && p.type === 'choice')
      return value.toLowerCase() === range.text.toLowerCase() ? null : 'abnormal';
    return null;
  }
  if (p.criticalLow !== undefined && value <= p.criticalLow) return 'critical_low';
  if (p.criticalHigh !== undefined && value >= p.criticalHigh) return 'critical_high';
  if (range?.low !== undefined && value < range.low) return 'low';
  if (range?.high !== undefined && value > range.high) return 'high';
  return null;
}

/** Percentage change from the previous value when it exceeds the parameter's delta limit. */
export function deltaCheck(
  p: LabParameter,
  value: number | string | null,
  previous: number | null,
): number | null {
  if (p.deltaPercent === undefined || typeof value !== 'number' || previous === null || previous === 0)
    return null;
  const change = ((value - previous) / Math.abs(previous)) * 100;
  return Math.abs(change) > p.deltaPercent ? Math.round(change * 10) / 10 : null;
}

export const isCriticalFlag = (f: LabFlag | null) => f === 'critical_low' || f === 'critical_high';

/** The definition used when a lab service has none published: one free-text result (R12-2). */
export function fallbackLabDefinition(service: {
  sampleType: string | null;
  resultUnit: string | null;
  referenceRange: string | null;
}): LabDefinition {
  return {
    kind: 'lab',
    sampleType: service.sampleType ?? 'Sample',
    parameters: [
      {
        code: 'RESULT',
        name: 'Result',
        type: 'text',
        ...(service.resultUnit ? { unit: service.resultUnit } : {}),
        ranges: service.referenceRange ? [{ sex: 'any', text: service.referenceRange.slice(0, 100) }] : [],
      },
    ],
  };
}
export const fallbackRadiologyDefinition = (): RadiologyDefinition => ({
  kind: 'radiology',
  sections: [{ key: 'findings', label: 'Findings' }],
});
