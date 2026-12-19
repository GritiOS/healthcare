import {
  bigint,
  boolean,
  date,
  integer,
  jsonb,
  pgSchema,
  smallint,
  text,
  time,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { standardColumns } from '../../../platform/database';

const app = pgSchema('app');
const platform = pgSchema('platform');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

const masterColumns = () => ({
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});

export const specialties = app.table('specialties', {
  ...masterColumns(),
  code: text('code').notNull(),
  name: text('name').notNull(),
});
export const serviceCategories = app.table('service_categories', {
  ...masterColumns(),
  code: text('code').notNull(),
  name: text('name').notNull(),
});
export const patientCategories = app.table('patient_categories', {
  ...masterColumns(),
  code: text('code').notNull(),
  name: text('name').notNull(),
});
export const taxCodes = app.table('tax_codes', {
  ...masterColumns(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  rateBp: integer('rate_bp').notNull(),
  sacHsn: text('sac_hsn'),
});
export const services = app.table('services', {
  ...masterColumns(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind').notNull(),
  categoryId: uuid('category_id').notNull(),
  taxCodeId: uuid('tax_code_id'),
  unit: text('unit').notNull().default('each'),
  sampleType: text('sample_type'),
  modality: text('modality'),
  resultUnit: text('result_unit'),
  referenceRange: text('reference_range'),
  turnaroundHours: integer('turnaround_hours'),
});
export const visitTypes = app.table('visit_types', {
  ...masterColumns(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  category: text('category').notNull(),
  defaultMinutes: integer('default_minutes').notNull(),
  followUpDays: integer('follow_up_days'),
  serviceId: uuid('service_id'),
});
export const medicines = app.table('medicines', {
  ...masterColumns(),
  genericName: text('generic_name').notNull(),
  brandName: text('brand_name'),
  dosageForm: text('dosage_form').notNull(),
  strength: text('strength'),
  route: text('route'),
  manufacturer: text('manufacturer'),
  schedule: text('schedule').notNull().default('none'),
  taxCodeId: uuid('tax_code_id'),
  refVersionId: uuid('ref_version_id'),
  refCode: text('ref_code'),
  refDisplay: text('ref_display'),
  barcode: text('barcode'),
});
export const diagnosisTerms = app.table('diagnosis_terms', {
  ...masterColumns(),
  display: text('display').notNull(),
  codeVersionId: uuid('code_version_id'),
  code: text('code'),
  codeDisplay: text('code_display'),
});

export const tariffs = app.table('tariffs', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  serviceId: uuid('service_id').notNull(),
  scopeType: text('scope_type').notNull(),
  scopeId: uuid('scope_id').notNull(),
  patientCategoryId: uuid('patient_category_id'),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  effectiveFrom: ts('effective_from').notNull(),
  effectiveTo: ts('effective_to'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

export const doctorProfiles = app.table('doctor_profiles', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  membershipId: uuid('membership_id').notNull(),
  registrationCouncil: text('registration_council'),
  registrationNumber: text('registration_number'),
  qualifications: text('qualifications'),
  primarySpecialtyId: uuid('primary_specialty_id'),
  consultationMinutes: integer('consultation_minutes').notNull().default(15),
  onlineBooking: boolean('online_booking').notNull().default(false),
  ...standardColumns(),
});
export const doctorSpecialties = app.table('doctor_specialties', {
  tenantId: uuid('tenant_id').notNull(),
  membershipId: uuid('membership_id').notNull(),
  specialtyId: uuid('specialty_id').notNull(),
});
export const doctorDepartments = app.table('doctor_departments', {
  tenantId: uuid('tenant_id').notNull(),
  membershipId: uuid('membership_id').notNull(),
  departmentId: uuid('department_id').notNull(),
});

export const branchHours = app.table('branch_hours', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  weekday: smallint('weekday').notNull(),
  opensAt: time('opens_at').notNull(),
  closesAt: time('closes_at').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export const holidays = app.table('holidays', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  date: date('date', { mode: 'string' }).notNull(),
  name: text('name').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export const doctorAvailability = app.table('doctor_availability', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  membershipId: uuid('membership_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  weekday: smallint('weekday').notNull(),
  startsAt: time('starts_at').notNull(),
  endsAt: time('ends_at').notNull(),
  slotMinutes: integer('slot_minutes').notNull(),
  validFrom: date('valid_from', { mode: 'string' }).notNull(),
  validTo: date('valid_to', { mode: 'string' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});

export const clinicalTemplates = app.table('clinical_templates', {
  ...masterColumns(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind').notNull(),
  specialtyId: uuid('specialty_id'),
  departmentId: uuid('department_id'),
});
export const clinicalTemplateVersions = app.table('clinical_template_versions', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  templateId: uuid('template_id').notNull(),
  number: integer('number').notNull(),
  status: text('status').notNull().default('draft'),
  definition: jsonb('definition').notNull(),
  publishedAt: ts('published_at'),
  publishedBy: uuid('published_by'),
  ...standardColumns(),
});

export const codeSystems = platform.table('code_systems', {
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  licenceNote: text('licence_note'),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export const codeSystemVersions = platform.table('code_system_versions', {
  id: uuid('id').primaryKey(),
  systemCode: text('system_code').notNull(),
  label: text('label').notNull(),
  status: text('status').notNull().default('draft'),
  sourceNote: text('source_note'),
  codeCount: integer('code_count').notNull().default(0),
  publishedAt: ts('published_at'),
  ...standardColumns(),
});
export const codes = platform.table('codes', {
  versionId: uuid('version_id').notNull(),
  code: text('code').notNull(),
  display: text('display').notNull(),
  parentCode: text('parent_code'),
  attributes: jsonb('attributes').notNull().default({}),
});
