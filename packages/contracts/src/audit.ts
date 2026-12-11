import { z } from 'zod';
import { pageSchema } from './common';

export const auditQuerySchema = z.object({
  resourceType: z.string().trim().max(60).optional(),
  resourceId: z.string().trim().max(200).optional(),
  action: z.string().trim().max(100).optional(),
  actorId: z.string().trim().max(100).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export const platformAuditQuerySchema = auditQuerySchema.extend({ tenantId: z.uuid().optional() });

export const auditEventSchema = z.object({
  id: z.string(),
  tenantId: z.string().nullable(),
  occurredAt: z.string(),
  actorType: z.string(),
  actorId: z.string().nullable(),
  actorLabel: z.string().nullable(),
  action: z.string(),
  resourceType: z.string(),
  resourceId: z.string().nullable(),
  branchId: z.string().nullable(),
  requestId: z.string().nullable(),
  ip: z.string().nullable(),
  reason: z.string().nullable(),
  changes: z.unknown().nullable(),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;
export const auditListSchema = z.object({ data: z.array(auditEventSchema), page: pageSchema });

export const auditVerificationSchema = z.object({
  tenantKey: z.string(),
  seals: z.number(),
  eventsVerified: z.number(),
  valid: z.boolean(),
  firstBrokenSeal: z.number().nullable(),
  detail: z.string().nullable(),
});
