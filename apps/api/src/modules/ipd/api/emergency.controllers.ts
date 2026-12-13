import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  amendMlcSchema,
  AmendMlcInput,
  assignBaySchema,
  assignEmergencyDoctorSchema,
  checklistItemListSchema,
  checklistItemSchema,
  checklistQuerySchema,
  checkRecordItemSchema,
  CheckRecordItemInput,
  createChecklistItemSchema,
  CreateChecklistItemInput,
  createRecordRequestSchema,
  CreateRecordRequestInput,
  createTriageCategorySchema,
  CreateTriageCategoryInput,
  decideRecordRequestSchema,
  DecideRecordRequestInput,
  deficiencyListQuerySchema,
  DeficiencyListQuery,
  deficiencyListSchema,
  deficiencySchema,
  disposeSchema,
  DisposeInput,
  emergencyBoardQuerySchema,
  emergencyBoardSchema,
  emergencyCaseListSchema,
  emergencyCaseSchema,
  emergencyDetailSchema,
  emergencyListQuerySchema,
  EmergencyListQuery,
  emergencyStatusSchema,
  markMlcSchema,
  MarkMlcInput,
  raiseDeficiencySchema,
  RaiseDeficiencyInput,
  reasonBodySchema,
  recordFileListQuerySchema,
  RecordFileListQuery,
  recordFileListSchema,
  recordFileSchema,
  recordRequestListQuerySchema,
  RecordRequestListQuery,
  recordRequestListSchema,
  recordRequestSchema,
  registerEmergencySchema,
  RegisterEmergencyInput,
  reopenRecordFileSchema,
  resolveDeficiencySchema,
  triageCategoryListSchema,
  triageCategorySchema,
  triageSchema,
  TriageInput,
  updateChecklistItemSchema,
  UpdateChecklistItemInput,
  updateTriageCategorySchema,
  UpdateTriageCategoryInput,
} from '@hms/contracts';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, IfMatchVersion, OptionalIfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { EmergencyService } from '../application/emergency.service';
import { MedicalRecordsService } from '../application/medical-records.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type Reason = { reason: string };

abstract class GatedController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(feature: 'module.emergency' | 'module.ipd', fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.entitlements.assertFeature(db, tenantId, feature);
      return fn(db, tenantId);
    });
  }
}

// ------------------------------------------------------------------------------------------------ triage categories
@ApiTags('Emergency')
@TenantApi()
@Controller('api/v1/triage-categories')
export class TriageCategoriesController extends GatedController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly emergency: EmergencyService,
  ) {
    super(db, entitlements);
  }
  private run<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    return this.tx('module.emergency', fn);
  }

  @Get()
  @RequirePermission('emergency:view')
  @ApiContract({ summary: 'The hospital’s triage categories (R14-41)', response: triageCategoryListSchema })
  list() {
    return this.run((db) => this.emergency.categories(db));
  }

  @Post()
  @RequirePermission('triage:configure')
  @ApiContract({
    summary: 'Add a triage category',
    body: createTriageCategorySchema,
    response: triageCategorySchema,
    status: 201,
  })
  create(@ZBody(createTriageCategorySchema) body: CreateTriageCategoryInput) {
    return this.run((db, t) => this.emergency.createCategory(db, t, body));
  }

  @Patch(':id')
  @RequirePermission('triage:configure')
  @ApiContract({
    summary: 'Change a triage category',
    body: updateTriageCategorySchema,
    response: triageCategorySchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateTriageCategorySchema) body: UpdateTriageCategoryInput,
    @IfMatchVersion() version: number,
  ) {
    return this.run((db, t) => this.emergency.updateCategory(db, t, id, version, body));
  }
}

// ------------------------------------------------------------------------------------------------ emergency cases
/** ER-01: every write is allowed while the subscription is read-only. */
@ApiTags('Emergency')
@TenantApi()
@Controller('api/v1/emergency')
export class EmergencyController extends GatedController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly emergency: EmergencyService,
  ) {
    super(db, entitlements);
  }
  private run<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    return this.tx('module.emergency', fn);
  }

  @Get('board')
  @RequirePermission('emergency:view')
  @ApiContract({
    summary: 'Emergency board: open cases by triage and arrival, and the bays (R14-42)',
    query: emergencyBoardQuerySchema,
    response: emergencyBoardSchema,
  })
  board(@ZQuery(emergencyBoardQuerySchema) q: { branchId: string }) {
    return this.run((db) => this.emergency.board(db, q.branchId));
  }

  @Get('cases')
  @RequirePermission('emergency:view')
  @ApiContract({
    summary: 'Emergency cases',
    query: emergencyListQuerySchema,
    response: emergencyCaseListSchema,
  })
  list(@ZQuery(emergencyListQuerySchema) q: EmergencyListQuery) {
    return this.run((db) => this.emergency.list(db, q));
  }

  @Post('cases')
  @RequirePermission('emergency:register')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Register an emergency patient, known or unknown (never refused for limits or billing, ER-01)',
    body: registerEmergencySchema,
    response: emergencyCaseSchema,
    status: 201,
  })
  register(@ZBody(registerEmergencySchema) body: RegisterEmergencyInput) {
    return this.run((db, t) => this.emergency.register(db, t, body));
  }

  @Get('cases/:id')
  @RequirePermission('emergency:view')
  @ApiContract({
    summary: 'An emergency case with its history (MLC views audited)',
    response: emergencyDetailSchema,
  })
  detail(@Param('id', uuid) id: string) {
    return this.run((db, t) => this.emergency.detail(db, t, id));
  }

  @Post('cases/:id/triage')
  @HttpCode(200)
  @RequirePermission('triage:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Triage or re-triage (history kept)',
    body: triageSchema,
    response: emergencyCaseSchema,
  })
  triage(
    @Param('id', uuid) id: string,
    @ZBody(triageSchema) body: TriageInput,
    @IfMatchVersion() version: number,
  ) {
    return this.run((db, t) => this.emergency.triage(db, t, id, version, body));
  }

  @Post('cases/:id/bay')
  @HttpCode(200)
  @RequirePermission('emergency:register')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Put the patient in a bay, or take them out',
    body: assignBaySchema,
    response: emergencyCaseSchema,
  })
  bay(
    @Param('id', uuid) id: string,
    @ZBody(assignBaySchema) body: { bayId: string | null },
    @IfMatchVersion() version: number,
  ) {
    return this.run((db, t) => this.emergency.assignBay(db, t, id, version, body.bayId));
  }

  @Post('cases/:id/doctor')
  @HttpCode(200)
  @RequirePermission('emergency:register')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'The doctor taking the case',
    body: assignEmergencyDoctorSchema,
    response: emergencyCaseSchema,
  })
  doctor(
    @Param('id', uuid) id: string,
    @ZBody(assignEmergencyDoctorSchema) body: { doctorId: string },
    @IfMatchVersion() version: number,
  ) {
    return this.run((db, t) => this.emergency.assignDoctor(db, t, id, version, body.doctorId));
  }

  @Post('cases/:id/status')
  @HttpCode(200)
  @RequirePermission('triage:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Move along the board',
    body: emergencyStatusSchema,
    response: emergencyCaseSchema,
  })
  status(
    @Param('id', uuid) id: string,
    @ZBody(emergencyStatusSchema) body: { status: 'under_treatment' | 'awaiting_disposition' },
    @IfMatchVersion() version: number,
  ) {
    return this.run((db, t) => this.emergency.setStatus(db, t, id, version, body.status));
  }

  @Post('cases/:id/mlc')
  @HttpCode(200)
  @RequirePermission('mlc:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Mark the case medico-legal (R14-44)',
    body: markMlcSchema,
    response: emergencyCaseSchema,
  })
  markMlc(
    @Param('id', uuid) id: string,
    @ZBody(markMlcSchema) body: MarkMlcInput,
    @IfMatchVersion() version: number,
  ) {
    return this.run((db, t) => this.emergency.markMlc(db, t, id, version, body));
  }

  @Patch('cases/:id/mlc')
  @RequirePermission('mlc:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Amend MLC details, with a reason',
    body: amendMlcSchema,
    response: emergencyCaseSchema,
  })
  amendMlc(
    @Param('id', uuid) id: string,
    @ZBody(amendMlcSchema) body: AmendMlcInput,
    @IfMatchVersion() version: number,
  ) {
    return this.run((db, t) => this.emergency.amendMlc(db, t, id, version, body));
  }

  @Post('cases/:id/dispose')
  @HttpCode(200)
  @RequirePermission('emergency:dispose')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Admit, refer, discharge, record death or LAMA (R14-43)',
    body: disposeSchema,
    response: emergencyCaseSchema,
  })
  dispose(
    @Param('id', uuid) id: string,
    @ZBody(disposeSchema) body: DisposeInput,
    @IfMatchVersion() version: number,
  ) {
    return this.run((db, t) => this.emergency.dispose(db, t, id, version, body));
  }

  @Post('cases/:id/cancel')
  @HttpCode(200)
  @RequirePermission('emergency:dispose')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Cancel a case registered in error (before care is recorded)',
    body: reasonBodySchema,
    response: emergencyCaseSchema,
  })
  cancel(
    @Param('id', uuid) id: string,
    @ZBody(reasonBodySchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.run((db, t) => this.emergency.cancel(db, t, id, version, body.reason));
  }
}

// ------------------------------------------------------------------------------------------------ medical records
@ApiTags('Medical records')
@TenantApi()
@Controller('api/v1/medical-records')
export class MedicalRecordsController extends GatedController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly records: MedicalRecordsService,
  ) {
    super(db, entitlements);
  }
  private run<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    return this.tx('module.ipd', fn);
  }

  @Get('checklist')
  @RequirePermission('mrd:view')
  @ApiContract({
    summary: 'The branch’s discharged-file checklist',
    query: checklistQuerySchema,
    response: checklistItemListSchema,
  })
  checklist(@ZQuery(checklistQuerySchema) q: { branchId: string }) {
    return this.run((db) => this.records.checklist(db, q.branchId));
  }

  @Post('checklist')
  @RequirePermission('mrd:manage')
  @ApiContract({
    summary: 'Add a checklist item',
    body: createChecklistItemSchema,
    response: checklistItemSchema,
    status: 201,
  })
  addItem(@ZBody(createChecklistItemSchema) body: CreateChecklistItemInput) {
    return this.run((db, t) => this.records.createItem(db, t, body));
  }

  @Patch('checklist/:id')
  @RequirePermission('mrd:manage')
  @ApiContract({
    summary: 'Change a checklist item',
    body: updateChecklistItemSchema,
    response: checklistItemSchema,
  })
  updateItem(
    @Param('id', uuid) id: string,
    @ZBody(updateChecklistItemSchema) body: UpdateChecklistItemInput,
    @IfMatchVersion() version: number,
  ) {
    return this.run((db, t) => this.records.updateItem(db, t, id, version, body));
  }

  @Get('files')
  @RequirePermission('mrd:view')
  @ApiContract({
    summary: 'Discharged files and their review status',
    query: recordFileListQuerySchema,
    response: recordFileListSchema,
  })
  files(@ZQuery(recordFileListQuerySchema) q: RecordFileListQuery) {
    return this.run((db) => this.records.files(db, q));
  }

  @Get('files/:admissionId')
  @RequirePermission('mrd:view')
  @ApiContract({
    summary: 'A discharged file: checklist, facts and deficiencies',
    response: recordFileSchema,
  })
  file(@Param('admissionId', uuid) id: string) {
    return this.run((db) => this.records.file(db, id));
  }

  @Post('files/:admissionId/check')
  @HttpCode(200)
  @RequirePermission('mrd:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Check or uncheck an item (If-Match once the file exists)',
    body: checkRecordItemSchema,
    response: recordFileSchema,
  })
  check(
    @Param('admissionId', uuid) id: string,
    @ZBody(checkRecordItemSchema) body: CheckRecordItemInput,
    @OptionalIfMatchVersion() version: number | undefined,
  ) {
    return this.run((db, t) => this.records.check(db, t, id, version ?? null, body));
  }

  @Post('files/:admissionId/complete')
  @HttpCode(200)
  @RequirePermission('mrd:manage')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Mark the file complete', response: recordFileSchema })
  complete(@Param('admissionId', uuid) id: string, @OptionalIfMatchVersion() version: number | undefined) {
    return this.run((db, t) => this.records.complete(db, t, id, version ?? null));
  }

  @Post('files/:admissionId/reopen')
  @HttpCode(200)
  @RequirePermission('mrd:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Reopen a complete file, with a reason',
    body: reopenRecordFileSchema,
    response: recordFileSchema,
  })
  reopen(
    @Param('admissionId', uuid) id: string,
    @ZBody(reopenRecordFileSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.run((db, t) => this.records.reopen(db, t, id, version, body.reason));
  }

  @Post('files/:admissionId/deficiencies')
  @RequirePermission('mrd:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Raise a deficiency against a doctor',
    body: raiseDeficiencySchema,
    response: deficiencySchema,
    status: 201,
  })
  raise(@Param('admissionId', uuid) id: string, @ZBody(raiseDeficiencySchema) body: RaiseDeficiencyInput) {
    return this.run((db, t) => this.records.raiseDeficiency(db, t, id, body));
  }

  @Get('deficiencies')
  @RequirePermission('mrd:view')
  @ApiContract({
    summary: 'Deficiencies with ageing',
    query: deficiencyListQuerySchema,
    response: deficiencyListSchema,
  })
  deficiencies(@ZQuery(deficiencyListQuerySchema) q: DeficiencyListQuery) {
    return this.run((db) => this.records.deficiencies(db, q));
  }

  @Get('my-deficiencies')
  @RequirePermission('clinical_document:write')
  @ApiContract({
    summary: 'The signed-in doctor’s deficiencies',
    query: deficiencyListQuerySchema.omit({ doctorId: true }),
    response: deficiencyListSchema,
  })
  mine(@ZQuery(deficiencyListQuerySchema.omit({ doctorId: true })) q: Omit<DeficiencyListQuery, 'doctorId'>) {
    const me = RequestContextStore.get()?.actor?.id ?? '';
    return this.run((db) => this.records.deficiencies(db, { ...q, doctorId: me }));
  }

  @Post('deficiencies/:id/resolve')
  @HttpCode(200)
  @RequirePermission('clinical_document:write')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Resolve a deficiency (the doctor it was raised against)',
    body: resolveDeficiencySchema,
    response: deficiencySchema,
  })
  resolve(@Param('id', uuid) id: string, @ZBody(resolveDeficiencySchema) body: { note: string }) {
    return this.run((db, t) => this.records.resolveDeficiency(db, t, id, body.note));
  }

  @Get('requests')
  @RequirePermission('mrd:view')
  @ApiContract({
    summary: 'Record requests and the release log (MR-01)',
    query: recordRequestListQuerySchema,
    response: recordRequestListSchema,
  })
  requests(@ZQuery(recordRequestListQuerySchema) q: RecordRequestListQuery) {
    return this.run((db) => this.records.requests(db, q));
  }

  @Post('requests')
  @RequirePermission('record:release')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Log a record request',
    body: createRecordRequestSchema,
    response: recordRequestSchema,
    status: 201,
  })
  createRequest(@ZBody(createRecordRequestSchema) body: CreateRecordRequestInput) {
    return this.run((db, t) => this.records.createRequest(db, t, body));
  }

  @Post('requests/:id/decide')
  @HttpCode(200)
  @RequirePermission('record:release')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Release or refuse a request (once)',
    body: decideRecordRequestSchema,
    response: recordRequestSchema,
  })
  decide(@Param('id', uuid) id: string, @ZBody(decideRecordRequestSchema) body: DecideRecordRequestInput) {
    return this.run((db, t) => this.records.decide(db, t, id, body));
  }
}
