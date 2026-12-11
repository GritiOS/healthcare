import { z } from 'zod';
import {
  addressSchema,
  emailSchema,
  entityCodeSchema,
  nameSchema,
  pageSchema,
  phoneSchema,
  timestampsSchema,
} from './common';

export const branchTypeSchema = z.enum(['clinic', 'hospital', 'diagnostic_centre', 'pharmacy', 'day_care']);
export type BranchType = z.infer<typeof branchTypeSchema>;

export const createBranchSchema = z.object({
  hospitalId: z.uuid(),
  code: entityCodeSchema,
  name: nameSchema,
  type: branchTypeSchema,
  registrationNumber: z.string().trim().max(100).optional(),
  hfrId: z.string().trim().max(50).optional(),
  contactEmail: emailSchema.optional(),
  contactPhone: phoneSchema.optional(),
  address: addressSchema.optional(),
});
export type CreateBranchInput = z.infer<typeof createBranchSchema>;

export const updateBranchSchema = z
  .strictObject({
    name: nameSchema,
    type: branchTypeSchema,
    registrationNumber: z.string().trim().max(100).nullable(),
    hfrId: z.string().trim().max(50).nullable(),
    contactEmail: emailSchema.nullable(),
    contactPhone: phoneSchema.nullable(),
    address: addressSchema.nullable(),
    /** Required when the branch type changes (decision 2026-12-11). */
    reason: z.string().trim().min(3).max(500),
  })
  .partial()
  .refine((v) => Object.keys(v).some((k) => k !== 'reason'), 'Provide at least one field.');
export type UpdateBranchInput = z.infer<typeof updateBranchSchema>;

export const branchSchema = z
  .object({
    id: z.string(),
    hospitalId: z.string(),
    code: z.string(),
    name: z.string(),
    type: branchTypeSchema,
    registrationNumber: z.string().nullable(),
    hfrId: z.string().nullable(),
    contactEmail: z.string().nullable(),
    contactPhone: z.string().nullable(),
    address: addressSchema.nullable(),
    isDefault: z.boolean(),
    isActive: z.boolean(),
  })
  .extend(timestampsSchema.shape);
export type Branch = z.infer<typeof branchSchema>;

export const branchListQuerySchema = z.object({
  hospitalId: z.uuid().optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const branchListSchema = z.object({ data: z.array(branchSchema), page: pageSchema });
