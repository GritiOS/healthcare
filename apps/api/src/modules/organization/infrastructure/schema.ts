import { boolean, pgSchema, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns } from '../../../platform/database';

const app = pgSchema('app');

const addressColumns = (required: boolean) => {
  const t = (name: string) => (required ? text(name).notNull() : text(name));
  return {
    addressLine1: t('address_line1'),
    addressLine2: text('address_line2'),
    city: t('city'),
    district: text('district'),
    state: t('state'),
    postalCode: t('postal_code'),
    country: t('country'),
  };
};

export const organizations = app.table('organizations', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  legalName: text('legal_name').notNull(),
  displayName: text('display_name').notNull(),
  contactEmail: text('contact_email').notNull(),
  contactPhone: text('contact_phone').notNull(),
  website: text('website'),
  ...addressColumns(true),
  ...standardColumns(),
});

export const hospitals = app.table('hospitals', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  legalEntityName: text('legal_entity_name'),
  gstin: text('gstin'),
  registrationNumber: text('registration_number'),
  contactEmail: text('contact_email'),
  contactPhone: text('contact_phone'),
  ...addressColumns(false),
  isDefault: boolean('is_default').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});

export const branches = app.table('branches', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  type: text('type').notNull(),
  registrationNumber: text('registration_number'),
  hfrId: text('hfr_id'),
  contactEmail: text('contact_email'),
  contactPhone: text('contact_phone'),
  ...addressColumns(false),
  isDefault: boolean('is_default').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});

export type OrganizationRow = typeof organizations.$inferSelect;
export type HospitalRow = typeof hospitals.$inferSelect;
export type BranchRow = typeof branches.$inferSelect;

export const departments = app.table('departments', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('clinical'),
  specialtyId: uuid('specialty_id'),
  description: text('description'),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});

export type DepartmentRow = typeof departments.$inferSelect;
