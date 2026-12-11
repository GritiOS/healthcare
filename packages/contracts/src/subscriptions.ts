import { z } from 'zod';
import { emailSchema, nameSchema, pageSchema, phoneSchema, reasonSchema } from './common';
import { customerCategorySchema } from './tenants';

/**
 * Entitlement catalogue: the keys the product understands. Values live only in the database (plans, add-ons,
 * overrides, defaults); modules ask EntitlementService and never check plan names (SUBSCRIPTION_MATRIX.md §1).
 */
export const ENTITLEMENT_CATALOGUE = [
  {
    key: 'limit.doctors',
    kind: 'limit',
    label: 'Doctors (active prescribers)',
    unit: 'users',
    enforcement: 'hard',
  },
  {
    key: 'limit.staff_users',
    kind: 'limit',
    label: 'Staff users (non-prescribers)',
    unit: 'users',
    enforcement: 'hard',
  },
  { key: 'limit.hospitals', kind: 'limit', label: 'Hospitals', unit: 'hospitals', enforcement: 'hard' },
  { key: 'limit.branches', kind: 'limit', label: 'Branches', unit: 'branches', enforcement: 'hard' },
  { key: 'limit.beds', kind: 'limit', label: 'Beds', unit: 'beds', enforcement: 'hard' },
  {
    key: 'limit.monthly_visits',
    kind: 'limit',
    label: 'Patient visits per month',
    unit: 'visits',
    enforcement: 'soft',
  },
  { key: 'limit.storage_gb', kind: 'limit', label: 'Document storage', unit: 'GB', enforcement: 'soft' },
  { key: 'limit.sms_monthly', kind: 'limit', label: 'SMS per month', unit: 'messages', enforcement: 'hard' },
  {
    key: 'limit.whatsapp_monthly',
    kind: 'limit',
    label: 'WhatsApp messages per month',
    unit: 'messages',
    enforcement: 'hard',
  },
  {
    key: 'limit.email_monthly',
    kind: 'limit',
    label: 'Emails per month',
    unit: 'messages',
    enforcement: 'hard',
  },
  {
    key: 'limit.api_calls_monthly',
    kind: 'limit',
    label: 'API calls per month',
    unit: 'calls',
    enforcement: 'hard',
  },
  { key: 'feature.custom_roles', kind: 'feature', label: 'Custom roles' },
  { key: 'feature.module.laboratory', kind: 'feature', label: 'Laboratory module' },
  { key: 'feature.module.radiology', kind: 'feature', label: 'Radiology module' },
  { key: 'feature.module.pharmacy', kind: 'feature', label: 'Pharmacy module' },
  { key: 'feature.module.ipd', kind: 'feature', label: 'Inpatient (IPD, nursing, wards)' },
  { key: 'feature.module.emergency', kind: 'feature', label: 'Emergency module' },
  { key: 'feature.module.insurance', kind: 'feature', label: 'Insurance & TPA module' },
  { key: 'feature.module.inventory', kind: 'feature', label: 'Inventory & purchase module' },
  { key: 'feature.module.ot', kind: 'feature', label: 'Operation theatre module' },
  { key: 'feature.module.hr', kind: 'feature', label: 'HR & payroll module' },
  { key: 'feature.module.patient_portal', kind: 'feature', label: 'Patient portal' },
  { key: 'feature.module.telemedicine', kind: 'feature', label: 'Telemedicine' },
  { key: 'feature.module.abdm', kind: 'feature', label: 'ABDM integration' },
  { key: 'feature.module.analytics', kind: 'feature', label: 'Advanced analytics' },
  { key: 'feature.module.api', kind: 'feature', label: 'Public API and webhooks' },
  { key: 'feature.module.sso', kind: 'feature', label: 'Single sign-on' },
] as const;

export type EntitlementKey = (typeof ENTITLEMENT_CATALOGUE)[number]['key'];
export const ENTITLEMENT_KEYS = ENTITLEMENT_CATALOGUE.map((e) => e.key) as readonly string[];
export const isEntitlementKey = (k: string): k is EntitlementKey => ENTITLEMENT_KEYS.includes(k);

/** Limit: {limit: number|null} (null = unlimited). Feature: {enabled: boolean}. Add-on quantity: {add: number}. */
export const entitlementValueSchema = z.union([
  z.object({ limit: z.number().int().min(0).nullable() }),
  z.object({ enabled: z.boolean() }),
  z.object({ add: z.number().int().min(1) }),
]);
export type EntitlementValue = z.infer<typeof entitlementValueSchema>;

export const entitlementMapSchema = z.record(z.string(), entitlementValueSchema).superRefine((map, ctx) => {
  for (const [key, value] of Object.entries(map)) {
    if (!isEntitlementKey(key))
      ctx.addIssue({ code: 'custom', path: [key], message: `Unknown entitlement ${key}.` });
    else if (key.startsWith('limit.') && !('limit' in value) && !('add' in value))
      ctx.addIssue({ code: 'custom', path: [key], message: 'Limits need a number or null (unlimited).' });
    else if (key.startsWith('feature.') && !('enabled' in value))
      ctx.addIssue({ code: 'custom', path: [key], message: 'Features need enabled true or false.' });
  }
});

export const billingCycleSchema = z.enum(['monthly', 'annual']);
export type BillingCycle = z.infer<typeof billingCycleSchema>;
export const priceCycleSchema = z.enum(['monthly', 'annual', 'one_time']);

export const subscriptionStatusSchema = z.enum([
  'trialing',
  'active',
  'past_due',
  'restricted',
  'expired',
  'suspended',
  'cancelled',
  'archived',
]);
export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>;

/** States in which tenants may read but not create or change records (SR-08). */
export const READ_ONLY_SUBSCRIPTION_STATES: readonly SubscriptionStatus[] = [
  'expired',
  'restricted',
  'suspended',
  'cancelled',
];

export const moneySchema = z.object({ amountMinor: z.number().int(), currency: z.string() });

export const priceSchema = z.object({
  id: z.string(),
  billingCycle: priceCycleSchema,
  currency: z.string(),
  amountMinor: z.number().int(),
  taxRateBp: z.number().int(),
  effectiveFrom: z.string(),
});
export type Price = z.infer<typeof priceSchema>;

export const createPriceSchema = z.object({
  billingCycle: priceCycleSchema,
  amountMinor: z.number().int().min(0).max(10_000_000_000),
  taxRateBp: z.number().int().min(0).max(10000).default(1800),
  effectiveFrom: z.iso.datetime().optional(),
});
export type CreatePriceInput = z.infer<typeof createPriceSchema>;

export const planVersionSchema = z.object({
  id: z.string(),
  number: z.number().int(),
  status: z.enum(['draft', 'published', 'retired']),
  graceDays: z.number().int(),
  restrictedDays: z.number().int(),
  notes: z.string().nullable(),
  publishedAt: z.string().nullable(),
  entitlements: z.record(z.string(), entitlementValueSchema),
  prices: z.array(priceSchema),
  subscriberCount: z.number().int(),
  version: z.number().int(),
});
export type PlanVersion = z.infer<typeof planVersionSchema>;

export const planSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  isPublic: z.boolean(),
  sortOrder: z.number().int(),
  status: z.enum(['active', 'retired']),
  versions: z.array(planVersionSchema),
  version: z.number().int(),
});
export type Plan = z.infer<typeof planSchema>;
export const planListSchema = z.object({ data: z.array(planSchema) });

export const createPlanSchema = z.object({
  code: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, 'Use 2–40 lowercase letters, digits or underscores.'),
  name: nameSchema,
  description: z.string().trim().max(300).optional(),
  isPublic: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(1000).default(0),
});
export const updatePlanSchema = z
  .strictObject({
    name: nameSchema,
    description: z.string().trim().max(300).nullable(),
    isPublic: z.boolean(),
    sortOrder: z.number().int().min(0).max(1000),
    status: z.enum(['active', 'retired']),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');

export const updatePlanVersionSchema = z
  .strictObject({
    graceDays: z.number().int().min(0).max(90),
    restrictedDays: z.number().int().min(0).max(180),
    notes: z.string().trim().max(500).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');

export const addonSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  kind: z.enum(['module', 'quantity', 'consumable']),
  status: z.enum(['active', 'retired']),
  entitlements: z.record(z.string(), entitlementValueSchema),
  prices: z.array(priceSchema),
  version: z.number().int(),
});
export type Addon = z.infer<typeof addonSchema>;
export const addonListSchema = z.object({ data: z.array(addonSchema) });
export const createAddonSchema = z.object({
  code: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
  name: nameSchema,
  description: z.string().trim().max(300).optional(),
  kind: z.enum(['module', 'quantity', 'consumable']),
});

export const usageItemSchema = z.object({
  key: z.string(),
  label: z.string(),
  used: z.number(),
  limit: z.number().nullable(),
});
export type UsageItem = z.infer<typeof usageItemSchema>;

export const invoiceLineSchema = z.object({
  description: z.string(),
  quantity: z.number(),
  unitAmountMinor: z.number().int(),
  amountMinor: z.number().int(),
  taxRateBp: z.number().int(),
  taxMinor: z.number().int(),
});
export type InvoiceLine = z.infer<typeof invoiceLineSchema>;

export const saasInvoiceSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  number: z.string(),
  kind: z.enum(['subscription', 'renewal', 'upgrade', 'addon', 'manual']),
  status: z.enum(['issued', 'paid', 'void']),
  issuedAt: z.string(),
  dueAt: z.string(),
  periodStart: z.string().nullable(),
  periodEnd: z.string().nullable(),
  currency: z.string(),
  subtotalMinor: z.number().int(),
  taxMinor: z.number().int(),
  totalMinor: z.number().int(),
  paidMinor: z.number().int(),
  balanceMinor: z.number().int(),
  overdue: z.boolean(),
  lines: z.array(invoiceLineSchema),
  issuer: z.record(z.string(), z.unknown()),
  customer: z.record(z.string(), z.unknown()),
  voidReason: z.string().nullable(),
  payments: z.array(
    z.object({
      id: z.string(),
      amountMinor: z.number().int(),
      method: z.string(),
      reference: z.string(),
      receivedAt: z.string(),
    }),
  ),
  version: z.number().int(),
});
export type SaasInvoice = z.infer<typeof saasInvoiceSchema>;
export const saasInvoiceListSchema = z.object({ data: z.array(saasInvoiceSchema), page: pageSchema });

export const subscriptionSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  status: subscriptionStatusSchema,
  readOnly: z.boolean(),
  plan: z.object({
    code: z.string(),
    name: z.string(),
    versionId: z.string(),
    versionNumber: z.number().int(),
  }),
  isTrial: z.boolean(),
  trialEndsAt: z.string().nullable(),
  billingCycle: billingCycleSchema.nullable(),
  price: moneySchema.extend({ taxRateBp: z.number().int() }).nullable(),
  currentPeriodStart: z.string().nullable(),
  currentPeriodEnd: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  cancelledAt: z.string().nullable(),
  readOnlyUntil: z.string().nullable(),
  pendingChange: z
    .object({
      planCode: z.string(),
      planName: z.string(),
      billingCycle: billingCycleSchema,
      holdReason: z.string().nullable(),
    })
    .nullable(),
  addons: z.array(
    z.object({
      id: z.string(),
      code: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      endsAt: z.string().nullable(),
    }),
  ),
  usage: z.array(usageItemSchema),
  features: z.record(z.string(), z.boolean()),
  outstandingMinor: z.number().int(),
  paymentInstructions: z.string(),
  statusChangedAt: z.string(),
  version: z.number().int(),
});
export type Subscription = z.infer<typeof subscriptionSchema>;

export const purchasablePlanSchema = z.object({
  code: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  entitlements: z.record(z.string(), entitlementValueSchema),
  prices: z.array(priceSchema),
});
export const purchasablePlanListSchema = z.object({
  data: z.array(purchasablePlanSchema),
  addons: z.array(addonSchema),
});

export const changePlanSchema = z.object({
  planCode: z.string().min(2).max(40),
  billingCycle: billingCycleSchema,
});
export type ChangePlanInput = z.infer<typeof changePlanSchema>;

export const platformChangePlanSchema = changePlanSchema.extend({ issueInvoice: z.boolean().default(true) });

export const changePlanResultSchema = z.object({
  effective: z.enum(['now', 'period_end']),
  invoiceId: z.string().nullable(),
  subscription: subscriptionSchema,
});

export const buyAddonSchema = z.object({
  addonCode: z.string().min(2).max(40),
  quantity: z.number().int().min(1).max(100),
});

export const extendTrialSchema = z.object({ days: z.number().int().min(1).max(365), reason: reasonSchema });
export const platformCancelSchema = z.object({ immediate: z.boolean().default(false), reason: reasonSchema });

export const overrideSchema = z.object({
  id: z.string(),
  key: z.string(),
  value: entitlementValueSchema,
  reason: z.string(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
});
export const createOverrideSchema = z.object({
  key: z.string().refine(isEntitlementKey, 'Unknown entitlement.'),
  value: entitlementValueSchema,
  reason: reasonSchema,
  expiresAt: z.iso.datetime().optional(),
});

export const platformSubscriptionSchema = z.object({
  subscription: subscriptionSchema,
  overrides: z.array(overrideSchema),
  invoices: z.array(saasInvoiceSchema),
});

export const recordPaymentSchema = z.object({
  amountMinor: z.number().int().min(1),
  method: z.enum(['bank_transfer', 'upi', 'cheque', 'cash', 'card']),
  reference: z.string().trim().min(2).max(100),
  receivedAt: z.iso.datetime(),
});
export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;
export const voidInvoiceSchema = z.object({ reason: reasonSchema });

export const invoiceListQuerySchema = z.object({
  status: z.enum(['issued', 'paid', 'void']).optional(),
  tenantId: z.uuid().optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const platformSettingKeySchema = z.enum([
  'trial',
  'billing.issuer',
  'billing.paymentInstructions',
  'billing.exitReadOnlyDays',
  'billing.invoiceDueDays',
]);
export const PLATFORM_SETTING_SCHEMAS = {
  trial: z.object({ planCode: z.string().min(2).max(40), days: z.number().int().min(1).max(365) }),
  'billing.issuer': z.object({
    legalName: z.string().trim().max(200),
    gstin: z.string().trim().max(15),
    address: z.string().trim().max(500),
    email: z.string().trim().max(254),
  }),
  'billing.paymentInstructions': z.object({ text: z.string().trim().min(1).max(2000) }),
  'billing.exitReadOnlyDays': z.object({ days: z.number().int().min(30).max(365) }),
  'billing.invoiceDueDays': z.object({ days: z.number().int().min(0).max(60) }),
} as const;

export const signupSchema = z.object({
  customerCategory: customerCategorySchema,
  organizationName: nameSchema,
  contactPhone: phoneSchema,
  city: z.string().trim().min(1).max(100),
  state: z.string().trim().min(2).max(100),
  postalCode: z
    .string()
    .trim()
    .regex(/^[1-9][0-9]{5}$/, 'Indian PIN code must have 6 digits.'),
  addressLine1: z.string().trim().min(1).max(200),
  ownerName: nameSchema,
  ownerEmail: emailSchema,
});
export type SignupInput = z.infer<typeof signupSchema>;
