import { bigint, boolean, date, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { PatientAddress } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const base = () => ({ id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });

export const patients = app.table('patients', {
  ...base(),
  uhid: text('uhid').notNull(),
  registrationBranchId: uuid('registration_branch_id').notNull(),
  status: text('status').$type<'active' | 'merged'>().notNull().default('active'),
  mergedIntoId: uuid('merged_into_id'),
  legalHoldReason: text('legal_hold_reason'),
  legalHoldAt: timestamp('legal_hold_at', { withTimezone: true, mode: 'date' }),
  legalHoldBy: uuid('legal_hold_by'),
  /** R16-23: archived records leave everyday lists; nothing is deleted (EN-03). */
  archivedAt: ts('archived_at'),
  archivedBy: uuid('archived_by'),
  archiveReason: text('archive_reason'),
  name: text('name').notNull(),
  isUnknown: boolean('is_unknown').notNull().default(false),
  sex: text('sex').$type<'male' | 'female' | 'other' | 'unknown'>().notNull(),
  birthDate: date('birth_date'),
  birthDateEstimated: boolean('birth_date_estimated').notNull().default(false),
  mobile: text('mobile'),
  alternateMobile: text('alternate_mobile'),
  email: text('email'),
  address: jsonb('address').$type<PatientAddress>(),
  bloodGroup: text('blood_group').$type<'A+' | 'A-' | 'B+' | 'B-' | 'AB+' | 'AB-' | 'O+' | 'O-'>(),
  maritalStatus: text('marital_status').$type<
    'single' | 'married' | 'divorced' | 'widowed' | 'separated' | 'other'
  >(),
  occupation: text('occupation'),
  preferredLanguage: text('preferred_language'),
  categoryId: uuid('category_id'),
  allergyStatus: text('allergy_status')
    .$type<'unknown' | 'none_known' | 'has_allergies'>()
    .notNull()
    .default('unknown'),
  notes: text('notes'),
  communicationOptOuts: text('communication_opt_outs')
    .array()
    .$type<('email' | 'sms' | 'whatsapp')[]>()
    .notNull()
    .default([]),
  ...standardColumns(),
});
export type PatientRow = typeof patients.$inferSelect;

export const patientIdentifiers = app.table('patient_identifiers', {
  ...base(),
  patientId: uuid('patient_id').notNull(),
  type: text('type')
    .$type<'abha_number' | 'abha_address' | 'passport' | 'voter_id' | 'driving_licence' | 'pan' | 'other'>()
    .notNull(),
  value: text('value').notNull(),
  label: text('label'),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});

export const patientContacts = app.table('patient_contacts', {
  ...base(),
  patientId: uuid('patient_id').notNull(),
  name: text('name').notNull(),
  relationship: text('relationship').notNull(),
  mobile: text('mobile'),
  email: text('email'),
  address: text('address'),
  isEmergency: boolean('is_emergency').notNull().default(false),
  isGuardian: boolean('is_guardian').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});

export const patientCoverages = app.table('patient_coverages', {
  ...base(),
  patientId: uuid('patient_id').notNull(),
  payerName: text('payer_name').notNull(),
  payerId: uuid('payer_id'),
  planName: text('plan_name'),
  policyNumber: text('policy_number'),
  memberId: text('member_id'),
  validFrom: date('valid_from'),
  validTo: date('valid_to'),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});

export const patientAllergies = app.table('patient_allergies', {
  ...base(),
  patientId: uuid('patient_id').notNull(),
  category: text('category').$type<'medication' | 'food' | 'environment' | 'other'>().notNull(),
  substance: text('substance').notNull(),
  medicineId: uuid('medicine_id'),
  reaction: text('reaction'),
  severity: text('severity').$type<'mild' | 'moderate' | 'severe'>(),
  status: text('status').$type<'active' | 'inactive' | 'entered_in_error'>().notNull().default('active'),
  note: text('note'),
  errorReason: text('error_reason'),
  ...standardColumns(),
});

export const patientMedications = app.table('patient_medications', {
  ...base(),
  patientId: uuid('patient_id').notNull(),
  name: text('name').notNull(),
  medicineId: uuid('medicine_id'),
  dose: text('dose'),
  frequency: text('frequency'),
  route: text('route'),
  startedOn: date('started_on'),
  status: text('status').$type<'active' | 'stopped' | 'entered_in_error'>().notNull().default('active'),
  note: text('note'),
  errorReason: text('error_reason'),
  ...standardColumns(),
});

export const patientHistory = app.table('patient_history', {
  ...base(),
  patientId: uuid('patient_id').notNull(),
  category: text('category').$type<'medical' | 'surgical' | 'family' | 'social' | 'other'>().notNull(),
  description: text('description').notNull(),
  codeSystem: text('code_system'),
  code: text('code'),
  onset: text('onset'),
  status: text('status').$type<'active' | 'resolved' | 'entered_in_error'>().notNull().default('active'),
  errorReason: text('error_reason'),
  ...standardColumns(),
});

export const privacyNotices = app.table('privacy_notices', {
  ...base(),
  number: integer('number').notNull(),
  status: text('status').$type<'draft' | 'published' | 'retired'>().notNull().default('draft'),
  language: text('language').notNull().default('en'),
  title: text('title').notNull(),
  body: text('body').notNull(),
  publishedAt: ts('published_at'),
  publishedBy: uuid('published_by'),
  ...standardColumns(),
});

export const patientConsents = app.table('patient_consents', {
  ...base(),
  patientId: uuid('patient_id').notNull(),
  privacyNoticeId: uuid('privacy_notice_id').notNull(),
  decision: text('decision').$type<'accepted' | 'declined' | 'withdrawn'>().notNull(),
  givenBy: text('given_by').$type<'patient' | 'guardian' | 'representative'>().notNull(),
  givenByName: text('given_by_name'),
  method: text('method').$type<'verbal' | 'signed_paper' | 'electronic'>().notNull(),
  branchId: uuid('branch_id').notNull(),
  note: text('note'),
  status: text('status').notNull().default('recorded'),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  ...standardColumns(),
});

export const patientDocuments = app.table('patient_documents', {
  ...base(),
  patientId: uuid('patient_id').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  category: text('category')
    .$type<
      | 'id_proof'
      | 'referral'
      | 'prior_record'
      | 'lab_report'
      | 'imaging'
      | 'prescription'
      | 'insurance'
      | 'consent_form'
      | 'other'
    >()
    .notNull(),
  title: text('title').notNull(),
  documentDate: date('document_date'),
  fileName: text('file_name').notNull(),
  contentType: text('content_type')
    .$type<'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp'>()
    .notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  sha256: text('sha256').notNull(),
  storageKey: text('storage_key').notNull(),
  status: text('status').$type<'active' | 'entered_in_error'>().notNull().default('active'),
  errorReason: text('error_reason'),
  /** The visit the file belongs to, when attached from a consultation (Phase 10, R10-12). */
  encounterId: uuid('encounter_id'),
  ...standardColumns(),
});

export interface MovedRecords {
  /** Ids moved to the survivor, per linked table. */
  tables: Record<string, string[]>;
  /** The survivor's allergy status before the merge (restored on unmerge when nothing else applies). */
  survivorAllergyStatus: 'unknown' | 'none_known' | 'has_allergies';
}

export const patientMerges = app.table('patient_merges', {
  ...base(),
  survivorId: uuid('survivor_id').notNull(),
  mergedId: uuid('merged_id').notNull(),
  reason: text('reason').notNull(),
  moved: jsonb('moved').$type<MovedRecords>().notNull(),
  status: text('status').$type<'merged' | 'unmerged'>().notNull().default('merged'),
  unmergedAt: ts('unmerged_at'),
  unmergedBy: uuid('unmerged_by'),
  unmergeReason: text('unmerge_reason'),
  ...standardColumns(),
});

/** R16-22, R16-23: break-glass and archived-record access, each with its reason (insert-only, EN-02). */
export const recordAccessRequests = app.table('record_access_requests', {
  ...base(),
  patientId: uuid('patient_id').notNull(),
  membershipId: uuid('membership_id').notNull(),
  purpose: text('purpose').$type<'break_glass' | 'archived'>().notNull(),
  reason: text('reason').notNull(),
  grantedAt: ts('granted_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
});
export type RecordAccessRow = typeof recordAccessRequests.$inferSelect;

export const recordAccessReviews = app.table('record_access_reviews', {
  ...base(),
  requestId: uuid('request_id').notNull(),
  outcome: text('outcome').$type<'appropriate' | 'inappropriate'>().notNull(),
  note: text('note'),
  reviewedBy: uuid('reviewed_by').notNull(),
  reviewedAt: ts('reviewed_at').notNull().defaultNow(),
});
