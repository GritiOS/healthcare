import { bigint, boolean, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { SurgeryStatus } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

/** Phase 15B operation theatre (migration 0017). */
const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const base = () => ({ id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });

export const theatres = app.table('theatres', {
  ...base(),
  branchId: uuid('branch_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  serviceId: uuid('service_id'),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type TheatreRow = typeof theatres.$inferSelect;

export const anaesthesiaTypes = app.table('anaesthesia_types', {
  ...base(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  serviceId: uuid('service_id'),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type AnaesthesiaTypeRow = typeof anaesthesiaTypes.$inferSelect;

export const otChecklistItems = app.table('ot_checklist_items', {
  ...base(),
  label: text('label').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  isMandatory: boolean('is_mandatory').notNull().default(true),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type OtChecklistItemRow = typeof otChecklistItems.$inferSelect;

export const packageItems = app.table('package_items', {
  ...base(),
  packageServiceId: uuid('package_service_id').notNull(),
  serviceId: uuid('service_id').notNull(),
  quantity: integer('quantity'),
  isActive: boolean('is_active').notNull().default(true),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
});

export type SurgerySide = 'left' | 'right' | 'bilateral' | 'not_applicable';
export type SurgeryUrgency = 'elective' | 'urgent' | 'emergency';
export const surgeries = app.table('surgeries', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  procedureServiceId: uuid('procedure_service_id'),
  procedureName: text('procedure_name').notNull(),
  side: text('side').$type<SurgerySide>().notNull(),
  urgency: text('urgency').$type<SurgeryUrgency>().notNull(),
  plannedMinutes: integer('planned_minutes').notNull(),
  surgeonId: uuid('surgeon_id').notNull(),
  assistantId: uuid('assistant_id'),
  anaesthetistId: uuid('anaesthetist_id'),
  anaesthesiaTypeId: uuid('anaesthesia_type_id'),
  packageServiceId: uuid('package_service_id'),
  notes: text('notes'),
  status: text('status').$type<SurgeryStatus>().notNull().default('requested'),
  theatreId: uuid('theatre_id'),
  scheduledStart: ts('scheduled_start'),
  scheduledEnd: ts('scheduled_end'),
  consentAt: ts('consent_at'),
  consentBy: uuid('consent_by'),
  consentDocumentId: uuid('consent_document_id'),
  inTheatreAt: ts('in_theatre_at'),
  anaesthesiaStartAt: ts('anaesthesia_start_at'),
  incisionAt: ts('incision_at'),
  closureAt: ts('closure_at'),
  outOfTheatreAt: ts('out_of_theatre_at'),
  startedAt: ts('started_at'),
  startedBy: uuid('started_by'),
  completedAt: ts('completed_at'),
  completedBy: uuid('completed_by'),
  cancelReason: text('cancel_reason'),
  ...standardColumns(),
});
export type SurgeryRow = typeof surgeries.$inferSelect;

export type SurgeryEventKind =
  | 'requested'
  | 'updated'
  | 'scheduled'
  | 'rescheduled'
  | 'checklist'
  | 'consent'
  | 'started'
  | 'times'
  | 'completed'
  | 'cancelled';
export const surgeryEvents = app.table('surgery_events', {
  ...base(),
  surgeryId: uuid('surgery_id').notNull(),
  kind: text('kind').$type<SurgeryEventKind>().notNull(),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  reason: text('reason'),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  recordedBy: uuid('recorded_by'),
});

export const surgeryChecklist = app.table('surgery_checklist', {
  ...base(),
  surgeryId: uuid('surgery_id').notNull(),
  itemId: uuid('item_id').notNull(),
  label: text('label').notNull(),
  isMandatory: boolean('is_mandatory').notNull(),
  note: text('note'),
  doneAt: ts('done_at').notNull().defaultNow(),
  doneBy: uuid('done_by').notNull(),
});

export type SurgeryChargeRole = 'package' | 'theatre' | 'procedure' | 'anaesthesia' | 'other';
export const surgeryCharges = app.table('surgery_charges', {
  ...base(),
  surgeryId: uuid('surgery_id').notNull(),
  chargeId: uuid('charge_id').notNull(),
  role: text('role').$type<SurgeryChargeRole>().notNull(),
  inPackage: boolean('in_package').notNull().default(false),
});

export const otSupplies = app.table('ot_supplies', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  storeId: uuid('store_id').notNull(),
  surgeryId: uuid('surgery_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  issuedAt: ts('issued_at').notNull().defaultNow(),
  issuedBy: uuid('issued_by').notNull(),
});
export type OtSupplyRow = typeof otSupplies.$inferSelect;

export const otSupplyLines = app.table('ot_supply_lines', {
  ...base(),
  supplyId: uuid('supply_id').notNull(),
  lineNo: integer('line_no').notNull(),
  medicineId: uuid('medicine_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  quantity: integer('quantity').notNull(),
  mrpMinor: bigint('mrp_minor', { mode: 'number' }).notNull(),
  taxRateBp: integer('tax_rate_bp').notNull(),
  isImplant: boolean('is_implant').notNull().default(false),
  serialNumber: text('serial_number'),
  chargeId: uuid('charge_id').notNull(),
});
export type OtSupplyLineRow = typeof otSupplyLines.$inferSelect;

export const otSupplyReturns = app.table('ot_supply_returns', {
  ...base(),
  surgeryId: uuid('surgery_id').notNull(),
  supplyLineId: uuid('supply_line_id').notNull(),
  quantity: integer('quantity').notNull(),
  reason: text('reason').notNull(),
  chargeId: uuid('charge_id'),
  returnedAt: ts('returned_at').notNull().defaultNow(),
  returnedBy: uuid('returned_by').notNull(),
});
export type OtSupplyReturnRow = typeof otSupplyReturns.$inferSelect;
