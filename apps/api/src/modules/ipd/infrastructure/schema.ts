import { bigint, boolean, date, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AdmissionStatus, BedStatus, DischargeType } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

/** Phase 14A wards, beds and IPD (migration 0013). */
const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const base = () => ({ id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });
const audit = () => ({
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});

export const bedCategories = app.table('bed_categories', {
  ...base(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  serviceId: uuid('service_id').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type BedCategoryRow = typeof bedCategories.$inferSelect;

export const wards = app.table('wards', {
  ...base(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  departmentId: uuid('department_id'),
  code: text('code').notNull(),
  name: text('name').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type WardRow = typeof wards.$inferSelect;

export const beds = app.table('beds', {
  ...base(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  wardId: uuid('ward_id').notNull(),
  code: text('code').notNull(),
  room: text('room'),
  categoryId: uuid('category_id').notNull(),
  status: text('status').$type<BedStatus>().notNull().default('available'),
  currentAdmissionId: uuid('current_admission_id'),
  blockReason: text('block_reason'),
  isActive: boolean('is_active').notNull().default(true),
  statusChangedAt: ts('status_changed_at').notNull().defaultNow(),
  ...standardColumns(),
});
export type BedRow = typeof beds.$inferSelect;

export const admissionRequests = app.table('admission_requests', {
  ...base(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  requestedBy: uuid('requested_by').notNull(),
  doctorMembershipId: uuid('doctor_membership_id').notNull(),
  departmentId: uuid('department_id').notNull(),
  bedCategoryId: uuid('bed_category_id'),
  expectedDate: date('expected_date', { mode: 'string' }).notNull(),
  reason: text('reason').notNull(),
  estimateNote: text('estimate_note'),
  status: text('status').$type<'requested' | 'admitted' | 'cancelled'>().notNull().default('requested'),
  admissionId: uuid('admission_id'),
  cancelReason: text('cancel_reason'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  ...standardColumns(),
});
export type AdmissionRequestRow = typeof admissionRequests.$inferSelect;

export const admissions = app.table('admissions', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  requestId: uuid('request_id'),
  source: text('source').$type<'request' | 'direct'>().notNull(),
  sourceEncounterId: uuid('source_encounter_id'),
  admittingDoctorId: uuid('admitting_doctor_id').notNull(),
  admittedAt: ts('admitted_at').notNull().defaultNow(),
  expectedDischargeDate: date('expected_discharge_date', { mode: 'string' }),
  attendantName: text('attendant_name'),
  attendantRelation: text('attendant_relation'),
  attendantPhone: text('attendant_phone'),
  consentObtained: boolean('consent_obtained').notNull(),
  status: text('status').$type<AdmissionStatus>().notNull().default('admitted'),
  dischargeType: text('discharge_type').$type<DischargeType>(),
  dischargeInitiatedAt: ts('discharge_initiated_at'),
  dischargeInitiatedBy: uuid('discharge_initiated_by'),
  expectedDischargeAt: ts('expected_discharge_at'),
  referredTo: text('referred_to'),
  damaAcknowledged: boolean('dama_acknowledged'),
  deathAt: ts('death_at'),
  dischargeNote: text('discharge_note'),
  dueAllowedMinor: bigint('due_allowed_minor', { mode: 'number' }),
  dueAllowedReason: text('due_allowed_reason'),
  dueAllowedBy: uuid('due_allowed_by'),
  dischargedAt: ts('discharged_at'),
  dischargedBy: uuid('discharged_by'),
  cancelReason: text('cancel_reason'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  ...standardColumns(),
});
export type AdmissionRow = typeof admissions.$inferSelect;

export const bedStays = app.table('bed_stays', {
  ...base(),
  admissionId: uuid('admission_id').notNull(),
  bedId: uuid('bed_id').notNull(),
  wardId: uuid('ward_id').notNull(),
  categoryId: uuid('category_id').notNull(),
  fromAt: ts('from_at').notNull(),
  toAt: ts('to_at'),
  ...audit(),
});
export type BedStayRow = typeof bedStays.$inferSelect;

export type AdmissionEventKind =
  | 'admitted'
  | 'bed_assigned'
  | 'bed_transfer'
  | 'doctor_transfer'
  | 'department_transfer'
  | 'discharge_initiated'
  | 'discharge_revoked'
  | 'due_allowed'
  | 'discharged'
  | 'cancelled';
export const admissionEvents = app.table('admission_events', {
  ...base(),
  admissionId: uuid('admission_id').notNull(),
  kind: text('kind').$type<AdmissionEventKind>().notNull(),
  at: ts('at').notNull().defaultNow(),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  reason: text('reason'),
  createdBy: uuid('created_by'),
});
export type AdmissionEventRow = typeof admissionEvents.$inferSelect;

export const bedDayCharges = app.table('bed_day_charges', {
  ...base(),
  admissionId: uuid('admission_id').notNull(),
  day: date('day', { mode: 'string' }).notNull(),
  bedStayId: uuid('bed_stay_id').notNull(),
  categoryId: uuid('category_id').notNull(),
  chargeId: uuid('charge_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export type BedDayChargeRow = typeof bedDayCharges.$inferSelect;
