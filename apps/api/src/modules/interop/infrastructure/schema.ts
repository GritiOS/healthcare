import { boolean, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Phase 16D interoperability (migration 0024). */
const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const labAnalyzers = app.table('lab_analyzers', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  codeMap: jsonb('code_map').$type<Record<string, string>>().notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
  version: integer('version').notNull().default(1),
});
export type AnalyzerRow = typeof labAnalyzers.$inferSelect;

export const labAnalyzerMessages = app.table('lab_analyzer_messages', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  analyzerId: uuid('analyzer_id').notNull(),
  messageControlId: text('message_control_id').notNull(),
  specimenNumber: text('specimen_number'),
  outcome: text('outcome').$type<'entered' | 'partial' | 'unmatched' | 'duplicate'>().notNull(),
  summary: jsonb('summary')
    .$type<{ entered: number; skipped: { code: string; reason: string }[] }>()
    .notNull(),
  receivedAt: ts('received_at').notNull().defaultNow(),
  receivedBy: uuid('received_by'),
});

export const abdmCareContexts = app.table('abdm_care_contexts', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  reference: text('reference').notNull(),
  display: text('display').notNull(),
  hiTypes: text('hi_types').array().notNull(),
  linkStatus: text('link_status').$type<'pending' | 'requested' | 'linked' | 'failed'>().notNull(),
  linkRequestId: uuid('link_request_id'),
  linkError: text('link_error'),
  linkedAt: ts('linked_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
export type CareContextRow = typeof abdmCareContexts.$inferSelect;

export const abdmConsentRequests = app.table('abdm_consent_requests', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  abhaAddress: text('abha_address').notNull(),
  purpose: text('purpose').notNull(),
  hiTypes: text('hi_types').array().notNull(),
  dateFrom: ts('date_from').notNull(),
  dateTo: ts('date_to').notNull(),
  expiresAt: ts('expires_at').notNull(),
  requestId: uuid('request_id').notNull(),
  consentRequestId: text('consent_request_id'),
  status: text('status')
    .$type<'requested' | 'granted' | 'denied' | 'expired' | 'revoked' | 'failed'>()
    .notNull(),
  error: text('error'),
  requestedBy: uuid('requested_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});
export type ConsentRequestRow = typeof abdmConsentRequests.$inferSelect;

export const abdmConsents = app.table('abdm_consents', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  role: text('role').$type<'hip' | 'hiu'>().notNull(),
  consentId: text('consent_id').notNull(),
  requestRef: uuid('request_ref'),
  patientId: uuid('patient_id'),
  abhaAddress: text('abha_address').notNull(),
  hipId: text('hip_id'),
  status: text('status').$type<'granted' | 'denied' | 'revoked' | 'expired'>().notNull(),
  purpose: text('purpose').notNull(),
  hiTypes: text('hi_types').array().notNull(),
  dateFrom: ts('date_from').notNull(),
  dateTo: ts('date_to').notNull(),
  dataEraseAt: ts('data_erase_at'),
  careContexts: jsonb('care_contexts')
    .$type<{ patientReference: string; careContextReference: string }[]>()
    .notNull(),
  hiRequestId: uuid('hi_request_id'),
  transactionId: text('transaction_id'),
  keyPrivateEnc: text('key_private_enc'),
  keyNonce: text('key_nonce'),
  fetchedAt: ts('fetched_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});
export type ConsentRow = typeof abdmConsents.$inferSelect;

export const abdmTransfers = app.table('abdm_transfers', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  consentRef: uuid('consent_ref'),
  consentId: text('consent_id').notNull(),
  direction: text('direction').$type<'sent' | 'received'>().notNull(),
  transactionId: text('transaction_id').notNull(),
  careContexts: text('care_contexts').array().notNull(),
  entryCount: integer('entry_count').notNull(),
  outcome: text('outcome').$type<'delivered' | 'failed' | 'refused' | 'stored'>().notNull(),
  error: text('error'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const abdmReceivedRecords = app.table('abdm_received_records', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  consentRef: uuid('consent_ref').notNull(),
  transactionId: text('transaction_id').notNull(),
  careContextReference: text('care_context_reference').notNull(),
  bundle: jsonb('bundle').$type<Record<string, unknown>>().notNull(),
  receivedAt: ts('received_at').notNull().defaultNow(),
});

export const nhcxSubmissions = app.table('nhcx_submissions', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  use: text('use').$type<'claim' | 'preauthorization'>().notNull(),
  claimId: uuid('claim_id'),
  preauthorizationId: uuid('preauthorization_id'),
  recipientCode: text('recipient_code').notNull(),
  correlationId: uuid('correlation_id').notNull(),
  apiCallId: uuid('api_call_id').notNull(),
  status: text('status').$type<'submitted' | 'failed' | 'responded'>().notNull(),
  error: text('error'),
  response: jsonb('response').$type<{
    outcome: string | null;
    disposition: string | null;
    approvedMinor: number | null;
    preAuthRef: string | null;
  }>(),
  submittedAt: ts('submitted_at').notNull().defaultNow(),
  submittedBy: uuid('submitted_by'),
  respondedAt: ts('responded_at'),
  version: integer('version').notNull().default(1),
});
export type SubmissionRow = typeof nhcxSubmissions.$inferSelect;
