import { z } from 'zod';
import { reasonSchema } from './common';

/** Phase 14C: medical records department (docs/phases/PHASE_14_IPD_NURSING.md R14-45, MR-01). */

const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });
const isoDate = z.iso.date();
const atLeastOne = (v: object) => Object.keys(v).length > 0;
const patientRef = z.object({ id: z.string(), name: z.string(), uhid: z.string() });

// ------------------------------------------------------------------------------------------------ checklist
export const checklistItemSchema = z.object({
  id: z.string(),
  branchId: z.string(),
  label: z.string(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type ChecklistItem = z.infer<typeof checklistItemSchema>;
export const checklistItemListSchema = z.object({ data: z.array(checklistItemSchema) });
export const checklistQuerySchema = z.object({ branchId: z.uuid() });
export const createChecklistItemSchema = z.object({
  branchId: z.uuid(),
  label: text(200),
  sortOrder: z.number().int().min(0).max(999).default(0),
});
export type CreateChecklistItemInput = z.infer<typeof createChecklistItemSchema>;
export const updateChecklistItemSchema = z
  .object({ label: text(200), sortOrder: z.number().int().min(0).max(999), isActive: z.boolean() })
  .partial()
  .refine(atLeastOne, 'Provide at least one field.');
export type UpdateChecklistItemInput = z.infer<typeof updateChecklistItemSchema>;

// ------------------------------------------------------------------------------------------------ deficiencies
export const deficiencySchema = z.object({
  id: z.string(),
  admission: z.object({ id: z.string(), number: z.string() }),
  patient: patientRef,
  doctor: ref,
  description: z.string(),
  raisedAt: z.string(),
  raisedBy: ref.nullable(),
  resolvedAt: z.string().nullable(),
  resolvedBy: ref.nullable(),
  resolutionNote: z.string().nullable(),
  /** Whole days open (to resolution, or to now). */
  ageDays: z.number().int(),
});
export type Deficiency = z.infer<typeof deficiencySchema>;
export const deficiencyListSchema = z.object({ data: z.array(deficiencySchema) });
export const deficiencyListQuerySchema = z.object({
  branchId: z.uuid(),
  doctorId: z.uuid().optional(),
  /** Defaults to open deficiencies only. */
  state: z.enum(['open', 'resolved', 'all']).default('open'),
});
export type DeficiencyListQuery = z.infer<typeof deficiencyListQuerySchema>;
export const raiseDeficiencySchema = z.object({ doctorId: z.uuid(), description: text(500) });
export type RaiseDeficiencyInput = z.infer<typeof raiseDeficiencySchema>;
export const resolveDeficiencySchema = z.object({ note: reasonSchema });

// ------------------------------------------------------------------------------------------------ discharged files
export const RECORD_FILE_STATUSES = ['pending', 'incomplete', 'complete'] as const;
export const recordFileSchema = z.object({
  admission: z.object({
    id: z.string(),
    number: z.string(),
    dischargedAt: z.string(),
    dischargeType: z.string().nullable(),
    doctor: ref,
  }),
  patient: patientRef,
  /** `pending`: not yet reviewed by medical records. */
  status: z.enum(RECORD_FILE_STATUSES),
  items: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      checked: z.boolean(),
      checkedAt: z.string().nullable(),
      checkedBy: ref.nullable(),
    }),
  ),
  /** Facts read from the record itself. */
  facts: z.object({
    dischargeSummarySigned: z.boolean(),
    /** Clinical documents still in draft on the inpatient visit. */
    draftDocuments: z.number().int(),
  }),
  deficiencies: z.array(deficiencySchema),
  openDeficiencies: z.number().int(),
  completedAt: z.string().nullable(),
  completedBy: ref.nullable(),
  /** Null until the first review. */
  version: z.number().int().nullable(),
});
export type RecordFile = z.infer<typeof recordFileSchema>;
export const recordFileListSchema = z.object({
  data: z.array(recordFileSchema.omit({ items: true, deficiencies: true })),
});
export const recordFileListQuerySchema = z.object({
  branchId: z.uuid(),
  status: z.enum([...RECORD_FILE_STATUSES, 'all']).default('all'),
  /** Discharge dates; default the last 30 days. */
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export type RecordFileListQuery = z.infer<typeof recordFileListQuerySchema>;
export const checkRecordItemSchema = z.object({ itemId: z.uuid(), checked: z.boolean() });
export type CheckRecordItemInput = z.infer<typeof checkRecordItemSchema>;
export const reopenRecordFileSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------------ requests and releases (MR-01)
export const REQUESTER_KINDS = [
  'patient',
  'relative',
  'insurer',
  'court',
  'police',
  'hospital',
  'other',
] as const;
export const recordRequestSchema = z.object({
  id: z.string(),
  branchId: z.string(),
  patient: patientRef,
  requesterName: z.string(),
  requesterKind: z.enum(REQUESTER_KINDS),
  purpose: z.string(),
  itemsRequested: z.string(),
  requestedAt: z.string(),
  requestedBy: ref.nullable(),
  decision: z.enum(['released', 'refused']).nullable(),
  decidedAt: z.string().nullable(),
  decidedBy: ref.nullable(),
  itemsReleased: z.string().nullable(),
  decisionNote: z.string().nullable(),
});
export type RecordRequest = z.infer<typeof recordRequestSchema>;
export const recordRequestListSchema = z.object({ data: z.array(recordRequestSchema) });
export const recordRequestListQuerySchema = z.object({
  branchId: z.uuid(),
  patientId: z.uuid().optional(),
  state: z.enum(['open', 'released', 'refused', 'all']).default('all'),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export type RecordRequestListQuery = z.infer<typeof recordRequestListQuerySchema>;
export const createRecordRequestSchema = z.object({
  branchId: z.uuid(),
  patientId: z.uuid(),
  requesterName: text(200),
  requesterKind: z.enum(REQUESTER_KINDS),
  purpose: z.string().trim().min(3).max(500),
  itemsRequested: text(1000),
});
export type CreateRecordRequestInput = z.infer<typeof createRecordRequestSchema>;
export const decideRecordRequestSchema = z.discriminatedUnion('decision', [
  z.object({
    decision: z.literal('released'),
    itemsReleased: text(1000),
    note: z.string().trim().max(500).optional(),
  }),
  z.object({ decision: z.literal('refused'), note: reasonSchema }),
]);
export type DecideRecordRequestInput = z.infer<typeof decideRecordRequestSchema>;

// ------------------------------------------------------------------------------------------------ legal hold
export const legalHoldSchema = z.object({ reason: reasonSchema });
