import { boolean, date, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AnalyticsScope, ReportFrequency } from '@hms/contracts';
import { standardColumns } from '../../../platform/database';

/** Phase 16A scheduled reports (migration 0021). The dashboard itself stores nothing. */
const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const reportSchedules = app.table('report_schedules', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  scopeType: text('scope_type').$type<AnalyticsScope>().notNull(),
  scopeId: uuid('scope_id').notNull(),
  frequency: text('frequency').$type<ReportFrequency>().notNull(),
  recipients: text('recipients').array().notNull(),
  isActive: boolean('is_active').notNull().default(true),
  nextRunAt: ts('next_run_at').notNull(),
  lastSentAt: ts('last_sent_at'),
  ...standardColumns(),
});
export type ReportScheduleRow = typeof reportSchedules.$inferSelect;

/** Insert-only log of the reports sent (AN-03). */
export const reportSends = app.table('report_sends', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  scheduleId: uuid('schedule_id').notNull(),
  periodFrom: date('period_from', { mode: 'string' }).notNull(),
  periodTo: date('period_to', { mode: 'string' }).notNull(),
  recipients: text('recipients').array().notNull(),
  subject: text('subject').notNull(),
  summary: text('summary').notNull(),
  csv: text('csv').notNull(),
  sentAt: ts('sent_at').notNull().defaultNow(),
});
export type ReportSendRow = typeof reportSends.$inferSelect;
