import { z } from 'zod';

/** Phase 16C: integration platform (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §7). */

// ------------------------------------------------------------------------------------------------ credentials vault
export const INTEGRATION_PROVIDERS = [
  'razorpay',
  'msg91',
  'whatsapp_cloud',
  'dicomweb',
  'abdm',
  'nhcx',
] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

/** Secret fields are write-only (IN-10): left out to keep the saved value. */
const secret = z.string().trim().min(1).max(500).optional();
const templateKey = z.string().regex(/^[a-z][a-z0-9_.]{1,80}$/);
export const integrationCredentialInputSchema = z.discriminatedUnion('provider', [
  z.object({
    provider: z.literal('razorpay'),
    keyId: z.string().trim().min(5).max(100),
    keySecret: secret,
    /** The secret of the webhook set up in the Razorpay dashboard. */
    webhookSecret: secret,
    isEnabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal('msg91'),
    authKey: secret,
    senderId: z
      .string()
      .trim()
      .regex(/^[A-Z]{6}$/, 'Six capital letters (DLT header).'),
    /** Notification template → DLT template id. */
    templates: z.record(templateKey, z.string().trim().min(1).max(60)).default({}),
    isEnabled: z.boolean().default(true),
  }),
  z.object({
    provider: z.literal('whatsapp_cloud'),
    accessToken: secret,
    phoneNumberId: z
      .string()
      .trim()
      .regex(/^\d{5,30}$/),
    /** Verifies the signature of status callbacks. */
    appSecret: secret,
    /** Notification template → an approved WhatsApp template. */
    templates: z
      .record(
        templateKey,
        z.object({
          name: z
            .string()
            .trim()
            .regex(/^[a-z0-9_]{1,512}$/),
          language: z.string().trim().min(2).max(10),
        }),
      )
      .default({}),
    isEnabled: z.boolean().default(true),
  }),
  /** Phase 16D R16-43: the organization's image archive (DICOMweb QIDO-RS and WADO-RS) and its viewer. */
  z.object({
    provider: z.literal('dicomweb'),
    baseUrl: z.url({ protocol: /^https?$/ }).max(500),
    /** The viewer's address for a study; `{study}` is replaced by the study instance UID. */
    viewerUrl: z
      .url({ protocol: /^https?$/ })
      .max(500)
      .refine((v) => v.includes('{study}') || v.includes('%7Bstudy%7D'), 'Include {study} in the address.'),
    /** Bearer token for the archive, when it needs one. */
    token: secret,
    isEnabled: z.boolean().default(true),
  }),
  /** Phase 16D R16-41: ABDM gateway client and the facility's HIP and HIU identifiers (sandbox until certified). */
  z.object({
    provider: z.literal('abdm'),
    clientId: z.string().trim().min(3).max(100),
    clientSecret: secret,
    /** Facility id registered as Health Information Provider (Health Facility Registry). */
    hipId: z.string().trim().min(2).max(100),
    hipName: z.string().trim().min(2).max(200),
    /** Identifier as Health Information User, when the facility requests records. */
    hiuId: z.string().trim().min(2).max(100).optional(),
    /** Consent manager: `sbx` in the sandbox. */
    cmId: z.enum(['sbx', 'abdm']).default('sbx'),
    isEnabled: z.boolean().default(true),
  }),
  /** Phase 16D R16-44: participant on the National Health Claims Exchange (after onboarding). */
  z.object({
    provider: z.literal('nhcx'),
    participantCode: z.string().trim().min(3).max(100),
    username: z.string().trim().min(3).max(200),
    password: secret,
    /** PEM private key whose certificate is registered with the exchange (decrypts responses). */
    privateKey: z.string().trim().min(100).max(10000).optional(),
    isEnabled: z.boolean().default(true),
  }),
]);
export type IntegrationCredentialInput = z.infer<typeof integrationCredentialInputSchema>;
export const integrationCredentialSchema = z.object({
  provider: z.enum(INTEGRATION_PROVIDERS),
  isEnabled: z.boolean(),
  /** Non-secret settings (key id, sender, phone number id, template maps). */
  settings: z.record(z.string(), z.unknown()),
  /** Names of the secret fields that are saved; never their values. */
  secretsSaved: z.array(z.string()),
  lastTestedAt: z.string().nullable(),
  lastTestOk: z.boolean().nullable(),
  lastTestMessage: z.string().nullable(),
  /** Where the provider sends payment or delivery callbacks. */
  callbackUrl: z.string(),
  version: z.number().int(),
});
export type IntegrationCredential = z.infer<typeof integrationCredentialSchema>;
export const integrationCredentialListSchema = z.object({ data: z.array(integrationCredentialSchema) });
export const credentialTestResultSchema = z.object({ ok: z.boolean(), message: z.string() });

// ------------------------------------------------------------------------------------------------ API clients
export const API_SCOPES = [
  'patients:read',
  'appointments:read',
  'visits:read',
  'bills:read',
  'appointments:write',
  /** Phase 16D: analyzer middleware posting HL7 results (entered unverified, IO-02). */
  'lab_results:write',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];
export const apiClientInputSchema = z.object({
  name: z.string().trim().min(2).max(100),
  scopes: z.array(z.enum(API_SCOPES)).min(1),
  expiresAt: z.iso.date().optional(),
});
export const apiClientSchema = z.object({
  id: z.string(),
  name: z.string(),
  keyPrefix: z.string(),
  scopes: z.array(z.enum(API_SCOPES)),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type ApiClient = z.infer<typeof apiClientSchema>;
/** The key is shown once; only its hash is kept. */
export const apiClientCreatedSchema = apiClientSchema.extend({ key: z.string() });
export const apiClientListSchema = z.object({ data: z.array(apiClientSchema) });

// ------------------------------------------------------------------------------------------------ webhooks
export const WEBHOOK_EVENTS = [
  'patient.registered',
  'appointment.booked',
  'appointment.cancelled',
  'visit.completed',
  'bill.issued',
  'payment.received',
  'result.verified',
  'patient.discharged',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const webhookInputSchema = z.object({
  url: z.url().max(500),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
  description: z.string().trim().max(200).optional(),
});
export const updateWebhookSchema = z
  .object({
    url: z.url().max(500),
    events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
    description: z.string().trim().max(200),
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export const webhookSchema = z.object({
  id: z.string(),
  url: z.string(),
  events: z.array(z.enum(WEBHOOK_EVENTS)),
  description: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: z.string(),
  version: z.number().int(),
});
export type Webhook = z.infer<typeof webhookSchema>;
/** The signing secret is shown once. */
export const webhookCreatedSchema = webhookSchema.extend({ secret: z.string() });
export const webhookListSchema = z.object({ data: z.array(webhookSchema) });
export const webhookDeliverySchema = z.object({
  id: z.string(),
  subscriptionId: z.string(),
  eventId: z.string(),
  eventType: z.string(),
  status: z.enum(['pending', 'delivered', 'failed']),
  attempts: z.number().int(),
  lastStatusCode: z.number().int().nullable(),
  lastError: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  createdAt: z.string(),
});
export type WebhookDelivery = z.infer<typeof webhookDeliverySchema>;
export const webhookDeliveryListSchema = z.object({ data: z.array(webhookDeliverySchema) });

// ------------------------------------------------------------------------------------------------ payment links
export const paymentLinkSchema = z.object({
  id: z.string(),
  billId: z.string(),
  provider: z.literal('razorpay'),
  shortUrl: z.string(),
  amountMinor: z.number().int(),
  status: z.enum(['created', 'paid', 'cancelled']),
  paidAt: z.string().nullable(),
  createdAt: z.string(),
});
export type PaymentLink = z.infer<typeof paymentLinkSchema>;
export const paymentLinkListSchema = z.object({ data: z.array(paymentLinkSchema) });

// ------------------------------------------------------------------------------------------------ external API v1
export const extListQuerySchema = z.object({
  updatedSince: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(100).optional(),
});
export const extPatientSchema = z.object({
  id: z.string(),
  uhid: z.string(),
  name: z.string(),
  sex: z.string(),
  birthDate: z.string().nullable(),
  mobile: z.string().nullable(),
  registeredAt: z.string(),
});
export const extAppointmentSchema = z.object({
  id: z.string(),
  patientId: z.string().nullable(),
  doctorId: z.string(),
  branchId: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  status: z.string(),
});
export const extVisitSchema = z.object({
  id: z.string(),
  number: z.string(),
  type: z.string(),
  patientId: z.string(),
  branchId: z.string(),
  serviceDate: z.string(),
  status: z.string(),
});
export const extBillSchema = z.object({
  id: z.string(),
  number: z.string(),
  patientId: z.string(),
  branchId: z.string(),
  issuedAt: z.string().nullable(),
  totalMinor: z.number().int(),
  paidMinor: z.number().int(),
  status: z.string(),
});
const page = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), nextCursor: z.string().nullable() });
export const extPatientPageSchema = page(extPatientSchema);
export const extAppointmentPageSchema = page(extAppointmentSchema);
export const extVisitPageSchema = page(extVisitSchema);
export const extBillPageSchema = page(extBillSchema);
export const extBookAppointmentSchema = z.object({
  branchId: z.uuid(),
  doctorId: z.uuid(),
  patientId: z.uuid(),
  startsAt: z.iso.datetime({ offset: true }),
  visitTypeId: z.uuid().optional(),
  notes: z.string().trim().max(1000).optional(),
});
