import { bigint, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { ConfigPart } from '@hms/contracts';

/** Phase 16B organization exports and configuration copies (migration 0022). Both are insert-only. */
const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const organizationExports = app.table('organization_exports', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  fileKey: text('file_key').notNull(),
  fileName: text('file_name').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  counts: jsonb('counts').$type<Record<string, number>>().notNull(),
  requestedBy: uuid('requested_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
});
export type OrganizationExportRow = typeof organizationExports.$inferSelect;

export const configurationCopies = app.table('configuration_copies', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  sourceType: text('source_type').$type<'hospital' | 'branch'>().notNull(),
  sourceId: uuid('source_id').notNull(),
  targetId: uuid('target_id').notNull(),
  parts: text('parts').array().$type<ConfigPart[]>().notNull(),
  summary: jsonb('summary').$type<Record<string, { add: number; change: number; same: number }>>().notNull(),
  copiedBy: uuid('copied_by'),
  copiedAt: ts('copied_at').notNull().defaultNow(),
});
export type ConfigurationCopyRow = typeof configurationCopies.$inferSelect;
