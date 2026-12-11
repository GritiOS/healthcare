import { z } from 'zod';
import { emailSchema, nameSchema } from './common';

export const platformRoleSchema = z.enum(['super_admin', 'support_admin']);

export const invitePlatformUserSchema = z.object({
  email: emailSchema,
  name: nameSchema,
  role: platformRoleSchema,
});
export type InvitePlatformUserInput = z.infer<typeof invitePlatformUserSchema>;

export const updatePlatformUserSchema = z
  .strictObject({ role: platformRoleSchema, status: z.enum(['active', 'suspended']) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');

export const platformUserSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  role: platformRoleSchema,
  status: z.enum(['active', 'suspended']),
  mfaEnabled: z.boolean(),
  createdAt: z.string(),
  version: z.number(),
});
export const platformUserListSchema = z.object({ data: z.array(platformUserSchema) });
