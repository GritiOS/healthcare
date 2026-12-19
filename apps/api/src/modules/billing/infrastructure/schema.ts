import { bigint, boolean, date, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { standardColumns } from '../../../platform/database';

const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => bigint(name, { mode: 'number' });
const base = () => ({ id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });

export interface IssuerSnapshot {
  organization: string;
  hospital: string;
  legalName: string | null;
  gstin: string | null;
  address: string | null;
  phone: string | null;
  branch: string;
}

export const charges = app.table('charges', {
  ...base(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  /** Null for a medicine supplied to a ward (origin `medicine`, R14-22). */
  serviceId: uuid('service_id'),
  medicineId: uuid('medicine_id'),
  description: text('description').notNull(),
  quantity: integer('quantity').notNull(),
  unitPriceMinor: money('unit_price_minor').notNull(),
  taxRateBp: integer('tax_rate_bp').notNull().default(0),
  taxCode: text('tax_code'),
  sacHsn: text('sac_hsn'),
  amountMinor: money('amount_minor').notNull(),
  taxMinor: money('tax_minor').notNull(),
  tariffId: uuid('tariff_id'),
  origin: text('origin')
    .$type<'consultation' | 'manual' | 'order' | 'bed' | 'medicine' | 'ot' | 'ambulance'>()
    .notNull(),
  doctorMembershipId: uuid('doctor_membership_id'),
  status: text('status').$type<'unbilled' | 'billed' | 'cancelled'>().notNull().default('unbilled'),
  billId: uuid('bill_id'),
  cancelReason: text('cancel_reason'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  ...standardColumns(),
});
export type ChargeRow = typeof charges.$inferSelect;

export const bills = app.table('bills', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  kind: text('kind').$type<'opd' | 'pharmacy'>().notNull().default('opd'),
  storeId: uuid('store_id'),
  prescriptionId: uuid('prescription_id'),
  patientId: uuid('patient_id'),
  encounterId: uuid('encounter_id'),
  /** The patient's name, or the walk-in customer's name on a pharmacy sale. */
  patientName: text('patient_name').notNull(),
  patientUhid: text('patient_uhid'),
  customerPhone: text('customer_phone'),
  prescriberName: text('prescriber_name'),
  prescriberRegNo: text('prescriber_reg_no'),
  issuer: jsonb('issuer').$type<IssuerSnapshot>().notNull(),
  subtotalMinor: money('subtotal_minor').notNull(),
  taxMinor: money('tax_minor').notNull(),
  totalMinor: money('total_minor').notNull(),
  paidMinor: money('paid_minor').notNull().default(0),
  discountMinor: money('discount_minor').notNull().default(0),
  discountReason: text('discount_reason'),
  discountApprovalId: uuid('discount_approval_id'),
  payerCoverageId: uuid('payer_coverage_id'),
  payerName: text('payer_name'),
  payerMinor: money('payer_minor').notNull().default(0),
  payerPaidMinor: money('payer_paid_minor').notNull().default(0),
  creditedMinor: money('credited_minor').notNull().default(0),
  creditedPayerMinor: money('credited_payer_minor').notNull().default(0),
  refundedMinor: money('refunded_minor').notNull().default(0),
  payerTdsMinor: money('payer_tds_minor').notNull().default(0),
  payerMovedMinor: money('payer_moved_minor').notNull().default(0),
  payerWrittenOffMinor: money('payer_written_off_minor').notNull().default(0),
  status: text('status').$type<'issued' | 'partially_paid' | 'paid' | 'credited' | 'cancelled'>().notNull(),
  issuedAt: ts('issued_at').notNull().defaultNow(),
  issuedBy: uuid('issued_by'),
  cancelReason: text('cancel_reason'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  ...standardColumns(),
});
export type BillRow = typeof bills.$inferSelect;

export const billLines = app.table('bill_lines', {
  ...base(),
  billId: uuid('bill_id').notNull(),
  chargeId: uuid('charge_id'),
  medicineId: uuid('medicine_id'),
  batchId: uuid('batch_id'),
  schedule: text('schedule').$type<'none' | 'G' | 'H' | 'H1'>(),
  prescriptionItem: integer('prescription_item'),
  substituteReason: text('substitute_reason'),
  excessReason: text('excess_reason'),
  lineNo: integer('line_no').notNull(),
  description: text('description').notNull(),
  sacHsn: text('sac_hsn'),
  quantity: integer('quantity').notNull(),
  unitPriceMinor: money('unit_price_minor').notNull(),
  amountMinor: money('amount_minor').notNull(),
  taxRateBp: integer('tax_rate_bp').notNull(),
  taxMinor: money('tax_minor').notNull(),
  discountMinor: money('discount_minor').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type BillLineRow = typeof billLines.$inferSelect;

export const payments = app.table('payments', {
  ...base(),
  receiptNumber: text('receipt_number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  patientId: uuid('patient_id'),
  billId: uuid('bill_id').notNull(),
  amountMinor: money('amount_minor').notNull(),
  mode: text('mode')
    .$type<'cash' | 'card' | 'upi' | 'bank_transfer' | 'other' | 'deposit' | 'online'>()
    .notNull(),
  reference: text('reference'),
  depositId: uuid('deposit_id'),
  payer: boolean('payer').notNull().default(false),
  receivedAt: ts('received_at').notNull().defaultNow(),
  receivedBy: uuid('received_by'),
  status: text('status').$type<'received' | 'voided'>().notNull().default('received'),
  voidReason: text('void_reason'),
  voidedAt: ts('voided_at'),
  voidedBy: uuid('voided_by'),
  ...standardColumns(),
});
export type PaymentRow = typeof payments.$inferSelect;

type MoneyMode = 'cash' | 'card' | 'upi' | 'bank_transfer' | 'other';

export const discountApprovals = app.table('discount_approvals', {
  ...base(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  encounterId: uuid('encounter_id'),
  maxAmountMinor: money('max_amount_minor').notNull(),
  reason: text('reason').notNull(),
  status: text('status').$type<'pending' | 'approved' | 'rejected' | 'used'>().notNull().default('pending'),
  requestedAt: ts('requested_at').notNull().defaultNow(),
  requestedBy: uuid('requested_by').notNull(),
  validUntil: ts('valid_until').notNull(),
  decidedAt: ts('decided_at'),
  decidedBy: uuid('decided_by'),
  decisionNote: text('decision_note'),
  usedBillId: uuid('used_bill_id'),
  ...standardColumns(),
});
export type DiscountApprovalRow = typeof discountApprovals.$inferSelect;

export const creditNotes = app.table('credit_notes', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  patientId: uuid('patient_id'),
  billId: uuid('bill_id').notNull(),
  reason: text('reason').notNull(),
  subtotalMinor: money('subtotal_minor').notNull(),
  taxMinor: money('tax_minor').notNull(),
  totalMinor: money('total_minor').notNull(),
  payerMinor: money('payer_minor').notNull().default(0),
  status: text('status').$type<'issued' | 'cancelled'>().notNull().default('issued'),
  issuedAt: ts('issued_at').notNull().defaultNow(),
  issuedBy: uuid('issued_by'),
  cancelReason: text('cancel_reason'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  ...standardColumns(),
});
export type CreditNoteRow = typeof creditNotes.$inferSelect;

export const creditNoteLines = app.table('credit_note_lines', {
  ...base(),
  creditNoteId: uuid('credit_note_id').notNull(),
  billLineId: uuid('bill_line_id').notNull(),
  quantity: integer('quantity'),
  damaged: boolean('damaged').notNull().default(false),
  amountMinor: money('amount_minor').notNull(),
  taxMinor: money('tax_minor').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type CreditNoteLineRow = typeof creditNoteLines.$inferSelect;

export const deposits = app.table('deposits', {
  ...base(),
  receiptNumber: text('receipt_number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  amountMinor: money('amount_minor').notNull(),
  mode: text('mode').$type<MoneyMode>().notNull(),
  reference: text('reference'),
  note: text('note'),
  appliedMinor: money('applied_minor').notNull().default(0),
  refundedMinor: money('refunded_minor').notNull().default(0),
  receivedAt: ts('received_at').notNull().defaultNow(),
  receivedBy: uuid('received_by'),
  status: text('status').$type<'received' | 'voided'>().notNull().default('received'),
  voidReason: text('void_reason'),
  voidedAt: ts('voided_at'),
  voidedBy: uuid('voided_by'),
  ...standardColumns(),
});
export type DepositRow = typeof deposits.$inferSelect;

export const refunds = app.table('refunds', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  patientId: uuid('patient_id'),
  billId: uuid('bill_id'),
  depositId: uuid('deposit_id'),
  amountMinor: money('amount_minor').notNull(),
  mode: text('mode').$type<MoneyMode>().notNull(),
  reference: text('reference'),
  reason: text('reason').notNull(),
  paidAt: ts('paid_at').notNull().defaultNow(),
  paidBy: uuid('paid_by'),
  status: text('status').$type<'paid' | 'voided'>().notNull().default('paid'),
  voidReason: text('void_reason'),
  voidedAt: ts('voided_at'),
  voidedBy: uuid('voided_by'),
  ...standardColumns(),
});
export type RefundRow = typeof refunds.$inferSelect;

export interface ModeTotals {
  [mode: string]: { in: number; out: number };
}

export const cashClosings = app.table('cash_closings', {
  ...base(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  cashierId: uuid('cashier_id').notNull(),
  businessDate: date('business_date', { mode: 'string' }).notNull(),
  totals: jsonb('totals').$type<ModeTotals>().notNull(),
  expectedCashMinor: money('expected_cash_minor').notNull(),
  countedCashMinor: money('counted_cash_minor').notNull(),
  differenceMinor: money('difference_minor').notNull(),
  note: text('note'),
  closedAt: ts('closed_at').notNull().defaultNow(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export type CashClosingRow = typeof cashClosings.$inferSelect;

export const revenueShareRules = app.table('revenue_share_rules', {
  ...base(),
  doctorId: uuid('doctor_id').notNull(),
  serviceId: uuid('service_id'),
  categoryId: uuid('category_id'),
  basis: text('basis').$type<'percent' | 'fixed'>().notNull(),
  percentBp: integer('percent_bp'),
  amountMinor: money('amount_minor'),
  effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
  effectiveTo: date('effective_to', { mode: 'string' }),
  ...standardColumns(),
});
export type RevenueShareRuleRow = typeof revenueShareRules.$inferSelect;

export const revenueShareAccruals = app.table('revenue_share_accruals', {
  ...base(),
  doctorId: uuid('doctor_id').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  billId: uuid('bill_id').notNull(),
  billLineId: uuid('bill_line_id').notNull(),
  creditNoteId: uuid('credit_note_id'),
  ruleId: uuid('rule_id').notNull(),
  baseMinor: money('base_minor').notNull(),
  amountMinor: money('amount_minor').notNull(),
  accruedAt: ts('accrued_at').notNull().defaultNow(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export type RevenueShareAccrualRow = typeof revenueShareAccruals.$inferSelect;

export const revenueSharePayouts = app.table('revenue_share_payouts', {
  ...base(),
  doctorId: uuid('doctor_id').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  periodFrom: date('period_from', { mode: 'string' }).notNull(),
  periodTo: date('period_to', { mode: 'string' }).notNull(),
  amountMinor: money('amount_minor').notNull(),
  mode: text('mode').$type<MoneyMode | 'cheque'>().notNull(),
  reference: text('reference'),
  note: text('note'),
  paidAt: ts('paid_at').notNull().defaultNow(),
  paidBy: uuid('paid_by'),
  status: text('status').$type<'paid' | 'voided'>().notNull().default('paid'),
  voidReason: text('void_reason'),
  voidedAt: ts('voided_at'),
  voidedBy: uuid('voided_by'),
  ...standardColumns(),
});
export type RevenueSharePayoutRow = typeof revenueSharePayouts.$inferSelect;
