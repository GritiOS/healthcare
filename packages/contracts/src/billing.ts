import { z } from 'zod';
import { reasonSchema } from './common';
import { PAYMENT_MODES } from './opd';

/** Phase 13A: billing completion (docs/phases/PHASE_13_BILLING_PHARMACY.md §4–§7). */

const isoDate = z.iso.date();
const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });
const money = z.number().int();
const patientRef = z.object({ id: z.string(), name: z.string(), uhid: z.string() });
const withReference = <T extends { mode: string; reference?: string | undefined }>(o: T) =>
  o.mode === 'cash' || !!o.reference;
const referenceIssue = { path: ['reference'], message: 'Enter the transaction reference.' };

// ------------------------------------------------------------------------------------------- discount approvals (R13-1)
export const DISCOUNT_APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'used'] as const;
export const discountApprovalSchema = z.object({
  id: z.string(),
  branchId: z.string(),
  patient: patientRef,
  encounter: z.object({ id: z.string(), number: z.string() }).nullable(),
  maxAmountMinor: money,
  reason: z.string(),
  status: z.enum(DISCOUNT_APPROVAL_STATUSES),
  /** Pending and approved requests lapse at the end of the day they were made (R13-1). */
  expired: z.boolean(),
  validUntil: z.string(),
  requestedAt: z.string(),
  requestedBy: ref.nullable(),
  decidedAt: z.string().nullable(),
  decidedBy: ref.nullable(),
  decisionNote: z.string().nullable(),
  usedBill: z.object({ id: z.string(), number: z.string() }).nullable(),
  version: z.number().int(),
});
export type DiscountApproval = z.infer<typeof discountApprovalSchema>;
export const discountApprovalListQuerySchema = z.object({
  branchId: z.uuid(),
  patientId: z.uuid().optional(),
  status: z.enum(DISCOUNT_APPROVAL_STATUSES).optional(),
});
export const discountApprovalListSchema = z.object({ data: z.array(discountApprovalSchema) });
export const requestDiscountApprovalSchema = z.object({
  branchId: z.uuid(),
  patientId: z.uuid(),
  encounterId: z.uuid().optional(),
  maxAmountMinor: z.number().int().min(1),
  reason: reasonSchema,
});
export type RequestDiscountApprovalInput = z.infer<typeof requestDiscountApprovalSchema>;
export const decideDiscountApprovalSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: text(500).optional(),
});
export type DecideDiscountApprovalInput = z.infer<typeof decideDiscountApprovalSchema>;

// ------------------------------------------------------------------------------------------- credit notes (R13-2)
export const creditNoteLineSchema = z.object({
  billLineId: z.string(),
  lineNo: z.number().int(),
  description: z.string(),
  sacHsn: z.string().nullable(),
  taxRateBp: z.number().int(),
  amountMinor: money,
  taxMinor: money,
  /** Units returned (pharmacy returns, R13-26). */
  quantity: z.number().int().nullable(),
  damaged: z.boolean(),
});
export const creditNoteSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  bill: z.object({ id: z.string(), number: z.string(), issuedAt: z.string() }),
  /** Null for a walk-in pharmacy customer, named in `customerName`. */
  patient: patientRef.nullable(),
  customerName: z.string().nullable(),
  reason: z.string(),
  lines: z.array(creditNoteLineSchema),
  subtotalMinor: money,
  taxMinor: money,
  totalMinor: money,
  payerMinor: money,
  status: z.enum(['issued', 'cancelled']),
  issuedAt: z.string(),
  issuedBy: ref.nullable(),
  cancelReason: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  version: z.number().int(),
});
export type CreditNote = z.infer<typeof creditNoteSchema>;
export const issueCreditNoteSchema = z
  .object({
    reason: reasonSchema,
    /** Reverse everything still on the bill. */
    full: z.boolean().default(false),
    /** Value before tax to reverse per line; tax is reversed in proportion (R13-2). */
    lines: z
      .array(z.object({ lineNo: z.number().int().min(1), amountMinor: z.number().int().min(1) }))
      .max(200)
      .optional(),
  })
  .refine((c) => c.full || (c.lines?.length ?? 0) > 0, {
    path: ['lines'],
    message: 'Choose the lines to credit, or credit the full bill.',
  });
export type IssueCreditNoteInput = z.infer<typeof issueCreditNoteSchema>;
export const cancelCreditNoteSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------- deposits (R13-6)
export const depositSchema = z.object({
  id: z.string(),
  receiptNumber: z.string(),
  hospitalId: z.string(),
  branchId: z.string(),
  patient: patientRef,
  amountMinor: money,
  appliedMinor: money,
  refundedMinor: money,
  balanceMinor: money,
  mode: z.enum(PAYMENT_MODES),
  reference: z.string().nullable(),
  note: z.string().nullable(),
  receivedAt: z.string(),
  receivedBy: ref.nullable(),
  status: z.enum(['received', 'voided']),
  voidReason: z.string().nullable(),
  voidedAt: z.string().nullable(),
  version: z.number().int(),
});
export type Deposit = z.infer<typeof depositSchema>;
export const receiveDepositSchema = z
  .object({
    branchId: z.uuid(),
    patientId: z.uuid(),
    amountMinor: z.number().int().min(1).max(100_000_000_00),
    mode: z.enum(PAYMENT_MODES),
    reference: text(100).optional(),
    note: text(500).optional(),
  })
  .refine(withReference, referenceIssue);
export type ReceiveDepositInput = z.infer<typeof receiveDepositSchema>;
export const patientDepositsSchema = z.object({
  /** Unused balance of the patient's deposits at hospitals the user can see. */
  balanceMinor: money,
  data: z.array(depositSchema),
});
export const voidDepositSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------- refunds (R13-4)
export const refundSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  /** Null for a walk-in pharmacy customer, named in `customerName`. */
  patient: patientRef.nullable(),
  customerName: z.string().nullable(),
  bill: z.object({ id: z.string(), number: z.string() }).nullable(),
  deposit: z.object({ id: z.string(), receiptNumber: z.string() }).nullable(),
  amountMinor: money,
  mode: z.enum(PAYMENT_MODES),
  reference: z.string().nullable(),
  reason: z.string(),
  paidAt: z.string(),
  paidBy: ref.nullable(),
  status: z.enum(['paid', 'voided']),
  voidReason: z.string().nullable(),
  voidedAt: z.string().nullable(),
});
export type Refund = z.infer<typeof refundSchema>;
export const payRefundSchema = z
  .object({
    amountMinor: z.number().int().min(1),
    mode: z.enum(PAYMENT_MODES),
    reference: text(100).optional(),
    reason: reasonSchema,
  })
  .refine(withReference, referenceIssue);
export type PayRefundInput = z.infer<typeof payRefundSchema>;
export const voidRefundSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------- day-end closing (R13-9)
export const modeTotalsSchema = z.record(z.string(), z.object({ in: money, out: money }));
export const cashClosingSchema = z.object({
  id: z.string(),
  branchId: z.string(),
  cashier: ref,
  businessDate: z.string(),
  totals: modeTotalsSchema,
  expectedCashMinor: money,
  countedCashMinor: money,
  differenceMinor: money,
  note: z.string().nullable(),
  closedAt: z.string(),
});
export type CashClosing = z.infer<typeof cashClosingSchema>;
export const cashDayQuerySchema = z.object({ branchId: z.uuid(), date: isoDate.optional() });
/** What the signed-in cashier holds for a day, computed from records (BL-06). */
export const cashDaySchema = z.object({
  branchId: z.string(),
  businessDate: z.string(),
  cashier: ref,
  totals: modeTotalsSchema,
  expectedCashMinor: money,
  closing: cashClosingSchema.nullable(),
});
export type CashDay = z.infer<typeof cashDaySchema>;
export const closeCashDaySchema = z.object({
  branchId: z.uuid(),
  date: isoDate,
  countedCashMinor: z.number().int().min(0),
  note: text(500).optional(),
});
export type CloseCashDayInput = z.infer<typeof closeCashDaySchema>;
export const cashClosingListQuerySchema = z.object({ branchId: z.uuid(), from: isoDate, to: isoDate });
export const cashClosingListSchema = z.object({ data: z.array(cashClosingSchema) });

// ------------------------------------------------------------------------------------------- reports (R13-10)
export const FINANCE_REPORTS = [
  'collection',
  'bills',
  'credit_notes',
  'refunds',
  'outstanding',
  'gst',
  'deposits',
] as const;
export type FinanceReportKind = (typeof FINANCE_REPORTS)[number];
export const financeReportQuerySchema = z.object({
  branchId: z.uuid(),
  from: isoDate,
  to: isoDate,
  format: z.enum(['json', 'csv']).default('json'),
});
export type FinanceReportQuery = z.infer<typeof financeReportQuerySchema>;
/** A tabular report; money columns are in paise. */
export const financeReportSchema = z.object({
  kind: z.enum(FINANCE_REPORTS),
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
export type FinanceReport = z.infer<typeof financeReportSchema>;

// ------------------------------------------------------------------------------------------- revenue share (R13-11)
export const revenueShareRuleSchema = z.object({
  id: z.string(),
  doctor: ref,
  service: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  category: ref.nullable(),
  basis: z.enum(['percent', 'fixed']),
  percentBp: z.number().int().nullable(),
  amountMinor: money.nullable(),
  effectiveFrom: z.string(),
  effectiveTo: z.string().nullable(),
  version: z.number().int(),
});
export type RevenueShareRule = z.infer<typeof revenueShareRuleSchema>;
export const revenueShareRuleListQuerySchema = z.object({ doctorId: z.uuid().optional() });
export const revenueShareRuleListSchema = z.object({ data: z.array(revenueShareRuleSchema) });
export const revenueShareRuleInputSchema = z
  .object({
    doctorId: z.uuid(),
    serviceId: z.uuid().nullable().default(null),
    categoryId: z.uuid().nullable().default(null),
    basis: z.enum(['percent', 'fixed']),
    percentBp: z.number().int().min(1).max(10000).nullable().default(null),
    amountMinor: z.number().int().min(1).nullable().default(null),
    effectiveFrom: isoDate,
    effectiveTo: isoDate.nullable().default(null),
  })
  .refine((r) => !(r.serviceId && r.categoryId), {
    path: ['categoryId'],
    message: 'Choose a service or a category, not both.',
  })
  .refine((r) => (r.basis === 'percent' ? r.percentBp !== null : r.amountMinor !== null), {
    path: ['basis'],
    message: 'Enter the percentage or the amount.',
  })
  .refine((r) => !r.effectiveTo || r.effectiveTo >= r.effectiveFrom, {
    path: ['effectiveTo'],
    message: 'The end date is before the start date.',
  });
export type RevenueShareRuleInput = z.infer<typeof revenueShareRuleInputSchema>;
export const revenueShareStatementQuerySchema = z.object({
  doctorId: z.uuid(),
  from: isoDate,
  to: isoDate,
});
export const ownRevenueShareStatementQuerySchema = z.object({ from: isoDate, to: isoDate });
export const revenueSharePayoutSchema = z.object({
  id: z.string(),
  doctor: ref,
  hospitalId: z.string(),
  periodFrom: z.string(),
  periodTo: z.string(),
  amountMinor: money,
  mode: z.enum([...PAYMENT_MODES, 'cheque']),
  reference: z.string().nullable(),
  note: z.string().nullable(),
  paidAt: z.string(),
  status: z.enum(['paid', 'voided']),
  voidReason: z.string().nullable(),
  version: z.number().int(),
});
export type RevenueSharePayout = z.infer<typeof revenueSharePayoutSchema>;
export const revenueShareStatementSchema = z.object({
  doctor: ref,
  from: z.string(),
  to: z.string(),
  lines: z.array(
    z.object({
      accruedAt: z.string(),
      billNumber: z.string(),
      creditNoteNumber: z.string().nullable(),
      patientUhid: z.string(),
      description: z.string(),
      baseMinor: money,
      amountMinor: money,
    }),
  ),
  accruedMinor: money,
  /** Payouts recorded for periods overlapping this one. */
  payouts: z.array(revenueSharePayoutSchema),
  paidMinor: money,
  /** Everything accrued minus everything paid, up to the end of the period. */
  balanceMinor: money,
});
export type RevenueShareStatement = z.infer<typeof revenueShareStatementSchema>;
export const recordPayoutSchema = z
  .object({
    doctorId: z.uuid(),
    hospitalId: z.uuid(),
    periodFrom: isoDate,
    periodTo: isoDate,
    amountMinor: z.number().int().min(1),
    mode: z.enum([...PAYMENT_MODES, 'cheque']),
    reference: text(100).optional(),
    note: text(500).optional(),
  })
  .refine(withReference, referenceIssue)
  .refine((p) => p.periodTo >= p.periodFrom, { path: ['periodTo'], message: 'The end is before the start.' });
export type RecordPayoutInput = z.infer<typeof recordPayoutSchema>;
export const voidPayoutSchema = z.object({ reason: reasonSchema });
