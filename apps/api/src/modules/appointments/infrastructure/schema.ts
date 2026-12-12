import { boolean, date, integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AppointmentStatus } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const base = () => ({ id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });

export const doctorLeaves = app.table('doctor_leaves', {
  ...base(),
  membershipId: uuid('membership_id').notNull(),
  branchId: uuid('branch_id'),
  kind: text('kind').$type<'leave' | 'block'>().notNull(),
  startsAt: ts('starts_at').notNull(),
  endsAt: ts('ends_at').notNull(),
  reason: text('reason').notNull(),
  status: text('status').$type<'active' | 'cancelled'>().notNull().default('active'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  ...standardColumns(),
});
export type LeaveRow = typeof doctorLeaves.$inferSelect;

export const appointments = app.table('appointments', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  doctorMembershipId: uuid('doctor_membership_id').notNull(),
  visitTypeId: uuid('visit_type_id'),
  patientId: uuid('patient_id'),
  startsAt: ts('starts_at').notNull(),
  endsAt: ts('ends_at').notNull(),
  status: text('status').$type<AppointmentStatus>().notNull(),
  source: text('source').$type<'desk' | 'phone' | 'online'>().notNull(),
  overbooked: boolean('overbooked').notNull().default(false),
  overbookReason: text('overbook_reason'),
  notes: text('notes'),
  requesterName: text('requester_name'),
  requesterSex: text('requester_sex'),
  requesterBirthYear: integer('requester_birth_year'),
  requesterMobile: text('requester_mobile'),
  requesterEmail: text('requester_email'),
  rescheduledFromId: uuid('rescheduled_from_id'),
  rescheduledToId: uuid('rescheduled_to_id'),
  cancelReason: text('cancel_reason'),
  cancelledByPatient: boolean('cancelled_by_patient').notNull().default(false),
  cancelledAt: ts('cancelled_at'),
  checkedInAt: ts('checked_in_at'),
  noShowAt: ts('no_show_at'),
  confirmedAt: ts('confirmed_at'),
  ...standardColumns(),
});
export type AppointmentRow = typeof appointments.$inferSelect;

export const queueEntries = app.table('queue_entries', {
  ...base(),
  branchId: uuid('branch_id').notNull(),
  doctorMembershipId: uuid('doctor_membership_id').notNull(),
  serviceDate: date('service_date', { mode: 'string' }).notNull(),
  tokenNumber: integer('token_number').notNull(),
  patientId: uuid('patient_id').notNull(),
  appointmentId: uuid('appointment_id'),
  source: text('source').$type<'appointment' | 'walk_in' | 'referral' | 'transfer'>().notNull(),
  encounterId: uuid('encounter_id'),
  priority: boolean('priority').notNull().default(false),
  priorityReason: text('priority_reason'),
  status: text('status')
    .$type<'waiting' | 'called' | 'completed' | 'left' | 'transferred'>()
    .notNull()
    .default('waiting'),
  checkedInAt: ts('checked_in_at').notNull().defaultNow(),
  calledAt: ts('called_at'),
  callCount: integer('call_count').notNull().default(0),
  completedAt: ts('completed_at'),
  ...standardColumns(),
});
export type QueueRow = typeof queueEntries.$inferSelect;

export const waitlistEntries = app.table('waitlist_entries', {
  ...base(),
  branchId: uuid('branch_id').notNull(),
  doctorMembershipId: uuid('doctor_membership_id'),
  departmentId: uuid('department_id'),
  patientId: uuid('patient_id').notNull(),
  earliestDate: date('earliest_date', { mode: 'string' }).notNull(),
  latestDate: date('latest_date', { mode: 'string' }).notNull(),
  notes: text('notes'),
  status: text('status').$type<'waiting' | 'booked' | 'cancelled'>().notNull().default('waiting'),
  appointmentId: uuid('appointment_id'),
  closeReason: text('close_reason'),
  ...standardColumns(),
});
export type WaitlistRow = typeof waitlistEntries.$inferSelect;
