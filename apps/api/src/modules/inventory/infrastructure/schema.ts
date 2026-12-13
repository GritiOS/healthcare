import { bigint, boolean, date, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { standardColumns } from '../../../platform/database';

/** Phase 13B stock core and procurement core (migration 0012). */
const app = pgSchema('app');
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const money = (name: string) => bigint(name, { mode: 'number' });
const base = () => ({ id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull() });

export const stores = app.table('stores', {
  ...base(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  kind: text('kind').$type<'pharmacy'>().notNull().default('pharmacy'),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type StoreRow = typeof stores.$inferSelect;

export const vendors = app.table('vendors', {
  ...base(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  gstin: text('gstin'),
  drugLicence: text('drug_licence'),
  contactName: text('contact_name'),
  phone: text('phone'),
  email: text('email'),
  address: text('address'),
  isActive: boolean('is_active').notNull().default(true),
  ...standardColumns(),
});
export type VendorRow = typeof vendors.$inferSelect;

export const reorderLevels = app.table('stock_reorder_levels', {
  ...base(),
  storeId: uuid('store_id').notNull(),
  medicineId: uuid('medicine_id').notNull(),
  reorderLevel: integer('reorder_level').notNull(),
  ...standardColumns(),
});

export const batches = app.table('stock_batches', {
  ...base(),
  storeId: uuid('store_id').notNull(),
  medicineId: uuid('medicine_id').notNull(),
  batchNo: text('batch_no').notNull(),
  expiryDate: date('expiry_date').notNull(),
  mrpMinor: money('mrp_minor').notNull(),
  purchaseRateMinor: money('purchase_rate_minor').notNull(),
  taxRateBp: integer('tax_rate_bp').notNull(),
  quantity: integer('quantity').notNull().default(0),
  blocked: boolean('blocked').notNull().default(false),
  blockReason: text('block_reason'),
  blockedAt: ts('blocked_at'),
  blockedBy: uuid('blocked_by'),
  ...standardColumns(),
});
export type BatchRow = typeof batches.$inferSelect;

export type MovementKind =
  | 'receipt'
  | 'sale'
  | 'sale_return'
  | 'purchase_return'
  | 'adjustment'
  | 'write_off'
  | 'ward_issue'
  | 'ward_return'
  | 'ot_issue'
  | 'ot_return';
export type MovementRef =
  | 'goods_receipt'
  | 'bill'
  | 'credit_note'
  | 'purchase_return'
  | 'stock_adjustment'
  | 'ward_supply'
  | 'ward_return'
  | 'ot_supply'
  | 'ot_return';
export const movements = app.table('stock_movements', {
  ...base(),
  storeId: uuid('store_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  medicineId: uuid('medicine_id').notNull(),
  kind: text('kind').$type<MovementKind>().notNull(),
  quantity: integer('quantity').notNull(),
  balanceAfter: integer('balance_after').notNull(),
  refType: text('ref_type').$type<MovementRef>().notNull(),
  refId: uuid('ref_id').notNull(),
  refNumber: text('ref_number').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
export type MovementRow = typeof movements.$inferSelect;

export interface PoLine {
  lineNo: number;
  medicineId: string;
  quantity: number;
  rateMinor: number;
  taxRateBp: number;
}
export type PoStatus = 'draft' | 'submitted' | 'approved' | 'partly_received' | 'closed' | 'cancelled';
export const purchaseOrders = app.table('purchase_orders', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  storeId: uuid('store_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  lines: jsonb('lines').$type<PoLine[]>().notNull(),
  totalMinor: money('total_minor').notNull(),
  expectedDate: date('expected_date'),
  note: text('note'),
  status: text('status').$type<PoStatus>().notNull().default('draft'),
  submittedAt: ts('submitted_at'),
  submittedBy: uuid('submitted_by'),
  approvedAt: ts('approved_at'),
  approvedBy: uuid('approved_by'),
  closedAt: ts('closed_at'),
  closedBy: uuid('closed_by'),
  cancelReason: text('cancel_reason'),
  cancelledAt: ts('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  ...standardColumns(),
});
export type PurchaseOrderRow = typeof purchaseOrders.$inferSelect;

export const goodsReceipts = app.table('goods_receipts', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  storeId: uuid('store_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  purchaseOrderId: uuid('purchase_order_id'),
  vendorInvoiceNo: text('vendor_invoice_no').notNull(),
  vendorInvoiceDate: date('vendor_invoice_date').notNull(),
  subtotalMinor: money('subtotal_minor').notNull(),
  taxMinor: money('tax_minor').notNull(),
  totalMinor: money('total_minor').notNull(),
  note: text('note'),
  receivedAt: ts('received_at').notNull().defaultNow(),
  receivedBy: uuid('received_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type GoodsReceiptRow = typeof goodsReceipts.$inferSelect;

export const goodsReceiptLines = app.table('goods_receipt_lines', {
  ...base(),
  goodsReceiptId: uuid('goods_receipt_id').notNull(),
  lineNo: integer('line_no').notNull(),
  poLineNo: integer('po_line_no'),
  medicineId: uuid('medicine_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  quantity: integer('quantity').notNull(),
  freeQuantity: integer('free_quantity').notNull().default(0),
  rateMinor: money('rate_minor').notNull(),
  taxRateBp: integer('tax_rate_bp').notNull(),
  mrpMinor: money('mrp_minor').notNull(),
  amountMinor: money('amount_minor').notNull(),
  taxMinor: money('tax_minor').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const purchaseReturns = app.table('purchase_returns', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  storeId: uuid('store_id').notNull(),
  vendorId: uuid('vendor_id').notNull(),
  goodsReceiptId: uuid('goods_receipt_id'),
  reason: text('reason').notNull(),
  subtotalMinor: money('subtotal_minor').notNull(),
  taxMinor: money('tax_minor').notNull(),
  totalMinor: money('total_minor').notNull(),
  returnedAt: ts('returned_at').notNull().defaultNow(),
  returnedBy: uuid('returned_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type PurchaseReturnRow = typeof purchaseReturns.$inferSelect;

export const purchaseReturnLines = app.table('purchase_return_lines', {
  ...base(),
  purchaseReturnId: uuid('purchase_return_id').notNull(),
  lineNo: integer('line_no').notNull(),
  batchId: uuid('batch_id').notNull(),
  medicineId: uuid('medicine_id').notNull(),
  quantity: integer('quantity').notNull(),
  rateMinor: money('rate_minor').notNull(),
  taxRateBp: integer('tax_rate_bp').notNull(),
  amountMinor: money('amount_minor').notNull(),
  taxMinor: money('tax_minor').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const adjustments = app.table('stock_adjustments', {
  ...base(),
  number: text('number').notNull(),
  hospitalId: uuid('hospital_id').notNull(),
  branchId: uuid('branch_id').notNull(),
  storeId: uuid('store_id').notNull(),
  note: text('note'),
  adjustedAt: ts('adjusted_at').notNull().defaultNow(),
  adjustedBy: uuid('adjusted_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type AdjustmentRow = typeof adjustments.$inferSelect;

export const adjustmentLines = app.table('stock_adjustment_lines', {
  ...base(),
  stockAdjustmentId: uuid('stock_adjustment_id').notNull(),
  lineNo: integer('line_no').notNull(),
  batchId: uuid('batch_id').notNull(),
  medicineId: uuid('medicine_id').notNull(),
  kind: text('kind').$type<'count' | 'damage' | 'expiry'>().notNull(),
  quantity: integer('quantity').notNull(),
  reason: text('reason').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
