import { boolean, integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export type NotificationChannel = 'email' | 'sms' | 'whatsapp';
export type NotificationStatus = 'pending' | 'sent' | 'failed' | 'skipped' | 'cancelled';

export const notifications = app.table('notifications', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  branchId: uuid('branch_id'),
  channel: text('channel').$type<NotificationChannel>().notNull(),
  template: text('template').notNull(),
  recipient: text('recipient').notNull(),
  resourceType: text('resource_type').notNull(),
  resourceId: uuid('resource_id').notNull(),
  essential: boolean('essential').notNull().default(false),
  dedupeKey: text('dedupe_key').notNull(),
  scheduledFor: ts('scheduled_for').notNull().defaultNow(),
  status: text('status').$type<NotificationStatus>().notNull().default('pending'),
  skipReason: text('skip_reason'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  sentAt: ts('sent_at'),
  /** R16-34: the SMS or WhatsApp provider's message id and its delivery receipt. */
  providerMessageId: text('provider_message_id'),
  deliveryStatus: text('delivery_status').$type<'sent' | 'delivered' | 'read' | 'failed'>(),
  deliveredAt: ts('delivered_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
export type NotificationRow = typeof notifications.$inferSelect;
