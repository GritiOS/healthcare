import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  accountingExportLogSchema,
  accountingPreviewSchema,
  accountingQuerySchema,
  bankFileLogSchema,
  bankFilePreviewSchema,
  barcodeLookupSchema,
  biometricDeviceCreatedSchema,
  biometricDeviceInputSchema,
  biometricDeviceListSchema,
  biometricDeviceSchema,
  ledgerListSchema,
  punchesInputSchema,
  punchesResultSchema,
  punchLogSchema,
  updateLedgersSchema,
  vendorBankInputSchema,
  vendorBankSchema,
  vendorPaymentInputSchema,
} from '@hms/contracts';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, Public, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { AccountingService } from '../application/accounting.service';
import { BankFilesService } from '../application/bank-files.service';
import { BarcodeService } from '../application/barcode.service';
import { DeviceGuard, DevicesService } from '../application/devices.service';
import type { DeviceRow } from '../infrastructure/schema';

const uuid = new ParseUUIDPipe({ errorHttpStatusCode: 404 });
type In<T extends z.ZodType> = z.infer<T>;
const barcodeQuerySchema = z.object({ code: z.string().trim().min(1).max(60) });
const file = (res: Response, contentType: string, fileName: string, body: string) => {
  res.setHeader('Content-Type', `${contentType}; charset=utf-8`);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  return body;
};

abstract class TenantController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>, feature?: string) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      if (feature) await this.entitlements.assertFeature(db, tenantId, feature);
      return fn(db, tenantId);
    });
  }
}

/** R16-50 accounting export (organization-wide `accounting:export`). */
@ApiTags('Accounting export')
@TenantApi()
@AllowWhenReadOnly()
@Controller('api/v1/accounting')
export class AccountingController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly accounting: AccountingService,
  ) {
    super(db, entitlements);
  }

  @Get('ledgers')
  @RequirePermission('accounting:export')
  @ApiContract({
    summary: 'Ledger names used by the export (the defaults where none is saved)',
    response: ledgerListSchema,
  })
  ledgers() {
    return this.tx((db) => this.accounting.ledgers(db));
  }

  @Put('ledgers')
  @RequirePermission('accounting:export')
  @ApiContract({ summary: 'Set ledger names', body: updateLedgersSchema, response: ledgerListSchema })
  saveLedgers(@ZBody(updateLedgersSchema) body: In<typeof updateLedgersSchema>) {
    return this.tx((db, t) => this.accounting.saveLedgers(db, t, body.ledgers));
  }

  @Get('preview')
  @RequirePermission('accounting:export')
  @ApiContract({
    summary: 'Vouchers of the period by type, and earlier exports of it',
    query: accountingQuerySchema,
    response: accountingPreviewSchema,
  })
  preview(@ZQuery(accountingQuerySchema) q: In<typeof accountingQuerySchema>) {
    return this.tx((db, t) => this.accounting.preview(db, t, q));
  }

  @Get('export')
  @RequirePermission('accounting:export')
  @ApiContract({
    summary: 'The day books as a CSV journal or Tally XML (OP-01: nothing is changed; the export is logged)',
    query: accountingQuerySchema,
  })
  async export(
    @ZQuery(accountingQuerySchema) q: In<typeof accountingQuerySchema>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const f = await this.tx((db, t) => this.accounting.export(db, t, q));
    return file(res, f.contentType, f.fileName, f.body);
  }

  @Get('exports')
  @RequirePermission('accounting:export')
  @ApiContract({ summary: 'Exports made', response: accountingExportLogSchema })
  log() {
    return this.tx((db) => this.accounting.log(db));
  }
}

/** R16-51 bank payment files (organization-wide `bank_file:export`). */
@ApiTags('Bank files')
@TenantApi()
@AllowWhenReadOnly()
@Controller('api/v1')
export class BankFilesController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly bank: BankFilesService,
  ) {
    super(db, entitlements);
  }

  @Get('payroll-runs/:id/bank-file/preview')
  @RequirePermission('bank_file:export')
  @ApiContract({
    summary: 'Payees of an approved payroll run (account last four digits), and who has no bank details',
    response: bankFilePreviewSchema,
  })
  payrollPreview(@Param('id', uuid) id: string) {
    return this.tx((db) => this.bank.payrollPreview(db, id), 'module.hr');
  }

  @Get('payroll-runs/:id/bank-file')
  @RequirePermission('bank_file:export')
  @ApiContract({ summary: 'Bulk-payment CSV of an approved payroll run (logged and audited)' })
  async payrollFile(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.tx((db, t) => this.bank.payrollFile(db, t, id), 'module.hr');
    return file(res, 'text/csv', f.fileName, f.body);
  }

  @Post('bank-files/vendor/preview')
  @HttpCode(200)
  @RequirePermission('bank_file:export')
  @ApiContract({
    summary: 'Payees of the chosen goods receipts, one per vendor',
    body: vendorPaymentInputSchema,
    response: bankFilePreviewSchema,
  })
  vendorPreview(@ZBody(vendorPaymentInputSchema) body: In<typeof vendorPaymentInputSchema>) {
    return this.tx((db) => this.bank.vendorPreview(db, body.goodsReceiptIds));
  }

  @Post('bank-files/vendor')
  @HttpCode(200)
  @RequirePermission('bank_file:export')
  @ApiContract({
    summary: 'Bulk-payment CSV of the chosen goods receipts (logged and audited)',
    body: vendorPaymentInputSchema,
  })
  async vendorFile(
    @ZBody(vendorPaymentInputSchema) body: In<typeof vendorPaymentInputSchema>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const f = await this.tx((db, t) => this.bank.vendorFile(db, t, body.goodsReceiptIds));
    return file(res, 'text/csv', f.fileName, f.body);
  }

  @Get('bank-files')
  @RequirePermission('bank_file:export')
  @ApiContract({ summary: 'Bank files made', response: bankFileLogSchema })
  log() {
    return this.tx((db) => this.bank.log(db));
  }

  @Get('vendors/:id/bank')
  @RequirePermission('bank_file:export')
  @ApiContract({
    summary: 'The vendor’s bank account (last four digits) and IFSC',
    response: vendorBankSchema,
  })
  vendorBank(@Param('id', uuid) id: string) {
    return this.tx((db) => this.bank.vendorBank(db, id));
  }

  @Put('vendors/:id/bank')
  @RequirePermission('bank_file:export')
  @ApiContract({
    summary: 'Set the vendor’s bank account (stored encrypted) and IFSC',
    body: vendorBankInputSchema,
    response: vendorBankSchema,
  })
  saveVendorBank(
    @Param('id', uuid) id: string,
    @ZBody(vendorBankInputSchema) body: In<typeof vendorBankInputSchema>,
  ) {
    return this.tx((db, t) => this.bank.saveVendorBank(db, t, id, body));
  }
}

/** R16-52 biometric devices (`biometric_device:manage`, needs `feature.module.hr`). */
@ApiTags('Biometric devices')
@TenantApi()
@Controller('api/v1/biometric-devices')
export class DevicesController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly devices: DevicesService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('biometric_device:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Attendance devices', response: biometricDeviceListSchema })
  list() {
    return this.tx((db, t) => this.devices.list(db, t), 'module.hr');
  }

  @Post()
  @RequirePermission('biometric_device:manage')
  @ApiContract({
    summary: 'Register a device; its key is shown once',
    body: biometricDeviceInputSchema,
    response: biometricDeviceCreatedSchema,
    status: 201,
  })
  create(@ZBody(biometricDeviceInputSchema) body: In<typeof biometricDeviceInputSchema>) {
    return this.tx((db, t) => this.devices.create(db, t, body), 'module.hr');
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('biometric_device:manage')
  @ApiContract({ summary: 'Stop accepting punches from a device', response: biometricDeviceSchema })
  deactivate(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.devices.setActive(db, t, id, false), 'module.hr');
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('biometric_device:manage')
  @ApiContract({ summary: 'Accept punches from a device again', response: biometricDeviceSchema })
  activate(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.devices.setActive(db, t, id, true), 'module.hr');
  }

  @Get(':id/punches')
  @RequirePermission('biometric_device:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Punches received from the device (accepted, refused with the reason, repeated)',
    response: punchLogSchema,
  })
  punches(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.devices.punchLog(db, t, id), 'module.hr');
  }
}

/** The device endpoint: punches pushed with the device's key. */
@ApiTags('Biometric devices')
@ApiBearerAuth()
@Public()
@UseGuards(DeviceGuard)
@Controller('api/device/v1')
export class DevicePushController {
  constructor(private readonly devices: DevicesService) {}

  @Post('punches')
  @HttpCode(200)
  @ApiContract({
    summary: 'Punches from the device (OP-02: outside employment refused and logged)',
    body: punchesInputSchema,
    response: punchesResultSchema,
  })
  push(
    @Req() req: Request & { device?: DeviceRow },
    @ZBody(punchesInputSchema) body: In<typeof punchesInputSchema>,
  ) {
    return this.devices.punches(req.device!, body.punches);
  }
}

/** R16-53 what a scanned barcode is in a store. */
@ApiTags('Barcode scanning')
@TenantApi()
@AllowWhenReadOnly()
@Controller('api/v1/stores')
export class BarcodeController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly barcodes: BarcodeService,
  ) {
    super(db, entitlements);
  }

  @Get(':id/barcode')
  @RequirePermission('stock:view')
  @ApiContract({
    summary: 'A medicine by its barcode (with the batch to use first) or a batch by its number',
    query: barcodeQuerySchema,
    response: barcodeLookupSchema,
  })
  lookup(@Param('id', uuid) id: string, @ZQuery(barcodeQuerySchema) q: In<typeof barcodeQuerySchema>) {
    return this.tx((db) => this.barcodes.lookup(db, id, q.code));
  }
}
