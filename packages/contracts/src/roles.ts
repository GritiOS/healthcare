import { z } from 'zod';
import { nameSchema } from './common';

export const permissionKeySchema = z.string().regex(/^[a-z][a-z_.]*:[a-z_]+$/);

export const createRoleSchema = z.object({
  name: nameSchema,
  description: z.string().trim().max(300).optional(),
  permissions: z.array(permissionKeySchema).min(1).max(200),
});
export type CreateRoleInput = z.infer<typeof createRoleSchema>;

export const updateRoleSchema = z
  .strictObject({
    name: nameSchema,
    description: z.string().trim().max(300).nullable(),
    permissions: z.array(permissionKeySchema).min(1).max(200),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateRoleInput = z.infer<typeof updateRoleSchema>;

export const roleSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  isSystem: z.boolean(),
  permissions: z.array(z.string()),
  assignmentCount: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number(),
});
export type Role = z.infer<typeof roleSchema>;
export const roleListSchema = z.object({ data: z.array(roleSchema) });

export const permissionInfoSchema = z.object({ key: z.string(), description: z.string(), group: z.string() });
export const permissionListSchema = z.object({ data: z.array(permissionInfoSchema) });
