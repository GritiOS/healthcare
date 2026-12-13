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
  anaesthesiaTypeListSchema,
  anaesthesiaTypeSchema,
  completeSurgerySchema,
  CompleteSurgeryInput,
  createAnaesthesiaTypeSchema,
  CreateAnaesthesiaTypeInput,
  createOtChecklistItemSchema,
  CreateOtChecklistItemInput,
  createSurgerySchema,
  CreateSurgeryInput,
  createTheatreSchema,
  CreateTheatreInput,
  issueOtSupplySchema,
  IssueOtSupplyInput,
  otChecklistItemListSchema,
  otChecklistItemSchema,
  otRegisterQuerySchema,
  otRegisterSchema,
  otSupplySchema,
  packageSchema,
  reasonBodySchema,
  returnOtSupplySchema,
  ReturnOtSupplyInput,
  scheduleSurgerySchema,
  ScheduleSurgeryInput,
  setPackageItemsSchema,
  SetPackageItemsInput,
  surgeryChecklistInputSchema,
  surgeryConsentSchema,
  surgeryDetailSchema,
  surgeryListQuerySchema,
  surgeryListSchema,
  surgeryTimesSchema,
  SurgeryTimesInput,
  theatreListQuerySchema,
  theatreListSchema,
  theatreSchema,
  updateAnaesthesiaTypeSchema,
  UpdateAnaesthesiaTypeInput,
  updateOtChecklistItemSchema,
  UpdateOtChecklistItemInput,
  updateSurgerySchema,
  UpdateSurgeryInput,
  updateTheatreSchema,
  UpdateTheatreInput,
} from '@hms/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { OtSetupService } from '../application/ot-setup.service';
import { OtSupplyService } from '../application/ot-supply.service';
import { SurgeriesService } from '../application/surgeries.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
const supplyListSchema = z.object({ data: z.array(otSupplySchema) });

/** Runs in a tenant transaction after checking the OT entitlement (R15-27). */
abstract class OtController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.entitlements.assertFeature(db, tenantId, 'module.ot');
      return fn(db, tenantId);
    });
  }
}

// ------------------------------------------------------------------------------------------------ set-up
@ApiTags('Operation theatre')
@TenantApi()
@Controller('api/v1/theatres')
export class TheatresController extends OtController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly setup: OtSetupService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('ot:view')
  @ApiContract({
    summary: 'Theatres of a branch (R15-20)',
    query: theatreListQuerySchema,
    response: theatreListSchema,
  })
  list(@ZQuery(theatreListQuerySchema) q: { branchId: string }) {
    return this.tx((db) => this.setup.theatres(db, q.branchId));
  }

  @Post()
  @RequirePermission('ot:configure')
  @ApiContract({ summary: 'Add a theatre', body: createTheatreSchema, response: theatreSchema, status: 201 })
  create(@ZBody(createTheatreSchema) body: CreateTheatreInput) {
    return this.tx((db, t) => this.setup.createTheatre(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('ot:configure')
  @ApiContract({
    summary: 'Change or deactivate a theatre',
    body: updateTheatreSchema,
    response: theatreSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateTheatreSchema) body: UpdateTheatreInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.setup.updateTheatre(db, t, id, version, body));
  }
}

@ApiTags('Operation theatre')
@TenantApi()
@Controller('api/v1/anaesthesia-types')
export class AnaesthesiaTypesController extends OtController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly setup: OtSetupService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('ot:view')
  @ApiContract({ summary: "The hospital's anaesthesia types", response: anaesthesiaTypeListSchema })
  list() {
    return this.tx((db) => this.setup.anaesthesiaTypes(db));
  }

  @Post()
  @RequirePermission('ot:configure')
  @ApiContract({
    summary: 'Add an anaesthesia type',
    body: createAnaesthesiaTypeSchema,
    response: anaesthesiaTypeSchema,
    status: 201,
  })
  create(@ZBody(createAnaesthesiaTypeSchema) body: CreateAnaesthesiaTypeInput) {
    return this.tx((db, t) => this.setup.createAnaesthesiaType(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('ot:configure')
  @ApiContract({
    summary: 'Change or deactivate an anaesthesia type',
    body: updateAnaesthesiaTypeSchema,
    response: anaesthesiaTypeSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateAnaesthesiaTypeSchema) body: UpdateAnaesthesiaTypeInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.setup.updateAnaesthesiaType(db, t, id, version, body));
  }
}

@ApiTags('Operation theatre')
@TenantApi()
@Controller('api/v1/ot-checklist-items')
export class OtChecklistItemsController extends OtController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly setup: OtSetupService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('ot:view')
  @ApiContract({ summary: 'Pre-operative checklist items (R15-23)', response: otChecklistItemListSchema })
  list() {
    return this.tx((db) => this.setup.checklist(db));
  }

  @Post()
  @RequirePermission('ot:configure')
  @ApiContract({
    summary: 'Add a checklist item, mandatory or optional',
    body: createOtChecklistItemSchema,
    response: otChecklistItemSchema,
    status: 201,
  })
  create(@ZBody(createOtChecklistItemSchema) body: CreateOtChecklistItemInput) {
    return this.tx((db, t) => this.setup.createChecklistItem(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('ot:configure')
  @ApiContract({
    summary: 'Change or deactivate a checklist item',
    body: updateOtChecklistItemSchema,
    response: otChecklistItemSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateOtChecklistItemSchema) body: UpdateOtChecklistItemInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.setup.updateChecklistItem(db, t, id, version, body));
  }
}

@ApiTags('Operation theatre')
@TenantApi()
@Controller('api/v1/packages')
export class PackagesController extends OtController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly setup: OtSetupService,
  ) {
    super(db, entitlements);
  }

  @Get(':serviceId')
  @RequirePermission('ot:view')
  @ApiContract({ summary: 'Services included in a package (R15-26)', response: packageSchema })
  get(@Param('serviceId', uuid) serviceId: string) {
    return this.tx((db) => this.setup.package(db, serviceId));
  }

  @Put(':serviceId')
  @RequirePermission('master:edit')
  @ApiContract({
    summary: 'Set the services a package includes; others are deactivated',
    body: setPackageItemsSchema,
    response: packageSchema,
  })
  set(@Param('serviceId', uuid) serviceId: string, @ZBody(setPackageItemsSchema) body: SetPackageItemsInput) {
    return this.tx((db, t) => this.setup.setPackage(db, t, serviceId, body));
  }
}

// ------------------------------------------------------------------------------------------------ surgeries
@ApiTags('Operation theatre')
@TenantApi()
@Controller('api/v1/surgeries')
export class SurgeriesController extends OtController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly surgeries: SurgeriesService,
    private readonly supplies: OtSupplyService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('ot:view')
  @ApiContract({
    summary: 'Surgeries of a branch; with date, the OT list of that day (R15-22)',
    query: surgeryListQuerySchema,
    response: surgeryListSchema,
  })
  list(@ZQuery(surgeryListQuerySchema) q: z.infer<typeof surgeryListQuerySchema>) {
    return this.tx((db, t) => this.surgeries.list(db, t, q));
  }

  @Get('register')
  @RequirePermission('ot:view')
  @ApiContract({
    summary: 'OT register for a date range; format=csv downloads it (R15-27)',
    query: otRegisterQuerySchema,
    response: otRegisterSchema,
  })
  async register(
    @ZQuery(otRegisterQuerySchema) q: z.infer<typeof otRegisterQuerySchema>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const report = await this.tx((db, t) => this.surgeries.register(db, t, q));
    if (q.format !== 'csv') return report;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ot-register-${q.from}-${q.to}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(Buffer.from(`\ufeff${this.surgeries.toCsv(report)}`, 'utf8'));
  }

  @Post()
  @RequirePermission('surgery:request')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Request a surgery on an open visit (R15-21)',
    body: createSurgerySchema,
    response: surgeryDetailSchema,
    status: 201,
  })
  create(@ZBody(createSurgerySchema) body: CreateSurgeryInput) {
    return this.tx((db, t) => this.surgeries.create(db, t, body));
  }

  @Get(':id')
  @RequirePermission('ot:view')
  @ApiContract({
    summary: 'A surgery with its checklist, notes, consumables, charges and events',
    response: surgeryDetailSchema,
  })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.surgeries.detail(db, id));
  }

  @Patch(':id')
  @RequirePermission('surgery:request')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Change a requested or booked surgery (a booking keeps its slot only if it still fits)',
    body: updateSurgerySchema,
    response: surgeryDetailSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateSurgerySchema) body: UpdateSurgeryInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.surgeries.update(db, t, id, version, body));
  }

  @Post(':id/schedule')
  @HttpCode(200)
  @RequirePermission('ot:schedule')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Book or move a surgery to a theatre and time; overlaps are refused (R15-22, OT-02)',
    body: scheduleSurgerySchema,
    response: surgeryDetailSchema,
  })
  schedule(
    @Param('id', uuid) id: string,
    @ZBody(scheduleSurgerySchema) body: ScheduleSurgeryInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.surgeries.schedule(db, t, id, version, body));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('ot:schedule')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Cancel a surgery with a reason',
    body: reasonBodySchema,
    response: surgeryDetailSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(reasonBodySchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.surgeries.cancel(db, t, id, version, body.reason));
  }

  @Post(':id/checklist')
  @HttpCode(200)
  @RequirePermission('ot:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Mark a checklist item done (R15-23)',
    body: surgeryChecklistInputSchema,
    response: surgeryDetailSchema,
  })
  check(
    @Param('id', uuid) id: string,
    @ZBody(surgeryChecklistInputSchema) body: z.infer<typeof surgeryChecklistInputSchema>,
  ) {
    return this.tx((db, t) => this.surgeries.check(db, t, id, body));
  }

  @Post(':id/consent')
  @HttpCode(200)
  @RequirePermission('ot:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: "Record that the hospital's signed consent form was obtained (P15-4)",
    body: surgeryConsentSchema,
    response: surgeryDetailSchema,
  })
  consent(
    @Param('id', uuid) id: string,
    @ZBody(surgeryConsentSchema) body: z.infer<typeof surgeryConsentSchema>,
  ) {
    return this.tx((db, t) => this.surgeries.consent(db, t, id, body));
  }

  @Post(':id/start')
  @HttpCode(200)
  @RequirePermission('ot:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Start the surgery: needs consent and every mandatory checklist item (OT-01)',
    response: surgeryDetailSchema,
  })
  start(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.surgeries.start(db, t, id, version));
  }

  @Post(':id/times')
  @HttpCode(200)
  @RequirePermission('ot:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Record intra-operative times (R15-24)',
    body: surgeryTimesSchema,
    response: surgeryDetailSchema,
  })
  times(
    @Param('id', uuid) id: string,
    @ZBody(surgeryTimesSchema) body: SurgeryTimesInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.surgeries.times(db, t, id, version, body));
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermission('ot:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Complete the surgery and post OT and package charges (R15-26)',
    body: completeSurgerySchema,
    response: surgeryDetailSchema,
  })
  complete(
    @Param('id', uuid) id: string,
    @ZBody(completeSurgerySchema) body: CompleteSurgeryInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.surgeries.complete(db, t, id, version, body));
  }

  @Get(':id/supplies')
  @RequirePermission('ot:view')
  @ApiContract({ summary: 'Consumables and implants issued to a surgery', response: supplyListSchema })
  supplyList(@Param('id', uuid) id: string) {
    return this.tx((db) => this.supplies.list(db, id));
  }

  @Post(':id/supplies')
  @RequirePermission('ot_supply:issue')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Issue consumables and implants from an OT store, charged to the visit (R15-25)',
    body: issueOtSupplySchema,
    response: otSupplySchema,
    status: 201,
  })
  issue(@Param('id', uuid) id: string, @ZBody(issueOtSupplySchema) body: IssueOtSupplyInput) {
    return this.tx((db, t) => this.supplies.issue(db, t, id, body));
  }
}

@ApiTags('Operation theatre')
@TenantApi()
@Controller('api/v1/ot-supply-lines')
export class OtSupplyLinesController extends OtController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly supplies: OtSupplyService,
  ) {
    super(db, entitlements);
  }

  @Post(':id/return')
  @HttpCode(200)
  @RequirePermission('ot_supply:issue')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Return unused units while the charge is unbilled',
    body: returnOtSupplySchema,
    response: otSupplySchema,
  })
  returnLine(@Param('id', uuid) id: string, @ZBody(returnOtSupplySchema) body: ReturnOtSupplyInput) {
    return this.tx((db, t) => this.supplies.returnLine(db, t, id, body));
  }
}
