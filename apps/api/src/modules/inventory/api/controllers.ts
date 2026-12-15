import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  batchLedgerSchema,
  batchSchema,
  blockBatchSchema,
  cancelPurchaseOrderSchema,
  createStoreSchema,
  CreateStoreInput,
  createVendorSchema,
  CreateVendorInput,
  goodsReceiptInputSchema,
  GoodsReceiptInput,
  goodsReceiptListSchema,
  goodsReceiptSchema,
  purchaseOrderInputSchema,
  PurchaseOrderInput,
  purchaseOrderListQuerySchema,
  purchaseOrderListSchema,
  purchaseOrderSchema,
  purchaseReturnInputSchema,
  PurchaseReturnInput,
  purchaseReturnListSchema,
  purchaseReturnSchema,
  setReorderLevelSchema,
  SetReorderLevelInput,
  stockAdjustmentInputSchema,
  StockAdjustmentInput,
  stockAdjustmentListSchema,
  stockAdjustmentSchema,
  stockAlertsSchema,
  stockDocumentListQuerySchema,
  stockListSchema,
  stockQuerySchema,
  STOCK_REPORTS,
  stockReportQuerySchema,
  StockReportKind,
  StockReportQuery,
  stockReportSchema,
  storeListQuerySchema,
  storeListSchema,
  storeSchema,
  updatePurchaseOrderSchema,
  UpdatePurchaseOrderInput,
  updateStoreSchema,
  UpdateStoreInput,
  updateVendorSchema,
  UpdateVendorInput,
  vendorListSchema,
  vendorSchema,
  closeIndentSchema,
  createItemSchema,
  CreateItemInput,
  indentInputSchema,
  IndentInput,
  indentListQuerySchema,
  indentListSchema,
  indentSchema,
  issueIndentSchema,
  IssueIndentInput,
  itemListQuerySchema,
  itemListSchema,
  itemSchema,
  receiveTransferSchema,
  ReceiveTransferInput,
  transferInputSchema,
  TransferInput,
  transferListQuerySchema,
  transferListSchema,
  transferSchema,
  updateItemSchema,
  UpdateItemInput,
} from '@hms/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, Errors, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { AdjustmentsService } from '../application/adjustments.service';
import { IndentsService } from '../application/indents.service';
import { ItemsService } from '../application/items.service';
import { TransfersService } from '../application/transfers.service';
import { PoPrintService } from '../application/po-print.service';
import { PurchasingService } from '../application/purchasing.service';
import { StockReportsService } from '../application/stock-reports.service';
import { StockService } from '../application/stock.service';
import { StoresService } from '../application/stores.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
const storeQuery = z.object({ storeId: z.uuid() });
type Reason = { reason: string };
type DocQuery = z.infer<typeof stockDocumentListQuerySchema>;

/** Runs in a tenant transaction after checking the pharmacy entitlement (R13-29). */
export abstract class PharmacyController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.entitlements.assertFeature(db, tenantId, 'module.pharmacy');
      return fn(db, tenantId);
    });
  }
}

/**
 * The stock and procurement core (stores, stock, purchase, receipts, returns, adjustments, reports) serves the
 * pharmacy (R13-29) and general stores (R15-48): either entitlement opens it.
 */
export abstract class StockCoreController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      if (!(await this.entitlements.isFeatureEnabled(db, tenantId, 'module.pharmacy')))
        await this.entitlements.assertFeature(db, tenantId, 'module.stores');
      return fn(db, tenantId);
    });
  }
}

/** General items, indents and transfers (R15-48). */
export abstract class GeneralStoresController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.entitlements.assertFeature(db, tenantId, 'module.stores');
      return fn(db, tenantId);
    });
  }
}

@ApiTags('Inventory')
@TenantApi()
@Controller('api/v1/stores')
export class StoresController extends StockCoreController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly stores: StoresService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('stock:view')
  @ApiContract({
    summary: 'Stores the caller can see',
    query: storeListQuerySchema,
    response: storeListSchema,
  })
  list(@ZQuery(storeListQuerySchema) q: z.infer<typeof storeListQuerySchema>) {
    return this.tx((db) => this.stores.list(db, q));
  }

  @Post()
  @RequirePermission('store:manage')
  @ApiContract({
    summary: 'Add a pharmacy store to a branch',
    body: createStoreSchema,
    response: storeSchema,
    status: 201,
  })
  create(@ZBody(createStoreSchema) body: CreateStoreInput) {
    return this.tx((db, t) => this.stores.create(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('store:manage')
  @ApiContract({ summary: 'Rename or deactivate a store', body: updateStoreSchema, response: storeSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateStoreSchema) body: UpdateStoreInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.stores.update(db, t, id, version, body));
  }
}

@ApiTags('Inventory')
@TenantApi()
@Controller('api/v1/vendors')
export class VendorsController extends StockCoreController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly stores: StoresService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('stock:view')
  @ApiContract({ summary: 'Vendors (organization master)', response: vendorListSchema })
  list() {
    return this.tx((db) => this.stores.vendors(db));
  }

  @Post()
  @RequirePermission('store:manage')
  @ApiContract({ summary: 'Add a vendor', body: createVendorSchema, response: vendorSchema, status: 201 })
  create(@ZBody(createVendorSchema) body: CreateVendorInput) {
    return this.tx((db, t) => this.stores.createVendor(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('store:manage')
  @ApiContract({ summary: 'Change or deactivate a vendor', body: updateVendorSchema, response: vendorSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateVendorSchema) body: UpdateVendorInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.stores.updateVendor(db, t, id, version, body));
  }
}

@ApiTags('Inventory')
@TenantApi()
@Controller('api/v1')
export class StockController extends StockCoreController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly stores: StoresService,
    private readonly stock: StockService,
  ) {
    super(db, entitlements);
  }

  @Put('reorder-levels')
  @RequirePermission('store:manage')
  @ApiContract({
    summary: 'Set the reorder level of a medicine or general item in a store',
    body: setReorderLevelSchema,
  })
  reorder(@ZBody(setReorderLevelSchema) body: SetReorderLevelInput) {
    return this.tx((db, t) => this.stores.setReorderLevel(db, t, body));
  }

  @Get('stock')
  @RequirePermission('stock:view')
  @ApiContract({
    summary: 'Stock of a store by medicine and batch',
    query: stockQuerySchema,
    response: stockListSchema,
  })
  list(@ZQuery(stockQuerySchema) q: z.infer<typeof stockQuerySchema>) {
    return this.tx((db, t) => this.stock.list(db, t, q));
  }

  @Get('stock-alerts')
  @RequirePermission('stock:view')
  @ApiContract({
    summary: 'Near-expiry, expired and below-reorder stock (R13-27)',
    query: storeQuery,
    response: stockAlertsSchema,
  })
  alerts(@ZQuery(storeQuery) q: z.infer<typeof storeQuery>) {
    return this.tx((db, t) => this.stock.alerts(db, t, q.storeId));
  }

  @Get('stock/batches/:id/ledger')
  @RequirePermission('stock:view')
  @ApiContract({ summary: 'Movements of a batch with running balance', response: batchLedgerSchema })
  ledger(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.stock.ledger(db, t, id));
  }

  @Post('stock/batches/:id/block')
  @HttpCode(200)
  @RequirePermission('stock:adjust')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Block a batch (recall); blocked stock is never sold',
    body: blockBatchSchema,
    response: batchSchema,
  })
  block(
    @Param('id', uuid) id: string,
    @ZBody(blockBatchSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.stock.setBlocked(db, t, id, version, true, body.reason));
  }

  @Post('stock/batches/:id/unblock')
  @HttpCode(200)
  @RequirePermission('stock:adjust')
  @ApiContract({ summary: 'Lift the block of a batch', body: blockBatchSchema, response: batchSchema })
  unblock(
    @Param('id', uuid) id: string,
    @ZBody(blockBatchSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.stock.setBlocked(db, t, id, version, false, body.reason));
  }
}

@ApiTags('Inventory')
@TenantApi()
@Controller('api/v1/purchase-orders')
export class PurchaseOrdersController extends StockCoreController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly purchasing: PurchasingService,
    private readonly print: PoPrintService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('stock:view')
  @ApiContract({
    summary: 'Purchase orders of a store',
    query: purchaseOrderListQuerySchema,
    response: purchaseOrderListSchema,
  })
  list(@ZQuery(purchaseOrderListQuerySchema) q: z.infer<typeof purchaseOrderListQuerySchema>) {
    return this.tx((db) => this.purchasing.listOrders(db, q));
  }

  @Get(':id')
  @RequirePermission('stock:view')
  @ApiContract({ summary: 'Purchase order with received quantities', response: purchaseOrderSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.purchasing.getOrder(db, id));
  }

  @Get(':id/pdf')
  @RequirePermission('stock:view')
  @ApiContract({ summary: 'Purchase order PDF (printing is logged)' })
  async pdf(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    const file = await this.tx((db, t) => this.print.render(db, t, id));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(file.bytes);
  }

  @Post()
  @RequirePermission('purchase:order')
  @ApiContract({
    summary: 'Raise a draft purchase order',
    body: purchaseOrderInputSchema,
    response: purchaseOrderSchema,
    status: 201,
  })
  create(@ZBody(purchaseOrderInputSchema) body: PurchaseOrderInput) {
    return this.tx((db, t) => this.purchasing.createOrder(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('purchase:order')
  @ApiContract({
    summary: 'Change a draft purchase order',
    body: updatePurchaseOrderSchema,
    response: purchaseOrderSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updatePurchaseOrderSchema) body: UpdatePurchaseOrderInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.purchasing.updateOrder(db, t, id, version, body));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission('purchase:order')
  @ApiContract({ summary: 'Submit a draft for approval', response: purchaseOrderSchema })
  submit(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.purchasing.submitOrder(db, t, id, version));
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('purchase:approve')
  @ApiContract({
    summary: 'Approve a submitted purchase order (purchase.allowSelfApproval)',
    response: purchaseOrderSchema,
  })
  approve(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.purchasing.approveOrder(db, t, id, version));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('purchase:order')
  @ApiContract({
    summary: 'Cancel a purchase order with nothing received',
    body: cancelPurchaseOrderSchema,
    response: purchaseOrderSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(cancelPurchaseOrderSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.purchasing.cancelOrder(db, t, id, version, body.reason));
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission('purchase:order')
  @ApiContract({
    summary: 'Close a partly received purchase order',
    body: cancelPurchaseOrderSchema,
    response: purchaseOrderSchema,
  })
  close(
    @Param('id', uuid) id: string,
    @ZBody(cancelPurchaseOrderSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.purchasing.closeOrder(db, t, id, version, body.reason));
  }
}

@ApiTags('Inventory')
@TenantApi()
@Controller('api/v1')
export class StockDocumentsController extends StockCoreController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly purchasing: PurchasingService,
    private readonly adjustments: AdjustmentsService,
  ) {
    super(db, entitlements);
  }

  @Get('goods-receipts')
  @RequirePermission('stock:view')
  @ApiContract({
    summary: 'Goods receipts of a store',
    query: stockDocumentListQuerySchema,
    response: goodsReceiptListSchema,
  })
  receipts(@ZQuery(stockDocumentListQuerySchema) q: DocQuery) {
    return this.tx((db, t) => this.purchasing.listReceipts(db, t, q));
  }

  @Get('goods-receipts/:id')
  @RequirePermission('stock:view')
  @ApiContract({ summary: 'Goods receipt', response: goodsReceiptSchema })
  receipt(@Param('id', uuid) id: string) {
    return this.tx((db) => this.purchasing.getReceipt(db, id));
  }

  @Post('goods-receipts')
  @RequirePermission('stock:receive')
  @ApiContract({
    summary: 'Post a goods receipt; stock enters at once (R13-21)',
    body: goodsReceiptInputSchema,
    response: goodsReceiptSchema,
    status: 201,
  })
  receive(@ZBody(goodsReceiptInputSchema) body: GoodsReceiptInput) {
    return this.tx((db, t) => this.purchasing.receive(db, t, body));
  }

  @Get('purchase-returns')
  @RequirePermission('stock:view')
  @ApiContract({
    summary: 'Purchase returns of a store',
    query: stockDocumentListQuerySchema,
    response: purchaseReturnListSchema,
  })
  returns(@ZQuery(stockDocumentListQuerySchema) q: DocQuery) {
    return this.tx((db, t) => this.purchasing.listReturns(db, t, q));
  }

  @Post('purchase-returns')
  @RequirePermission('stock:receive')
  @ApiContract({
    summary: 'Return stock to a vendor (R13-21)',
    body: purchaseReturnInputSchema,
    response: purchaseReturnSchema,
    status: 201,
  })
  returnToVendor(@ZBody(purchaseReturnInputSchema) body: PurchaseReturnInput) {
    return this.tx((db, t) => this.purchasing.returnToVendor(db, t, body));
  }

  @Get('stock-adjustments')
  @RequirePermission('stock:view')
  @ApiContract({
    summary: 'Stock adjustments of a store',
    query: stockDocumentListQuerySchema,
    response: stockAdjustmentListSchema,
  })
  adjustmentList(@ZQuery(stockDocumentListQuerySchema) q: DocQuery) {
    return this.tx((db, t) => this.adjustments.list(db, t, q));
  }

  @Post('stock-adjustments')
  @RequirePermission('stock:adjust')
  @ApiContract({
    summary: 'Post counts, damage and expiry write-offs (R13-22)',
    body: stockAdjustmentInputSchema,
    response: stockAdjustmentSchema,
    status: 201,
  })
  adjust(@ZBody(stockAdjustmentInputSchema) body: StockAdjustmentInput) {
    return this.tx((db, t) => this.adjustments.create(db, t, body));
  }
}

@ApiTags('Inventory')
@TenantApi()
@Controller('api/v1/stock-reports')
export class StockReportsController extends StockCoreController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly reports: StockReportsService,
  ) {
    super(db, entitlements);
  }

  @Get(':kind')
  @RequirePermission('stock:view')
  @ApiContract({
    summary: `Stock report (${STOCK_REPORTS.join(', ')}); format=csv downloads it (R13-28)`,
    query: stockReportQuerySchema,
    response: stockReportSchema,
  })
  async run(
    @Param('kind') kind: string,
    @ZQuery(stockReportQuerySchema) q: StockReportQuery,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!(STOCK_REPORTS as readonly string[]).includes(kind)) throw Errors.notFound('Report');
    const report = await this.tx((db, t) => this.reports.run(db, t, kind as StockReportKind, q));
    if (q.format !== 'csv') return report;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${kind}-${report.from ?? report.to ?? 'today'}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(Buffer.from(`\ufeff${this.reports.toCsv(report)}`, 'utf8'));
  }
}

@ApiTags('General stores')
@TenantApi()
@Controller('api/v1/items')
export class ItemsController extends GeneralStoresController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly items: ItemsService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('master:view')
  @ApiContract({ summary: 'General items', query: itemListQuerySchema, response: itemListSchema })
  list(@ZQuery(itemListQuerySchema) q: z.infer<typeof itemListQuerySchema>) {
    return this.tx((db) => this.items.list(db, q));
  }

  @Get(':id')
  @RequirePermission('master:view')
  @ApiContract({ summary: 'A general item', response: itemSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.items.get(db, id));
  }

  @Post()
  @RequirePermission('master:edit')
  @ApiContract({ summary: 'Add a general item', body: createItemSchema, response: itemSchema, status: 201 })
  create(@ZBody(createItemSchema) body: CreateItemInput) {
    return this.tx((db, t) => this.items.create(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('master:edit')
  @ApiContract({ summary: 'Edit or deactivate a general item', body: updateItemSchema, response: itemSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateItemSchema) body: UpdateItemInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.items.update(db, t, id, version, body));
  }
}

@ApiTags('General stores')
@TenantApi()
@Controller('api/v1/indents')
export class IndentsController extends GeneralStoresController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly indents: IndentsService,
    private readonly stores: StoresService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('master:view')
  @ApiContract({
    summary: 'Indents of a store, department or ward (those the caller can see)',
    query: indentListQuerySchema,
    response: indentListSchema,
  })
  list(@ZQuery(indentListQuerySchema) q: z.infer<typeof indentListQuerySchema>) {
    return this.tx((db) => this.indents.list(db, q));
  }

  @Get('stores')
  @RequirePermission('indent:create')
  @ApiContract({
    summary: 'Stores of a branch that take indents',
    query: storeListQuerySchema,
    response: storeListSchema,
  })
  storesFor(@ZQuery(storeListQuerySchema) q: { branchId?: string }) {
    return this.tx(async (db) => (q.branchId ? this.stores.forIndents(db, q.branchId) : { data: [] }));
  }

  @Get(':id')
  @RequirePermission('master:view')
  @ApiContract({ summary: 'An indent with its issues', response: indentSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.indents.get(db, id));
  }

  @Post()
  @RequirePermission('indent:create')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Ask a store for stock for a department or ward',
    body: indentInputSchema,
    response: indentSchema,
    status: 201,
  })
  create(@ZBody(indentInputSchema) body: IndentInput) {
    return this.tx((db, t) => this.indents.create(db, t, body));
  }

  @Post(':id/issue')
  @HttpCode(200)
  @RequirePermission('indent:issue')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Issue stock against an indent (first-expiry-first-out or a chosen batch)',
    body: issueIndentSchema,
    response: indentSchema,
  })
  issue(
    @Param('id', uuid) id: string,
    @ZBody(issueIndentSchema) body: IssueIndentInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.indents.issue(db, t, id, version, body));
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission('indent:issue')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Close the rest of an indent, or reject it when nothing was issued',
    body: closeIndentSchema,
    response: indentSchema,
  })
  close(
    @Param('id', uuid) id: string,
    @ZBody(closeIndentSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.indents.close(db, t, id, version, body.reason));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('indent:create')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Withdraw an indent nothing was issued on',
    body: closeIndentSchema,
    response: indentSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(closeIndentSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.indents.cancel(db, t, id, version, body.reason));
  }
}

@ApiTags('General stores')
@TenantApi()
@Controller('api/v1/transfers')
export class TransfersController extends StockCoreController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly transfers: TransfersService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('stock:view')
  @ApiContract({
    summary: 'Transfers into or out of a store',
    query: transferListQuerySchema,
    response: transferListSchema,
  })
  list(@ZQuery(transferListQuerySchema) q: z.infer<typeof transferListQuerySchema>) {
    return this.tx((db) => this.transfers.list(db, q));
  }

  @Get(':id')
  @RequirePermission('stock:view')
  @ApiContract({ summary: 'A transfer', response: transferSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.transfers.get(db, id));
  }

  @Post()
  @RequirePermission('stock:transfer')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Dispatch stock to another store (in transit until received)',
    body: transferInputSchema,
    response: transferSchema,
    status: 201,
  })
  dispatch(@ZBody(transferInputSchema) body: TransferInput) {
    return this.tx((db, t) => this.transfers.dispatch(db, t, body));
  }

  @Post(':id/receive')
  @HttpCode(200)
  @RequirePermission('stock:transfer')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Receive a transfer, recording any units that did not arrive with a reason',
    body: receiveTransferSchema,
    response: transferSchema,
  })
  receive(
    @Param('id', uuid) id: string,
    @ZBody(receiveTransferSchema) body: ReceiveTransferInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.transfers.receive(db, t, id, version, body));
  }
}
