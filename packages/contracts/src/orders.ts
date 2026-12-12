import { z } from 'zod';
import { reasonSchema } from './common';
import { prescriptionItemInputSchema } from './clinical';

/**
 * Investigation and procedure orders and doctors' personal sets (Phase 11,
 * docs/phases/PHASE_11_DIAGNOSIS_PRESCRIPTION.md, R11-6 to R11-9). Phase 12 adds processing statuses.
 */

const ref = z.object({ id: z.string(), name: z.string() });

export const ORDER_KINDS = ['lab', 'radiology', 'procedure'] as const;
export type OrderKind = (typeof ORDER_KINDS)[number];
/** PATIENT_WORKFLOW §2.4 (R12-3): lab and radiology processing statuses; procedures use ordered and cancelled. */
export const ORDER_STATUSES = [
  'ordered',
  'scheduled',
  'collected',
  'received',
  'rejected',
  'in_progress',
  'resulted',
  'reported',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/** Statuses from which an order can still be cancelled (R12-14). */
export const CANCELLABLE_ORDER_STATUSES: readonly OrderStatus[] = [
  'ordered',
  'scheduled',
  'collected',
  'rejected',
];
export const ORDER_PRIORITIES = ['routine', 'urgent'] as const;

export const orderItemInputSchema = z
  .object({
    serviceId: z.uuid(),
    priority: z.enum(ORDER_PRIORITIES).default('routine'),
    clinicalNote: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export const createOrdersSchema = z.object({ items: z.array(orderItemInputSchema).min(1).max(30) });
export type CreateOrdersInput = z.infer<typeof createOrdersSchema>;
export const cancelOrderSchema = z.object({ reason: reasonSchema });

export const serviceOrderSchema = z.object({
  id: z.string(),
  number: z.string(),
  encounterId: z.string(),
  encounterNumber: z.string(),
  patientId: z.string(),
  branchId: z.string(),
  service: z.object({ id: z.string(), code: z.string(), name: z.string(), kind: z.enum(ORDER_KINDS) }),
  priority: z.enum(ORDER_PRIORITIES),
  clinicalNote: z.string().nullable(),
  advisedBy: ref,
  /** Referring doctor of a direct visit (free text, R13-8). */
  referringDoctor: z.string().nullable(),
  orderedBy: ref,
  orderedAt: z.string(),
  /** Charge at the tariff price; null when the service has no price (R11-7). */
  charge: z.object({ id: z.string(), amountMinor: z.number().int(), status: z.string() }).nullable(),
  status: z.enum(ORDER_STATUSES),
  cancelReason: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  /** Processing (Phase 12). */
  dueAt: z.string().nullable(),
  specimen: z
    .object({ id: z.string(), number: z.string(), status: z.string(), version: z.number().int() })
    .nullable(),
  externalLab: z.string().nullable(),
  modality: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  scheduledStart: z.string().nullable(),
  scheduledEnd: z.string().nullable(),
  startedAt: z.string().nullable(),
  reportedAt: z.string().nullable(),
  /** The released result, when there is one (R12-5). */
  result: z
    .object({
      id: z.string(),
      versionNumber: z.number().int(),
      hasAbnormal: z.boolean(),
      hasCritical: z.boolean(),
      corrected: z.boolean(),
    })
    .nullable(),
  version: z.number().int(),
});
export type ServiceOrder = z.infer<typeof serviceOrderSchema>;
export const serviceOrderListSchema = z.object({ data: z.array(serviceOrderSchema) });
export const patientOrdersQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

// --------------------------------------------------------------------------------------------- doctors' sets
export const DOCTOR_SET_KINDS = ['prescription', 'orders'] as const;
export type DoctorSetKind = (typeof DOCTOR_SET_KINDS)[number];
const setName = z.string().trim().min(1).max(100);
export const createDoctorSetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('prescription'),
    name: setName,
    items: z.array(prescriptionItemInputSchema).min(1).max(40),
  }),
  z.object({
    kind: z.literal('orders'),
    name: setName,
    items: z
      .array(
        z.object({ serviceId: z.uuid(), priority: z.enum(ORDER_PRIORITIES).default('routine') }).strict(),
      )
      .min(1)
      .max(30),
  }),
]);
export type CreateDoctorSetInput = z.infer<typeof createDoctorSetSchema>;
export const updateDoctorSetSchema = z.object({
  name: setName.optional(),
  /** Checked against the set's kind on the server. */
  items: z.array(z.record(z.string(), z.unknown())).min(1).max(40).optional(),
  isActive: z.boolean().optional(),
});
export const doctorSetSchema = z.object({
  id: z.string(),
  kind: z.enum(DOCTOR_SET_KINDS),
  name: z.string(),
  items: z.array(z.record(z.string(), z.unknown())),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type DoctorSet = z.infer<typeof doctorSetSchema>;
export const doctorSetListSchema = z.object({ data: z.array(doctorSetSchema) });
export const doctorSetQuerySchema = z.object({ kind: z.enum(DOCTOR_SET_KINDS).optional() });

// ------------------------------------------------------------------------------------------------- sharing
export const shareDocumentSchema = z.object({ channel: z.literal('email') });
export const shareResultSchema = z.object({ queued: z.boolean(), recipient: z.string() });
