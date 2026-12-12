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
import { branchTypeSchema } from './branches';

export const customerCategorySchema = z.enum([
  'individual_doctor',
  'small_clinic',
  'multispecialty_clinic',
  'hospital',
  'enterprise',
]);
export type CustomerCategory = z.infer<typeof customerCategorySchema>;

export const tenantStatusSchema = z.enum(['active', 'suspended', 'deactivated']);
export type TenantStatus = z.infer<typeof tenantStatusSchema>;

export const tenantSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{2,39}$/, 'Use 3–40 characters: a–z, 0–9 and hyphen.')
  // Paths of the public booking page that a clinic slug must not shadow (Phase 08).
  .refine((s) => !['manage', 'api', 'assets'].includes(s), 'This name is reserved. Choose another.');

export const registerTenantSchema = z.object({
  slug: tenantSlugSchema,
  customerCategory: customerCategorySchema,
  organization: z.object({
    legalName: nameSchema,
    displayName: nameSchema,
    contactEmail: emailSchema,
    contactPhone: phoneSchema,
    address: addressSchema,
  }),
  hospital: z.object({
    code: entityCodeSchema,
    name: nameSchema,
    legalEntityName: nameSchema.optional(),
    gstin: gstinSchema.optional(),
    registrationNumber: z.string().trim().max(100).optional(),
  }),
  branch: z.object({
    code: entityCodeSchema,
    name: nameSchema,
    type: branchTypeSchema,
    address: addressSchema.optional(),
    contactPhone: phoneSchema.optional(),
  }),
  /** First Hospital Owner; receives an invitation email (Phase 04). */
  owner: z.object({ name: nameSchema, email: emailSchema }),
});
export type RegisterTenantInput = z.infer<typeof registerTenantSchema>;

export const updateTenantSchema = z
  .strictObject({ displayName: nameSchema, customerCategory: customerCategorySchema })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateTenantInput = z.infer<typeof updateTenantSchema>;

export const tenantSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    displayName: z.string(),
    customerCategory: customerCategorySchema,
    status: tenantStatusSchema,
    statusReason: z.string().nullable(),
    statusChangedAt: z.string().nullable(),
  })
  .extend(timestampsSchema.shape);
export type Tenant = z.infer<typeof tenantSchema>;

export const tenantListQuerySchema = z.object({
  status: tenantStatusSchema.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const tenantListSchema = z.object({ data: z.array(tenantSchema), page: pageSchema });
