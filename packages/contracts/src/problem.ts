import { z } from 'zod';

export const PROBLEM_TYPES = [
  'bad-request',
  'unauthenticated',
  'permission-denied',
  'entitlement-required',
  'tenant-inactive',
  'subscription-restricted',
  'not-found',
  'conflict',
  'invalid-state-transition',
  'limit-exceeded',
  'version-mismatch',
  'validation-failed',
  'precondition-required',
  'rate-limited',
  'internal-error',
] as const;
export type ProblemType = (typeof PROBLEM_TYPES)[number];

export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
  instance: z.string().optional(),
  requestId: z.string().optional(),
  errors: z.array(z.object({ field: z.string(), code: z.string(), message: z.string() })).optional(),
});
export type Problem = z.infer<typeof problemSchema>;
