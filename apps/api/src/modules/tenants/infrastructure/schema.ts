import { integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const platform = pgSchema('platform');

export const tenants = platform.table('tenants', {
  id: uuid('id').primaryKey(),
  slug: text('slug').notNull(),
  displayName: text('display_name').notNull(),
  customerCategory: text('customer_category').notNull(),
  status: text('status').notNull(),
  statusReason: text('status_reason'),
  statusChangedAt: timestamp('status_changed_at', { withTimezone: true, mode: 'date' }),
  databaseCluster: text('database_cluster').notNull().default('pooled'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});

export type TenantRow = typeof tenants.$inferSelect;
