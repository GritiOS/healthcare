import { bigint, boolean, date, integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { ClaimStatus, PayerKind, PreauthStatus } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

/** Phase 15A insurance and TPA (migration 0016). */
const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => bigint(name, { mode: 'number' });
const base = () => ({ id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });

export const payers = app.table('payers', {
  ...base(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind').$type<PayerKind>().notNull(),
  tpaId: uuid('tpa_id'),
  contactPerson: text('contact_person'),
  email: text('email'),
  phone: text('phone'),
  address: text('address'),
  claimNote: text('claim_note'),
  creditDays: integer('credit_days').notNull().default(30),
  priceCategoryId: uuid('price_category_id'),
  nhcxCode: text('nhcx_code'),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type PayerRow = typeof payers.$inferSelect;

export const preauthorizations = app.table('preauthorizations', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  coverageId: uuid('coverage_id').notNull(),
  payerId: uuid('payer_id').notNull(),
  status: text('status').$type<PreauthStatus>().notNull().default('draft'),
  requestedMinor: money('requested_minor').notNull(),
  approvedMinor: money('approved_minor').notNull().default(0),
  enhancements: integer('enhancements').notNull().default(0),
  diagnosis: text('diagnosis').notNull(),
  treatment: text('treatment').notNull(),
  expectedDays: integer('expected_days'),
  payerReference: text('payer_reference'),
  submittedAt: ts('submitted_at'),
  decidedAt: ts('decided_at'),
  cancelReason: text('cancel_reason'),
  ...standardColumns(),
});
export type PreauthRow = typeof preauthorizations.$inferSelect;

export type PreauthEventKind =
  'created' | 'updated' | 'submitted' | 'query' | 'query_answered' | 'decided' | 'enhancement' | 'cancelled';
export const preauthEvents = app.table('preauth_events', {
  ...base(),
  preauthId: uuid('preauth_id').notNull(),
  kind: text('kind').$type<PreauthEventKind>().notNull(),
  amountMinor: money('amount_minor'),
  status: text('status').notNull(),
  payerReference: text('payer_reference'),
  note: text('note'),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  recordedBy: uuid('recorded_by'),
});

export const claims = app.table('claims', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  coverageId: uuid('coverage_id').notNull(),
  payerId: uuid('payer_id').notNull(),
  status: text('status').$type<ClaimStatus>().notNull().default('draft'),
  claimedMinor: money('claimed_minor').notNull(),
  receivedMinor: money('received_minor').notNull().default(0),
  tdsMinor: money('tds_minor').notNull().default(0),
  disallowedMinor: money('disallowed_minor').notNull().default(0),
  payerReference: text('payer_reference'),
  submittedAt: ts('submitted_at'),
  settledAt: ts('settled_at'),
  cancelReason: text('cancel_reason'),
  ...standardColumns(),
});
export type ClaimRow = typeof claims.$inferSelect;

export const claimBills = app.table('claim_bills', {
  ...base(),
  claimId: uuid('claim_id').notNull(),
  billId: uuid('bill_id').notNull(),
  amountMinor: money('amount_minor').notNull(),
  addedAt: ts('added_at').notNull().defaultNow(),
  addedBy: uuid('added_by'),
});

export type ClaimEventKind =
  'created' | 'refreshed' | 'submitted' | 'query' | 'query_answered' | 'settlement' | 'cancelled';
export const claimEvents = app.table('claim_events', {
  ...base(),
  claimId: uuid('claim_id').notNull(),
  kind: text('kind').$type<ClaimEventKind>().notNull(),
  amountMinor: money('amount_minor'),
  status: text('status').notNull(),
  payerReference: text('payer_reference'),
  note: text('note'),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  recordedBy: uuid('recorded_by'),
});

export const claimSettlements = app.table('claim_settlements', {
  ...base(),
  claimId: uuid('claim_id').notNull(),
  receivedMinor: money('received_minor').notNull(),
  tdsMinor: money('tds_minor').notNull(),
  disallowedMinor: money('disallowed_minor').notNull(),
  disallowedAction: text('disallowed_action').$type<'moved_to_patient' | 'written_off'>(),
  reason: text('reason'),
  payerReference: text('payer_reference'),
  settledOn: date('settled_on', { mode: 'string' }).notNull(),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  recordedBy: uuid('recorded_by'),
});

export const insuranceDocuments = app.table('insurance_documents', {
  ...base(),
  patientId: uuid('patient_id').notNull(),
  preauthId: uuid('preauth_id'),
  claimId: uuid('claim_id'),
  documentId: uuid('document_id').notNull(),
  addedAt: ts('added_at').notNull().defaultNow(),
  addedBy: uuid('added_by'),
});
