import { z } from 'zod';
import { reasonSchema } from './common';

/** Phase 13B: stock core and procurement core (docs/phases/PHASE_13_BILLING_PHARMACY.md §8–§12). */

const isoDate = z.iso.date();
const text = (max: number) => z.string().trim().min(1).max(max);
const ref = z.object({ id: z.string(), name: z.string() });
const money = z.number().int();
const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9-]{1,19}$/, 'Use 2–20 letters, digits or hyphens.');
export const medicineRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  strength: z.string().nullable(),
  form: z.string(),
  schedule: z.string(),
});
const medicineRef = medicineRefSchema;
export type MedicineRef = z.infer<typeof medicineRef>;
/** A general (non-pharmacy) item (Phase 15C, R15-40). */
export const itemRefSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  unit: z.string(),
});
const itemRef = itemRefSchema;
export type ItemRef = z.infer<typeof itemRef>;
/** Every stock row names exactly one medicine or one general item (ADJ-10). */
const article = { medicine: medicineRef.nullable(), item: itemRef.nullable() };
/** Input naming exactly one medicine or one general item. */
const articleInput = { medicineId: z.uuid().optional(), itemId: z.uuid().optional() };
const oneArticle = (v: { medicineId?: string; itemId?: string }) => !!v.medicineId !== !!v.itemId;
const oneArticleError = { message: 'Choose a medicine or an item.', path: ['medicineId'] };

// ------------------------------------------------------------------------------------------------ stores
/** R15-41: pharmacy stores (Phase 13B), central stores, department stores and OT stores. */
export const STORE_KINDS = ['pharmacy', 'central', 'department', 'ot'] as const;
export type StoreKind = (typeof STORE_KINDS)[number];
export const storeSchema = z.object({
  id: z.string(),
  hospitalId: z.string(),
  branchId: z.string(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(STORE_KINDS),
  /** The department a department store belongs to. */
  department: ref.nullable(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type Store = z.infer<typeof storeSchema>;
export const storeListQuerySchema = z.object({ branchId: z.uuid().optional() });
export const storeListSchema = z.object({ data: z.array(storeSchema) });
export const createStoreSchema = z
  .object({
    branchId: z.uuid(),
    code,
    name: text(120),
    kind: z.enum(STORE_KINDS).default('pharmacy'),
    departmentId: z.uuid().optional(),
  })
  .refine((v) => (v.kind === 'department') === !!v.departmentId, {
    path: ['departmentId'],
    message: 'A department store needs its department; other stores have none.',
  });
export type CreateStoreInput = z.infer<typeof createStoreSchema>;
export const updateStoreSchema = z
  .object({ name: text(120), isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateStoreInput = z.infer<typeof updateStoreSchema>;

// ------------------------------------------------------------------------------------------------ vendors
const vendorFields = {
  name: text(200),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-9]{2}[A-Z0-9]{13}$/, 'Enter a 15-character GSTIN.')
    .nullable(),
  drugLicence: text(100).nullable(),
  contactName: text(120).nullable(),
  phone: text(20).nullable(),
  email: z.email().max(254).nullable(),
  address: text(500).nullable(),
};
export const vendorSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  gstin: z.string().nullable(),
  drugLicence: z.string().nullable(),
  contactName: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  address: z.string().nullable(),
  isActive: z.boolean(),
  version: z.number().int(),
});
export type Vendor = z.infer<typeof vendorSchema>;
export const vendorListSchema = z.object({ data: z.array(vendorSchema) });
export const createVendorSchema = z.object({
  code,
  name: vendorFields.name,
  gstin: vendorFields.gstin.optional(),
  drugLicence: vendorFields.drugLicence.optional(),
  contactName: vendorFields.contactName.optional(),
  phone: vendorFields.phone.optional(),
  email: vendorFields.email.optional(),
  address: vendorFields.address.optional(),
});
export type CreateVendorInput = z.infer<typeof createVendorSchema>;
export const updateVendorSchema = z
  .object({ ...vendorFields, isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field.');
export type UpdateVendorInput = z.infer<typeof updateVendorSchema>;

// ------------------------------------------------------------------------------------------------ stock
export const batchSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  ...article,
  batchNo: z.string(),
  /** Empty for general items without an expiry. */
  expiryDate: z.string().nullable(),
  mrpMinor: money,
  purchaseRateMinor: money,
  taxRateBp: z.number().int(),
  quantity: z.number().int(),
  expired: z.boolean(),
  nearExpiry: z.boolean(),
  blocked: z.boolean(),
  blockReason: z.string().nullable(),
  version: z.number().int(),
});
export type Batch = z.infer<typeof batchSchema>;
export const stockQuerySchema = z.object({
  storeId: z.uuid(),
  search: z.string().trim().max(100).optional(),
  medicineId: z.uuid().optional(),
  itemId: z.uuid().optional(),
  /** Only medicines or only general items. */
  articles: z.enum(['medicines', 'items']).optional(),
  /** Include batches with no stock left. */
  all: z.coerce.boolean().default(false),
});
export const stockItemSchema = z.object({
  ...article,
  onHand: z.number().int(),
  /** Units that can be sold: not expired, not blocked. */
  available: z.number().int(),
  reorderLevel: z.number().int().nullable(),
  belowReorder: z.boolean(),
  batches: z.array(batchSchema),
});
export type StockItem = z.infer<typeof stockItemSchema>;
export const stockListSchema = z.object({ data: z.array(stockItemSchema) });
export const blockBatchSchema = z.object({ reason: reasonSchema });
export const setReorderLevelSchema = z
  .object({
    storeId: z.uuid(),
    ...articleInput,
    reorderLevel: z.number().int().min(0).max(1_000_000),
  })
  .refine(oneArticle, oneArticleError);
export type SetReorderLevelInput = z.infer<typeof setReorderLevelSchema>;

export const MOVEMENT_KINDS = [
  'receipt',
  'sale',
  'sale_return',
  'purchase_return',
  'adjustment',
  'write_off',
  'ward_issue',
  'ward_return',
  'ot_issue',
  'ot_return',
  'indent_issue',
  'transfer_out',
  'transfer_in',
] as const;
export const movementSchema = z.object({
  id: z.string(),
  batchId: z.string(),
  kind: z.enum(MOVEMENT_KINDS),
  quantity: z.number().int(),
  balanceAfter: z.number().int(),
  refType: z.string(),
  refId: z.string(),
  refNumber: z.string(),
  at: z.string(),
  by: ref.nullable(),
});
export type Movement = z.infer<typeof movementSchema>;
export const batchLedgerSchema = z.object({ batch: batchSchema, data: z.array(movementSchema) });

// ------------------------------------------------------------------------------------------------ purchase orders
export const PURCHASE_ORDER_STATUSES = [
  'draft',
  'submitted',
  'approved',
  'partly_received',
  'closed',
  'cancelled',
] as const;
export const purchaseOrderLineInputSchema = z
  .object({
    ...articleInput,
    quantity: z.number().int().min(1).max(1_000_000),
    /** Expected purchase rate per unit before tax. */
    rateMinor: z.number().int().min(0),
    taxRateBp: z.number().int().min(0).max(10000).default(0),
  })
  .refine(oneArticle, oneArticleError);
export const purchaseOrderInputSchema = z.object({
  storeId: z.uuid(),
  vendorId: z.uuid(),
  expectedDate: isoDate.optional(),
  note: text(1000).optional(),
  lines: z.array(purchaseOrderLineInputSchema).min(1).max(200),
});
export type PurchaseOrderInput = z.infer<typeof purchaseOrderInputSchema>;
export const updatePurchaseOrderSchema = purchaseOrderInputSchema.omit({ storeId: true });
export type UpdatePurchaseOrderInput = z.infer<typeof updatePurchaseOrderSchema>;
export const purchaseOrderSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  store: ref,
  vendor: ref,
  status: z.enum(PURCHASE_ORDER_STATUSES),
  expectedDate: z.string().nullable(),
  note: z.string().nullable(),
  lines: z.array(
    z.object({
      lineNo: z.number().int(),
      ...article,
      quantity: z.number().int(),
      rateMinor: money,
      taxRateBp: z.number().int(),
      receivedQuantity: z.number().int(),
    }),
  ),
  totalMinor: money,
  createdAt: z.string(),
  createdBy: ref.nullable(),
  submittedAt: z.string().nullable(),
  approvedAt: z.string().nullable(),
  approvedBy: ref.nullable(),
  cancelReason: z.string().nullable(),
  version: z.number().int(),
});
export type PurchaseOrder = z.infer<typeof purchaseOrderSchema>;
export const purchaseOrderListQuerySchema = z.object({
  storeId: z.uuid(),
  status: z.enum(PURCHASE_ORDER_STATUSES).optional(),
});
export const purchaseOrderListSchema = z.object({ data: z.array(purchaseOrderSchema) });
export const cancelPurchaseOrderSchema = z.object({ reason: reasonSchema });

// ------------------------------------------------------------------------------------------------ goods receipts
export const goodsReceiptLineInputSchema = z
  .object({
    ...articleInput,
    poLineNo: z.number().int().min(1).optional(),
    /** Required for medicines and batch-tracked items; other items are numbered by the receipt. */
    batchNo: text(40).optional(),
    /** Required for medicines; optional for batch-tracked items. */
    expiryDate: isoDate.optional(),
    quantity: z.number().int().min(1).max(1_000_000),
    freeQuantity: z.number().int().min(0).max(1_000_000).default(0),
    /** Purchase rate per unit before tax. */
    rateMinor: z.number().int().min(0),
    taxRateBp: z.number().int().min(0).max(10000),
    /** Maximum retail price per unit, tax included (medicines only). */
    mrpMinor: z.number().int().min(1).optional(),
  })
  .refine(oneArticle, oneArticleError)
  .refine((l) => !l.medicineId || (!!l.batchNo && !!l.expiryDate && l.mrpMinor !== undefined), {
    path: ['batchNo'],
    message: 'A medicine needs its batch number, expiry date and MRP.',
  })
  .refine((l) => !l.medicineId || l.mrpMinor === undefined || l.rateMinor <= l.mrpMinor, {
    path: ['rateMinor'],
    message: 'The purchase rate is above the MRP.',
  })
  .refine((l) => !l.itemId || l.mrpMinor === undefined, {
    path: ['mrpMinor'],
    message: 'General items have no MRP.',
  });
export const goodsReceiptInputSchema = z.object({
  storeId: z.uuid(),
  vendorId: z.uuid(),
  purchaseOrderId: z.uuid().optional(),
  vendorInvoiceNo: text(50),
  vendorInvoiceDate: isoDate,
  note: text(1000).optional(),
  lines: z.array(goodsReceiptLineInputSchema).min(1).max(200),
});
export type GoodsReceiptInput = z.infer<typeof goodsReceiptInputSchema>;
export const goodsReceiptSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  store: ref,
  vendor: ref,
  purchaseOrder: z.object({ id: z.string(), number: z.string() }).nullable(),
  vendorInvoiceNo: z.string(),
  vendorInvoiceDate: z.string(),
  note: z.string().nullable(),
  lines: z.array(
    z.object({
      lineNo: z.number().int(),
      poLineNo: z.number().int().nullable(),
      ...article,
      batchId: z.string(),
      batchNo: z.string(),
      expiryDate: z.string().nullable(),
      quantity: z.number().int(),
      freeQuantity: z.number().int(),
      rateMinor: money,
      taxRateBp: z.number().int(),
      mrpMinor: money,
      amountMinor: money,
      taxMinor: money,
    }),
  ),
  subtotalMinor: money,
  taxMinor: money,
  totalMinor: money,
  receivedAt: z.string(),
  receivedBy: ref.nullable(),
});
export type GoodsReceipt = z.infer<typeof goodsReceiptSchema>;
export const stockDocumentListQuerySchema = z.object({
  storeId: z.uuid(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export const goodsReceiptListSchema = z.object({ data: z.array(goodsReceiptSchema) });

// ------------------------------------------------------------------------------------------------ purchase returns
export const purchaseReturnInputSchema = z.object({
  storeId: z.uuid(),
  vendorId: z.uuid(),
  goodsReceiptId: z.uuid().optional(),
  reason: reasonSchema,
  lines: z
    .array(z.object({ batchId: z.uuid(), quantity: z.number().int().min(1).max(1_000_000) }))
    .min(1)
    .max(200),
});
export type PurchaseReturnInput = z.infer<typeof purchaseReturnInputSchema>;
export const purchaseReturnSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  store: ref,
  vendor: ref,
  goodsReceipt: z.object({ id: z.string(), number: z.string() }).nullable(),
  reason: z.string(),
  lines: z.array(
    z.object({
      lineNo: z.number().int(),
      ...article,
      batchId: z.string(),
      batchNo: z.string(),
      quantity: z.number().int(),
      rateMinor: money,
      taxRateBp: z.number().int(),
      amountMinor: money,
      taxMinor: money,
    }),
  ),
  subtotalMinor: money,
  taxMinor: money,
  totalMinor: money,
  returnedAt: z.string(),
  returnedBy: ref.nullable(),
});
export type PurchaseReturn = z.infer<typeof purchaseReturnSchema>;
export const purchaseReturnListSchema = z.object({ data: z.array(purchaseReturnSchema) });

// ------------------------------------------------------------------------------------------------ adjustments
export const ADJUSTMENT_KINDS = ['count', 'damage', 'expiry'] as const;
export const stockAdjustmentInputSchema = z.object({
  storeId: z.uuid(),
  note: text(1000).optional(),
  lines: z
    .array(
      z
        .object({
          batchId: z.uuid(),
          kind: z.enum(ADJUSTMENT_KINDS),
          /** Signed change for a count; damage and expiry write off (negative) quantities. */
          quantity: z
            .number()
            .int()
            .refine((q) => q !== 0, 'Enter a change.'),
          reason: reasonSchema,
        })
        .refine((l) => l.kind === 'count' || l.quantity < 0, {
          path: ['quantity'],
          message: 'A write-off takes units out: enter a negative quantity.',
        }),
    )
    .min(1)
    .max(200),
});
export type StockAdjustmentInput = z.infer<typeof stockAdjustmentInputSchema>;
export const stockAdjustmentSchema = z.object({
  id: z.string(),
  number: z.string(),
  branchId: z.string(),
  store: ref,
  note: z.string().nullable(),
  lines: z.array(
    z.object({
      lineNo: z.number().int(),
      ...article,
      batchId: z.string(),
      batchNo: z.string(),
      kind: z.enum(ADJUSTMENT_KINDS),
      quantity: z.number().int(),
      reason: z.string(),
    }),
  ),
  adjustedAt: z.string(),
  adjustedBy: ref.nullable(),
});
export type StockAdjustment = z.infer<typeof stockAdjustmentSchema>;
export const stockAdjustmentListSchema = z.object({ data: z.array(stockAdjustmentSchema) });

// ------------------------------------------------------------------------------------------------ alerts and reports
export const stockAlertsSchema = z.object({
  nearExpiryDays: z.number().int(),
  expired: z.array(batchSchema),
  nearExpiry: z.array(batchSchema),
  belowReorder: z.array(
    z.object({ ...article, available: z.number().int(), reorderLevel: z.number().int() }),
  ),
});
export type StockAlerts = z.infer<typeof stockAlertsSchema>;
export const STOCK_REPORTS = [
  'stock',
  'ledger',
  'expiry',
  'reorder',
  'sales',
  'purchases',
  'h1_register',
  'consumption',
  'in_transit',
] as const;
export type StockReportKind = (typeof STOCK_REPORTS)[number];
export const stockReportQuerySchema = z.object({
  storeId: z.uuid(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  format: z.enum(['json', 'csv']).default('json'),
});
export type StockReportQuery = z.infer<typeof stockReportQuerySchema>;
/** A tabular stock report; money columns are in paise. */
export const stockReportSchema = z.object({
  kind: z.enum(STOCK_REPORTS),
  title: z.string(),
  storeId: z.string(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  columns: z.array(
    z.object({ key: z.string(), label: z.string(), type: z.enum(['text', 'money', 'number', 'date']) }),
  ),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
  totals: z.record(z.string(), z.number()).nullable(),
});
export type StockReport = z.infer<typeof stockReportSchema>;
