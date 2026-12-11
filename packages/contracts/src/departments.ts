import { z } from 'zod';
import { entityCodeSchema, nameSchema, pageSchema, timestampsSchema } from './common';

export const createDepartmentSchema = z.object({
  branchId: z.uuid(),
  code: entityCodeSchema,
  name: nameSchema,
});
export type CreateDepartmentInput = z.infer<typeof createDepartmentSchema>;

export const updateDepartmentSchema = z
  .strictObject({ name: nameSchema })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateDepartmentInput = z.infer<typeof updateDepartmentSchema>;

export const departmentSchema = z
  .object({ id: z.string(), branchId: z.string(), code: z.string(), name: z.string(), isActive: z.boolean() })
  .extend(timestampsSchema.shape);
export type Department = z.infer<typeof departmentSchema>;

export const departmentListQuerySchema = z.object({
  branchId: z.uuid().optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const departmentListSchema = z.object({ data: z.array(departmentSchema), page: pageSchema });
