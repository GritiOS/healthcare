import { z } from 'zod';

export const uuidSchema = z.uuid();

/** Business codes for hospitals and branches: uppercase letters, digits and hyphens. */
export const entityCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, 'Use 2–20 characters: A–Z, 0–9 and hyphen.');

export const nameSchema = z.string().trim().min(2).max(200);
export const reasonSchema = z.string().trim().min(3).max(500);

/** E.164 phone number, for example +919876543210. */
export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{7,14}$/, 'Use international format, e.g. +919876543210.');
export const emailSchema = z.email().max(254);

/** Indian GST identification number (format check only, not verified with the tax authority). */
export const gstinSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Invalid GSTIN format.');

export const addressSchema = z
  .object({
    line1: z.string().trim().min(1).max(200),
    line2: z.string().trim().max(200).optional(),
    city: z.string().trim().min(1).max(100),
    district: z.string().trim().max(100).optional(),
    state: z.string().trim().min(2).max(100),
    postalCode: z.string().trim().min(3).max(12),
    country: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/)
      .default('IN'),
  })
  .superRefine((a, ctx) => {
    if (a.country === 'IN' && !/^[1-9][0-9]{5}$/.test(a.postalCode)) {
      ctx.addIssue({ code: 'custom', path: ['postalCode'], message: 'Indian PIN code must have 6 digits.' });
    }
  });
export type Address = z.infer<typeof addressSchema>;

export const reasonBodySchema = z.object({ reason: reasonSchema });

export const listQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const pageSchema = z.object({ nextCursor: z.string().nullable(), limit: z.number() });

export const timestampsSchema = z.object({
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int(),
});
