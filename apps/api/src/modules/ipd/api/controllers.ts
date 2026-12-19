import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  admissionDetailSchema,
  admissionListQuerySchema,
  AdmissionListQuery,
  admissionListSchema,
  admissionRequestListQuerySchema,
  admissionRequestListSchema,
  admissionRequestSchema,
  admissionSchema,
  admitSchema,
  AdmitInput,
  allowDueSchema,
  assignBedSchema,
  bedBoardSchema,
  bedCategoryListSchema,
  bedCategorySchema,
  bedListQuerySchema,
  bedListSchema,
  bedSchema,
  billSchema,
  blockBedSchema,
  createAdmissionRequestSchema,
  CreateAdmissionRequestInput,
  createBedCategorySchema,
  CreateBedCategoryInput,
  createBedSchema,
  CreateBedInput,
  createWardSchema,
  CreateWardInput,
  initiateDischargeSchema,
  InitiateDischargeInput,
  IPD_REPORTS,
  ipdReportQuerySchema,
  IpdReportKind,
  IpdReportQuery,
  ipdReportSchema,
  issueBillSchema,
  IssueBillInput,
  postBedChargesResultSchema,
  reasonBodySchema,
  transferBedSchema,
  transferDepartmentSchema,
  transferDoctorSchema,
  updateAdmissionSchema,
  UpdateAdmissionInput,
  updateBedCategorySchema,
  UpdateBedCategoryInput,
  updateBedSchema,
  UpdateBedInput,
  updateWardSchema,
  UpdateWardInput,
  wardListQuerySchema,
  wardListSchema,
  wardSchema,
  dischargeShareListSchema,
  shareDischargeSummarySchema,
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
import { AdmissionsService } from '../application/admissions.service';
import { IpdPrintService } from '../application/ipd-print.service';
import { DischargeShareService } from '../application/discharge-share.service';
import { IpdReportsService } from '../application/ipd-reports.service';
import { WardsService } from '../application/wards.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type Reason = { reason: string };

/** Runs in a tenant transaction after checking the IPD entitlement (R14-15). */
abstract class IpdController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.entitlements.assertFeature(db, tenantId, 'module.ipd');
      return fn(db, tenantId);
    });
  }
}

function pdf(res: Response, file: { fileName: string; bytes: Buffer }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
  res.setHeader('Cache-Control', 'no-store');
  return new StreamableFile(file.bytes);
}

// ------------------------------------------------------------------------------------------------ set-up
@ApiTags('IPD')
@TenantApi()
@Controller('api/v1/bed-categories')
export class BedCategoriesController extends IpdController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly wards: WardsService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('ipd:view')
  @ApiContract({ summary: 'Bed categories (R14-1)', response: bedCategoryListSchema })
  list() {
    return this.tx((db) => this.wards.categories(db));
  }

  @Post()
  @RequirePermission('master:edit')
  @ApiContract({
    summary: 'Add a bed category priced by a service of kind bed',
    body: createBedCategorySchema,
    response: bedCategorySchema,
    status: 201,
  })
  create(@ZBody(createBedCategorySchema) body: CreateBedCategoryInput) {
    return this.tx((db, t) => this.wards.createCategory(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('master:edit')
  @ApiContract({
    summary: 'Change a bed category',
    body: updateBedCategorySchema,
    response: bedCategorySchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateBedCategorySchema) body: UpdateBedCategoryInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.wards.updateCategory(db, t, id, version, body));
  }
}

@ApiTags('IPD')
@TenantApi()
@Controller('api/v1/wards')
export class WardsController extends IpdController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly wards: WardsService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('ipd:view')
  @ApiContract({ summary: 'Wards of a branch (R14-2)', query: wardListQuerySchema, response: wardListSchema })
  list(@ZQuery(wardListQuerySchema) q: z.infer<typeof wardListQuerySchema>) {
    return this.tx((db) => this.wards.wardList(db, q.branchId));
  }

  @Post()
  @RequirePermission('ward:manage')
  @ApiContract({ summary: 'Add a ward', body: createWardSchema, response: wardSchema, status: 201 })
  create(@ZBody(createWardSchema) body: CreateWardInput) {
    return this.tx((db, t) => this.wards.createWard(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('ward:manage')
  @ApiContract({ summary: 'Rename, re-assign or close a ward', body: updateWardSchema, response: wardSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateWardSchema) body: UpdateWardInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.wards.updateWard(db, t, id, version, body));
  }
}

@ApiTags('IPD')
@TenantApi()
@Controller('api/v1/beds')
export class BedsController extends IpdController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly wards: WardsService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('ipd:view')
  @ApiContract({ summary: 'Beds of a branch', query: bedListQuerySchema, response: bedListSchema })
  list(@ZQuery(bedListQuerySchema) q: z.infer<typeof bedListQuerySchema>) {
    return this.tx((db) => this.wards.bedList(db, q));
  }

  @Get('board')
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: 'Bed board: wards with beds by status and the patient in each (R14-13)',
    query: wardListQuerySchema,
    response: bedBoardSchema,
  })
  board(@ZQuery(wardListQuerySchema) q: z.infer<typeof wardListQuerySchema>) {
    return this.tx((db) => this.wards.board(db, q.branchId));
  }

  @Post()
  @RequirePermission('ward:manage')
  @ApiContract({
    summary: 'Add a bed; counts against limit.beds (R14-2)',
    body: createBedSchema,
    response: bedSchema,
    status: 201,
  })
  create(@ZBody(createBedSchema) body: CreateBedInput) {
    return this.tx((db, t) => this.wards.createBed(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('ward:manage')
  @ApiContract({
    summary: 'Change room, category or active flag',
    body: updateBedSchema,
    response: bedSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateBedSchema) body: UpdateBedInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.wards.updateBed(db, t, id, version, body));
  }

  @Post(':id/block')
  @HttpCode(200)
  @RequirePermission('bed:housekeeping')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Block a free bed with a reason (R14-3)',
    body: blockBedSchema,
    response: bedSchema,
  })
  block(
    @Param('id', uuid) id: string,
    @ZBody(blockBedSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.wards.act(db, t, id, version, 'block', body.reason));
  }

  @Post(':id/unblock')
  @HttpCode(200)
  @RequirePermission('bed:housekeeping')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Return a blocked bed to service', response: bedSchema })
  unblock(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.wards.act(db, t, id, version, 'unblock'));
  }

  @Post(':id/clean')
  @HttpCode(200)
  @RequirePermission('bed:housekeeping')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Mark a bed cleaned after a patient left', response: bedSchema })
  clean(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.wards.act(db, t, id, version, 'clean'));
  }
}

// ------------------------------------------------------------------------------------------------ admissions
@ApiTags('IPD')
@TenantApi()
@Controller('api/v1/admission-requests')
export class AdmissionRequestsController extends IpdController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly admissions: AdmissionsService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: 'Admission requests of a branch (pending by default)',
    query: admissionRequestListQuerySchema,
    response: admissionRequestListSchema,
  })
  list(@ZQuery(admissionRequestListQuerySchema) q: z.infer<typeof admissionRequestListQuerySchema>) {
    return this.tx((db) => this.admissions.listRequests(db, q));
  }

  @Post()
  @RequirePermission('admission:request')
  @ApiContract({
    summary: 'Advise admission on a visit (R14-4)',
    body: createAdmissionRequestSchema,
    response: admissionRequestSchema,
    status: 201,
  })
  create(@ZBody(createAdmissionRequestSchema) body: CreateAdmissionRequestInput) {
    return this.tx((db, t) => this.admissions.createRequest(db, t, body));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('ipd:view')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Cancel a pending request',
    body: reasonBodySchema,
    response: admissionRequestSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(reasonBodySchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.admissions.cancelRequest(db, t, id, version, body.reason));
  }
}

@ApiTags('IPD')
@TenantApi()
@Controller('api/v1/admissions')
export class AdmissionsController extends IpdController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly admissions: AdmissionsService,
    private readonly prints: IpdPrintService,
    private readonly reports: IpdReportsService,
    private readonly shares: DischargeShareService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('ipd:view')
  @ApiContract({ summary: 'Admissions', query: admissionListQuerySchema, response: admissionListSchema })
  list(@ZQuery(admissionListQuerySchema) q: AdmissionListQuery) {
    return this.tx((db, t) => this.admissions.list(db, t, q));
  }

  @Post()
  @RequirePermission('admission:manage')
  @ApiContract({
    summary: 'Admit a patient: an ipd encounter, an IP number and optionally a bed (R14-5)',
    body: admitSchema,
    response: admissionSchema,
    status: 201,
  })
  admit(@ZBody(admitSchema) body: AdmitInput) {
    return this.tx((db, t) => this.admissions.admit(db, t, body));
  }

  @Get('reports/:kind')
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: `IPD report (${IPD_REPORTS.join(', ')}); format=csv downloads it (R14-14)`,
    query: ipdReportQuerySchema,
    response: ipdReportSchema,
  })
  async report(
    @Param('kind') kind: string,
    @ZQuery(ipdReportQuerySchema) q: IpdReportQuery,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!(IPD_REPORTS as readonly string[]).includes(kind)) throw Errors.notFound('Report');
    const report = await this.tx((db, t) => this.reports.report(db, t, kind as IpdReportKind, q));
    if (q.format !== 'csv') return report;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ipd-${kind}-${report.to ?? 'today'}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(Buffer.from(`\ufeff${this.reports.toCsv(report)}`, 'utf8'));
  }

  @Get(':id')
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: 'The inpatient chart header: admission, bed stays, events, billing and clearances',
    response: admissionDetailSchema,
  })
  get(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.admissions.detail(db, t, id));
  }

  @Patch(':id')
  @RequirePermission('admission:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Expected discharge date and attendant',
    body: updateAdmissionSchema,
    response: admissionSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateAdmissionSchema) body: UpdateAdmissionInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.admissions.update(db, t, id, version, body));
  }

  @Post(':id/bed')
  @HttpCode(200)
  @RequirePermission('admission:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Assign a bed to a patient without one',
    body: assignBedSchema,
    response: admissionSchema,
  })
  assignBed(
    @Param('id', uuid) id: string,
    @ZBody(assignBedSchema) body: { bedId: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.admissions.assignBed(db, t, id, version, body.bedId));
  }

  @Post(':id/receive')
  @HttpCode(200)
  @RequirePermission('bed:housekeeping')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'The ward received the patient: the reserved bed is occupied',
    response: admissionSchema,
  })
  receive(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.admissions.receive(db, t, id, version));
  }

  @Post(':id/transfer-bed')
  @HttpCode(200)
  @RequirePermission('admission:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Move the patient to another bed (R14-6)',
    body: transferBedSchema,
    response: admissionSchema,
  })
  transferBed(
    @Param('id', uuid) id: string,
    @ZBody(transferBedSchema) body: { bedId: string; reason: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.admissions.transferBed(db, t, id, version, body.bedId, body.reason));
  }

  @Post(':id/transfer-doctor')
  @HttpCode(200)
  @RequirePermission('admission:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Change the treating doctor',
    body: transferDoctorSchema,
    response: admissionSchema,
  })
  transferDoctor(
    @Param('id', uuid) id: string,
    @ZBody(transferDoctorSchema) body: { doctorId: string; reason: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.admissions.transferDoctor(db, t, id, version, body.doctorId, body.reason));
  }

  @Post(':id/transfer-department')
  @HttpCode(200)
  @RequirePermission('admission:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Change the department',
    body: transferDepartmentSchema,
    response: admissionSchema,
  })
  transferDepartment(
    @Param('id', uuid) id: string,
    @ZBody(transferDepartmentSchema) body: { departmentId: string; reason: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) =>
      this.admissions.transferDepartment(db, t, id, version, body.departmentId, body.reason),
    );
  }

  @Post(':id/discharge/initiate')
  @HttpCode(200)
  @RequirePermission('discharge:initiate')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Initiate the discharge with its type (R14-10)',
    body: initiateDischargeSchema,
    response: admissionSchema,
  })
  initiate(
    @Param('id', uuid) id: string,
    @ZBody(initiateDischargeSchema) body: InitiateDischargeInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.admissions.initiateDischarge(db, t, id, version, body));
  }

  @Post(':id/discharge/revoke')
  @HttpCode(200)
  @RequirePermission('discharge:initiate')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Revoke an initiated discharge',
    body: reasonBodySchema,
    response: admissionSchema,
  })
  revoke(
    @Param('id', uuid) id: string,
    @ZBody(reasonBodySchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.admissions.revokeDischarge(db, t, id, version, body.reason));
  }

  @Post(':id/discharge/allow-due')
  @HttpCode(200)
  @RequirePermission('discharge:allow_due')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Allow an unpaid balance at discharge, with a reason (R14-11)',
    body: allowDueSchema,
    response: admissionSchema,
  })
  allowDue(
    @Param('id', uuid) id: string,
    @ZBody(allowDueSchema) body: { amountMinor: number; reason: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.admissions.allowDue(db, t, id, version, body.amountMinor, body.reason));
  }

  @Post(':id/discharge/complete')
  @HttpCode(200)
  @RequirePermission('admission:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Complete the discharge once the clearances are met (R14-11, R14-12)',
    response: admissionSchema,
  })
  complete(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.admissions.complete(db, t, id, version));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('admission:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Cancel an admission without recorded care or bills (R14-12)',
    body: reasonBodySchema,
    response: admissionSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(reasonBodySchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.admissions.cancel(db, t, id, version, body.reason));
  }

  @Post(':id/bed-charges')
  @HttpCode(200)
  @RequirePermission('charge:create')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Post the bed days due so far (R14-7)', response: postBedChargesResultSchema })
  postBedCharges(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.admissions.postBedCharges(db, t, id));
  }

  @Post(':id/bills')
  @RequirePermission('bill:create')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Interim or final bill: bed days are posted, then every unbilled charge is billed (R14-9)',
    body: issueBillSchema,
    response: billSchema,
    status: 201,
  })
  issueBill(@Param('id', uuid) id: string, @ZBody(issueBillSchema) body: IssueBillInput) {
    return this.tx((db, t) => this.admissions.issueBill(db, t, id, body));
  }

  @Get(':id/admission-form')
  @RequirePermission('ipd:view')
  @ApiContract({ summary: 'Admission form PDF' })
  async form(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.tx((db, t) => this.prints.admissionForm(db, t, id)));
  }

  @Get(':id/wristband')
  @RequirePermission('ipd:view')
  @ApiContract({ summary: 'Wristband label PDF with the IP number as Code 128 (R14-13)' })
  async wristband(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.tx((db, t) => this.prints.wristband(db, t, id)));
  }

  @Get(':id/discharge-summary')
  @RequirePermission('ipd:view')
  @ApiContract({ summary: 'Discharge summary PDF' })
  async summary(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    return pdf(res, await this.tx((db, t) => this.prints.dischargeSummary(db, t, id)));
  }

  @Post(':id/discharge-summary/share')
  @HttpCode(200)
  @RequirePermission('discharge:initiate')
  @ApiContract({
    summary:
      'Send the signed discharge summary to the patient by email (PDF) and WhatsApp; also to ABDM (R16-54)',
    body: shareDischargeSummarySchema,
    response: dischargeShareListSchema,
  })
  share(
    @Param('id', uuid) id: string,
    @ZBody(shareDischargeSummarySchema) body: z.infer<typeof shareDischargeSummarySchema>,
  ) {
    return this.tx((db, t) => this.shares.share(db, t, id, body));
  }

  @Get(':id/discharge-summary/shares')
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: 'When the discharge summary was sent, how and to whom',
    response: dischargeShareListSchema,
  })
  shared(@Param('id', uuid) id: string) {
    return this.tx((db) => this.shares.list(db, id));
  }
}
