import { z } from 'zod';
import { emailSchema, reasonSchema } from './common';

/** Phase 16B: enterprise and security (docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md §6). */

const ref = z.object({ id: z.string(), name: z.string() });

// ------------------------------------------------------------------------------------------------ single sign-on
const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    'Enter a domain such as hospital.in.',
  );

/** R16-20: one OpenID Connect connection per organization. The client secret is write-only. */
export const ssoConnectionInputSchema = z.object({
  issuer: z.url().max(500),
  clientId: z.string().trim().min(1).max(300),
  /** Required the first time; left out to keep the saved secret. */
  clientSecret: z.string().min(1).max(1000).optional(),
  domains: z.array(domainSchema).min(1).max(20),
  /** False: only organization owners may still sign in with a password. */
  passwordSignIn: z.boolean().default(true),
  isEnabled: z.boolean().default(true),
});
export type SsoConnectionInput = z.infer<typeof ssoConnectionInputSchema>;
export const ssoConnectionSchema = z.object({
  issuer: z.string(),
  clientId: z.string(),
  hasSecret: z.boolean(),
  domains: z.array(z.string()),
  passwordSignIn: z.boolean(),
  isEnabled: z.boolean(),
  /** The address to register at the identity provider. */
  redirectUri: z.string(),
  version: z.number().int(),
});
export type SsoConnection = z.infer<typeof ssoConnectionSchema>;
export const ssoConnectionResponseSchema = z.object({
  connection: ssoConnectionSchema.nullable(),
  redirectUri: z.string(),
});

export const ssoStartSchema = z.object({ email: emailSchema, tenantId: z.uuid().optional() });
export const ssoStartResultSchema = z.object({
  /** Where to send the browser; null when several organizations use the domain and one must be chosen. */
  redirectUrl: z.string().nullable(),
  organizations: z.array(ref),
});
export type SsoStartResult = z.infer<typeof ssoStartResultSchema>;
export const ssoCallbackSchema = z.object({
  code: z.string().min(1).max(4000),
  state: z.string().min(16).max(200),
});

// ------------------------------------------------------------------------------------------------ sensitive records
export const SENSITIVE_RULE_KINDS = ['department', 'template', 'diagnosis_code'] as const;
export type SensitiveRuleKind = (typeof SENSITIVE_RULE_KINDS)[number];
export const sensitiveRuleInputSchema = z
  .object({
    kind: z.enum(SENSITIVE_RULE_KINDS),
    departmentId: z.uuid().optional(),
    templateId: z.uuid().optional(),
    /** A diagnosis code or the start of one (B20 for HIV disease, F for mental disorders). */
    codePrefix: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9.]{1,10}$/)
      .optional(),
    label: z.string().trim().min(2).max(100),
  })
  .refine((v) => (v.kind === 'department') === !!v.departmentId, {
    path: ['departmentId'],
    message: 'Choose the department.',
  })
  .refine((v) => (v.kind === 'template') === !!v.templateId, {
    path: ['templateId'],
    message: 'Choose the template.',
  })
  .refine((v) => (v.kind === 'diagnosis_code') === !!v.codePrefix, {
    path: ['codePrefix'],
    message: 'Enter the code.',
  });
export type SensitiveRuleInput = z.infer<typeof sensitiveRuleInputSchema>;
export const updateSensitiveRuleSchema = z
  .object({ label: z.string().trim().min(2).max(100), isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export const sensitiveRuleSchema = z.object({
  id: z.string(),
  kind: z.enum(SENSITIVE_RULE_KINDS),
  label: z.string(),
  department: ref.nullable(),
  template: ref.nullable(),
  codePrefix: z.string().nullable(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type SensitiveRule = z.infer<typeof sensitiveRuleSchema>;
export const sensitiveRuleListSchema = z.object({ data: z.array(sensitiveRuleSchema) });

// ------------------------------------------------------------------------------------------------ record access
export const RECORD_ACCESS_PURPOSES = ['break_glass', 'archived'] as const;
export type RecordAccessPurpose = (typeof RECORD_ACCESS_PURPOSES)[number];
export const recordAccessInputSchema = z.object({ reason: z.string().trim().min(5).max(500) });
export const recordAccessReviewInputSchema = z.object({
  outcome: z.enum(['appropriate', 'inappropriate']),
  note: z.string().trim().max(500).optional(),
});
export const recordAccessSchema = z.object({
  id: z.string(),
  purpose: z.enum(RECORD_ACCESS_PURPOSES),
  patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }),
  member: ref,
  reason: z.string(),
  grantedAt: z.string(),
  expiresAt: z.string(),
  review: z
    .object({
      outcome: z.enum(['appropriate', 'inappropriate']),
      note: z.string().nullable(),
      reviewer: ref,
      reviewedAt: z.string(),
    })
    .nullable(),
});
export type RecordAccess = z.infer<typeof recordAccessSchema>;
export const recordAccessListQuerySchema = z.object({
  purpose: z.enum(RECORD_ACCESS_PURPOSES).optional(),
  reviewed: z.enum(['yes', 'no', 'all']).default('no'),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export const recordAccessListSchema = z.object({ data: z.array(recordAccessSchema) });
/** What the caller may see of a patient's restricted records right now. */
export const recordAccessStatusSchema = z.object({
  breakGlassUntil: z.string().nullable(),
  archivedAccessUntil: z.string().nullable(),
  archived: z.boolean(),
});

// ------------------------------------------------------------------------------------------------ retention
export const RETENTION_KINDS = ['outpatient', 'inpatient', 'medico_legal'] as const;
export const retentionDueSchema = z.object({
  /** Years from the last activity; 0 keeps the records in everyday use without limit (no statutory period shipped). */
  periods: z.object({
    outpatientYears: z.number().int(),
    inpatientYears: z.number().int(),
    medicoLegalYears: z.number().int(),
  }),
  data: z.array(
    z.object({
      patientId: z.string(),
      uhid: z.string(),
      name: z.string(),
      kind: z.enum(RETENTION_KINDS),
      lastActivity: z.string(),
      dueSince: z.string(),
      legalHold: z.boolean(),
    }),
  ),
});
export type RetentionDue = z.infer<typeof retentionDueSchema>;
export const archiveInputSchema = z.object({
  patientIds: z.array(z.uuid()).min(1).max(200),
  reason: reasonSchema,
});
export const archiveResultSchema = z.object({
  archived: z.array(z.string()),
  skipped: z.array(
    z.object({ patientId: z.string(), reason: z.enum(['legal_hold', 'not_due', 'archived', 'not_found']) }),
  ),
});
export const restoreInputSchema = z.object({ reason: reasonSchema });
export const archivedListSchema = z.object({
  data: z.array(
    z.object({
      patientId: z.string(),
      uhid: z.string(),
      name: z.string(),
      archivedAt: z.string(),
      reason: z.string(),
    }),
  ),
});

// ------------------------------------------------------------------------------------------------ organization export
export const organizationExportSchema = z.object({
  id: z.string(),
  fileName: z.string(),
  sizeBytes: z.number().int(),
  counts: z.record(z.string(), z.number().int()),
  createdAt: z.string(),
  expiresAt: z.string(),
  expired: z.boolean(),
});
export type OrganizationExport = z.infer<typeof organizationExportSchema>;
export const organizationExportListSchema = z.object({ data: z.array(organizationExportSchema) });

// ------------------------------------------------------------------------------------------------ configuration copy
export const CONFIG_PARTS = ['settings', 'tariffs', 'departments', 'hours', 'holidays', 'shifts'] as const;
export type ConfigPart = (typeof CONFIG_PARTS)[number];
/** Parts a hospital-to-hospital copy may include; the rest belong to branches. */
export const HOSPITAL_CONFIG_PARTS: readonly ConfigPart[] = ['settings', 'tariffs'];
export const configCopyInputSchema = z
  .object({
    sourceType: z.enum(['hospital', 'branch']),
    sourceId: z.uuid(),
    targetId: z.uuid(),
    parts: z.array(z.enum(CONFIG_PARTS)).min(1),
  })
  .refine((v) => v.sourceId !== v.targetId, { path: ['targetId'], message: 'Choose another target.' })
  .refine((v) => v.sourceType === 'branch' || v.parts.every((p) => HOSPITAL_CONFIG_PARTS.includes(p)), {
    path: ['parts'],
    message: 'Between hospitals only settings and tariffs can be copied.',
  });
export type ConfigCopyInput = z.infer<typeof configCopyInputSchema>;
export const configCopyPreviewSchema = z.object({
  parts: z.array(
    z.object({
      part: z.enum(CONFIG_PARTS),
      add: z.number().int(),
      change: z.number().int(),
      same: z.number().int(),
      items: z.array(
        z.object({ key: z.string(), label: z.string(), action: z.enum(['add', 'change', 'same']) }),
      ),
    }),
  ),
});
export type ConfigCopyPreview = z.infer<typeof configCopyPreviewSchema>;
export const configCopySchema = z.object({
  id: z.string(),
  sourceType: z.enum(['hospital', 'branch']),
  source: ref,
  target: ref,
  parts: z.array(z.enum(CONFIG_PARTS)),
  summary: z.record(
    z.string(),
    z.object({ add: z.number().int(), change: z.number().int(), same: z.number().int() }),
  ),
  copiedBy: ref,
  copiedAt: z.string(),
});
export const configCopyListSchema = z.object({ data: z.array(configCopySchema) });
