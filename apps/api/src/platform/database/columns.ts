import { integer, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Standard audit columns for tenant tables (DATABASE_DESIGN.md §3). */
export const standardColumns = () => ({
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
  version: integer('version').notNull().default(1),
});
