import { boolean, integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Phase 16E operations integrations (migration 0025). The other tables are read and written with SQL. */
const platform = pgSchema('platform');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const biometricDevices = platform.table('biometric_devices', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  keyPrefix: text('key_prefix').notNull(),
  keyHash: text('key_hash').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  lastSeenAt: ts('last_seen_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});
export type DeviceRow = typeof biometricDevices.$inferSelect;
