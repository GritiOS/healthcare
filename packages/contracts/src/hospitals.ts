import { z } from 'zod';
import {
  addressSchema,
  emailSchema,
  entityCodeSchema,
  gstinSchema,
  nameSchema,
  pageSchema,
  phoneSchema,
  timestampsSchema,
} from './common';

export const createHospitalSchema = z.object({
  code: entityCodeSchema,
  name: nameSchema,
  legalEntityName: nameSchema.optional(),
  gstin: gstinSchema.optional(),
  registrationNumber: z.string().trim().max(100).optional(),
  contactEmail: emailSchema.optional(),
  contactPhone: phoneSchema.optional(),
  address: addressSchema.optional(),
});
export type CreateHospitalInput = z.infer<typeof createHospitalSchema>;

export const updateHospitalSchema = z
  .strictObject({
    name: nameSchema,
    legalEntityName: nameSchema.nullable(),
    gstin: gstinSchema.nullable(),
    registrationNumber: z.string().trim().max(100).nullable(),
    contactEmail: emailSchema.nullable(),
    contactPhone: phoneSchema.nullable(),
    address: addressSchema.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateHospitalInput = z.infer<typeof updateHospitalSchema>;

export const hospitalSchema = z
  .object({
    id: z.string(),
    code: z.string(),
    name: z.string(),
    legalEntityName: z.string().nullable(),
    gstin: z.string().nullable(),
    registrationNumber: z.string().nullable(),
    contactEmail: z.string().nullable(),
    contactPhone: z.string().nullable(),
    address: addressSchema.nullable(),
    isDefault: z.boolean(),
    isActive: z.boolean(),
  })
  .extend(timestampsSchema.shape);
export type Hospital = z.infer<typeof hospitalSchema>;

export const hospitalListQuerySchema = z.object({
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const hospitalListSchema = z.object({ data: z.array(hospitalSchema), page: pageSchema });
