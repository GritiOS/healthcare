import { z } from 'zod';
import { reasonSchema } from './common';

export const supportRequestSchema = z.object({
  reason: reasonSchema,
  durationMinutes: z.number().int().min(15).max(480),
});
export type SupportRequestInput = z.infer<typeof supportRequestSchema>;

export const supportGrantStatusSchema = z.enum(['requested', 'approved', 'rejected', 'revoked']);

export const supportGrantSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  tenantName: z.string().nullable(),
  platformUserId: z.string(),
  platformUserName: z.string().nullable(),
  reason: z.string(),
  durationMinutes: z.number(),
  status: supportGrantStatusSchema,
  /** True while approved and within the access window. */
  active: z.boolean(),
  decisionReason: z.string().nullable(),
  startsAt: z.string().nullable(),
  endsAt: z.string().nullable(),
  createdAt: z.string(),
  version: z.number(),
});
export type SupportGrant = z.infer<typeof supportGrantSchema>;
export const supportGrantListSchema = z.object({ data: z.array(supportGrantSchema) });

export const supportDecisionSchema = z.object({ reason: z.string().trim().max(500).optional() });
