import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  billListQuerySchema,
  billListSchema,
  billSchema,
  cancelBillSchema,
  cancelChargeSchema,
  chargeSchema,
  CollectPaymentInput,
  collectPaymentSchema,
  voidPaymentSchema,
} from '@hms/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { BillPrintService } from '../application/bill-print.service';
import { BillsService } from '../application/bills.service';
import { ChargesService } from '../application/charges.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type Reason = { reason: string };
const sendPdf = (res: Response, file: { bytes: Buffer; fileName: string }) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
  res.setHeader('Cache-Control', 'no-store');
  return new StreamableFile(file.bytes);
};

abstract class TenantController {
  constructor(protected readonly db: DatabaseService) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }
}

@ApiTags('Billing')
@TenantApi()
@Controller('api/v1/charges')
export class ChargesController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly charges: ChargesService,
  ) {
    super(db);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('charge:create')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Cancel an unbilled charge', body: cancelChargeSchema, response: chargeSchema })
  cancel(@Param('id', uuid) id: string, @ZBody(cancelChargeSchema) body: Reason) {
    return this.tx((db, t) => this.charges.cancel(db, t, id, body.reason));
  }
}

@ApiTags('Billing')
@TenantApi()
@Controller('api/v1/bills')
export class BillsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly bills: BillsService,
    private readonly print: BillPrintService,
  ) {
    super(db);
  }

  @Get()
  @RequirePermission('bill:view')
  @ApiContract({
    summary: 'Bills issued at a branch on a day (default today)',
    query: billListQuerySchema,
    response: billListSchema,
  })
  list(@ZQuery(billListQuerySchema) q: z.infer<typeof billListQuerySchema>) {
    return this.tx((db, t) => this.bills.list(db, t, q));
  }

  @Get(':id')
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Bill with lines, payments and receipts', response: billSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.bills.get(db, id));
  }

  @Get(':id/pdf')
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Bill PDF (printing is logged)' })
  async pdf(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    return sendPdf(res, await this.tx((db, t) => this.print.billPdf(db, t, id)));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('bill:cancel')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Cancel a bill without payments or credit notes; its charges become unbilled (R9-6, R13-5)',
    body: cancelBillSchema,
    response: billSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(cancelBillSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.bills.cancel(db, t, id, version, body.reason));
  }

  @Post(':id/payments')
  @RequirePermission('payment:collect')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Record a patient or payer payment and issue a receipt (R9-7, R13-7)',
    body: collectPaymentSchema,
    response: billSchema,
    status: 201,
  })
  collect(@Param('id', uuid) id: string, @ZBody(collectPaymentSchema) body: CollectPaymentInput) {
    return this.tx((db, t) => this.bills.collect(db, t, id, body));
  }
}

@ApiTags('Billing')
@TenantApi()
@Controller('api/v1/payments')
export class PaymentsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly bills: BillsService,
    private readonly print: BillPrintService,
  ) {
    super(db);
  }

  @Get(':id/receipt')
  @RequirePermission('bill:view')
  @ApiContract({ summary: 'Receipt PDF of a payment (printing is logged)' })
  async receipt(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    return sendPdf(res, await this.tx((db, t) => this.print.receiptPdf(db, t, id)));
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermission('bill:cancel')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Void a wrongly entered payment on the day it was received',
    body: voidPaymentSchema,
    response: billSchema,
  })
  void(@Param('id', uuid) id: string, @ZBody(voidPaymentSchema) body: Reason) {
    return this.tx((db, t) => this.bills.voidPayment(db, t, id, body.reason));
  }
}
