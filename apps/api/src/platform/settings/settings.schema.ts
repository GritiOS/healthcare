import { jsonb, pgSchema, text, uuid } from 'drizzle-orm/pg-core';
import { standardColumns } from '../database/columns';

export const appSchema = pgSchema('app');

export const settings = appSchema.table('settings', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  scopeType: text('scope_type').notNull(),
  scopeId: uuid('scope_id').notNull(),
  key: text('key').notNull(),
  value: jsonb('value').notNull(),
  ...standardColumns(),
});
