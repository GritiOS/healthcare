import { z } from 'zod';
import { reasonSchema } from './common';
import { itemRefSchema, medicineRefSchema } from './inventory';

/** Phase 15C: stores, assets and support services (docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md §10–§12). */

const isoDate = z.iso.date();
const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });
const numbered = z.object({ id: z.string(), number: z.string() });
const money = z.number().int();
const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, 'Use 2–20 letters, digits or hyphens.');
const medicineRef = medicineRefSchema;
const itemRef = itemRefSchema;
const article = { medicine: medicineRef.nullable(), item: itemRef.nullable() };
const articleInput = { medicineId: z.uuid().optional(), itemId: z.uuid().optional() };
const oneArticle = (v: { medicineId?: string; itemId?: string }) => !!v.medicineId !== !!v.itemId;
const oneArticleError = { message: 'Choose a medicine or an item.', path: ['medicineId'] };

// ------------------------------------------------------------------------------------------------ items (R15-40)
export const itemSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  unit: z.string(),
  category: z.string().nullable(),
  hsnCode: z.string().nullable(),
  taxCode: z.object({ id: z.string(), code: z.string(), rateBp: z.number().int() }).nullable(),
  batchTracked: z.boolean(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type Item = z.infer<typeof itemSchema>;
export const itemListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  category: z.string().trim().max(60).optional(),
  includeInactive: z.coerce.boolean().default(false),
});
export const itemListSchema = z.object({ data: z.array(itemSchema) });
const itemFields = {
  name: text(200),
  unit: text(20),
  category: text(60).nullable(),
  hsnCode: z
    .string()
    .trim()
    .regex(/^[0-9]{4,8}$/, 'Enter a 4–8 digit HSN code.')
    .nullable(),
  taxCodeId: z.uuid().nullable(),
  batchTracked: z.boolean(),
};
export const createItemSchema = z.object({
  code,
  name: itemFields.name,
  unit: itemFields.unit,
  category: itemFields.category.optional(),
  hsnCode: itemFields.hsnCode.optional(),
  taxCodeId: itemFields.taxCodeId.optional(),
  batchTracked: itemFields.batchTracked.default(false),
});
export type CreateItemInput = z.infer<typeof createItemSchema>;
export const updateItemSchema = z
  .object({ ...itemFields, isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateItemInput = z.infer<typeof updateItemSchema>;

// ------------------------------------------------------------------------------------------------ indents (R15-42)
export const INDENT_STATUSES = [
  'submitted',
  'partly_issued',
  'issued',
  'closed',
  'rejected',
  'cancelled',
] as const;
export type IndentStatus = (typeof INDENT_STATUSES)[number];
export const indentInputSchema = z
  .object({
    storeId: z.uuid(),
    departmentId: z.uuid().optional(),
    wardId: z.uuid().optional(),
    note: text(500).optional(),
    lines: z
      .array(
        z
          .object({ ...articleInput, quantity: z.number().int().min(1).max(100_000) })
          .refine(oneArticle, oneArticleError),
      )
      .min(1)
      .max(200),
  })
  .refine((v) => !!v.departmentId || !!v.wardId, {
    path: ['departmentId'],
    message: 'Choose the department or ward the stock is for.',
  });
export type IndentInput = z.infer<typeof indentInputSchema>;
export const indentSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  store: ref,
  department: ref.nullable(),
  ward: ref.nullable(),
  note: z.string().nullable(),
  status: z.enum(INDENT_STATUSES),
  lines: z.array(
    z.object({
      id: z.string(),
      lineNo: z.number().int(),
      ...article,
      quantity: z.number().int(),
      issuedQuantity: z.number().int(),
    }),
  ),
  issues: z.array(
    z.object({
      id: z.string(),
      issuedAt: z.string(),
      issuedBy: ref.nullable(),
      lines: z.array(
        z.object({
          indentLineId: z.string(),
          batchId: z.string(),
          batchNo: z.string(),
          expiryDate: z.string().nullable(),
          quantity: z.number().int(),
          valueMinor: money,
        }),
      ),
    }),
  ),
  requestedAt: z.string(),
  requestedBy: ref.nullable(),
  closedAt: z.string().nullable(),
  closedBy: ref.nullable(),
  closeReason: z.string().nullable(),
  version: z.number().int(),
});
export type Indent = z.infer<typeof indentSchema>;
export const indentListQuerySchema = z
  .object({
    storeId: z.uuid().optional(),
    departmentId: z.uuid().optional(),
    wardId: z.uuid().optional(),
    status: z.enum(INDENT_STATUSES).optional(),
    /** Only indents still waiting for stock (submitted or partly issued). */
    open: z.coerce.boolean().default(false),
  })
  .refine((v) => !!v.storeId || !!v.departmentId || !!v.wardId, {
    message: 'Choose a store, department or ward.',
  });
export const indentListSchema = z.object({ data: z.array(indentSchema) });
export const issueIndentSchema = z.object({
  lines: z
    .array(
      z.object({
        indentLineId: z.uuid(),
        quantity: z.number().int().min(1).max(100_000),
        /** A chosen batch; first-expiry-first-out when empty. */
        batchId: z.uuid().optional(),
      }),
    )
    .min(1)
    .max(200),
});
export type IssueIndentInput = z.infer<typeof issueIndentSchema>;
export const closeIndentSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------------ transfers (R15-43)
export const TRANSFER_STATUSES = ['in_transit', 'received'] as const;
export const transferInputSchema = z
  .object({
    fromStoreId: z.uuid(),
    toStoreId: z.uuid(),
    note: text(500).optional(),
    lines: z
      .array(
        z
          .object({
            ...articleInput,
            quantity: z.number().int().min(1).max(1_000_000),
            /** A chosen batch; first-expiry-first-out when empty. */
            batchId: z.uuid().optional(),
          })
          .refine(oneArticle, oneArticleError),
      )
      .min(1)
      .max(100),
  })
  .refine((v) => v.fromStoreId !== v.toStoreId, {
    path: ['toStoreId'],
    message: 'Choose a different store to send to.',
  });
export type TransferInput = z.infer<typeof transferInputSchema>;
export const transferSchema = z.object({
  id: z.string(),
  number: z.string(),
  fromStore: ref.extend({ branchId: z.string() }),
  toStore: ref.extend({ branchId: z.string() }),
  note: z.string().nullable(),
  status: z.enum(TRANSFER_STATUSES),
  lines: z.array(
    z.object({
      id: z.string(),
      lineNo: z.number().int(),
      ...article,
      batchNo: z.string(),
      expiryDate: z.string().nullable(),
      quantity: z.number().int(),
      receivedQuantity: z.number().int().nullable(),
      discrepancyQuantity: z.number().int().nullable(),
      discrepancyReason: z.string().nullable(),
    }),
  ),
  valueMinor: money,
  dispatchedAt: z.string(),
  dispatchedBy: ref.nullable(),
  receivedAt: z.string().nullable(),
  receivedBy: ref.nullable(),
  version: z.number().int(),
});
export type Transfer = z.infer<typeof transferSchema>;
export const transferListQuerySchema = z.object({
  storeId: z.uuid(),
  direction: z.enum(['in', 'out', 'both']).default('both'),
  status: z.enum(TRANSFER_STATUSES).optional(),
});
export const transferListSchema = z.object({ data: z.array(transferSchema) });
export const receiveTransferSchema = z.object({
  lines: z
    .array(
      z
        .object({
          lineId: z.uuid(),
          receivedQuantity: z.number().int().min(0).max(1_000_000),
          /** Required when fewer units arrive than were sent (ST-02). */
          discrepancyReason: reasonSchema.optional(),
        })
        .strict(),
    )
    .min(1)
    .max(100),
});
export type ReceiveTransferInput = z.infer<typeof receiveTransferSchema>;

// ------------------------------------------------------------------------------------------------ assets (R15-44)
export const ASSET_KINDS = ['equipment', 'ambulance', 'vehicle', 'furniture', 'it', 'other'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
export const ASSET_STATUSES = ['in_use', 'under_repair', 'condemned'] as const;
const assetFields = {
  name: text(200),
  kind: z.enum(ASSET_KINDS),
  category: text(60).nullable(),
  departmentId: z.uuid().nullable(),
  wardId: z.uuid().nullable(),
  theatreId: z.uuid().nullable(),
  locationNote: text(200).nullable(),
  serialNo: text(100).nullable(),
  make: text(100).nullable(),
  model: text(100).nullable(),
  registrationNo: text(20).nullable(),
  vendorId: z.uuid().nullable(),
  purchaseDate: isoDate.nullable(),
  costMinor: z.number().int().min(0).nullable(),
  warrantyUntil: isoDate.nullable(),
  amcUntil: isoDate.nullable(),
  amcVendorId: z.uuid().nullable(),
};
export const createAssetSchema = z
  .object(assetFields)
  .partial()
  .extend({ branchId: z.uuid(), name: assetFields.name, kind: assetFields.kind });
export type CreateAssetInput = z.infer<typeof createAssetSchema>;
export const updateAssetSchema = z
  .object(assetFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateAssetInput = z.infer<typeof updateAssetSchema>;
export const assetSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  name: z.string(),
  kind: z.enum(ASSET_KINDS),
  category: z.string().nullable(),
  department: ref.nullable(),
  ward: ref.nullable(),
  theatre: ref.nullable(),
  locationNote: z.string().nullable(),
  serialNo: z.string().nullable(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  registrationNo: z.string().nullable(),
  vendor: ref.nullable(),
  purchaseDate: z.string().nullable(),
  costMinor: money.nullable(),
  warrantyUntil: z.string().nullable(),
  amcUntil: z.string().nullable(),
  amcVendor: ref.nullable(),
  status: z.enum(ASSET_STATUSES),
  condemnedAt: z.string().nullable(),
  condemnReason: z.string().nullable(),
  openTickets: z.number().int(),
  /** Earliest due date of its active schedules. */
  nextDue: z.string().nullable(),
  version: z.number().int(),
});
export type Asset = z.infer<typeof assetSchema>;
export const assetListQuerySchema = z.object({
  branchId: z.uuid(),
  kind: z.enum(ASSET_KINDS).optional(),
  status: z.enum(ASSET_STATUSES).optional(),
  departmentId: z.uuid().optional(),
  search: z.string().trim().max(100).optional(),
});
export const assetListSchema = z.object({ data: z.array(assetSchema) });
export const condemnAssetSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------------ maintenance (R15-45)
export const SCHEDULE_KINDS = ['preventive', 'calibration'] as const;
export const scheduleInputSchema = z.object({
  kind: z.enum(SCHEDULE_KINDS),
  everyDays: z.number().int().min(1).max(3660),
  /** First due date; defaults to today plus the interval. */
  nextDue: isoDate.optional(),
  note: text(500).optional(),
});
export type ScheduleInput = z.infer<typeof scheduleInputSchema>;
export const updateScheduleSchema = z
  .object({
    everyDays: z.number().int().min(1).max(3660),
    nextDue: isoDate,
    note: text(500).nullable(),
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateScheduleInput = z.infer<typeof updateScheduleSchema>;
export const scheduleSchema = z.object({
  id: z.string(),
  asset: z.object({ id: z.string(), number: z.string(), name: z.string() }),
  kind: z.enum(SCHEDULE_KINDS),
  everyDays: z.number().int(),
  nextDue: z.string(),
  lastDone: z.string().nullable(),
  note: z.string().nullable(),
  isActive: z.boolean(),
  overdue: z.boolean(),
  version: z.number().int(),
});
export type Schedule = z.infer<typeof scheduleSchema>;
export const dueScheduleQuerySchema = z.object({
  branchId: z.uuid(),
  /** Due on or before this date; defaults to 30 days ahead. */
  until: isoDate.optional(),
});
export const scheduleListSchema = z.object({ data: z.array(scheduleSchema) });

export const TICKET_STATUSES = ['open', 'resolved', 'cancelled'] as const;
export const ticketInputSchema = z.object({
  problem: text(1000),
  /** The asset cannot be used until the ticket is closed. */
  outOfService: z.boolean().default(false),
});
export type TicketInput = z.infer<typeof ticketInputSchema>;
export const ticketSchema = z.object({
  id: z.string(),
  number: z.string(),
  asset: z.object({ id: z.string(), number: z.string(), name: z.string(), branchId: z.string() }),
  problem: z.string(),
  outOfService: z.boolean(),
  status: z.enum(TICKET_STATUSES),
  raisedAt: z.string(),
  raisedBy: ref.nullable(),
  closedAt: z.string().nullable(),
  closedBy: ref.nullable(),
  cancelReason: z.string().nullable(),
  version: z.number().int(),
});
export type Ticket = z.infer<typeof ticketSchema>;
export const ticketListQuerySchema = z.object({
  branchId: z.uuid(),
  status: z.enum(TICKET_STATUSES).optional(),
});
export const ticketListSchema = z.object({ data: z.array(ticketSchema) });
export const cancelTicketSchema = z.object({ reason: reasonSchema });

export const WORK_KINDS = ['breakdown', 'preventive', 'calibration', 'other'] as const;
export const workRecordInputSchema = z
  .object({
    kind: z.enum(WORK_KINDS),
    /** The breakdown ticket this work resolves. */
    ticketId: z.uuid().optional(),
    doneOn: isoDate,
    action: text(2000),
    parts: text(1000).optional(),
    costMinor: z.number().int().min(0).default(0),
    vendorId: z.uuid().optional(),
    downtimeMinutes: z.number().int().min(0).max(525_600).default(0),
  })
  .refine((v) => (v.kind === 'breakdown') === !!v.ticketId, {
    path: ['ticketId'],
    message: 'Breakdown work resolves a ticket; other work has none.',
  });
export type WorkRecordInput = z.infer<typeof workRecordInputSchema>;
export const workRecordSchema = z.object({
  id: z.string(),
  kind: z.enum(WORK_KINDS),
  ticket: numbered.nullable(),
  scheduleId: z.string().nullable(),
  doneOn: z.string(),
  action: z.string(),
  parts: z.string().nullable(),
  costMinor: money,
  vendor: ref.nullable(),
  downtimeMinutes: z.number().int(),
  recordedAt: z.string(),
  recordedBy: ref.nullable(),
});
export type WorkRecord = z.infer<typeof workRecordSchema>;
export const assetDetailSchema = z.object({
  asset: assetSchema,
  schedules: z.array(scheduleSchema),
  tickets: z.array(ticketSchema),
  work: z.array(workRecordSchema),
});
export type AssetDetail = z.infer<typeof assetDetailSchema>;

// ------------------------------------------------------------------------------------------------ housekeeping (R15-46)
export const HOUSEKEEPING_KINDS = ['bed_cleaning', 'area_cleaning', 'other'] as const;
export const HOUSEKEEPING_STATUSES = ['open', 'in_progress', 'done', 'cancelled'] as const;
export const housekeepingInputSchema = z.object({
  branchId: z.uuid(),
  kind: z.enum(['area_cleaning', 'other']),
  wardId: z.uuid().optional(),
  area: text(120),
  description: text(500).optional(),
  assignedTo: z.uuid().optional(),
});
export type HousekeepingInput = z.infer<typeof housekeepingInputSchema>;
export const housekeepingTaskSchema = z.object({
  id: z.string(),
  branchId: z.string(),
  kind: z.enum(HOUSEKEEPING_KINDS),
  bed: z.object({ id: z.string(), code: z.string(), ward: ref }).nullable(),
  ward: ref.nullable(),
  area: z.string().nullable(),
  description: z.string().nullable(),
  status: z.enum(HOUSEKEEPING_STATUSES),
  assignedTo: ref.nullable(),
  createdAt: z.string(),
  createdBy: ref.nullable(),
  startedAt: z.string().nullable(),
  doneAt: z.string().nullable(),
  doneBy: ref.nullable(),
  cancelReason: z.string().nullable(),
  /** Minutes from raised to done. */
  turnaroundMinutes: z.number().int().nullable(),
  version: z.number().int(),
});
export type HousekeepingTask = z.infer<typeof housekeepingTaskSchema>;
export const housekeepingListQuerySchema = z.object({
  branchId: z.uuid(),
  status: z.enum(HOUSEKEEPING_STATUSES).optional(),
  /** Open and in-progress tasks only. */
  open: z.coerce.boolean().default(false),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export const housekeepingListSchema = z.object({
  data: z.array(housekeepingTaskSchema),
  /** Average turnaround of the tasks done in the list, in minutes. */
  averageTurnaroundMinutes: z.number().int().nullable(),
});
export const assignHousekeepingSchema = z.object({ assignedTo: z.uuid().nullable() });
export const cancelHousekeepingSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------------ ambulance (R15-47)
export const TRIP_STATUSES = ['scheduled', 'on_trip', 'completed', 'cancelled'] as const;
export const tripInputSchema = z
  .object({
    branchId: z.uuid(),
    vehicleId: z.uuid(),
    patientId: z.uuid().optional(),
    /** The visit a trip's charge goes on. */
    encounterId: z.uuid().optional(),
    pickup: text(300),
    dropoff: text(300),
    driverId: z.uuid().optional(),
    driverName: text(120).optional(),
    scheduledAt: z.iso.datetime({ offset: true }),
    serviceId: z.uuid().optional(),
    note: text(500).optional(),
  })
  .refine((v) => !v.encounterId || !!v.patientId, {
    path: ['patientId'],
    message: 'A visit needs its patient.',
  });
export type TripInput = z.infer<typeof tripInputSchema>;
export const startTripSchema = z.object({
  startOdometer: z.number().int().min(0).max(10_000_000),
});
export const completeTripSchema = z.object({
  endOdometer: z.number().int().min(0).max(10_000_000),
  /** Post the trip's service as a charge on the visit. */
  charge: z.boolean().default(true),
});
export const cancelTripSchema = z.object({ reason: reasonSchema });
export const tripSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  vehicle: z.object({
    id: z.string(),
    number: z.string(),
    name: z.string(),
    registrationNo: z.string().nullable(),
  }),
  patient: z.object({ id: z.string(), uhid: z.string(), name: z.string() }).nullable(),
  encounter: numbered.nullable(),
  pickup: z.string(),
  dropoff: z.string(),
  driver: ref.nullable(),
  driverName: z.string().nullable(),
  note: z.string().nullable(),
  status: z.enum(TRIP_STATUSES),
  scheduledAt: z.string(),
  startedAt: z.string().nullable(),
  startOdometer: z.number().int().nullable(),
  endedAt: z.string().nullable(),
  endOdometer: z.number().int().nullable(),
  distanceKm: z.number().int().nullable(),
  service: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  charge: z.object({ id: z.string(), amountMinor: money }).nullable(),
  cancelReason: z.string().nullable(),
  version: z.number().int(),
});
export type Trip = z.infer<typeof tripSchema>;
export const tripListQuerySchema = z.object({
  branchId: z.uuid(),
  date: isoDate.optional(),
  status: z.enum(TRIP_STATUSES).optional(),
  vehicleId: z.uuid().optional(),
});
export const tripListSchema = z.object({ data: z.array(tripSchema) });
