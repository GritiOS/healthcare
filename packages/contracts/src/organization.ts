import { z } from 'zod';
import { addressSchema, emailSchema, nameSchema, phoneSchema, timestampsSchema } from './common';

export const updateOrganizationSchema = z
  .strictObject({
    legalName: nameSchema,
    displayName: nameSchema,
    contactEmail: emailSchema,
    contactPhone: phoneSchema,
    website: z.url().max(300).nullable(),
    address: addressSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateOrganizationInput = z.infer<typeof updateOrganizationSchema>;

export const organizationSchema = z
  .object({
    id: z.string(),
    legalName: z.string(),
    displayName: z.string(),
    contactEmail: z.string(),
    contactPhone: z.string(),
    website: z.string().nullable(),
    address: addressSchema,
  })
  .extend(timestampsSchema.shape);
export type Organization = z.infer<typeof organizationSchema>;
