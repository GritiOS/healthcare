import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => bigint(name, { mode: 'number' });
const platform = pgSchema('platform');

export const plans = platform.table('plans', {
  id: uuid('id').primaryKey(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  isPublic: boolean('is_public').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  status: text('status').notNull().default('active'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});

export const planVersions = platform.table('plan_versions', {
  id: uuid('id').primaryKey(),
  planId: uuid('plan_id').notNull(),
  number: integer('number').notNull(),
  status: text('status').notNull(),
  graceDays: integer('grace_days').notNull().default(7),
  restrictedDays: integer('restricted_days').notNull().default(15),
  notes: text('notes'),
  publishedAt: ts('published_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});

export const planEntitlements = platform.table(
  'plan_entitlements',
  {
    planVersionId: uuid('plan_version_id').notNull(),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
  },
  (t) => [primaryKey({ columns: [t.planVersionId, t.key] })],
);

export const addons = platform.table('addons', {
  id: uuid('id').primaryKey(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  kind: text('kind').notNull(),
  status: text('status').notNull().default('active'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});

export const addonEntitlements = platform.table(
  'addon_entitlements',
  { addonId: uuid('addon_id').notNull(), key: text('key').notNull(), value: jsonb('value').notNull() },
  (t) => [primaryKey({ columns: [t.addonId, t.key] })],
);

export const prices = platform.table('prices', {
  id: uuid('id').primaryKey(),
  planVersionId: uuid('plan_version_id'),
  addonId: uuid('addon_id'),
  billingCycle: text('billing_cycle').notNull(),
  currency: text('currency').notNull().default('INR'),
  amountMinor: money('amount_minor').notNull(),
  taxRateBp: integer('tax_rate_bp').notNull().default(1800),
  effectiveFrom: ts('effective_from').notNull().defaultNow(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const subscriptions = platform.table('subscriptions', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  planVersionId: uuid('plan_version_id').notNull(),
  status: text('status').notNull(),
  isTrial: boolean('is_trial').notNull().default(false),
  trialEndsAt: ts('trial_ends_at'),
  billingCycle: text('billing_cycle'),
  currency: text('currency').notNull().default('INR'),
  amountMinor: money('amount_minor'),
  taxRateBp: integer('tax_rate_bp'),
  currentPeriodStart: ts('current_period_start'),
  currentPeriodEnd: ts('current_period_end'),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  cancelledAt: ts('cancelled_at'),
  pendingPlanVersionId: uuid('pending_plan_version_id'),
  pendingBillingCycle: text('pending_billing_cycle'),
  pendingAmountMinor: money('pending_amount_minor'),
  pendingTaxRateBp: integer('pending_tax_rate_bp'),
  pendingHoldReason: text('pending_hold_reason'),
  statusChangedAt: ts('status_changed_at').notNull().defaultNow(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});

export const subscriptionAddons = platform.table('subscription_addons', {
  id: uuid('id').primaryKey(),
  subscriptionId: uuid('subscription_id').notNull(),
  addonId: uuid('addon_id').notNull(),
  quantity: integer('quantity').notNull(),
  amountMinor: money('amount_minor').notNull(),
  taxRateBp: integer('tax_rate_bp').notNull(),
  billingCycle: text('billing_cycle').notNull(),
  startsAt: ts('starts_at').notNull().defaultNow(),
  endsAt: ts('ends_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const entitlementOverrides = platform.table('entitlement_overrides', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  key: text('key').notNull(),
  value: jsonb('value').notNull(),
  reason: text('reason').notNull(),
  approvedBy: uuid('approved_by').notNull(),
  expiresAt: ts('expires_at'),
  revokedAt: ts('revoked_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const saasInvoices = platform.table('saas_invoices', {
  id: uuid('id').primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  subscriptionId: uuid('subscription_id').notNull(),
  number: text('number').notNull(),
  kind: text('kind').notNull(),
  status: text('status').notNull(),
  issuedAt: ts('issued_at').notNull().defaultNow(),
  dueAt: ts('due_at').notNull(),
  periodStart: ts('period_start'),
  periodEnd: ts('period_end'),
  currency: text('currency').notNull(),
  subtotalMinor: money('subtotal_minor').notNull(),
  taxMinor: money('tax_minor').notNull(),
  totalMinor: money('total_minor').notNull(),
  paidMinor: money('paid_minor').notNull().default(0),
  lines: jsonb('lines').notNull(),
  issuer: jsonb('issuer').notNull(),
  customer: jsonb('customer').notNull(),
  voidReason: text('void_reason'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});

export const saasPayments = platform.table('saas_payments', {
  id: uuid('id').primaryKey(),
  invoiceId: uuid('invoice_id').notNull(),
  tenantId: uuid('tenant_id').notNull(),
  amountMinor: money('amount_minor').notNull(),
  method: text('method').notNull(),
  reference: text('reference').notNull(),
  receivedAt: ts('received_at').notNull(),
  recordedBy: uuid('recorded_by').notNull(),
  gatewayPaymentId: text('gateway_payment_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const platformSettings = platform.table('platform_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});

export type SubscriptionRow = typeof subscriptions.$inferSelect;
export type InvoiceRow = typeof saasInvoices.$inferSelect;
