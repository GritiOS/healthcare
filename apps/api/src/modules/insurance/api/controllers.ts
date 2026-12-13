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
  cancelInsuranceSchema,
  claimListQuerySchema,
  claimListSchema,
  claimSchema,
  createClaimSchema,
  CreateClaimInput,
  createPayerSchema,
  CreatePayerInput,
  createPreauthSchema,
  CreatePreauthInput,
  decidePreauthSchema,
  DecidePreauthInput,
  enhancePreauthSchema,
  EnhancePreauthInput,
  INSURANCE_REPORTS,
  insuranceQuerySchema,
  InsuranceQueryInput,
  insuranceReportQuerySchema,
  InsuranceReportQuery,
  InsuranceReportKind,
  insuranceReportSchema,
  insuranceStepSchema,
  InsuranceStepInput,
  linkInsuranceDocumentSchema,
  LinkInsuranceDocumentInput,
  payerListQuerySchema,
  payerListSchema,
  payerSchema,
  preauthListQuerySchema,
  preauthListSchema,
  preauthSchema,
  setVisitPayerSchema,
  SetVisitPayerInput,
  settleClaimSchema,
  SettleClaimInput,
  updatePayerSchema,
  UpdatePayerInput,
  updatePreauthSchema,
  UpdatePreauthInput,
  visitInsuranceSchema,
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
import { BillsService } from '../../billing';
import { ClaimsService } from '../application/claims.service';
import { InsuranceReportsService } from '../application/insurance-reports.service';
import { PayersService } from '../application/payers.service';
import { PreauthService } from '../application/preauth.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type Reason = { reason: string };

abstract class InsuranceController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  /** Every insurance endpoint needs the module (R15-11, P15-5). */
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.entitlements.assertFeature(db, tenantId, 'module.insurance');
      return fn(db, tenantId);
    });
  }
}

// ------------------------------------------------------------------------------------------------ payers (R15-1)
@ApiTags('Insurance')
@TenantApi()
@Controller('api/v1/payers')
export class PayersController extends InsuranceController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly payers: PayersService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('master:view')
  @ApiContract({
    summary: 'Payers: insurers, TPAs, corporates and schemes',
    query: payerListQuerySchema,
    response: payerListSchema,
  })
  list(@ZQuery(payerListQuerySchema) q: z.infer<typeof payerListQuerySchema>) {
    return this.tx((db) => this.payers.list(db, q));
  }

  @Get(':id')
  @RequirePermission('master:view')
  @ApiContract({ summary: 'A payer', response: payerSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.payers.get(db, id));
  }

  @Post()
  @RequirePermission('payer:manage')
  @ApiContract({
    summary: 'Add a payer (R15-1)',
    body: createPayerSchema,
    response: payerSchema,
    status: 201,
  })
  create(@ZBody(createPayerSchema) body: CreatePayerInput) {
    return this.tx((db, t) => this.payers.create(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('payer:manage')
  @ApiContract({
    summary: 'Change a payer, its TPA or price list, or deactivate it',
    body: updatePayerSchema,
    response: payerSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updatePayerSchema) body: UpdatePayerInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.payers.update(db, t, id, version, body));
  }
}

// ------------------------------------------------------------------------------------------------ payer on the visit (R15-4)
@ApiTags('Insurance')
@TenantApi()
@Controller('api/v1/visits')
export class VisitInsuranceController extends InsuranceController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly preauths: PreauthService,
    private readonly claims: ClaimsService,
    private readonly bills: BillsService,
  ) {
    super(db, entitlements);
  }

  private describe(db: Db, id: string) {
    return this.preauths.visitInsurance(
      db,
      id,
      (d, e) => this.claims.forVisit(d, e),
      (d, e, c) => this.bills.payerCap(d, e, c),
    );
  }

  @Get(':id/insurance')
  @RequirePermission('insurance:view')
  @ApiContract({
    summary: 'Payer, coverages, approved cap, pre-authorizations and claims of a visit',
    response: visitInsuranceSchema,
  })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.describe(db, id));
  }

  @Put(':id/payer')
  @RequirePermission('preauth:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Set, change or clear the coverage the visit is billed to, with a reason (R15-4)',
    body: setVisitPayerSchema,
    response: visitInsuranceSchema,
  })
  setPayer(
    @Param('id', uuid) id: string,
    @ZBody(setVisitPayerSchema) body: SetVisitPayerInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx(async (db, t) => {
      await this.preauths.setVisitPayer(db, t, id, version, body.coverageId, body.reason);
      return this.describe(db, id);
    });
  }
}

// ------------------------------------------------------------------------------------------------ pre-authorizations (R15-5)
@ApiTags('Insurance')
@TenantApi()
@Controller('api/v1/preauthorizations')
export class PreauthorizationsController extends InsuranceController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly preauths: PreauthService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('insurance:view')
  @ApiContract({
    summary: 'Pre-authorizations of a branch',
    query: preauthListQuerySchema,
    response: preauthListSchema,
  })
  list(@ZQuery(preauthListQuerySchema) q: z.infer<typeof preauthListQuerySchema>) {
    return this.tx((db) => this.preauths.list(db, q));
  }

  @Post()
  @RequirePermission('preauth:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Start a pre-authorization for an open visit (draft)',
    body: createPreauthSchema,
    response: preauthSchema,
    status: 201,
  })
  create(@ZBody(createPreauthSchema) body: CreatePreauthInput) {
    return this.tx((db, t) => this.preauths.create(db, t, body));
  }

  @Get(':id')
  @RequirePermission('insurance:view')
  @ApiContract({ summary: 'A pre-authorization with its events and documents', response: preauthSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.preauths.get(db, id));
  }

  @Patch(':id')
  @RequirePermission('preauth:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Change a draft', body: updatePreauthSchema, response: preauthSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updatePreauthSchema) body: UpdatePreauthInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.preauths.update(db, t, id, version, body));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission('preauth:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Submit the draft, or the answer to a payer query',
    body: insuranceStepSchema,
    response: preauthSchema,
  })
  submit(
    @Param('id', uuid) id: string,
    @ZBody(insuranceStepSchema) body: InsuranceStepInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.preauths.submit(db, t, id, version, body));
  }

  @Post(':id/query')
  @HttpCode(200)
  @RequirePermission('preauth:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Record a payer query', body: insuranceQuerySchema, response: preauthSchema })
  query(
    @Param('id', uuid) id: string,
    @ZBody(insuranceQuerySchema) body: InsuranceQueryInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.preauths.query(db, t, id, version, body.note));
  }

  @Post(':id/decision')
  @HttpCode(200)
  @RequirePermission('preauth:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Record the payer’s decision: the amount approved now (0 rejects)',
    body: decidePreauthSchema,
    response: preauthSchema,
  })
  decide(
    @Param('id', uuid) id: string,
    @ZBody(decidePreauthSchema) body: DecidePreauthInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.preauths.decide(db, t, id, version, body));
  }

  @Post(':id/enhancements')
  @HttpCode(200)
  @RequirePermission('preauth:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Request an enhancement of an approved pre-authorization',
    body: enhancePreauthSchema,
    response: preauthSchema,
  })
  enhance(
    @Param('id', uuid) id: string,
    @ZBody(enhancePreauthSchema) body: EnhancePreauthInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.preauths.enhance(db, t, id, version, body));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('preauth:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Cancel a request with no approval',
    body: cancelInsuranceSchema,
    response: preauthSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(cancelInsuranceSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.preauths.cancel(db, t, id, version, body.reason));
  }

  @Post(':id/documents')
  @HttpCode(200)
  @RequirePermission('preauth:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Attach a patient document (IN-04)',
    body: linkInsuranceDocumentSchema,
    response: preauthSchema,
  })
  attach(
    @Param('id', uuid) id: string,
    @ZBody(linkInsuranceDocumentSchema) body: LinkInsuranceDocumentInput,
  ) {
    return this.tx((db, t) => this.preauths.attach(db, t, id, body.documentId));
  }
}

// ------------------------------------------------------------------------------------------------ claims (R15-7, R15-8)
@ApiTags('Insurance')
@TenantApi()
@Controller('api/v1/claims')
export class ClaimsController extends InsuranceController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly claims: ClaimsService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('insurance:view')
  @ApiContract({ summary: 'Claims of a branch', query: claimListQuerySchema, response: claimListSchema })
  list(@ZQuery(claimListQuerySchema) q: z.infer<typeof claimListQuerySchema>) {
    return this.tx((db) => this.claims.list(db, q));
  }

  @Post()
  @RequirePermission('claim:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Make a claim from the visit’s bills with an open payer share (R15-7)',
    body: createClaimSchema,
    response: claimSchema,
    status: 201,
  })
  create(@ZBody(createClaimSchema) body: CreateClaimInput) {
    return this.tx((db, t) => this.claims.create(db, t, body));
  }

  @Get(':id')
  @RequirePermission('insurance:view')
  @ApiContract({
    summary: 'A claim with its bills, settlements, events and documents',
    response: claimSchema,
  })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.claims.get(db, id));
  }

  @Post(':id/refresh')
  @HttpCode(200)
  @RequirePermission('claim:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Add bills issued since the draft was made', response: claimSchema })
  refresh(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.claims.refresh(db, t, id, version));
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission('claim:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Submit the claim, or the answer to a payer query',
    body: insuranceStepSchema,
    response: claimSchema,
  })
  submit(
    @Param('id', uuid) id: string,
    @ZBody(insuranceStepSchema) body: InsuranceStepInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.claims.submit(db, t, id, version, body));
  }

  @Post(':id/query')
  @HttpCode(200)
  @RequirePermission('claim:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Record a payer query', body: insuranceQuerySchema, response: claimSchema })
  query(
    @Param('id', uuid) id: string,
    @ZBody(insuranceQuerySchema) body: InsuranceQueryInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.claims.query(db, t, id, version, body.note));
  }

  @Post(':id/settlements')
  @HttpCode(200)
  @RequirePermission('claim:settle')
  @AllowWhenReadOnly()
  @ApiContract({
    summary:
      'Record a settlement: amount received, TDS, and a disallowed amount moved to the patient or written off',
    body: settleClaimSchema,
    response: claimSchema,
  })
  settle(
    @Param('id', uuid) id: string,
    @ZBody(settleClaimSchema) body: SettleClaimInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.claims.settle(db, t, id, version, body));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('claim:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Cancel a draft claim', body: cancelInsuranceSchema, response: claimSchema })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(cancelInsuranceSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.claims.cancel(db, t, id, version, body.reason));
  }

  @Post(':id/documents')
  @HttpCode(200)
  @RequirePermission('claim:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Attach a patient document (IN-04)',
    body: linkInsuranceDocumentSchema,
    response: claimSchema,
  })
  attach(
    @Param('id', uuid) id: string,
    @ZBody(linkInsuranceDocumentSchema) body: LinkInsuranceDocumentInput,
  ) {
    return this.tx((db, t) => this.claims.attach(db, t, id, body.documentId));
  }
}

// ------------------------------------------------------------------------------------------------ reports (R15-9)
@ApiTags('Insurance')
@TenantApi()
@Controller('api/v1/insurance-reports')
export class InsuranceReportsController extends InsuranceController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly reports: InsuranceReportsService,
  ) {
    super(db, entitlements);
  }

  @Get(':kind')
  @RequirePermission('insurance:view')
  @ApiContract({
    summary: `Insurance report (${INSURANCE_REPORTS.join(', ')}); format=csv downloads it (R15-9)`,
    query: insuranceReportQuerySchema,
    response: insuranceReportSchema,
  })
  async run(
    @Param('kind') kind: string,
    @ZQuery(insuranceReportQuerySchema) q: InsuranceReportQuery,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!(INSURANCE_REPORTS as readonly string[]).includes(kind)) throw Errors.notFound('Report');
    const report = await this.tx((db, t) => this.reports.run(db, t, kind as InsuranceReportKind, q));
    if (q.format !== 'csv') return report;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${kind}-${q.from}-${q.to}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(Buffer.from(`\ufeff${this.reports.toCsv(report)}`, 'utf8'));
  }
}
