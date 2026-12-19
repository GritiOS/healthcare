import { z } from 'zod';

/** Phase 16D: interoperability (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §8). */

// ------------------------------------------------------------------------------------------------ FHIR R4 (R16-40)
/** FHIR resources and bundles are passed through as FHIR JSON; only their type is checked here. */
export const fhirResourceSchema = z.looseObject({ resourceType: z.string(), id: z.string().optional() });
export type FhirResource = z.infer<typeof fhirResourceSchema>;
export const FHIR_READ_TYPES = [
  'Patient',
  'Practitioner',
  'Organization',
  'Encounter',
  'Condition',
  'AllergyIntolerance',
  'Observation',
  'DiagnosticReport',
  'MedicationRequest',
  'DocumentReference',
  'Claim',
  'Coverage',
] as const;
export type FhirReadType = (typeof FHIR_READ_TYPES)[number];
/** Types that can be searched by patient (`?patient=`); the patient's `$everything` returns all of them. */
export const FHIR_PATIENT_TYPES = [
  'Encounter',
  'Condition',
  'AllergyIntolerance',
  'Observation',
  'DiagnosticReport',
  'MedicationRequest',
  'DocumentReference',
  'Claim',
  'Coverage',
] as const;
export const fhirSearchQuerySchema = z.object({ patient: z.uuid() });
export const fhirEverythingQuerySchema = z.object({
  /** Comma-separated resource types to include. */
  _type: z.string().max(300).optional(),
});

// ------------------------------------------------------------------------------------------------ lab machines (R16-42)
const analyzerCode = z.string().trim().min(1).max(40);
export const labAnalyzerInputSchema = z.object({
  branchId: z.uuid(),
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, 'Capital letters, digits and hyphens, 2 to 20.'),
  name: z.string().trim().min(2).max(100),
  /** The analyzer's test code → the organization's lab parameter code. */
  codeMap: z
    .record(analyzerCode, z.string().trim().min(1).max(20))
    .refine((m) => Object.keys(m).length <= 300, 'Up to 300 codes.')
    .default({}),
  isActive: z.boolean().default(true),
});
export type LabAnalyzerInput = z.infer<typeof labAnalyzerInputSchema>;
export const updateLabAnalyzerSchema = labAnalyzerInputSchema.omit({ branchId: true, code: true }).partial();
export const labAnalyzerSchema = z.object({
  id: z.string(),
  branch: z.object({ id: z.string(), name: z.string() }),
  code: z.string(),
  name: z.string(),
  codeMap: z.record(z.string(), z.string()),
  isActive: z.boolean(),
  lastMessageAt: z.string().nullable(),
  version: z.number().int(),
});
export type LabAnalyzer = z.infer<typeof labAnalyzerSchema>;
export const labAnalyzerListSchema = z.object({ data: z.array(labAnalyzerSchema) });

/** An HL7 v2 ORU^R01 message as text (MLLP framing is accepted and removed). */
export const hl7MessageInputSchema = z.object({ message: z.string().min(10).max(1_000_000) });
export const HL7_OUTCOMES = ['entered', 'partial', 'unmatched', 'duplicate'] as const;
export const hl7ResultSchema = z.object({
  outcome: z.enum(HL7_OUTCOMES),
  messageControlId: z.string(),
  specimenNumber: z.string().nullable(),
  /**
   * Results entered for verification (IO-02: never verified by the interface). Uploaded by staff, they are handed
   * over (`entered`); posted by middleware with an API key, they stay drafts for the laboratory to hand over.
   */
  entered: z.array(
    z.object({
      orderId: z.string(),
      orderNumber: z.string(),
      resultId: z.string(),
      status: z.enum(['draft', 'entered']),
      values: z.number().int(),
    }),
  ),
  /** Observations that were not taken, with the reason. */
  skipped: z.array(z.object({ code: z.string(), reason: z.string() })),
  /** The HL7 acknowledgement (MSA AA or AE) for the sending system. */
  ack: z.string(),
});
export type Hl7Result = z.infer<typeof hl7ResultSchema>;
export const analyzerMessageSchema = z.object({
  id: z.string(),
  messageControlId: z.string(),
  specimenNumber: z.string().nullable(),
  outcome: z.enum(HL7_OUTCOMES),
  summary: z.object({
    entered: z.number().int(),
    skipped: z.array(z.object({ code: z.string(), reason: z.string() })),
  }),
  receivedAt: z.string(),
});
export const analyzerMessageListSchema = z.object({ data: z.array(analyzerMessageSchema) });

// ------------------------------------------------------------------------------------------------ image archive (R16-43)
export const imagingStudySchema = z.object({
  orderId: z.string(),
  accessionNumber: z.string(),
  studyInstanceUid: z.string().nullable(),
  linkedAt: z.string().nullable(),
  viewerUrl: z.string().nullable(),
  /** Whether the organization's image archive is connected (its viewer then replaces the free image link). */
  archiveConnected: z.boolean(),
});
export type ImagingStudy = z.infer<typeof imagingStudySchema>;

// ------------------------------------------------------------------------------------------------ ABDM (R16-41)
/** Health information types of ABDM consent artefacts. */
export const ABDM_HI_TYPES = [
  'OPConsultation',
  'Prescription',
  'DiagnosticReport',
  'DischargeSummary',
  'ImmunizationRecord',
  'HealthDocumentRecord',
  'WellnessRecord',
] as const;
export type AbdmHiType = (typeof ABDM_HI_TYPES)[number];
export const ABDM_PURPOSES = ['CAREMGT', 'BTG', 'PUBHLTH', 'HPAYMT', 'DSRCH', 'PATRQT'] as const;
export const ABHA_VERIFICATIONS = ['document', 'abdm'] as const;

const abhaIdentifier = z.object({
  identifierId: z.string(),
  value: z.string(),
  verification: z.enum(ABHA_VERIFICATIONS).nullable(),
  verifiedAt: z.string().nullable(),
});
export const careContextSchema = z.object({
  id: z.string(),
  encounterId: z.string(),
  reference: z.string(),
  display: z.string(),
  hiTypes: z.array(z.string()),
  linkStatus: z.enum(['pending', 'requested', 'linked', 'failed']),
  linkError: z.string().nullable(),
  linkedAt: z.string().nullable(),
});
export type CareContext = z.infer<typeof careContextSchema>;
export const abdmPatientSchema = z.object({
  /** Whether the organization's ABDM connection is saved and switched on. */
  connected: z.boolean(),
  abhaNumber: abhaIdentifier.nullable(),
  abhaAddress: abhaIdentifier.nullable(),
  careContexts: z.array(careContextSchema),
});
export type AbdmPatient = z.infer<typeof abdmPatientSchema>;
/** Staff saw the ABHA card or app (document), or the patient confirmed with an ABDM OTP. */
export const abhaVerifyDocumentSchema = z.object({ identifierId: z.uuid() });
export const abhaOtpRequestSchema = z.object({
  abhaNumber: z
    .string()
    .trim()
    .regex(/^\d{2}-?\d{4}-?\d{4}-?\d{4}$/, 'ABHA numbers have 14 digits.'),
});
export const abhaOtpRequestedSchema = z.object({ txnId: z.string(), message: z.string() });
export const abhaOtpVerifySchema = z.object({
  txnId: z.string().min(1).max(100),
  otp: z.string().regex(/^\d{6}$/, 'Six digits.'),
});
export const abhaVerifiedSchema = z.object({
  abhaNumber: z.string(),
  abhaAddress: z.string().nullable(),
  /** Differences between the ABDM profile and the patient's record, for staff to check. */
  mismatches: z.array(z.enum(['name', 'sex', 'birth_year'])),
});

export const consentRequestInputSchema = z
  .object({
    purpose: z.enum(ABDM_PURPOSES).default('CAREMGT'),
    hiTypes: z.array(z.enum(ABDM_HI_TYPES)).min(1),
    dateFrom: z.iso.date(),
    dateTo: z.iso.date(),
    /** When the consent (and the data received under it) expires. */
    expiresAt: z.iso.date(),
  })
  .refine((v) => v.dateTo >= v.dateFrom, { path: ['dateTo'], message: 'The end is before the start.' });
export type ConsentRequestInput = z.infer<typeof consentRequestInputSchema>;
export const CONSENT_STATUSES = ['granted', 'denied', 'revoked', 'expired'] as const;
export const abdmConsentSchema = z.object({
  id: z.string(),
  role: z.enum(['hip', 'hiu']),
  consentId: z.string(),
  patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }).nullable(),
  abhaAddress: z.string(),
  hipId: z.string().nullable(),
  status: z.enum(CONSENT_STATUSES),
  purpose: z.string(),
  hiTypes: z.array(z.string()),
  dateFrom: z.string(),
  dateTo: z.string(),
  dataEraseAt: z.string().nullable(),
  careContexts: z.array(z.object({ patientReference: z.string(), careContextReference: z.string() })),
  fetchedAt: z.string().nullable(),
  records: z.number().int(),
  createdAt: z.string(),
});
export type AbdmConsent = z.infer<typeof abdmConsentSchema>;
export const abdmConsentListSchema = z.object({ data: z.array(abdmConsentSchema) });
export const consentRequestSchema = z.object({
  id: z.string(),
  patientId: z.string(),
  abhaAddress: z.string(),
  purpose: z.enum(ABDM_PURPOSES),
  hiTypes: z.array(z.string()),
  dateFrom: z.string(),
  dateTo: z.string(),
  expiresAt: z.string(),
  status: z.enum(['requested', 'granted', 'denied', 'expired', 'revoked', 'failed']),
  error: z.string().nullable(),
  consents: z.array(abdmConsentSchema),
  createdAt: z.string(),
});
export type ConsentRequest = z.infer<typeof consentRequestSchema>;
export const consentRequestListSchema = z.object({ data: z.array(consentRequestSchema) });
export const abdmTransferSchema = z.object({
  id: z.string(),
  consentId: z.string(),
  direction: z.enum(['sent', 'received']),
  transactionId: z.string(),
  careContexts: z.array(z.string()),
  entryCount: z.number().int(),
  outcome: z.enum(['delivered', 'failed', 'refused', 'stored']),
  error: z.string().nullable(),
  createdAt: z.string(),
});
export type AbdmTransfer = z.infer<typeof abdmTransferSchema>;
export const abdmTransferListSchema = z.object({ data: z.array(abdmTransferSchema) });
export const receivedRecordSchema = z.object({
  id: z.string(),
  careContextReference: z.string(),
  receivedAt: z.string(),
  bundle: fhirResourceSchema,
});
export const receivedRecordListSchema = z.object({ data: z.array(receivedRecordSchema) });

// ------------------------------------------------------------------------------------------------ NHCX (R16-44)
export const NHCX_USES = ['claim', 'preauthorization'] as const;
export const nhcxSubmissionSchema = z.object({
  id: z.string(),
  use: z.enum(NHCX_USES),
  claimId: z.string().nullable(),
  preauthorizationId: z.string().nullable(),
  recipientCode: z.string(),
  correlationId: z.string(),
  status: z.enum(['submitted', 'failed', 'responded']),
  error: z.string().nullable(),
  /** The payer's answer, when it came: outcome and amounts from the ClaimResponse. */
  response: z
    .object({
      outcome: z.string().nullable(),
      disposition: z.string().nullable(),
      approvedMinor: z.number().int().nullable(),
      preAuthRef: z.string().nullable(),
    })
    .nullable(),
  submittedAt: z.string(),
  respondedAt: z.string().nullable(),
});
export type NhcxSubmission = z.infer<typeof nhcxSubmissionSchema>;
export const nhcxSubmissionListSchema = z.object({ data: z.array(nhcxSubmissionSchema) });
