import { z } from 'zod';
import { emailSchema, pageSchema, reasonSchema, timestampsSchema } from './common';

/**
 * Patient management (Phase 07, docs/phases/PHASE_07_PATIENTS.md). One record per person per organization with a
 * UHID. Searches go in POST bodies so PHI never appears in URLs (PT-10). Aadhaar is never stored.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const nullableText = (max: number) => text(max).nullable();
const isoDate = z.iso.date();
const partialUpdate = <T extends z.ZodRawShape>(shape: T) =>
  z
    .strictObject(shape)
    .partial()
    .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');

/** Mobile numbers in international format; a 10-digit Indian mobile is accepted and stored as +91XXXXXXXXXX. */
export const normalizeMobile = (value: string): string => {
  const digits = value.replace(/[\s()-]/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^0[6-9]\d{9}$/.test(digits)) return `+91${digits.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return `+${digits}`;
  return digits;
};
export const mobileSchema = z
  .string()
  .trim()
  .transform(normalizeMobile)
  .pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, 'Enter a 10-digit mobile or an international number.'));

const pastDate = isoDate.refine(
  (d) => d <= new Date().toISOString().slice(0, 10),
  'Date cannot be in the future.',
);

export const COMMUNICATION_CHANNELS = ['email', 'sms', 'whatsapp'] as const;
export type CommunicationChannel = (typeof COMMUNICATION_CHANNELS)[number];
export const PATIENT_SEXES = ['male', 'female', 'other', 'unknown'] as const;
export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;
export const MARITAL_STATUSES = ['single', 'married', 'divorced', 'widowed', 'separated', 'other'] as const;
/** Aadhaar is deliberately absent (SECURITY_COMPLIANCE.md). */
export const IDENTIFIER_TYPES = [
  'abha_number',
  'abha_address',
  'passport',
  'voter_id',
  'driving_licence',
  'pan',
  'other',
] as const;
export type IdentifierType = (typeof IDENTIFIER_TYPES)[number];

export const patientAddressSchema = z.object({
  line1: z.string().trim().max(200).optional(),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().max(100).optional(),
  district: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
  postalCode: z.string().trim().max(12).optional(),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .default('IN'),
});
export type PatientAddress = z.infer<typeof patientAddressSchema>;

const identifierValue = z.string().trim().min(1).max(100);
/** 12 digits in groups (Aadhaar) is refused as a value of any identifier type. */
const looksLikeAadhaar = (v: string) => /^\d{4}\s?\d{4}\s?\d{4}$/.test(v.trim());
export const identifierInputSchema = z
  .object({ type: z.enum(IDENTIFIER_TYPES), value: identifierValue, label: text(60).optional() })
  .superRefine((v, ctx) => {
    if (v.type !== 'abha_number' && looksLikeAadhaar(v.value))
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'Aadhaar numbers are not stored.' });
    if (v.type === 'abha_number' && !/^\d{2}-?\d{4}-?\d{4}-?\d{4}$/.test(v.value))
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'ABHA numbers have 14 digits.' });
    if (v.type === 'other' && !v.label)
      ctx.addIssue({ code: 'custom', path: ['label'], message: 'Name the identifier type.' });
  });
export type IdentifierInput = z.infer<typeof identifierInputSchema>;

export const contactInputSchema = z.object({
  name: text(200),
  relationship: text(60),
  mobile: mobileSchema.optional(),
  email: emailSchema.optional(),
  address: text(500).optional(),
  isEmergency: z.boolean().default(false),
  isGuardian: z.boolean().default(false),
});
export type ContactInput = z.infer<typeof contactInputSchema>;
export const updateContactSchema = partialUpdate({
  name: text(200),
  relationship: text(60),
  mobile: mobileSchema.nullable(),
  email: emailSchema.nullable(),
  address: nullableText(500),
  isEmergency: z.boolean(),
  isGuardian: z.boolean(),
  isActive: z.boolean(),
});

export const coverageInputSchema = z
  .object({
    /** Free text; taken from the payer when `payerId` is given (R15-3). */
    payerName: text(200).optional(),
    payerId: z.uuid().optional(),
    planName: text(200).optional(),
    policyNumber: text(100).optional(),
    memberId: text(100).optional(),
    validFrom: isoDate.optional(),
    validTo: isoDate.optional(),
  })
  .refine((c) => !c.validFrom || !c.validTo || c.validTo >= c.validFrom, {
    path: ['validTo'],
    message: 'Valid to must be on or after valid from.',
  })
  .refine((c) => !!c.payerName || !!c.payerId, {
    path: ['payerName'],
    message: 'Choose a payer or enter its name.',
  });
export type CoverageInput = z.infer<typeof coverageInputSchema>;
export const updateCoverageSchema = partialUpdate({
  payerName: text(200),
  payerId: z.uuid().nullable(),
  planName: nullableText(200),
  policyNumber: nullableText(100),
  memberId: nullableText(100),
  validFrom: isoDate.nullable(),
  validTo: isoDate.nullable(),
  isActive: z.boolean(),
});

// --------------------------------------------------------------------------------------------------- demographics
const demographics = {
  name: text(200),
  sex: z.enum(PATIENT_SEXES),
  /** Exact birth date. */
  birthDate: pastDate.optional(),
  /** Estimated age when the birth date is not known (PT-03); stored as an estimated birth date. */
  ageYears: z.number().int().min(0).max(130).optional(),
  ageMonths: z.number().int().min(0).max(11).optional(),
  mobile: mobileSchema.optional(),
  alternateMobile: mobileSchema.optional(),
  email: emailSchema.optional(),
  address: patientAddressSchema.optional(),
  bloodGroup: z.enum(BLOOD_GROUPS).optional(),
  maritalStatus: z.enum(MARITAL_STATUSES).optional(),
  occupation: text(100).optional(),
  preferredLanguage: text(50).optional(),
  categoryId: z.uuid().optional(),
  notes: text(1000).optional(),
};

export const registerPatientSchema = z
  .object({
    branchId: z.uuid(),
    ...demographics,
    /** Unknown patient (for example unconscious): only a temporary name is required (PT-04). */
    isUnknown: z.boolean().default(false),
    identifiers: z.array(identifierInputSchema).max(10).default([]),
    contacts: z.array(contactInputSchema).max(10).default([]),
    /** The user saw the duplicate warnings and confirms this is a different person (PT-03). */
    confirmNotDuplicate: z.boolean().default(false),
  })
  .superRefine((p, ctx) => {
    if (p.birthDate && p.ageYears !== undefined)
      ctx.addIssue({ code: 'custom', path: ['ageYears'], message: 'Give a birth date or an age, not both.' });
    if (!p.isUnknown && !p.birthDate && p.ageYears === undefined)
      ctx.addIssue({ code: 'custom', path: ['birthDate'], message: 'Enter the birth date or the age.' });
  });
export type RegisterPatientInput = z.infer<typeof registerPatientSchema>;

export const updatePatientSchema = z
  .strictObject({
    name: text(200),
    sex: z.enum(PATIENT_SEXES),
    birthDate: pastDate.nullable(),
    ageYears: z.number().int().min(0).max(130),
    ageMonths: z.number().int().min(0).max(11),
    mobile: mobileSchema.nullable(),
    alternateMobile: mobileSchema.nullable(),
    email: emailSchema.nullable(),
    address: patientAddressSchema.nullable(),
    bloodGroup: z.enum(BLOOD_GROUPS).nullable(),
    maritalStatus: z.enum(MARITAL_STATUSES).nullable(),
    occupation: nullableText(100),
    preferredLanguage: nullableText(50),
    categoryId: z.uuid().nullable(),
    notes: nullableText(1000),
    /** Channels the patient does not want messages on (AP-09). */
    communicationOptOuts: z.array(z.enum(COMMUNICATION_CHANNELS)).max(3),
    /** Set to false to complete an unknown patient (requires a birth date or age). */
    isUnknown: z.literal(false),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.')
  .refine((v) => !(v.birthDate && v.ageYears !== undefined), {
    path: ['ageYears'],
    message: 'Give a birth date or an age, not both.',
  });
export type UpdatePatientInput = z.infer<typeof updatePatientSchema>;

export const patientIdentifierSchema = z.object({
  id: z.string(),
  type: z.enum(IDENTIFIER_TYPES),
  value: z.string(),
  label: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: z.string(),
});
export const patientContactSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    relationship: z.string(),
    mobile: z.string().nullable(),
    email: z.string().nullable(),
    address: z.string().nullable(),
    isEmergency: z.boolean(),
    isGuardian: z.boolean(),
    isActive: z.boolean(),
  })
  .extend(timestampsSchema.shape);
export const patientCoverageSchema = z
  .object({
    id: z.string(),
    payerName: z.string(),
    /** Payer master the coverage is linked to (R15-3). */
    payer: z.object({ id: z.string(), name: z.string(), kind: z.string() }).nullable(),
    planName: z.string().nullable(),
    policyNumber: z.string().nullable(),
    memberId: z.string().nullable(),
    validFrom: z.string().nullable(),
    validTo: z.string().nullable(),
    isActive: z.boolean(),
  })
  .extend(timestampsSchema.shape);

const patientRef = z.object({ id: z.string(), uhid: z.string(), name: z.string() });

/** Row in search results and duplicate warnings. */
export const patientSummarySchema = z.object({
  id: z.string(),
  uhid: z.string(),
  name: z.string(),
  sex: z.enum(PATIENT_SEXES),
  birthDate: z.string().nullable(),
  birthDateEstimated: z.boolean(),
  mobile: z.string().nullable(),
  isUnknown: z.boolean(),
  status: z.enum(['active', 'merged']),
  registrationBranchId: z.string(),
  createdAt: z.string(),
});
export type PatientSummary = z.infer<typeof patientSummarySchema>;

export const patientSchema = patientSummarySchema
  .extend({
    alternateMobile: z.string().nullable(),
    email: z.string().nullable(),
    address: patientAddressSchema.nullable(),
    bloodGroup: z.enum(BLOOD_GROUPS).nullable(),
    maritalStatus: z.enum(MARITAL_STATUSES).nullable(),
    occupation: z.string().nullable(),
    preferredLanguage: z.string().nullable(),
    categoryId: z.string().nullable(),
    notes: z.string().nullable(),
    allergyStatus: z.enum(['unknown', 'none_known', 'has_allergies']),
    communicationOptOuts: z.array(z.enum(COMMUNICATION_CHANNELS)),
    identifiers: z.array(patientIdentifierSchema),
    contacts: z.array(patientContactSchema),
    coverages: z.array(patientCoverageSchema),
    mergedInto: patientRef.nullable(),
    mergedFrom: z.array(patientRef.extend({ mergeId: z.string() })),
    /** R14-45: records under legal hold may not be merged away. */
    legalHold: z.object({ reason: z.string(), at: z.string() }).nullable(),
  })
  .extend(timestampsSchema.shape);
export type Patient = z.infer<typeof patientSchema>;

// ------------------------------------------------------------------------------------------------ search + duplicates
export const patientSearchSchema = z.object({
  query: z.string().trim().min(2).max(200),
  by: z.enum(['auto', 'uhid', 'mobile', 'identifier', 'name']).default('auto'),
  includeMerged: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(20),
});
export type PatientSearchInput = z.infer<typeof patientSearchSchema>;
export const patientSearchResultSchema = z.object({
  data: z.array(
    patientSummarySchema.extend({
      matchedBy: z.enum(['uhid', 'merged_uhid', 'mobile', 'identifier', 'name']),
      /** When a merged patient's UHID matched, the survivor is returned and this names the merged UHID. */
      matchedUhid: z.string().nullable(),
    }),
  ),
});

export const duplicateCheckSchema = z.object({
  name: text(200).optional(),
  sex: z.enum(PATIENT_SEXES).optional(),
  birthDate: isoDate.optional(),
  ageYears: z.number().int().min(0).max(130).optional(),
  mobile: mobileSchema.optional(),
  identifiers: z
    .array(z.object({ type: z.enum(IDENTIFIER_TYPES), value: identifierValue }))
    .max(10)
    .default([]),
  /** Leave this patient out (when checking an existing record). */
  excludePatientId: z.uuid().optional(),
});
export type DuplicateCheckInput = z.infer<typeof duplicateCheckSchema>;
export const DUPLICATE_REASONS = ['identifier', 'mobile', 'name', 'birth_year', 'sex'] as const;
export const duplicateCandidatesSchema = z.object({
  data: z.array(
    z.object({
      patient: patientSummarySchema,
      score: z.number(),
      reasons: z.array(z.enum(DUPLICATE_REASONS)),
    }),
  ),
});
export type DuplicateCandidate = z.infer<typeof duplicateCandidatesSchema>['data'][number];

// -------------------------------------------------------------------------------------------------- clinical summary
export const SUMMARY_KINDS = ['allergies', 'medications', 'history'] as const;
export type SummaryKind = (typeof SUMMARY_KINDS)[number];
export const ALLERGY_CATEGORIES = ['medication', 'food', 'environment', 'other'] as const;
export const HISTORY_CATEGORIES = ['medical', 'surgical', 'family', 'social', 'other'] as const;

export const allergyInputSchema = z.object({
  category: z.enum(ALLERGY_CATEGORIES),
  substance: text(200),
  medicineId: z.uuid().optional(),
  reaction: text(500).optional(),
  severity: z.enum(['mild', 'moderate', 'severe']).optional(),
  note: text(1000).optional(),
});
export const updateAllergySchema = partialUpdate({
  category: z.enum(ALLERGY_CATEGORIES),
  substance: text(200),
  medicineId: z.uuid().nullable(),
  reaction: nullableText(500),
  severity: z.enum(['mild', 'moderate', 'severe']).nullable(),
  note: nullableText(1000),
  status: z.enum(['active', 'inactive']),
});
export const medicationInputSchema = z.object({
  name: text(200),
  medicineId: z.uuid().optional(),
  dose: text(100).optional(),
  frequency: text(100).optional(),
  route: text(50).optional(),
  startedOn: isoDate.optional(),
  note: text(1000).optional(),
});
export const updateMedicationSchema = partialUpdate({
  name: text(200),
  medicineId: z.uuid().nullable(),
  dose: nullableText(100),
  frequency: nullableText(100),
  route: nullableText(50),
  startedOn: isoDate.nullable(),
  note: nullableText(1000),
  status: z.enum(['active', 'stopped']),
});
export const historyInputSchema = z.object({
  category: z.enum(HISTORY_CATEGORIES),
  description: text(2000),
  codeSystem: text(30).optional(),
  code: text(30).optional(),
  onset: text(100).optional(),
});
export const updateHistorySchema = partialUpdate({
  category: z.enum(HISTORY_CATEGORIES),
  description: text(2000),
  codeSystem: nullableText(30),
  code: nullableText(30),
  onset: nullableText(100),
  status: z.enum(['active', 'resolved']),
});
export const SUMMARY_SCHEMAS = {
  allergies: { create: allergyInputSchema, update: updateAllergySchema },
  medications: { create: medicationInputSchema, update: updateMedicationSchema },
  history: { create: historyInputSchema, update: updateHistorySchema },
} as const;

const entryBase = z
  .object({ id: z.string(), errorReason: z.string().nullable(), createdBy: z.string().nullable() })
  .extend(timestampsSchema.shape);
export const allergySchema = entryBase.extend({
  category: z.enum(ALLERGY_CATEGORIES),
  substance: z.string(),
  medicineId: z.string().nullable(),
  reaction: z.string().nullable(),
  severity: z.enum(['mild', 'moderate', 'severe']).nullable(),
  note: z.string().nullable(),
  status: z.enum(['active', 'inactive', 'entered_in_error']),
});
export const medicationSchema = entryBase.extend({
  name: z.string(),
  medicineId: z.string().nullable(),
  dose: z.string().nullable(),
  frequency: z.string().nullable(),
  route: z.string().nullable(),
  startedOn: z.string().nullable(),
  note: z.string().nullable(),
  status: z.enum(['active', 'stopped', 'entered_in_error']),
});
export const historyEntrySchema = entryBase.extend({
  category: z.enum(HISTORY_CATEGORIES),
  description: z.string(),
  codeSystem: z.string().nullable(),
  code: z.string().nullable(),
  onset: z.string().nullable(),
  status: z.enum(['active', 'resolved', 'entered_in_error']),
});
export const clinicalSummarySchema = z.object({
  allergyStatus: z.enum(['unknown', 'none_known', 'has_allergies']),
  version: z.number().int(),
  allergies: z.array(allergySchema),
  medications: z.array(medicationSchema),
  history: z.array(historyEntrySchema),
});
export type ClinicalSummary = z.infer<typeof clinicalSummarySchema>;
export const allergyStatusSchema = z.object({ allergyStatus: z.enum(['unknown', 'none_known']) });
export const summaryQuerySchema = z.object({
  includeErrored: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .default(false),
});

// --------------------------------------------------------------------------------------------------------- documents
export const DOCUMENT_CATEGORIES = [
  'id_proof',
  'referral',
  'prior_record',
  'lab_report',
  'imaging',
  'prescription',
  'insurance',
  'consent_form',
  'other',
] as const;
export const DOCUMENT_CONTENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const;
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
/** Form fields sent with the multipart upload (`file` is the file part). */
export const uploadDocumentSchema = z.object({
  branchId: z.uuid(),
  category: z.enum(DOCUMENT_CATEGORIES),
  title: text(200),
  documentDate: pastDate.optional(),
  /** Attach to a visit of this patient (Phase 10, R10-12). */
  encounterId: z.uuid().optional(),
});
export type UploadDocumentInput = z.infer<typeof uploadDocumentSchema>;
export const patientDocumentSchema = z
  .object({
    id: z.string(),
    patientId: z.string(),
    hospitalId: z.string(),
    branchId: z.string(),
    category: z.enum(DOCUMENT_CATEGORIES),
    title: z.string(),
    documentDate: z.string().nullable(),
    fileName: z.string(),
    contentType: z.enum(DOCUMENT_CONTENT_TYPES),
    sizeBytes: z.number(),
    sha256: z.string(),
    status: z.enum(['active', 'entered_in_error']),
    errorReason: z.string().nullable(),
    encounterId: z.string().nullable(),
    createdBy: z.string().nullable(),
    /** Present on upload when organization storage passed 90% of the plan limit. */
    storageWarning: z.boolean().optional(),
  })
  .extend(timestampsSchema.shape);
export type PatientDocument = z.infer<typeof patientDocumentSchema>;
export const documentListQuerySchema = summaryQuerySchema;

// ------------------------------------------------------------------------------------------- privacy notice + consent
export const privacyNoticeSchema = z
  .object({
    id: z.string(),
    number: z.number().int(),
    status: z.enum(['draft', 'published', 'retired']),
    language: z.string(),
    title: z.string(),
    body: z.string(),
    publishedAt: z.string().nullable(),
  })
  .extend(timestampsSchema.shape);
export type PrivacyNotice = z.infer<typeof privacyNoticeSchema>;
export const createPrivacyNoticeSchema = z.object({
  title: text(200),
  body: z.string().trim().min(20).max(50000),
  language: z
    .string()
    .trim()
    .regex(/^[a-z]{2,3}(-[A-Z]{2})?$/)
    .default('en'),
});
export const updatePrivacyNoticeSchema = partialUpdate({
  title: text(200),
  body: z.string().trim().min(20).max(50000),
  language: z
    .string()
    .trim()
    .regex(/^[a-z]{2,3}(-[A-Z]{2})?$/),
});

export const CONSENT_DECISIONS = ['accepted', 'declined', 'withdrawn'] as const;
export const recordConsentSchema = z
  .object({
    privacyNoticeId: z.uuid(),
    branchId: z.uuid(),
    decision: z.enum(CONSENT_DECISIONS),
    givenBy: z.enum(['patient', 'guardian', 'representative']).default('patient'),
    givenByName: text(200).optional(),
    method: z.enum(['verbal', 'signed_paper', 'electronic']),
    note: text(500).optional(),
  })
  .refine((c) => c.givenBy === 'patient' || !!c.givenByName, {
    path: ['givenByName'],
    message: 'Enter the name of the person answering for the patient.',
  });
export type RecordConsentInput = z.infer<typeof recordConsentSchema>;
export const consentSchema = z.object({
  id: z.string(),
  patientId: z.string(),
  privacyNoticeId: z.string(),
  noticeNumber: z.number().int(),
  decision: z.enum(CONSENT_DECISIONS),
  givenBy: z.enum(['patient', 'guardian', 'representative']),
  givenByName: z.string().nullable(),
  method: z.enum(['verbal', 'signed_paper', 'electronic']),
  branchId: z.string(),
  note: z.string().nullable(),
  recordedAt: z.string(),
  recordedBy: z.string().nullable(),
});
export const consentListSchema = z.object({
  /** Latest decision first; `current` is the latest decision, if any. */
  current: consentSchema.nullable(),
  data: z.array(consentSchema),
});

// ------------------------------------------------------------------------------------------------------------ merges
export const mergePatientsSchema = z.object({
  survivorId: z.uuid(),
  mergedId: z.uuid(),
  reason: reasonSchema,
});
export const patientMergeSchema = z.object({
  id: z.string(),
  survivor: patientRef,
  merged: patientRef,
  reason: z.string(),
  moved: z.record(z.string(), z.number()),
  status: z.enum(['merged', 'unmerged']),
  createdAt: z.string(),
  createdBy: z.string().nullable(),
  unmergedAt: z.string().nullable(),
  unmergeReason: z.string().nullable(),
});
export const patientMergeListSchema = z.object({ data: z.array(patientMergeSchema) });

// ---------------------------------------------------------------------------------------------------------- timeline
export const timelineQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const timelineSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      occurredAt: z.string(),
      action: z.string(),
      actorLabel: z.string().nullable(),
      branchId: z.string().nullable(),
      reason: z.string().nullable(),
      patientId: z.string().nullable(),
      changes: z.record(z.string(), z.unknown()).nullable(),
    }),
  ),
  page: pageSchema,
});
