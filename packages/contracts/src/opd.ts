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
  /** `direct`: walk-in visit for tests or procedures, without a staff doctor or token (R13-8). */
  type: z.enum(['opd', 'direct', 'ipd', 'emergency']),
  branchId: z.string(),
  branchName: z.string(),
  department: ref.nullable(),
  /** Null on direct visits, and on emergency visits until a doctor takes them. */
  doctor: ref.nullable(),
  referringDoctor: z.string().nullable(),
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
  source: z.enum(['appointment', 'walk_in', 'referral', 'direct', 'admission', 'emergency']),
  category: z.enum(['new', 'follow_up']),
  freeFollowUpOf: z.object({ id: z.string(), number: z.string() }).nullable(),
  referredFrom: z.object({ id: z.string(), number: z.string(), doctor: ref }).nullable(),
  referrals: z.array(z.object({ id: z.string(), number: z.string(), doctor: ref, status: z.string() })),
  referralNote: z.string().nullable(),
  reason: z.string().nullable(),
  /** Coverage the visit is billed to (R15-4); null when the patient pays. */
  payer: z.object({ coverageId: z.string(), name: z.string() }).nullable(),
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
/** Direct visit for tests or procedures (R13-8). */
export const createDirectVisitSchema = z.object({
  branchId: z.uuid(),
  patientId: z.uuid(),
  departmentId: z.uuid().optional(),
  referringDoctor: text(200).optional(),
  reason: text(500).optional(),
});
export type CreateDirectVisitInput = z.infer<typeof createDirectVisitSchema>;
export const referVisitSchema = z.object({
  doctorId: z.uuid(),
  visitTypeId: z.uuid().optional(),
  note: text(1000),
});
export type ReferVisitInput = z.infer<typeof referVisitSchema>;

// ------------------------------------------------------------------------------------------------ billing
export const PAYMENT_MODES = ['cash', 'card', 'upi', 'bank_transfer', 'other'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];
/** Payment modes on a bill: money modes plus an applied deposit (R13-6). */
/** `online`: paid through a payment gateway link (R16-33); never chosen at the desk. */
export const BILL_PAYMENT_MODES = [...PAYMENT_MODES, 'deposit', 'online'] as const;
export const BILL_STATUSES = ['issued', 'partially_paid', 'paid', 'credited', 'cancelled'] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];

export const chargeSchema = z.object({
  id: z.string(),
  encounterId: z.string(),
  /** Null for medicines supplied to a ward (origin `medicine`). */
  service: z.object({ id: z.string(), code: z.string() }).nullable(),
  medicineId: z.string().nullable(),
  description: z.string(),
  quantity: z.number().int(),
  unitPriceMinor: z.number().int(),
  amountMinor: z.number().int(),
  taxRateBp: z.number().int(),
  taxMinor: z.number().int(),
  origin: z.enum(['consultation', 'manual', 'order', 'bed', 'medicine', 'ot', 'ambulance']),
  /** Doctor the charge is attributed to for revenue share (R13-11). */
  doctor: ref.nullable(),
  status: z.enum(['unbilled', 'billed', 'cancelled']),
  billId: z.string().nullable(),
  cancelReason: z.string().nullable(),
  createdAt: z.string(),
});
export type Charge = z.infer<typeof chargeSchema>;
export const addChargeSchema = z.object({
  serviceId: z.uuid(),
  quantity: z.number().int().min(1).max(1000).default(1),
  /** Attributed doctor (revenue share); defaults to the visit's doctor. */
  doctorId: z.uuid().optional(),
});
export type AddChargeInput = z.infer<typeof addChargeSchema>;
export const cancelChargeSchema = z.object({ reason: reasonSchema });

export const paymentSchema = z.object({
  id: z.string(),
  receiptNumber: z.string(),
  billId: z.string(),
  amountMinor: z.number().int(),
  mode: z.enum(BILL_PAYMENT_MODES),
  reference: z.string().nullable(),
  /** Paid by the payer (insurer, corporate) rather than the patient (R13-7). */
  payer: z.boolean(),
  depositId: z.string().nullable(),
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
  id: z.string(),
  lineNo: z.number().int(),
  description: z.string(),
  sacHsn: z.string().nullable(),
  quantity: z.number().int(),
  unitPriceMinor: z.number().int(),
  amountMinor: z.number().int(),
  taxRateBp: z.number().int(),
  taxMinor: z.number().int(),
  /** Discount taken off this line before tax; amountMinor is after the discount (R13-1). */
  discountMinor: z.number().int(),
  /** Value (before tax) already reversed by credit notes (BL-03). */
  creditedMinor: z.number().int(),
  creditedTaxMinor: z.number().int(),
  /** Pharmacy lines (Phase 13B): the medicine and batch sold; unitPriceMinor is the MRP, tax included (R13-25). */
  medicineId: z.string().nullable(),
  batch: z.object({ id: z.string(), batchNo: z.string(), expiryDate: z.string() }).nullable(),
  schedule: z.string().nullable(),
  prescriptionItem: z.number().int().nullable(),
  substituteReason: z.string().nullable(),
  /** Units already returned by credit notes. */
  returnedQuantity: z.number().int(),
});
export const billCreditNoteRefSchema = z.object({
  id: z.string(),
  number: z.string(),
  totalMinor: z.number().int(),
  status: z.enum(['issued', 'cancelled']),
  issuedAt: z.string(),
});
export const billRefundRefSchema = z.object({
  id: z.string(),
  number: z.string(),
  amountMinor: z.number().int(),
  mode: z.enum(PAYMENT_MODES),
  status: z.enum(['paid', 'voided']),
  paidAt: z.string(),
});
export const BILL_KINDS = ['opd', 'pharmacy'] as const;
export const billSchema = z.object({
  id: z.string(),
  number: z.string(),
  /** `pharmacy`: a pharmacy sale (Phase 13B), with or without a visit. */
  kind: z.enum(BILL_KINDS),
  branchId: z.string(),
  encounterId: z.string().nullable(),
  encounterNumber: z.string().nullable(),
  /** Null for a walk-in pharmacy customer; see `customer`. */
  patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }).nullable(),
  customer: z.object({ name: z.string(), phone: z.string().nullable() }).nullable(),
  storeId: z.string().nullable(),
  prescriptionId: z.string().nullable(),
  /** External prescriber recorded for Schedule H/H1 counter sales (PH-02). */
  prescriber: z.object({ name: z.string(), registrationNumber: z.string() }).nullable(),
  issuer: billIssuerSchema,
  lines: z.array(billLineSchema),
  subtotalMinor: z.number().int(),
  taxMinor: z.number().int(),
  totalMinor: z.number().int(),
  discountMinor: z.number().int(),
  discountReason: z.string().nullable(),
  /** Payer share (R13-7); null when the patient pays everything. */
  payer: z
    .object({
      coverageId: z.string(),
      name: z.string(),
      amountMinor: z.number().int(),
      creditedMinor: z.number().int(),
      paidMinor: z.number().int(),
      /** Settlement of the payer share (R15-8): TDS, moved to the patient, written off. */
      tdsMinor: z.number().int(),
      movedMinor: z.number().int(),
      writtenOffMinor: z.number().int(),
      balanceMinor: z.number().int(),
    })
    .nullable(),
  paidMinor: z.number().int(),
  creditedMinor: z.number().int(),
  refundedMinor: z.number().int(),
  /** total − credit notes − payments + refunds (R13-3); never below zero. */
  balanceMinor: z.number().int(),
  patientBalanceMinor: z.number().int(),
  /** Money to give back: payments kept beyond what is owed after credit notes. */
  refundDueMinor: z.number().int(),
  status: z.enum(BILL_STATUSES),
  issuedAt: z.string(),
  issuedBy: z.string().nullable(),
  cancelReason: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  payments: z.array(paymentSchema),
  creditNotes: z.array(billCreditNoteRefSchema),
  refunds: z.array(billRefundRefSchema),
  version: z.number().int(),
});
export type Bill = z.infer<typeof billSchema>;
export const billListQuerySchema = z.object({ branchId: z.uuid(), date: isoDate.optional() });
export const billListSchema = z.object({
  date: z.string(),
  data: z.array(billSchema.omit({ lines: true, issuer: true })),
});
/** Options when issuing a bill: discount (R13-1) and payer share (R13-7). */
export const issueBillSchema = z.preprocess(
  (v) => v ?? {},
  z
    .object({
      discount: z
        .object({
          kind: z.enum(['percent', 'amount']),
          /** Percent with up to two decimals, or an amount in paise. */
          value: z.number().positive(),
          reason: reasonSchema,
          approvalId: z.uuid().optional(),
        })
        .optional(),
      payer: z
        .object({
          coverageId: z.uuid(),
          amountMinor: z.number().int().min(1),
          /** Needed (with `claim:manage`) to exceed the approved pre-authorization (R15-6). */
          overrideReason: reasonSchema.optional(),
        })
        .optional(),
    })
    .refine((b) => !b.discount || b.discount.kind !== 'percent' || b.discount.value <= 100, {
      path: ['discount', 'value'],
      message: 'A percentage cannot be more than 100.',
    }),
);
export type IssueBillInput = z.infer<typeof issueBillSchema>;
export const cancelBillSchema = z.object({ reason: reasonSchema });
export const collectPaymentSchema = z
  .object({
    amountMinor: z.number().int().min(1).max(100_000_000_00),
    mode: z.enum(PAYMENT_MODES),
    reference: text(100).optional(),
    /** Payment of the payer share (R13-7). */
    payer: z.boolean().default(false),
  })
  .refine((p) => p.mode === 'cash' || !!p.reference, {
    path: ['reference'],
    message: 'Enter the transaction reference.',
  });
export type CollectPaymentInput = z.infer<typeof collectPaymentSchema>;
export const voidPaymentSchema = z.object({ reason: reasonSchema });
/** Pays part of the patient share from a deposit balance (R13-6). */
export const applyDepositSchema = z.object({
  depositId: z.uuid(),
  amountMinor: z.number().int().min(1),
});
export type ApplyDepositInput = z.infer<typeof applyDepositSchema>;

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
