import { z } from 'zod';
import { reasonSchema } from './common';

/**
 * OPD visits (Encounter core), charges, bills, payments and the queue display board
 * (Phase 09, docs/phases/PHASE_09_OPD.md). Amounts are integers in paise.
 */

const isoDate = z.iso.date();
const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });

// ------------------------------------------------------------------------------------------------ visits
export const ENCOUNTER_STATUSES = [
  'arrived',
  'in_progress',
  'on_hold',
  'finished',
  'cancelled',
  'entered_in_error',
] as const;
export type EncounterStatus = (typeof ENCOUNTER_STATUSES)[number];
export const OPEN_ENCOUNTER_STATUSES = ['arrived', 'in_progress', 'on_hold'] as const;
export const BILLING_STATUSES = ['none', 'unbilled', 'billed', 'partially_paid', 'paid'] as const;
export type BillingStatus = (typeof BILLING_STATUSES)[number];

export const visitListQuerySchema = z
  .object({
    branchId: z.uuid().optional(),
    date: isoDate.optional(),
    doctorId: z.uuid().optional(),
    patientId: z.uuid().optional(),
    status: z.enum(ENCOUNTER_STATUSES).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .refine((q) => q.branchId || q.patientId, 'Choose a branch or a patient.');
export type VisitListQuery = z.infer<typeof visitListQuerySchema>;
export const openVisitsQuerySchema = z.object({ branchId: z.uuid() });
export const worklistQuerySchema = z.object({ branchId: z.uuid(), date: isoDate.optional() });

export const visitSchema = z.object({
  id: z.string(),
  number: z.string(),
  type: z.literal('opd'),
  branchId: z.string(),
  branchName: z.string(),
  department: ref.nullable(),
  doctor: ref,
  patient: z.object({
    id: z.string(),
    name: z.string(),
    uhid: z.string(),
    sex: z.string(),
    birthDate: z.string().nullable(),
    birthDateEstimated: z.boolean(),
    allergyStatus: z.string(),
  }),
  appointmentId: z.string().nullable(),
  appointmentNumber: z.string().nullable(),
  token: z.number().int().nullable(),
  queueStatus: z.string().nullable(),
  visitType: ref.nullable(),
  serviceDate: z.string(),
  source: z.enum(['appointment', 'walk_in', 'referral']),
  category: z.enum(['new', 'follow_up']),
  freeFollowUpOf: z.object({ id: z.string(), number: z.string() }).nullable(),
  referredFrom: z.object({ id: z.string(), number: z.string(), doctor: ref }).nullable(),
  referrals: z.array(z.object({ id: z.string(), number: z.string(), doctor: ref, status: z.string() })),
  referralNote: z.string().nullable(),
  reason: z.string().nullable(),
  status: z.enum(ENCOUNTER_STATUSES),
  arrivedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  holdReason: z.string().nullable(),
  followUp: z.enum(['none', 'date']).nullable(),
  followUpDate: z.string().nullable(),
  followUpAdvice: z.string().nullable(),
  endReason: z.string().nullable(),
  endedAt: z.string().nullable(),
  billingStatus: z.enum(BILLING_STATUSES),
  /** True when the signed-in user is the visit's doctor. */
  isMine: z.boolean(),
  version: z.number().int(),
});
export type Visit = z.infer<typeof visitSchema>;
export const visitListSchema = z.object({ date: z.string().nullable(), data: z.array(visitSchema) });

export const updateVisitSchema = z.object({ reason: text(500).nullable() });
export const holdVisitSchema = z.object({ reason: reasonSchema });
export const completeVisitSchema = z.object({
  /** Required when clinical documents are still drafts (R10-8): they stay drafts. */
  draftsReason: reasonSchema.optional(),
  followUp: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('none') }),
    z.object({ kind: z.literal('date'), date: isoDate, advice: text(1000).optional() }),
  ]),
});
export type CompleteVisitInput = z.infer<typeof completeVisitSchema>;
export const endVisitSchema = z.object({ reason: reasonSchema });
export const reassignVisitSchema = z.object({ doctorId: z.uuid() });
export const referVisitSchema = z.object({
  doctorId: z.uuid(),
  visitTypeId: z.uuid().optional(),
  note: text(1000),
});
export type ReferVisitInput = z.infer<typeof referVisitSchema>;

// ------------------------------------------------------------------------------------------------ billing
export const PAYMENT_MODES = ['cash', 'card', 'upi', 'bank_transfer', 'other'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const chargeSchema = z.object({
  id: z.string(),
  encounterId: z.string(),
  service: z.object({ id: z.string(), code: z.string() }),
  description: z.string(),
  quantity: z.number().int(),
  unitPriceMinor: z.number().int(),
  amountMinor: z.number().int(),
  taxRateBp: z.number().int(),
  taxMinor: z.number().int(),
  origin: z.enum(['consultation', 'manual', 'order']),
  status: z.enum(['unbilled', 'billed', 'cancelled']),
  billId: z.string().nullable(),
  cancelReason: z.string().nullable(),
  createdAt: z.string(),
});
export type Charge = z.infer<typeof chargeSchema>;
export const addChargeSchema = z.object({
  serviceId: z.uuid(),
  quantity: z.number().int().min(1).max(1000).default(1),
});
export type AddChargeInput = z.infer<typeof addChargeSchema>;
export const cancelChargeSchema = z.object({ reason: reasonSchema });

export const paymentSchema = z.object({
  id: z.string(),
  receiptNumber: z.string(),
  billId: z.string(),
  amountMinor: z.number().int(),
  mode: z.enum(PAYMENT_MODES),
  reference: z.string().nullable(),
  receivedAt: z.string(),
  receivedBy: z.string().nullable(),
  status: z.enum(['received', 'voided']),
  voidReason: z.string().nullable(),
  voidedAt: z.string().nullable(),
});
export type Payment = z.infer<typeof paymentSchema>;

export const billIssuerSchema = z.object({
  organization: z.string(),
  hospital: z.string(),
  legalName: z.string().nullable(),
  gstin: z.string().nullable(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  branch: z.string(),
});
export const billLineSchema = z.object({
  lineNo: z.number().int(),
  description: z.string(),
  sacHsn: z.string().nullable(),
  quantity: z.number().int(),
  unitPriceMinor: z.number().int(),
  amountMinor: z.number().int(),
  taxRateBp: z.number().int(),
  taxMinor: z.number().int(),
});
export const billSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  encounterId: z.string(),
  encounterNumber: z.string(),
  patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }),
  issuer: billIssuerSchema,
  lines: z.array(billLineSchema),
  subtotalMinor: z.number().int(),
  taxMinor: z.number().int(),
  totalMinor: z.number().int(),
  paidMinor: z.number().int(),
  balanceMinor: z.number().int(),
  status: z.enum(['issued', 'partially_paid', 'paid', 'cancelled']),
  issuedAt: z.string(),
  issuedBy: z.string().nullable(),
  cancelReason: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  payments: z.array(paymentSchema),
  version: z.number().int(),
});
export type Bill = z.infer<typeof billSchema>;
export const billListQuerySchema = z.object({ branchId: z.uuid(), date: isoDate.optional() });
export const billListSchema = z.object({
  date: z.string(),
  data: z.array(billSchema.omit({ lines: true, issuer: true })),
});
export const cancelBillSchema = z.object({ reason: reasonSchema });
export const collectPaymentSchema = z
  .object({
    amountMinor: z.number().int().min(1).max(100_000_000_00),
    mode: z.enum(PAYMENT_MODES),
    reference: text(100).optional(),
  })
  .refine((p) => p.mode === 'cash' || !!p.reference, {
    path: ['reference'],
    message: 'Enter the transaction reference.',
  });
export type CollectPaymentInput = z.infer<typeof collectPaymentSchema>;
export const voidPaymentSchema = z.object({ reason: reasonSchema });

export const visitBillingSchema = z.object({
  encounterId: z.string(),
  status: z.enum(BILLING_STATUSES),
  charges: z.array(chargeSchema),
  bills: z.array(billSchema),
  unbilledMinor: z.number().int(),
  balanceMinor: z.number().int(),
});
export type VisitBilling = z.infer<typeof visitBillingSchema>;

// ------------------------------------------------------------------------------------------------ display board
export const queueDisplayQuerySchema = z.object({ branchId: z.uuid(), doctorId: z.uuid().optional() });
/** Token numbers and doctor names only (OP-12). */
export const queueDisplaySchema = z.object({
  branchName: z.string(),
  date: z.string(),
  generatedAt: z.string(),
  doctors: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      calling: z.array(z.number().int()),
      next: z.array(z.number().int()),
      waiting: z.number().int(),
    }),
  ),
});
export type QueueDisplay = z.infer<typeof queueDisplaySchema>;
