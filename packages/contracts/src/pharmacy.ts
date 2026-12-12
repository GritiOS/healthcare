import { z } from 'zod';
import { reasonSchema } from './common';
import { billSchema } from './opd';

/** Phase 13B: dispensing, counter sales and customer returns (R13-23 to R13-27). */

const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });

// ------------------------------------------------------------------------------------------------ queue
export const pharmacyQueueQuerySchema = z.object({ branchId: z.uuid() });
export const pharmacyQueueItemSchema = z.object({
  prescriptionId: z.string(),
  signedAt: z.string(),
  patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }),
  encounter: z.object({ id: z.string(), number: z.string() }),
  doctor: ref.nullable(),
  items: z.number().int(),
  /** Items with nothing dispensed yet or not fully dispensed. */
  pending: z.number().int(),
  status: z.enum(['new', 'partly_dispensed']),
});
export const pharmacyQueueSchema = z.object({ data: z.array(pharmacyQueueItemSchema) });

/** A prescription as the pharmacy sees it: lines with what is dispensed and the stock that can fill them. */
export const dispenseViewQuerySchema = z.object({ storeId: z.uuid() });
export const dispenseViewSchema = z.object({
  prescriptionId: z.string(),
  signedAt: z.string(),
  patient: z.object({ id: z.string(), name: z.string(), uhid: z.string() }),
  encounter: z.object({ id: z.string(), number: z.string() }),
  doctor: z
    .object({ id: z.string(), name: z.string(), registrationNumber: z.string().nullable() })
    .nullable(),
  closed: z.object({ reason: z.string(), at: z.string() }).nullable(),
  lines: z.array(
    z.object({
      item: z.number().int(),
      medicineId: z.string().nullable(),
      text: z.string(),
      dose: z.string().nullable(),
      frequency: z.string().nullable(),
      duration: z.string().nullable(),
      prescribedQuantity: z.string().nullable(),
      /** Whole units read from the prescribed quantity; null when it has no number. */
      prescribedUnits: z.number().int().nullable(),
      dispensedUnits: z.number().int(),
      /** Units that can be sold from the store for the prescribed medicine. */
      available: z.number().int(),
    }),
  ),
  bills: z.array(z.object({ id: z.string(), number: z.string(), totalMinor: z.number().int() })),
});
export type DispenseView = z.infer<typeof dispenseViewSchema>;
export const closePrescriptionSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------------ sales
export const pharmacySaleLineSchema = z.object({
  medicineId: z.uuid(),
  quantity: z.number().int().min(1).max(100_000),
  /** Index of the prescription line this fills. */
  prescriptionItem: z.number().int().min(0).optional(),
  /** Required when the medicine is not the one prescribed on that line. */
  substituteReason: text(300).optional(),
  /** Required when more than the prescribed quantity is dispensed (PH-03). */
  excessReason: text(300).optional(),
});
export const pharmacySaleSchema = z
  .object({
    storeId: z.uuid(),
    prescriptionId: z.uuid().optional(),
    patientId: z.uuid().optional(),
    /** Walk-in customer without registration (D-05). */
    customer: z.object({ name: text(120), phone: text(20).optional() }).optional(),
    /** Prescriber of an outside prescription, required for Schedule H/H1 without an internal one (PH-02). */
    prescriber: z.object({ name: text(120), registrationNumber: text(50) }).optional(),
    lines: z.array(pharmacySaleLineSchema).min(1).max(100),
    discount: z
      .object({
        kind: z.enum(['percent', 'amount']),
        value: z.number().positive(),
        reason: reasonSchema,
        approvalId: z.uuid().optional(),
      })
      .optional(),
  })
  .refine((s) => !!s.patientId || !!s.customer || !!s.prescriptionId, {
    path: ['customer'],
    message: 'Choose the patient or enter the customer name.',
  })
  .refine((s) => !(s.patientId && s.customer), {
    path: ['customer'],
    message: 'Choose a registered patient or a walk-in customer, not both.',
  });
export type PharmacySaleInput = z.infer<typeof pharmacySaleSchema>;

export const pharmacyReturnSchema = z.object({
  reason: reasonSchema,
  lines: z
    .array(
      z.object({
        lineNo: z.number().int().min(1),
        quantity: z.number().int().min(1),
        /** Damaged units are written off instead of going back to the batch. */
        damaged: z.boolean().default(false),
      }),
    )
    .min(1)
    .max(100),
});
export type PharmacyReturnInput = z.infer<typeof pharmacyReturnSchema>;

export const pharmacySalesQuerySchema = z.object({
  storeId: z.uuid(),
  date: z.iso.date().optional(),
});
/** Pharmacy bills of a store on a day, with their lines (for returns). */
export const pharmacySalesSchema = z.object({ date: z.string(), data: z.array(billSchema) });
