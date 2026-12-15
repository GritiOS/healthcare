import { bigint, boolean, date, integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AssetKind } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

/** Phase 15C assets, maintenance, housekeeping and ambulance (migration 0018). */
const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const day = (name: string) => date(name, { mode: 'string' });
const money = (name: string) => bigint(name, { mode: 'number' });
const base = () => ({ id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });

export type AssetStatus = 'in_use' | 'under_repair' | 'condemned';
export const assets = app.table('assets', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  name: text('name').notNull(),
  kind: text('kind').$type<AssetKind>().notNull(),
  category: text('category'),
  departmentId: uuid('department_id'),
  wardId: uuid('ward_id'),
  theatreId: uuid('theatre_id'),
  locationNote: text('location_note'),
  serialNo: text('serial_no'),
  make: text('make'),
  model: text('model'),
  registrationNo: text('registration_no'),
  vendorId: uuid('vendor_id'),
  purchaseDate: day('purchase_date'),
  costMinor: money('cost_minor'),
  warrantyUntil: day('warranty_until'),
  amcUntil: day('amc_until'),
  amcVendorId: uuid('amc_vendor_id'),
  status: text('status').$type<AssetStatus>().notNull().default('in_use'),
  condemnedAt: ts('condemned_at'),
  condemnedBy: uuid('condemned_by'),
  condemnReason: text('condemn_reason'),
  ...standardColumns(),
});
export type AssetRow = typeof assets.$inferSelect;

export const assetSchedules = app.table('asset_schedules', {
  ...base(),
  assetId: uuid('asset_id').notNull(),
  kind: text('kind').$type<'preventive' | 'calibration'>().notNull(),
  everyDays: integer('every_days').notNull(),
  nextDue: day('next_due').notNull(),
  lastDone: day('last_done'),
  note: text('note'),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type ScheduleRow = typeof assetSchedules.$inferSelect;

export const assetTickets = app.table('asset_tickets', {
  ...base(),
  number: text('number').notNull(),
  assetId: uuid('asset_id').notNull(),
  problem: text('problem').notNull(),
  outOfService: boolean('out_of_service').notNull().default(false),
  status: text('status').$type<'open' | 'resolved' | 'cancelled'>().notNull().default('open'),
  raisedAt: ts('raised_at').notNull().defaultNow(),
  raisedBy: uuid('raised_by').notNull(),
  closedAt: ts('closed_at'),
  closedBy: uuid('closed_by'),
  cancelReason: text('cancel_reason'),
  ...standardColumns(),
});
export type TicketRow = typeof assetTickets.$inferSelect;

export const assetWorkRecords = app.table('asset_work_records', {
  ...base(),
  assetId: uuid('asset_id').notNull(),
  kind: text('kind').$type<'breakdown' | 'preventive' | 'calibration' | 'other'>().notNull(),
  ticketId: uuid('ticket_id'),
  scheduleId: uuid('schedule_id'),
  doneOn: day('done_on').notNull(),
  action: text('action').notNull(),
  parts: text('parts'),
  costMinor: money('cost_minor').notNull().default(0),
  vendorId: uuid('vendor_id'),
  downtimeMinutes: integer('downtime_minutes').notNull().default(0),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  recordedBy: uuid('recorded_by').notNull(),
});
export type WorkRecordRow = typeof assetWorkRecords.$inferSelect;

export type HousekeepingStatus = 'open' | 'in_progress' | 'done' | 'cancelled';
export const housekeepingTasks = app.table('housekeeping_tasks', {
  ...base(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  kind: text('kind').$type<'bed_cleaning' | 'area_cleaning' | 'other'>().notNull(),
  bedId: uuid('bed_id'),
  wardId: uuid('ward_id'),
  area: text('area'),
  description: text('description'),
  status: text('status').$type<HousekeepingStatus>().notNull().default('open'),
  assignedTo: uuid('assigned_to'),
  startedAt: ts('started_at'),
  doneAt: ts('done_at'),
  doneBy: uuid('done_by'),
  cancelReason: text('cancel_reason'),
  ...standardColumns(),
});
export type HousekeepingRow = typeof housekeepingTasks.$inferSelect;

export type TripStatus = 'scheduled' | 'on_trip' | 'completed' | 'cancelled';
export const ambulanceTrips = app.table('ambulance_trips', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  vehicleId: uuid('vehicle_id').notNull(),
  patientId: uuid('patient_id'),
  encounterId: uuid('encounter_id'),
  pickup: text('pickup').notNull(),
  dropoff: text('dropoff').notNull(),
  driverId: uuid('driver_id'),
  driverName: text('driver_name'),
  note: text('note'),
  status: text('status').$type<TripStatus>().notNull().default('scheduled'),
  scheduledAt: ts('scheduled_at').notNull(),
  startedAt: ts('started_at'),
  startOdometer: integer('start_odometer'),
  endedAt: ts('ended_at'),
  endOdometer: integer('end_odometer'),
  serviceId: uuid('service_id'),
  chargeId: uuid('charge_id'),
  cancelReason: text('cancel_reason'),
  ...standardColumns(),
});
export type TripRow = typeof ambulanceTrips.$inferSelect;
