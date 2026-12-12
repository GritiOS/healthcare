import { boolean, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { InvestigationDefinitionBody, InvestigationKind, ResultContent } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Versioned lab and radiology definitions per service (R12-2). */
export const investigationDefinitions = app.table('investigation_definitions', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  serviceId: uuid('service_id').notNull(),
  kind: text('kind').$type<InvestigationKind>().notNull(),
  number: integer('number').notNull(),
  status: text('status').$type<'draft' | 'published' | 'retired'>().notNull().default('draft'),
  definition: jsonb('definition').$type<InvestigationDefinitionBody>().notNull(),
  publishedAt: ts('published_at'),
  publishedBy: uuid('published_by'),
  ...standardColumns(),
});
export type DefinitionRow = typeof investigationDefinitions.$inferSelect;

/** Rooms or machines of a branch (R12-11). */
export const modalities = app.table('modalities', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  modalityType: text('modality_type').notNull(),
  slotMinutes: integer('slot_minutes').notNull().default(15),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type ModalityRow = typeof modalities.$inferSelect;

/** Samples (R12-4). */
export const labSpecimens = app.table('lab_specimens', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  sampleType: text('sample_type').notNull(),
  status: text('status').$type<'collected' | 'received' | 'rejected'>().notNull().default('collected'),
  collectedAt: ts('collected_at').notNull(),
  collectedBy: uuid('collected_by').notNull(),
  receivedAt: ts('received_at'),
  receivedBy: uuid('received_by'),
  rejectedAt: ts('rejected_at'),
  rejectedBy: uuid('rejected_by'),
  rejectReason: text('reject_reason'),
  ...standardColumns(),
});
export type SpecimenRow = typeof labSpecimens.$inferSelect;

export const labSpecimenOrders = app.table('lab_specimen_orders', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  specimenId: uuid('specimen_id').notNull(),
  orderId: uuid('order_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Versioned results (R12-5, R12-8). */
export const investigationResults = app.table('investigation_results', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  orderId: uuid('order_id').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  kind: text('kind').$type<InvestigationKind>().notNull(),
  versionNumber: integer('version_number').notNull(),
  status: text('status').$type<'draft' | 'entered' | 'final' | 'superseded'>().notNull().default('draft'),
  definitionVersionId: uuid('definition_version_id'),
  content: jsonb('content').$type<ResultContent>().notNull(),
  hasAbnormal: boolean('has_abnormal').notNull().default(false),
  hasCritical: boolean('has_critical').notNull().default(false),
  previousId: uuid('previous_id'),
  correctionReason: text('correction_reason'),
  enteredBy: uuid('entered_by'),
  enteredAt: ts('entered_at'),
  verifiedBy: uuid('verified_by'),
  verifiedAt: ts('verified_at'),
  supersededAt: ts('superseded_at'),
  contentHash: text('content_hash'),
  ...standardColumns(),
});
export type ResultRow = typeof investigationResults.$inferSelect;

export const resultAcknowledgements = app.table('result_acknowledgements', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  resultId: uuid('result_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  acknowledgedBy: uuid('acknowledged_by').notNull(),
  acknowledgedAt: ts('acknowledged_at').notNull().defaultNow(),
  note: text('note'),
});

export const orderAttachments = app.table('order_attachments', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  orderId: uuid('order_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  documentId: uuid('document_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
