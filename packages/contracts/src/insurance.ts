import { z } from 'zod';
import { reasonSchema } from './common';

/** Phase 15A: insurance and TPA (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md §4–§6). Money is in paise. */

const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });
const isoDate = z.iso.date();
const money = z.number().int();
const amount = z.number().int().min(1).max(100_000_000_00);
const atLeastOne = (v: object) => Object.keys(v).length > 0;

// ------------------------------------------------------------------------------------------------ payers (R15-1, R15-2)
export const PAYER_KINDS = ['insurer', 'tpa', 'corporate', 'government_scheme'] as const;
export type PayerKind = (typeof PAYER_KINDS)[number];
export const payerSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(PAYER_KINDS),
  /** TPA administering an insurer's or scheme's claims. */
  tpa: ref.nullable(),
  contactPerson: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  claimNote: z.string().nullable(),
  creditDays: z.number().int(),
  /** Patient category whose tariffs price visits billed to this payer (R15-2). */
  priceCategory: ref.nullable(),
  /** Phase 16D: participant code on the National Health Claims Exchange. */
  nhcxCode: z.string().nullable(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type Payer = z.infer<typeof payerSchema>;
export const payerListQuerySchema = z.object({
  kind: z.enum(PAYER_KINDS).optional(),
  active: z.enum(['true', 'false']).optional(),
});
export const payerListSchema = z.object({ data: z.array(payerSchema) });
const payerFields = {
  name: text(200),
  kind: z.enum(PAYER_KINDS),
  tpaId: z.uuid().nullable(),
  contactPerson: text(200).nullable(),
  email: z.email().max(254).nullable(),
  phone: z.string().trim().min(3).max(30).nullable(),
  address: text(500).nullable(),
  claimNote: z.string().trim().max(1000).nullable(),
  creditDays: z.number().int().min(0).max(365),
  priceCategoryId: z.uuid().nullable(),
  nhcxCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9@._-]{2,99}$/, 'The participant code given by the exchange.')
    .nullable(),
};
export const createPayerSchema = z.object({
  code: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/, 'Letters, digits and hyphens, up to 20.'),
  name: payerFields.name,
  kind: payerFields.kind,
  tpaId: payerFields.tpaId.default(null),
  contactPerson: payerFields.contactPerson.default(null),
  email: payerFields.email.default(null),
  phone: payerFields.phone.default(null),
  address: payerFields.address.default(null),
  claimNote: payerFields.claimNote.default(null),
  creditDays: payerFields.creditDays.default(30),
  priceCategoryId: payerFields.priceCategoryId.default(null),
  nhcxCode: payerFields.nhcxCode.default(null),
});
export type CreatePayerInput = z.infer<typeof createPayerSchema>;
export const updatePayerSchema = z
  .object({ ...payerFields, isActive: z.boolean() })
  .partial()
  .refine(atLeastOne, 'Provide at least one field.');
export type UpdatePayerInput = z.infer<typeof updatePayerSchema>;

// ------------------------------------------------------------------------------------------------ shared references
const patientRef = z.object({ id: z.string(), name: z.string(), uhid: z.string() });
const encounterRef = z.object({ id: z.string(), number: z.string(), type: z.string(), status: z.string() });
const coverageRef = z.object({
  id: z.string(),
  planName: z.string().nullable(),
  policyNumber: z.string().nullable(),
  memberId: z.string().nullable(),
});
const payerRef = z.object({ id: z.string(), code: z.string(), name: z.string(), kind: z.enum(PAYER_KINDS) });
export const insuranceEventSchema = z.object({
  id: z.string(),
  kind: z.string(),
  status: z.string(),
  amountMinor: money.nullable(),
  payerReference: z.string().nullable(),
  note: z.string().nullable(),
  recordedAt: z.string(),
  recordedBy: ref.nullable(),
});
export type InsuranceEvent = z.infer<typeof insuranceEventSchema>;
export const insuranceDocumentSchema = z.object({
  id: z.string(),
  documentId: z.string(),
  title: z.string(),
  category: z.string(),
  addedAt: z.string(),
});
export const linkInsuranceDocumentSchema = z.object({ documentId: z.uuid() });
export type LinkInsuranceDocumentInput = z.infer<typeof linkInsuranceDocumentSchema>;
export const insuranceStepSchema = z.object({
  note: z.string().trim().max(2000).optional(),
  payerReference: text(100).optional(),
});
export type InsuranceStepInput = z.infer<typeof insuranceStepSchema>;
/** A payer query must say what was asked. */
export const insuranceQuerySchema = z.object({ note: text(2000) });
export type InsuranceQueryInput = z.infer<typeof insuranceQuerySchema>;
export const cancelInsuranceSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------------ pre-authorizations (R15-5)
export const PREAUTH_STATUSES = [
  'draft',
  'submitted',
  'query',
  'approved',
  'partially_approved',
  'rejected',
  'cancelled',
] as const;
export type PreauthStatus = (typeof PREAUTH_STATUSES)[number];
export const preauthSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  encounter: encounterRef,
  patient: patientRef,
  coverage: coverageRef,
  payer: payerRef,
  tpa: ref.nullable(),
  status: z.enum(PREAUTH_STATUSES),
  requestedMinor: money,
  approvedMinor: money,
  enhancements: z.number().int(),
  diagnosis: z.string(),
  treatment: z.string(),
  expectedDays: z.number().int().nullable(),
  payerReference: z.string().nullable(),
  submittedAt: z.string().nullable(),
  decidedAt: z.string().nullable(),
  cancelReason: z.string().nullable(),
  createdAt: z.string(),
  events: z.array(insuranceEventSchema),
  documents: z.array(insuranceDocumentSchema),
  version: z.number().int(),
});
export type Preauthorization = z.infer<typeof preauthSchema>;
export const preauthSummarySchema = preauthSchema.omit({ events: true, documents: true });
export type PreauthSummary = z.infer<typeof preauthSummarySchema>;
export const preauthListQuerySchema = z.object({
  branchId: z.uuid(),
  status: z.enum(PREAUTH_STATUSES).optional(),
  payerId: z.uuid().optional(),
  encounterId: z.uuid().optional(),
});
export const preauthListSchema = z.object({ data: z.array(preauthSummarySchema) });
export const createPreauthSchema = z.object({
  encounterId: z.uuid(),
  coverageId: z.uuid(),
  requestedMinor: amount,
  diagnosis: text(2000),
  treatment: text(2000),
  expectedDays: z.number().int().min(1).max(365).nullable().default(null),
});
export type CreatePreauthInput = z.infer<typeof createPreauthSchema>;
export const updatePreauthSchema = z
  .object({
    requestedMinor: amount,
    diagnosis: text(2000),
    treatment: text(2000),
    expectedDays: z.number().int().min(1).max(365).nullable(),
  })
  .partial()
  .refine(atLeastOne, 'Provide at least one field.');
export type UpdatePreauthInput = z.infer<typeof updatePreauthSchema>;
/** The payer's decision on the open request: the amount approved now (0 = rejected). */
export const decidePreauthSchema = z.object({
  approvedMinor: z.number().int().min(0).max(100_000_000_00),
  payerReference: text(100).optional(),
  note: z.string().trim().max(2000).optional(),
});
export type DecidePreauthInput = z.infer<typeof decidePreauthSchema>;
export const enhancePreauthSchema = z.object({ amountMinor: amount, note: text(2000) });
export type EnhancePreauthInput = z.infer<typeof enhancePreauthSchema>;

// ------------------------------------------------------------------------------------------------ claims (R15-7, R15-8)
export const CLAIM_STATUSES = [
  'draft',
  'submitted',
  'query',
  'partially_settled',
  'settled',
  'rejected',
  'cancelled',
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];
export const DISALLOWED_ACTIONS = ['moved_to_patient', 'written_off'] as const;
export const claimBillSchema = z.object({
  billId: z.string(),
  number: z.string(),
  issuedAt: z.string(),
  status: z.string(),
  /** Open payer share when the bill was added. */
  amountMinor: money,
  payerMinor: money,
  payerPaidMinor: money,
  payerTdsMinor: money,
  payerMovedMinor: money,
  payerWrittenOffMinor: money,
  payerBalanceMinor: money,
});
export const claimSettlementSchema = z.object({
  id: z.string(),
  receivedMinor: money,
  tdsMinor: money,
  disallowedMinor: money,
  disallowedAction: z.enum(DISALLOWED_ACTIONS).nullable(),
  reason: z.string().nullable(),
  payerReference: z.string().nullable(),
  settledOn: z.string(),
  recordedAt: z.string(),
  recordedBy: ref.nullable(),
});
export type ClaimSettlement = z.infer<typeof claimSettlementSchema>;
export const claimSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  encounter: encounterRef,
  patient: patientRef,
  coverage: coverageRef,
  payer: payerRef,
  tpa: ref.nullable(),
  status: z.enum(CLAIM_STATUSES),
  claimedMinor: money,
  receivedMinor: money,
  tdsMinor: money,
  disallowedMinor: money,
  /** Claimed less received, TDS and disallowed. */
  outstandingMinor: money,
  payerReference: z.string().nullable(),
  submittedAt: z.string().nullable(),
  settledAt: z.string().nullable(),
  /** Days since submission while money is outstanding. */
  daysOutstanding: z.number().int().nullable(),
  cancelReason: z.string().nullable(),
  createdAt: z.string(),
  bills: z.array(claimBillSchema),
  settlements: z.array(claimSettlementSchema),
  events: z.array(insuranceEventSchema),
  documents: z.array(insuranceDocumentSchema),
  version: z.number().int(),
});
export type Claim = z.infer<typeof claimSchema>;
export const claimSummarySchema = claimSchema.omit({
  bills: true,
  settlements: true,
  events: true,
  documents: true,
});
export type ClaimSummary = z.infer<typeof claimSummarySchema>;
export const claimListQuerySchema = z.object({
  branchId: z.uuid(),
  status: z.enum(CLAIM_STATUSES).optional(),
  payerId: z.uuid().optional(),
  encounterId: z.uuid().optional(),
});
export const claimListSchema = z.object({ data: z.array(claimSummarySchema) });
export const createClaimSchema = z.object({ encounterId: z.uuid(), coverageId: z.uuid() });
export type CreateClaimInput = z.infer<typeof createClaimSchema>;
export const settleClaimSchema = z
  .object({
    receivedMinor: z.number().int().min(0).max(100_000_000_00).default(0),
    tdsMinor: z.number().int().min(0).max(100_000_000_00).default(0),
    disallowedMinor: z.number().int().min(0).max(100_000_000_00).default(0),
    disallowedAction: z.enum(DISALLOWED_ACTIONS).optional(),
    reason: reasonSchema.optional(),
    /** UTR or cheque number of the payer's payment. */
    payerReference: text(100).optional(),
    settledOn: isoDate,
  })
  .refine((s) => s.receivedMinor + s.tdsMinor + s.disallowedMinor > 0, {
    path: ['receivedMinor'],
    message: 'Enter the amount received, TDS or the amount disallowed.',
  })
  .refine((s) => s.receivedMinor === 0 || !!s.payerReference, {
    path: ['payerReference'],
    message: 'Enter the payment reference (UTR).',
  })
  .refine((s) => s.disallowedMinor === 0 || (!!s.disallowedAction && !!s.reason), {
    path: ['disallowedAction'],
    message: 'Say whether the disallowed amount moves to the patient or is written off, and why.',
  })
  .refine((s) => s.disallowedMinor > 0 || (!s.disallowedAction && !s.reason), {
    path: ['disallowedAction'],
    message: 'There is no disallowed amount.',
  });
export type SettleClaimInput = z.infer<typeof settleClaimSchema>;

// ------------------------------------------------------------------------------------------------ payer on the visit (R15-4, R15-6)
export const setVisitPayerSchema = z.object({ coverageId: z.uuid().nullable(), reason: reasonSchema });
export type SetVisitPayerInput = z.infer<typeof setVisitPayerSchema>;
export const visitCoverageSchema = coverageRef.extend({
  payerName: z.string(),
  payer: payerRef.nullable(),
  validFrom: z.string().nullable(),
  validTo: z.string().nullable(),
});
export type VisitCoverage = z.infer<typeof visitCoverageSchema>;
export const visitInsuranceSchema = z.object({
  encounterId: z.string(),
  encounterStatus: z.string(),
  /** The coverage the visit is billed to; null when the patient pays. */
  payer: visitCoverageSchema.nullable(),
  /** The patient's active coverages. */
  coverages: z.array(visitCoverageSchema),
  /**
   * Cap on the payer share of the next bill (R15-6): approved pre-authorization total less the payer share already
   * billed. Null when no submitted pre-authorization exists for the visit's payer.
   */
  cap: z
    .object({
      coverageId: z.string(),
      approvedMinor: money,
      billedMinor: money,
      availableMinor: money,
    })
    .nullable(),
  preauthorizations: z.array(preauthSummarySchema),
  claims: z.array(claimSummarySchema),
  version: z.number().int(),
});
export type VisitInsurance = z.infer<typeof visitInsuranceSchema>;

// ------------------------------------------------------------------------------------------------ reports (R15-9)
export const INSURANCE_REPORTS = ['preauthorizations', 'claims', 'receivables', 'settlements'] as const;
export type InsuranceReportKind = (typeof INSURANCE_REPORTS)[number];
export const insuranceReportQuerySchema = z.object({
  branchId: z.uuid(),
  /** Period of creation (pre-authorizations, claims) or settlement date (settlements); receivables use `to`. */
  from: isoDate,
  to: isoDate,
  format: z.enum(['json', 'csv']).default('json'),
});
export type InsuranceReportQuery = z.infer<typeof insuranceReportQuerySchema>;
export const insuranceReportSchema = z.object({
  kind: z.enum(INSURANCE_REPORTS),
  title: z.string(),
  branchId: z.string(),
  from: z.string(),
  to: z.string(),
  columns: z.array(
    z.object({ key: z.string(), label: z.string(), type: z.enum(['text', 'money', 'number', 'date']) }),
  ),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
  totals: z.record(z.string(), z.number()).nullable(),
});
export type InsuranceReport = z.infer<typeof insuranceReportSchema>;
