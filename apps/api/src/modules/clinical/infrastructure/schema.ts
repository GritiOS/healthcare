import { boolean, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { ClinicalDocumentKind, SensitiveRule } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export type ClinicalStatus = 'draft' | 'final' | 'superseded' | 'discarded' | 'entered_in_error';

/** One row per version of a clinical document (PATIENT_WORKFLOW.md §2.3, R10-1). */
export const clinicalDocuments = app.table('clinical_documents', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  documentId: uuid('document_id').notNull(),
  versionNo: integer('version_no').notNull().default(1),
  previousId: uuid('previous_id'),
  kind: text('kind').$type<ClinicalDocumentKind>().notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  templateVersionId: uuid('template_version_id'),
  title: text('title').notNull(),
  content: jsonb('content').$type<Record<string, unknown>>().notNull(),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  authorMembershipId: uuid('author_membership_id').notNull(),
  status: text('status').$type<ClinicalStatus>().notNull().default('draft'),
  amendReason: text('amend_reason'),
  signedAt: ts('signed_at'),
  signedBy: uuid('signed_by'),
  contentSha256: text('content_sha256'),
  supersededAt: ts('superseded_at'),
  discardReason: text('discard_reason'),
  errorReason: text('error_reason'),
  errorAt: ts('error_at'),
  errorBy: uuid('error_by'),
  /** Prescription number (R11-4). */
  documentNumber: text('document_number'),
  ...standardColumns(),
});
export type ClinicalDocumentRow = typeof clinicalDocuments.$inferSelect;

/** Insert-only additions to a signed version. */
export const clinicalAddenda = app.table('clinical_addenda', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  clinicalDocumentId: uuid('clinical_document_id').notNull(),
  text: text('text').notNull(),
  authorMembershipId: uuid('author_membership_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

/** Migration 0022 (R16-22). */
export const sensitiveRules = app.table('sensitive_rules', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  kind: text('kind').$type<SensitiveRule['kind']>().notNull(),
  departmentId: uuid('department_id'),
  templateId: uuid('template_id'),
  codePrefix: text('code_prefix'),
  label: text('label').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
  version: integer('version').notNull().default(1),
});
