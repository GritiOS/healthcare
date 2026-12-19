import { bigint, boolean, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { ApiScope, IntegrationProvider } from '@hms/contracts';

/** Phase 16C integration platform (migration 0023). */
const app = pgSchema('app');
const platform = pgSchema('platform');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const audit = () => ({
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  updatedBy: uuid('updated_by'),
  version: integer('version').notNull().default(1),
});

export const integrationCredentials = app.table('integration_credentials', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  provider: text('provider').$type<IntegrationProvider>().notNull(),
  secretsEnc: text('secrets_enc').notNull(),
  secretNames: text('secret_names').array().notNull(),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull(),
  isEnabled: boolean('is_enabled').notNull().default(true),
  callbackToken: text('callback_token').notNull(),
  lastTestedAt: ts('last_tested_at'),
  lastTestOk: boolean('last_test_ok'),
  lastTestMessage: text('last_test_message'),
  ...audit(),
});
export type CredentialRow = typeof integrationCredentials.$inferSelect;

export const apiClients = platform.table('api_clients', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  keyPrefix: text('key_prefix').notNull(),
  keyHash: text('key_hash').notNull(),
  scopes: text('scopes').array().$type<ApiScope[]>().notNull(),
  expiresAt: ts('expires_at'),
  revokedAt: ts('revoked_at'),
  lastUsedAt: ts('last_used_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export type ApiClientRow = typeof apiClients.$inferSelect;

export const webhookSubscriptions = app.table('webhook_subscriptions', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  url: text('url').notNull(),
  events: text('events').array().notNull(),
  secretEnc: text('secret_enc').notNull(),
  description: text('description'),
  isActive: boolean('is_active').notNull().default(true),
  ...audit(),
});
export type WebhookRow = typeof webhookSubscriptions.$inferSelect;

export const webhookDeliveries = app.table('webhook_deliveries', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  subscriptionId: uuid('subscription_id').notNull(),
  eventId: uuid('event_id').notNull(),
  eventType: text('event_type').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  status: text('status').$type<'pending' | 'delivered' | 'failed'>().notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: ts('next_attempt_at'),
  lastStatusCode: integer('last_status_code'),
  lastError: text('last_error'),
  deliveredAt: ts('delivered_at'),
  redeliveryOf: uuid('redelivery_of'),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type DeliveryRow = typeof webhookDeliveries.$inferSelect;

export const paymentLinks = app.table('payment_links', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  billId: uuid('bill_id').notNull(),
  provider: text('provider').$type<'razorpay'>().notNull(),
  providerLinkId: text('provider_link_id').notNull(),
  shortUrl: text('short_url').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  status: text('status').$type<'created' | 'paid' | 'cancelled'>().notNull().default('created'),
  providerPaymentId: text('provider_payment_id'),
  paymentId: uuid('payment_id'),
  paidAt: ts('paid_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export type PaymentLinkRow = typeof paymentLinks.$inferSelect;
