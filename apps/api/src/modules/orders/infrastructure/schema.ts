import { boolean, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { DoctorSetKind, OrderKind, OrderStatus } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Investigation and procedure orders (R11-6) with the Phase 12 processing statuses (R12-3). */
export const serviceOrders = app.table('service_orders', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  encounterId: uuid('encounter_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  serviceId: uuid('service_id').notNull(),
  serviceCode: text('service_code').notNull(),
  serviceName: text('service_name').notNull(),
  serviceKind: text('service_kind').$type<OrderKind>().notNull(),
  priority: text('priority').$type<'routine' | 'urgent'>().notNull().default('routine'),
  clinicalNote: text('clinical_note'),
  advisedBy: uuid('advised_by').notNull(),
  orderedBy: uuid('ordered_by').notNull(),
  orderedAt: ts('ordered_at').notNull().defaultNow(),
  chargeId: uuid('charge_id'),
  status: text('status').$type<OrderStatus>().notNull().default('ordered'),
  cancelReason: text('cancel_reason'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  // Processing (Phase 12, R12-3).
  dueAt: ts('due_at'),
  specimenId: uuid('specimen_id'),
  externalLab: text('external_lab'),
  sentOutAt: ts('sent_out_at'),
  modalityId: uuid('modality_id'),
  scheduledStart: ts('scheduled_start'),
  scheduledEnd: ts('scheduled_end'),
  startedAt: ts('started_at'),
  reportedAt: ts('reported_at'),
  ...standardColumns(),
});
export type ServiceOrderRow = typeof serviceOrders.$inferSelect;

/** A doctor's personal prescription and order sets (R11-9). */
export const doctorSets = app.table('doctor_sets', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  ownerMembershipId: uuid('owner_membership_id').notNull(),
  kind: text('kind').$type<DoctorSetKind>().notNull(),
  name: text('name').notNull(),
  items: jsonb('items').$type<Record<string, unknown>[]>().notNull(),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type DoctorSetRow = typeof doctorSets.$inferSelect;
