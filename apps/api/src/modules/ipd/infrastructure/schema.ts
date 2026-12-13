import { bigint, boolean, date, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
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
  kind: text('kind').$type<'inpatient' | 'emergency'>().notNull().default('inpatient'),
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
  currentCaseId: uuid('current_case_id'),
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
  source: text('source').$type<'request' | 'direct' | 'emergency'>().notNull(),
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
  pharmacyClearedAt: ts('pharmacy_cleared_at'),
  pharmacyClearedBy: uuid('pharmacy_cleared_by'),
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
  | 'pharmacy_cleared'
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

// ------------------------------------------------------------------------------------------------ Phase 14B (migration 0014)
const money = (name: string) => bigint(name, { mode: 'number' });
const errorMark = () => ({
  errorAt: ts('error_at'),
  errorBy: uuid('error_by'),
  errorReason: text('error_reason'),
});

export const medicationFrequencies = app.table('medication_frequencies', {
  ...base(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  times: text('times').array().notNull(),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type MedicationFrequencyRow = typeof medicationFrequencies.$inferSelect;

export const medicationOrders = app.table('medication_orders', {
  ...base(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  admissionId: uuid('admission_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  medicineId: uuid('medicine_id'),
  medicineName: text('medicine_name').notNull(),
  dose: text('dose').notNull(),
  route: text('route').notNull(),
  frequencyId: uuid('frequency_id'),
  prn: boolean('prn').notNull().default(false),
  prnIndication: text('prn_indication'),
  startAt: ts('start_at').notNull(),
  endAt: ts('end_at'),
  instructions: text('instructions'),
  replacesOrderId: uuid('replaces_order_id'),
  orderedBy: uuid('ordered_by').notNull(),
  stoppedAt: ts('stopped_at'),
  stoppedBy: uuid('stopped_by'),
  stopReason: text('stop_reason'),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type MedicationOrderRow = typeof medicationOrders.$inferSelect;

export const medicationAdministrations = app.table('medication_administrations', {
  ...base(),
  admissionId: uuid('admission_id').notNull(),
  orderId: uuid('order_id').notNull(),
  scheduledAt: ts('scheduled_at'),
  outcome: text('outcome').$type<'given' | 'held' | 'refused' | 'omitted'>().notNull(),
  actualAt: ts('actual_at').notNull(),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  dose: text('dose'),
  batchId: uuid('batch_id'),
  reason: text('reason'),
  lateMinutes: integer('late_minutes'),
  recordedBy: uuid('recorded_by').notNull(),
  ...errorMark(),
});
export type MedicationAdministrationRow = typeof medicationAdministrations.$inferSelect;

export const wardSupplies = app.table('ward_supplies', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  storeId: uuid('store_id').notNull(),
  admissionId: uuid('admission_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  issuedAt: ts('issued_at').notNull().defaultNow(),
  issuedBy: uuid('issued_by').notNull(),
});
export type WardSupplyRow = typeof wardSupplies.$inferSelect;

export const wardSupplyLines = app.table('ward_supply_lines', {
  ...base(),
  supplyId: uuid('supply_id').notNull(),
  lineNo: integer('line_no').notNull(),
  orderId: uuid('order_id').notNull(),
  medicineId: uuid('medicine_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  quantity: integer('quantity').notNull(),
  mrpMinor: money('mrp_minor').notNull(),
  taxRateBp: integer('tax_rate_bp').notNull(),
  chargeId: uuid('charge_id').notNull(),
});
export type WardSupplyLineRow = typeof wardSupplyLines.$inferSelect;

export const wardSupplyReturns = app.table('ward_supply_returns', {
  ...base(),
  admissionId: uuid('admission_id').notNull(),
  supplyLineId: uuid('supply_line_id').notNull(),
  quantity: integer('quantity').notNull(),
  reason: text('reason').notNull(),
  chargeId: uuid('charge_id'),
  returnedAt: ts('returned_at').notNull().defaultNow(),
  returnedBy: uuid('returned_by').notNull(),
});
export type WardSupplyReturnRow = typeof wardSupplyReturns.$inferSelect;

export const intakeOutputEntries = app.table('intake_output_entries', {
  ...base(),
  admissionId: uuid('admission_id').notNull(),
  kind: text('kind').$type<'intake' | 'output'>().notNull(),
  route: text('route').notNull(),
  volumeMl: integer('volume_ml').notNull(),
  note: text('note'),
  actualAt: ts('actual_at').notNull(),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  lateMinutes: integer('late_minutes'),
  recordedBy: uuid('recorded_by').notNull(),
  ...errorMark(),
});
export type IntakeOutputRow = typeof intakeOutputEntries.$inferSelect;

export const nursingNotes = app.table('nursing_notes', {
  ...base(),
  admissionId: uuid('admission_id').notNull(),
  kind: text('kind').$type<'assessment' | 'care_plan' | 'note'>().notNull(),
  text: text('text').notNull(),
  actualAt: ts('actual_at').notNull(),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  lateMinutes: integer('late_minutes'),
  recordedBy: uuid('recorded_by').notNull(),
  ...errorMark(),
});
export type NursingNoteRow = typeof nursingNotes.$inferSelect;

export const wardHandovers = app.table('ward_handovers', {
  ...base(),
  branchId: uuid('branch_id').notNull(),
  wardId: uuid('ward_id').notNull(),
  shiftDate: date('shift_date', { mode: 'string' }).notNull(),
  shift: text('shift').$type<'morning' | 'evening' | 'night'>().notNull(),
  note: text('note').notNull(),
  writtenAt: ts('written_at').notNull().defaultNow(),
  writtenBy: uuid('written_by').notNull(),
});
export type WardHandoverRow = typeof wardHandovers.$inferSelect;

// ------------------------------------------------------------------------------------------------ Phase 14C (migration 0015)
export const triageCategories = app.table('triage_categories', {
  ...base(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  colour: text('colour').notNull(),
  sortOrder: integer('sort_order').notNull(),
  targetMinutes: integer('target_minutes').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type TriageCategoryRow = typeof triageCategories.$inferSelect;

export type EmergencyStatus =
  'waiting' | 'triaged' | 'under_treatment' | 'awaiting_disposition' | 'disposed' | 'cancelled';
export type DispositionKind = 'admitted' | 'referred' | 'discharged' | 'death' | 'lama';
export const emergencyCases = app.table('emergency_cases', {
  ...base(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  arrivalMode: text('arrival_mode')
    .$type<'walk_in' | 'ambulance' | 'police' | 'referred' | 'other'>()
    .notNull(),
  broughtBy: text('brought_by'),
  complaint: text('complaint').notNull(),
  arrivedAt: ts('arrived_at').notNull(),
  status: text('status').$type<EmergencyStatus>().notNull().default('waiting'),
  triageCategoryId: uuid('triage_category_id'),
  triagedAt: ts('triaged_at'),
  bayId: uuid('bay_id'),
  isMlc: boolean('is_mlc').notNull().default(false),
  mlcNumber: text('mlc_number'),
  policeStation: text('police_station'),
  policeIntimatedAt: ts('police_intimated_at'),
  policeOfficer: text('police_officer'),
  mlcNote: text('mlc_note'),
  mlcMarkedAt: ts('mlc_marked_at'),
  mlcMarkedBy: uuid('mlc_marked_by'),
  disposition: text('disposition').$type<DispositionKind>(),
  disposedAt: ts('disposed_at'),
  disposedBy: uuid('disposed_by'),
  dispositionNote: text('disposition_note'),
  referredTo: text('referred_to'),
  deathAt: ts('death_at'),
  lamaAcknowledged: boolean('lama_acknowledged'),
  admissionId: uuid('admission_id'),
  cancelReason: text('cancel_reason'),
  ...standardColumns(),
});
export type EmergencyCaseRow = typeof emergencyCases.$inferSelect;

export type EmergencyEventKind =
  | 'registered'
  | 'triaged'
  | 'bay'
  | 'doctor'
  | 'status'
  | 'mlc_marked'
  | 'mlc_amended'
  | 'disposed'
  | 'cancelled';
export const emergencyEvents = app.table('emergency_events', {
  ...base(),
  caseId: uuid('case_id').notNull(),
  kind: text('kind').$type<EmergencyEventKind>().notNull(),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  reason: text('reason'),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  recordedBy: uuid('recorded_by'),
});
export type EmergencyEventRow = typeof emergencyEvents.$inferSelect;

export const recordChecklistItems = app.table('record_checklist_items', {
  ...base(),
  branchId: uuid('branch_id').notNull(),
  label: text('label').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type RecordChecklistItemRow = typeof recordChecklistItems.$inferSelect;

export const recordFiles = app.table('record_files', {
  ...base(),
  branchId: uuid('branch_id').notNull(),
  admissionId: uuid('admission_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  status: text('status').$type<'incomplete' | 'complete'>().notNull().default('incomplete'),
  checked: jsonb('checked').$type<Record<string, { at: string; by: string | null }>>().notNull().default({}),
  completedAt: ts('completed_at'),
  completedBy: uuid('completed_by'),
  ...standardColumns(),
});
export type RecordFileRow = typeof recordFiles.$inferSelect;

export const recordDeficiencies = app.table('record_deficiencies', {
  ...base(),
  fileId: uuid('file_id').notNull(),
  admissionId: uuid('admission_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  doctorId: uuid('doctor_id').notNull(),
  description: text('description').notNull(),
  raisedAt: ts('raised_at').notNull().defaultNow(),
  raisedBy: uuid('raised_by').notNull(),
  resolvedAt: ts('resolved_at'),
  resolvedBy: uuid('resolved_by'),
  resolutionNote: text('resolution_note'),
});
export type RecordDeficiencyRow = typeof recordDeficiencies.$inferSelect;

export const recordRequests = app.table('record_requests', {
  ...base(),
  branchId: uuid('branch_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  requesterName: text('requester_name').notNull(),
  requesterKind: text('requester_kind')
    .$type<'patient' | 'relative' | 'insurer' | 'court' | 'police' | 'hospital' | 'other'>()
    .notNull(),
  purpose: text('purpose').notNull(),
  itemsRequested: text('items_requested').notNull(),
  requestedAt: ts('requested_at').notNull().defaultNow(),
  requestedBy: uuid('requested_by').notNull(),
  decidedAt: ts('decided_at'),
  decidedBy: uuid('decided_by'),
  decision: text('decision').$type<'released' | 'refused'>(),
  itemsReleased: text('items_released'),
  decisionNote: text('decision_note'),
});
export type RecordRequestRow = typeof recordRequests.$inferSelect;
