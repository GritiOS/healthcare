import { z } from 'zod';
import { emailSchema, nameSchema, phoneSchema } from './common';

/** AR-02: 12–128 characters. The common-password and email checks run on the server. */
export const passwordSchema = z.string().min(12, 'Use at least 12 characters.').max(128);

export const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) });
export type LoginInput = z.infer<typeof loginSchema>;

export const workplaceSchema = z.object({
  kind: z.enum(['platform', 'tenant', 'support']),
  tenantId: z.string().nullable(),
  name: z.string(),
  membershipId: z.string().nullable(),
  supportGrantId: z.string().nullable(),
  /** Platform role, or tenant role names for display. */
  roles: z.array(z.string()),
  endsAt: z.string().nullable(),
});
export type Workplace = z.infer<typeof workplaceSchema>;

/** Login and MFA steps return the next step, or an authenticated session. */
export const authStepSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('mfa_required'), mfaToken: z.string() }),
  z.object({
    status: z.literal('mfa_enrollment_required'),
    enrollmentToken: z.string(),
    secret: z.string(),
    otpauthUri: z.string(),
  }),
  z.object({
    status: z.literal('authenticated'),
    accessToken: z.string(),
    expiresIn: z.number(),
    workplaces: z.array(workplaceSchema),
  }),
]);
export type AuthStep = z.infer<typeof authStepSchema>;

export const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Enter the 6-digit code.');

export const mfaVerifySchema = z.object({ mfaToken: z.string().min(20), code: totpCodeSchema });
export const mfaEnrollSchema = z.object({ enrollmentToken: z.string().min(20), code: totpCodeSchema });
export const totpConfirmSchema = z.object({ code: totpCodeSchema });
export const totpDisableSchema = z.object({ password: z.string().min(1).max(128) });

export const selectWorkplaceSchema = z.object({
  kind: z.enum(['platform', 'tenant', 'support']),
  tenantId: z.uuid().optional(),
});
export type SelectWorkplaceInput = z.infer<typeof selectWorkplaceSchema>;

export const tokenResponseSchema = z.object({ accessToken: z.string(), expiresIn: z.number() });

export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({ token: z.string().min(20), password: passwordSchema });
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});

export const acceptInvitationSchema = z.object({
  token: z.string().min(20),
  name: nameSchema.optional(),
  /** New identities set a password; existing identities confirm with their current password. */
  password: z.string().min(1).max(128),
});
export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;

export const invitationInfoSchema = z.object({
  organizationName: z.string(),
  email: z.string(),
  existingAccount: z.boolean(),
  expiresAt: z.string(),
});

export const updateMeSchema = z
  .strictObject({ name: nameSchema, phone: phoneSchema.nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');

export const scopeRefSchema = z.object({
  type: z.enum(['organization', 'hospital', 'branch', 'department']),
  id: z.string(),
});

export const meSchema = z.object({
  user: z.object({
    id: z.string(),
    email: z.string(),
    name: z.string(),
    phone: z.string().nullable(),
    mfaEnabled: z.boolean(),
  }),
  workplace: workplaceSchema.nullable(),
  /** Permission → scopes where it is held. `organization` scope means everywhere in the tenant. */
  permissions: z.record(z.string(), z.array(scopeRefSchema)),
  readOnly: z.boolean(),
  /** Subscription status of the selected tenant (null outside a tenant); drives the read-only banner. */
  subscriptionStatus: z.string().nullable(),
});
export type Me = z.infer<typeof meSchema>;
export type ScopeRef = z.infer<typeof scopeRefSchema>;

export const sessionSchema = z.object({
  id: z.string(),
  current: z.boolean(),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  expiresAt: z.string(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  workplace: z.string().nullable(),
});
export const sessionListSchema = z.object({ data: z.array(sessionSchema) });

export const loginEventSchema = z.object({
  event: z.string(),
  outcome: z.enum(['success', 'failure']),
  reason: z.string().nullable(),
  ip: z.string().nullable(),
  occurredAt: z.string(),
});
