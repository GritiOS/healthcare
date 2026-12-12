import { bigint, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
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
  serviceId: uuid('service_id').notNull(),
  description: text('description').notNull(),
  quantity: integer('quantity').notNull(),
  unitPriceMinor: money('unit_price_minor').notNull(),
  taxRateBp: integer('tax_rate_bp').notNull().default(0),
  taxCode: text('tax_code'),
  sacHsn: text('sac_hsn'),
  amountMinor: money('amount_minor').notNull(),
  taxMinor: money('tax_minor').notNull(),
  tariffId: uuid('tariff_id'),
  origin: text('origin').$type<'consultation' | 'manual' | 'order'>().notNull(),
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
  patientId: uuid('patient_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientName: text('patient_name').notNull(),
  patientUhid: text('patient_uhid').notNull(),
  issuer: jsonb('issuer').$type<IssuerSnapshot>().notNull(),
  subtotalMinor: money('subtotal_minor').notNull(),
  taxMinor: money('tax_minor').notNull(),
  totalMinor: money('total_minor').notNull(),
  paidMinor: money('paid_minor').notNull().default(0),
  status: text('status').$type<'issued' | 'partially_paid' | 'paid' | 'cancelled'>().notNull(),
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
  chargeId: uuid('charge_id').notNull(),
  lineNo: integer('line_no').notNull(),
  description: text('description').notNull(),
  sacHsn: text('sac_hsn'),
  quantity: integer('quantity').notNull(),
  unitPriceMinor: money('unit_price_minor').notNull(),
  amountMinor: money('amount_minor').notNull(),
  taxRateBp: integer('tax_rate_bp').notNull(),
  taxMinor: money('tax_minor').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type BillLineRow = typeof billLines.$inferSelect;

export const payments = app.table('payments', {
  ...base(),
  receiptNumber: text('receipt_number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  billId: uuid('bill_id').notNull(),
  amountMinor: money('amount_minor').notNull(),
  mode: text('mode').$type<'cash' | 'card' | 'upi' | 'bank_transfer' | 'other'>().notNull(),
  reference: text('reference'),
  receivedAt: ts('received_at').notNull().defaultNow(),
  receivedBy: uuid('received_by'),
  status: text('status').$type<'received' | 'voided'>().notNull().default('received'),
  voidReason: text('void_reason'),
  voidedAt: ts('voided_at'),
  voidedBy: uuid('voided_by'),
  ...standardColumns(),
});
export type PaymentRow = typeof payments.$inferSelect;
