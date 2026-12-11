import { z } from 'zod';
import { emailSchema, nameSchema, pageSchema, reasonSchema } from './common';

export const scopeTypeSchema = z.enum(['organization', 'hospital', 'branch', 'department']);
export type ScopeTypeName = z.infer<typeof scopeTypeSchema>;

export const roleAssignmentInputSchema = z.object({
  roleId: z.uuid(),
  scopeType: scopeTypeSchema,
  /** Omit for organization scope. */
  scopeId: z.uuid().optional(),
});
export type RoleAssignmentInput = z.infer<typeof roleAssignmentInputSchema>;

export const inviteUserSchema = z.object({
  email: emailSchema,
  name: nameSchema,
  designation: z.string().trim().max(100).optional(),
  employeeCode: z.string().trim().max(50).optional(),
  isPrescriber: z.boolean().default(false),
  roles: z.array(roleAssignmentInputSchema).min(1).max(20),
});
export type InviteUserInput = z.infer<typeof inviteUserSchema>;

export const updateMembershipSchema = z
  .strictObject({
    designation: z.string().trim().max(100).nullable(),
    employeeCode: z.string().trim().max(50).nullable(),
    isPrescriber: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateMembershipInput = z.infer<typeof updateMembershipSchema>;

export const membershipStatusSchema = z.enum(['invited', 'active', 'suspended']);

export const roleAssignmentSchema = z.object({
  id: z.string(),
  roleId: z.string(),
  roleKey: z.string(),
  roleName: z.string(),
  scopeType: scopeTypeSchema,
  scopeId: z.string(),
  scopeName: z.string(),
});
export type RoleAssignment = z.infer<typeof roleAssignmentSchema>;

export const memberSchema = z.object({
  id: z.string(),
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  status: membershipStatusSchema,
  statusReason: z.string().nullable(),
  isPrescriber: z.boolean(),
  designation: z.string().nullable(),
  employeeCode: z.string().nullable(),
  joinedAt: z.string().nullable(),
  assignments: z.array(roleAssignmentSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number(),
});
export type Member = z.infer<typeof memberSchema>;

export const memberListQuerySchema = z.object({
  status: membershipStatusSchema.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const memberListSchema = z.object({ data: z.array(memberSchema), page: pageSchema });

export const memberStatusChangeSchema = z.object({ reason: reasonSchema });
