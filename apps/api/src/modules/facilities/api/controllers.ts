import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  assetDetailSchema,
  assetListQuerySchema,
  assetListSchema,
  assetSchema,
  assignHousekeepingSchema,
  cancelHousekeepingSchema,
  cancelTicketSchema,
  cancelTripSchema,
  completeTripSchema,
  condemnAssetSchema,
  createAssetSchema,
  CreateAssetInput,
  dueScheduleQuerySchema,
  housekeepingInputSchema,
  HousekeepingInput,
  housekeepingListQuerySchema,
  housekeepingListSchema,
  housekeepingTaskSchema,
  scheduleInputSchema,
  ScheduleInput,
  scheduleListSchema,
  scheduleSchema,
  startTripSchema,
  ticketInputSchema,
  TicketInput,
  ticketListQuerySchema,
  ticketListSchema,
  ticketSchema,
  tripInputSchema,
  TripInput,
  tripListQuerySchema,
  tripListSchema,
  tripSchema,
  updateAssetSchema,
  UpdateAssetInput,
  updateScheduleSchema,
  UpdateScheduleInput,
  workRecordInputSchema,
  WorkRecordInput,
} from '@hms/contracts';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { AmbulanceService } from '../application/ambulance.service';
import { AssetsService } from '../application/assets.service';
import { HousekeepingService } from '../application/housekeeping.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type Reason = { reason: string };

/** Runs in a tenant transaction after checking the stores and support-services entitlement (R15-48). */
abstract class FacilitiesController {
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

// ------------------------------------------------------------------------------------------------ assets
@ApiTags('Assets')
@TenantApi()
@Controller('api/v1/assets')
export class AssetsController extends FacilitiesController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly assets: AssetsService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('asset:view')
  @ApiContract({
    summary: 'Asset register of a branch (R15-44)',
    query: assetListQuerySchema,
    response: assetListSchema,
  })
  list(@ZQuery(assetListQuerySchema) q: z.infer<typeof assetListQuerySchema>) {
    return this.tx((db) => this.assets.list(db, q, 'asset:view'));
  }

  @Get('reportable')
  @RequirePermission('asset:report')
  @ApiContract({
    summary: 'Assets the caller can raise a breakdown ticket on',
    query: assetListQuerySchema,
    response: assetListSchema,
  })
  reportable(@ZQuery(assetListQuerySchema) q: z.infer<typeof assetListQuerySchema>) {
    return this.tx((db) => this.assets.list(db, q, 'asset:report'));
  }

  @Get('maintenance-due')
  @RequirePermission('asset:view')
  @ApiContract({
    summary: 'Preventive maintenance and calibration due or overdue (R15-45)',
    query: dueScheduleQuerySchema,
    response: scheduleListSchema,
  })
  due(@ZQuery(dueScheduleQuerySchema) q: z.infer<typeof dueScheduleQuerySchema>) {
    return this.tx((db, t) => this.assets.due(db, t, q));
  }

  @Get(':id')
  @RequirePermission('asset:view')
  @ApiContract({
    summary: 'An asset with its schedules, tickets and work history',
    response: assetDetailSchema,
  })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.assets.get(db, id));
  }

  @Post()
  @RequirePermission('asset:manage')
  @ApiContract({
    summary: 'Add an asset to the register',
    body: createAssetSchema,
    response: assetSchema,
    status: 201,
  })
  create(@ZBody(createAssetSchema) body: CreateAssetInput) {
    return this.tx((db, t) => this.assets.create(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('asset:manage')
  @ApiContract({
    summary: 'Edit an asset (location, purchase, warranty, AMC)',
    body: updateAssetSchema,
    response: assetSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateAssetSchema) body: UpdateAssetInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.assets.update(db, t, id, version, body));
  }

  @Post(':id/condemn')
  @HttpCode(200)
  @RequirePermission('asset:manage')
  @ApiContract({
    summary: 'Condemn (write off) an asset; it stays in the register',
    body: condemnAssetSchema,
    response: assetSchema,
  })
  condemn(
    @Param('id', uuid) id: string,
    @ZBody(condemnAssetSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.assets.condemn(db, t, id, version, body.reason));
  }

  @Post(':id/schedules')
  @RequirePermission('asset:manage')
  @ApiContract({
    summary: 'Add a preventive maintenance or calibration schedule',
    body: scheduleInputSchema,
    response: scheduleSchema,
    status: 201,
  })
  addSchedule(@Param('id', uuid) id: string, @ZBody(scheduleInputSchema) body: ScheduleInput) {
    return this.tx((db, t) => this.assets.addSchedule(db, t, id, body));
  }

  @Post(':id/tickets')
  @RequirePermission('asset:report')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Report a breakdown',
    body: ticketInputSchema,
    response: ticketSchema,
    status: 201,
  })
  raise(@Param('id', uuid) id: string, @ZBody(ticketInputSchema) body: TicketInput) {
    return this.tx((db, t) => this.assets.raiseTicket(db, t, id, body));
  }

  @Post(':id/work')
  @RequirePermission('asset:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Record work done: a repair resolves its ticket; maintenance moves the schedule',
    body: workRecordInputSchema,
    response: assetDetailSchema,
    status: 201,
  })
  work(@Param('id', uuid) id: string, @ZBody(workRecordInputSchema) body: WorkRecordInput) {
    return this.tx((db, t) => this.assets.recordWork(db, t, id, body));
  }
}

@ApiTags('Assets')
@TenantApi()
@Controller('api/v1/asset-schedules')
export class AssetSchedulesController extends FacilitiesController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly assets: AssetsService,
  ) {
    super(db, entitlements);
  }

  @Patch(':id')
  @RequirePermission('asset:manage')
  @ApiContract({
    summary: 'Change or stop a maintenance schedule',
    body: updateScheduleSchema,
    response: scheduleSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateScheduleSchema) body: UpdateScheduleInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.assets.updateSchedule(db, t, id, version, body));
  }
}

@ApiTags('Assets')
@TenantApi()
@Controller('api/v1/asset-tickets')
export class AssetTicketsController extends FacilitiesController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly assets: AssetsService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('asset:view')
  @ApiContract({
    summary: 'Breakdown tickets of a branch',
    query: ticketListQuerySchema,
    response: ticketListSchema,
  })
  list(@ZQuery(ticketListQuerySchema) q: z.infer<typeof ticketListQuerySchema>) {
    return this.tx((db) => this.assets.tickets(db, q));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('asset:manage')
  @ApiContract({
    summary: 'Cancel a ticket raised in error',
    body: cancelTicketSchema,
    response: ticketSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(cancelTicketSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.assets.cancelTicket(db, t, id, version, body.reason));
  }
}

// ------------------------------------------------------------------------------------------------ housekeeping
@ApiTags('Housekeeping')
@TenantApi()
@Controller('api/v1/housekeeping-tasks')
export class HousekeepingController extends FacilitiesController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly housekeeping: HousekeepingService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('housekeeping:view')
  @ApiContract({
    summary: 'Housekeeping tasks of a branch with the average turnaround (R15-46)',
    query: housekeepingListQuerySchema,
    response: housekeepingListSchema,
  })
  list(@ZQuery(housekeepingListQuerySchema) q: z.infer<typeof housekeepingListQuerySchema>) {
    return this.tx((db, t) => this.housekeeping.list(db, t, q));
  }

  @Post()
  @RequirePermission('housekeeping:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Raise an area or other housekeeping task',
    body: housekeepingInputSchema,
    response: housekeepingTaskSchema,
    status: 201,
  })
  create(@ZBody(housekeepingInputSchema) body: HousekeepingInput) {
    return this.tx((db, t) => this.housekeeping.create(db, t, body));
  }

  @Post(':id/assign')
  @HttpCode(200)
  @RequirePermission('housekeeping:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Assign a task', body: assignHousekeepingSchema, response: housekeepingTaskSchema })
  assign(
    @Param('id', uuid) id: string,
    @ZBody(assignHousekeepingSchema) body: { assignedTo: string | null },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.housekeeping.assign(db, t, id, version, body.assignedTo));
  }

  @Post(':id/start')
  @HttpCode(200)
  @RequirePermission('housekeeping:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Start a task', response: housekeepingTaskSchema })
  start(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.housekeeping.start(db, t, id, version));
  }

  @Post(':id/done')
  @HttpCode(200)
  @RequirePermission('housekeeping:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Mark a task done (a bed-cleaning task makes the bed available)',
    response: housekeepingTaskSchema,
  })
  done(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.housekeeping.done(db, t, id, version));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('housekeeping:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Cancel an area or other task',
    body: cancelHousekeepingSchema,
    response: housekeepingTaskSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(cancelHousekeepingSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.housekeeping.cancel(db, t, id, version, body.reason));
  }
}

// ------------------------------------------------------------------------------------------------ ambulance
@ApiTags('Ambulance')
@TenantApi()
@Controller('api/v1/ambulance-trips')
export class AmbulanceController extends FacilitiesController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly trips: AmbulanceService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('ambulance:view')
  @ApiContract({
    summary: 'Ambulance trips of a branch (R15-47)',
    query: tripListQuerySchema,
    response: tripListSchema,
  })
  list(@ZQuery(tripListQuerySchema) q: z.infer<typeof tripListQuerySchema>) {
    return this.tx((db, t) => this.trips.list(db, t, q));
  }

  @Get(':id')
  @RequirePermission('ambulance:view')
  @ApiContract({ summary: 'An ambulance trip', response: tripSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db) => this.trips.get(db, id));
  }

  @Post()
  @RequirePermission('ambulance:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Book an ambulance trip',
    body: tripInputSchema,
    response: tripSchema,
    status: 201,
  })
  create(@ZBody(tripInputSchema) body: TripInput) {
    return this.tx((db, t) => this.trips.create(db, t, body));
  }

  @Post(':id/start')
  @HttpCode(200)
  @RequirePermission('ambulance:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Start a trip with the odometer reading',
    body: startTripSchema,
    response: tripSchema,
  })
  start(
    @Param('id', uuid) id: string,
    @ZBody(startTripSchema) body: { startOdometer: number },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.trips.start(db, t, id, version, body.startOdometer));
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermission('ambulance:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Complete a trip with the odometer reading; charges the service on the visit',
    body: completeTripSchema,
    response: tripSchema,
  })
  complete(
    @Param('id', uuid) id: string,
    @ZBody(completeTripSchema) body: z.infer<typeof completeTripSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.trips.complete(db, t, id, version, body));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('ambulance:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Cancel a trip', body: cancelTripSchema, response: tripSchema })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(cancelTripSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.trips.cancel(db, t, id, version, body.reason));
  }
}
