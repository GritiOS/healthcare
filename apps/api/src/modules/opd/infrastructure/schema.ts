import { date, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { EncounterStatus } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Encounter core (PATIENT_WORKFLOW.md §2.2): `opd` (Phase 09) and `direct` walk-ins for tests (R13-8); IPD and ER later. */
export const encounters = app.table('encounters', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  number: text('number').notNull(),
  type: text('type').$type<'opd' | 'direct' | 'ipd' | 'emergency'>().notNull().default('opd'),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  branchType: text('branch_type').notNull(),
  departmentId: uuid('department_id'),
  /** Null on direct visits. */
  doctorMembershipId: uuid('doctor_membership_id'),
  referringDoctor: text('referring_doctor'),
  patientId: uuid('patient_id').notNull(),
  appointmentId: uuid('appointment_id'),
  queueEntryId: uuid('queue_entry_id'),
  visitTypeId: uuid('visit_type_id'),
  serviceDate: date('service_date', { mode: 'string' }).notNull(),
  source: text('source')
    .$type<'appointment' | 'walk_in' | 'referral' | 'direct' | 'admission' | 'emergency'>()
    .notNull(),
  category: text('category').$type<'new' | 'follow_up'>().notNull(),
  freeFollowUpOfId: uuid('free_follow_up_of_id'),
  referredFromId: uuid('referred_from_id'),
  referralNote: text('referral_note'),
  reason: text('reason'),
  status: text('status').$type<EncounterStatus>().notNull().default('arrived'),
  arrivedAt: ts('arrived_at').notNull().defaultNow(),
  startedAt: ts('started_at'),
  finishedAt: ts('finished_at'),
  finishedBy: uuid('finished_by'),
  holdReason: text('hold_reason'),
  followUp: text('follow_up').$type<'none' | 'date'>(),
  followUpDate: date('follow_up_date', { mode: 'string' }),
  followUpAdvice: text('follow_up_advice'),
  endReason: text('end_reason'),
  endedAt: ts('ended_at'),
  endedBy: uuid('ended_by'),
  /** Coverage the visit is billed to (R15-4). */
  payerCoverageId: uuid('payer_coverage_id'),
  ...standardColumns(),
});
export type EncounterRow = typeof encounters.$inferSelect;
