import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  administrationSchema,
  admissionSchema,
  changeMedicationOrderSchema,
  ChangeMedicationOrderInput,
  createHandoverSchema,
  CreateHandoverInput,
  createMedicationFrequencySchema,
  CreateMedicationFrequencyInput,
  createMedicationOrdersSchema,
  CreateMedicationOrdersInput,
  createNursingNoteSchema,
  CreateNursingNoteInput,
  handoverListQuerySchema,
  handoverListSchema,
  handoverSchema,
  intakeOutputListSchema,
  intakeOutputSchema,
  issueWardSupplySchema,
  IssueWardSupplyInput,
  markErrorSchema,
  marQuerySchema,
  MarQuery,
  marSchema,
  medicationFrequencyListSchema,
  medicationFrequencySchema,
  medicationOrderListSchema,
  medicationOrderSchema,
  nursingNoteListSchema,
  nursingNoteSchema,
  recordAdministrationSchema,
  RecordAdministrationInput,
  recordIntakeOutputSchema,
  RecordIntakeOutputInput,
  returnWardSupplySchema,
  ReturnWardSupplyInput,
  stationBoardQuerySchema,
  stationBoardSchema,
  stopMedicationOrderSchema,
  updateMedicationFrequencySchema,
  UpdateMedicationFrequencyInput,
  wardSupplyListSchema,
  wardSupplyQueueQuerySchema,
  wardSupplyQueueSchema,
  wardSupplySchema,
} from '@hms/contracts';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { AdmissionsService } from '../application/admissions.service';
import { MedicationService } from '../application/medication.service';
import { NursingService } from '../application/nursing.service';
import { WardSupplyService } from '../application/ward-supply.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type Reason = { reason: string };
const changeResultSchema = z.object({ stopped: medicationOrderSchema, order: medicationOrderSchema });

/**
 * Phase 14B: nursing and inpatient medication. Everything needs the IPD module; ward supply needs pharmacy too.
 * Care continues while the subscription is read-only (R14-15): every write here is allowed then.
 */
abstract class NursingController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>, pharmacy = false) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.entitlements.assertFeature(db, tenantId, 'module.ipd');
      if (pharmacy) await this.entitlements.assertFeature(db, tenantId, 'module.pharmacy');
      return fn(db, tenantId);
    });
  }
}

// ------------------------------------------------------------------------------------------------ frequencies
@ApiTags('Nursing')
@TenantApi()
@Controller('api/v1/medication-frequencies')
export class MedicationFrequenciesController extends NursingController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly medication: MedicationService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: 'Medication frequencies and their times (R14-20)',
    response: medicationFrequencyListSchema,
  })
  list() {
    return this.tx((db) => this.medication.frequencies(db));
  }

  @Post()
  @RequirePermission('master:edit')
  @ApiContract({
    summary: 'Add a frequency',
    body: createMedicationFrequencySchema,
    response: medicationFrequencySchema,
    status: 201,
  })
  create(@ZBody(createMedicationFrequencySchema) body: CreateMedicationFrequencyInput) {
    return this.tx((db, t) => this.medication.createFrequency(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('master:edit')
  @ApiContract({
    summary: 'Change a frequency',
    body: updateMedicationFrequencySchema,
    response: medicationFrequencySchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateMedicationFrequencySchema) body: UpdateMedicationFrequencyInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.medication.updateFrequency(db, t, id, version, body));
  }
}

// ------------------------------------------------------------------------------------------------ per admission
@ApiTags('Nursing')
@TenantApi()
@Controller('api/v1/admissions')
export class AdmissionCareController extends NursingController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly medication: MedicationService,
    private readonly nursing: NursingService,
    private readonly supply: WardSupplyService,
    private readonly admissions: AdmissionsService,
  ) {
    super(db, entitlements);
  }

  @Get(':id/medication-orders')
  @RequirePermission('ipd:view')
  @ApiContract({ summary: 'Medication orders of the admission', response: medicationOrderListSchema })
  orders(@Param('id', uuid) id: string) {
    return this.tx((db) => this.medication.list(db, id));
  }

  @Post(':id/medication-orders')
  @RequirePermission('medication_order:write')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Order medicines (an order set, R14-20)',
    body: createMedicationOrdersSchema,
    response: medicationOrderListSchema,
    status: 201,
  })
  createOrders(
    @Param('id', uuid) id: string,
    @ZBody(createMedicationOrdersSchema) body: CreateMedicationOrdersInput,
  ) {
    return this.tx((db, t) => this.medication.create(db, t, id, body));
  }

  @Get(':id/mar')
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: 'Medication administration record (R14-21)',
    query: marQuerySchema,
    response: marSchema,
  })
  mar(@Param('id', uuid) id: string, @ZQuery(marQuerySchema) q: MarQuery) {
    return this.tx((db, t) => this.medication.mar(db, t, id, q));
  }

  @Post(':id/administrations')
  @RequirePermission('mar:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Record a dose: given, held, refused or omitted (NU-01)',
    body: recordAdministrationSchema,
    response: administrationSchema,
    status: 201,
  })
  administer(
    @Param('id', uuid) id: string,
    @ZBody(recordAdministrationSchema) body: RecordAdministrationInput,
  ) {
    return this.tx((db, t) => this.medication.record(db, t, id, body));
  }

  @Get(':id/intake-output')
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: 'Intake and output with the 24-hour balance (R14-23)',
    response: intakeOutputListSchema,
  })
  intakeOutput(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.nursing.intakeOutput(db, t, id));
  }

  @Post(':id/intake-output')
  @RequirePermission('nursing:chart')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Record intake or output',
    body: recordIntakeOutputSchema,
    response: intakeOutputSchema,
    status: 201,
  })
  recordIntakeOutput(
    @Param('id', uuid) id: string,
    @ZBody(recordIntakeOutputSchema) body: RecordIntakeOutputInput,
  ) {
    return this.tx((db, t) => this.nursing.recordIntakeOutput(db, t, id, body));
  }

  @Get(':id/nursing-notes')
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: 'Nursing assessment, care plan and notes (R14-23)',
    response: nursingNoteListSchema,
  })
  notes(@Param('id', uuid) id: string) {
    return this.tx((db) => this.nursing.notes(db, id));
  }

  @Post(':id/nursing-notes')
  @RequirePermission('nursing:chart')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Write a nursing note',
    body: createNursingNoteSchema,
    response: nursingNoteSchema,
    status: 201,
  })
  createNote(@Param('id', uuid) id: string, @ZBody(createNursingNoteSchema) body: CreateNursingNoteInput) {
    return this.tx((db, t) => this.nursing.createNote(db, t, id, body));
  }

  @Get(':id/ward-supplies')
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: 'Medicines supplied to the ward for the patient (R14-22)',
    response: wardSupplyListSchema,
  })
  supplies(@Param('id', uuid) id: string) {
    return this.tx((db) => this.supply.list(db, id));
  }

  @Post(':id/ward-supplies')
  @RequirePermission('ward_supply:issue')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Issue medicines against orders, first expiry first out, charged at MRP',
    body: issueWardSupplySchema,
    response: wardSupplySchema,
    status: 201,
  })
  issue(@Param('id', uuid) id: string, @ZBody(issueWardSupplySchema) body: IssueWardSupplyInput) {
    return this.tx((db, t) => this.supply.issue(db, t, id, body), true);
  }

  @Post(':id/pharmacy-clearance')
  @HttpCode(200)
  @RequirePermission('ward_supply:issue')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Pharmacy clearance: unused medicines are back (R14-25)',
    response: admissionSchema,
  })
  clear(@Param('id', uuid) id: string) {
    return this.tx(async (db, t) => this.admissions.one(db, await this.supply.clear(db, t, id)), true);
  }
}

// ------------------------------------------------------------------------------------------------ single records
@ApiTags('Nursing')
@TenantApi()
@Controller('api/v1')
export class NursingRecordsController extends NursingController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly medication: MedicationService,
    private readonly nursing: NursingService,
    private readonly supply: WardSupplyService,
  ) {
    super(db, entitlements);
  }

  @Post('medication-orders/:id/stop')
  @HttpCode(200)
  @RequirePermission('medication_order:write')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Stop a medication order',
    body: stopMedicationOrderSchema,
    response: medicationOrderSchema,
  })
  stop(@Param('id', uuid) id: string, @ZBody(stopMedicationOrderSchema) body: Reason) {
    return this.tx((db, t) => this.medication.stop(db, t, id, body.reason));
  }

  @Post('medication-orders/:id/change')
  @HttpCode(200)
  @RequirePermission('medication_order:write')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Change an order: it is stopped and a new order replaces it (NU-03)',
    body: changeMedicationOrderSchema,
    response: changeResultSchema,
  })
  change(
    @Param('id', uuid) id: string,
    @ZBody(changeMedicationOrderSchema) body: ChangeMedicationOrderInput,
  ) {
    return this.tx((db, t) => this.medication.change(db, t, id, body));
  }

  @Post('administrations/:id/error')
  @HttpCode(200)
  @RequirePermission('mar:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Mark a dose record entered in error',
    body: markErrorSchema,
    response: administrationSchema,
  })
  administrationError(@Param('id', uuid) id: string, @ZBody(markErrorSchema) body: Reason) {
    return this.tx((db, t) => this.medication.markError(db, t, id, body.reason));
  }

  @Post('intake-output/:id/error')
  @HttpCode(200)
  @RequirePermission('nursing:chart')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Mark an intake/output entry in error',
    body: markErrorSchema,
    response: intakeOutputSchema,
  })
  intakeOutputError(@Param('id', uuid) id: string, @ZBody(markErrorSchema) body: Reason) {
    return this.tx((db, t) => this.nursing.intakeOutputError(db, t, id, body.reason));
  }

  @Post('nursing-notes/:id/error')
  @HttpCode(200)
  @RequirePermission('nursing:chart')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Mark a nursing note in error',
    body: markErrorSchema,
    response: nursingNoteSchema,
  })
  noteError(@Param('id', uuid) id: string, @ZBody(markErrorSchema) body: Reason) {
    return this.tx((db, t) => this.nursing.noteError(db, t, id, body.reason));
  }

  @Get('ward-supply/queue')
  @RequirePermission('ward_supply:issue')
  @ApiContract({
    summary: 'Pharmacy work list: active orders on admitted patients',
    query: wardSupplyQueueQuerySchema,
    response: wardSupplyQueueSchema,
  })
  queue(@ZQuery(wardSupplyQueueQuerySchema) q: { branchId: string }) {
    return this.tx((db) => this.supply.queue(db, q.branchId), true);
  }

  @Post('ward-supply-lines/:id/return')
  @HttpCode(200)
  @RequirePermission('ward_supply:issue')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Return unused units of a supply line to the store (unbilled only)',
    body: returnWardSupplySchema,
    response: wardSupplySchema,
  })
  returnLine(@Param('id', uuid) id: string, @ZBody(returnWardSupplySchema) body: ReturnWardSupplyInput) {
    return this.tx((db, t) => this.supply.returnLine(db, t, id, body), true);
  }

  @Get('wards/:id/handovers')
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: 'Shift handovers of a ward',
    query: handoverListQuerySchema,
    response: handoverListSchema,
  })
  handovers(
    @Param('id', uuid) id: string,
    @ZQuery(handoverListQuerySchema) q: { from?: string; to?: string },
  ) {
    return this.tx((db) => this.nursing.handovers(db, id, q));
  }

  @Post('wards/:id/handovers')
  @RequirePermission('nursing:chart')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Write a shift handover',
    body: createHandoverSchema,
    response: handoverSchema,
    status: 201,
  })
  createHandover(@Param('id', uuid) id: string, @ZBody(createHandoverSchema) body: CreateHandoverInput) {
    return this.tx((db, t) => this.nursing.createHandover(db, t, id, body));
  }

  @Get('wards/:id/station')
  @RequirePermission('ipd:view')
  @ApiContract({
    summary: 'Nursing station board: due doses and pending collections (R14-24)',
    query: stationBoardQuerySchema,
    response: stationBoardSchema,
  })
  station(@Param('id', uuid) id: string, @ZQuery(stationBoardQuerySchema) q: { hoursAhead: number }) {
    return this.tx((db, t) => this.nursing.station(db, t, id, q.hoursAhead));
  }
}
