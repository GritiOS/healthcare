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
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  acknowledgeResultSchema,
  collectSchema,
  createModalitySchema,
  createResultSchema,
  DOCUMENT_MAX_BYTES,
  investigationDefinitionListSchema,
  investigationDefinitionSchema,
  type InvestigationKind,
  investigationResultListSchema,
  investigationResultSchema,
  investigationServiceListSchema,
  investigationServiceQuerySchema,
  investigationWorklistQuerySchema,
  investigationWorklistSchema,
  labelQuerySchema,
  modalityListSchema,
  modalityQuerySchema,
  modalityScheduleSchema,
  modalityScheduleQuerySchema,
  modalitySchema,
  orderAttachmentListSchema,
  orderAttachmentSchema,
  patientResultsQuerySchema,
  putDefinitionSchema,
  rejectSpecimenSchema,
  resultFormSchema,
  scheduleOrderSchema,
  sendOutSchema,
  serviceOrderSchema,
  shareDocumentSchema,
  shareResultSchema,
  specimenListSchema,
  specimenSchema,
  updateModalitySchema,
  updateResultSchema,
  uploadAttachmentSchema,
} from '@hms/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import type { UploadedFile as File } from '../../patients';
import { AttachmentsService } from '../application/attachments.service';
import { DefinitionsService } from '../application/definitions.service';
import { ModalitiesService } from '../application/modalities.service';
import { ProcessingService } from '../application/processing.service';
import { ReportsService } from '../application/reports.service';
import { ResultsService } from '../application/results.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
const tenant = () => RequestContextStore.requireTenantId();

abstract class TenantController {
  constructor(protected readonly db: DatabaseService) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }
}

const pdf = (res: Response, bytes: Buffer, fileName: string) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`);
  res.setHeader('Cache-Control', 'no-store');
  return new StreamableFile(bytes);
};

/** Lab and radiology definitions and modalities (R12-2, R12-11). */
@ApiTags('Diagnostics setup')
@TenantApi()
@Controller('api/v1')
export class DiagnosticsSetupController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly definitions: DefinitionsService,
    private readonly modalities: ModalitiesService,
    private readonly processing: ProcessingService,
  ) {
    super(db);
  }

  @Get('investigation-services')
  @RequirePermission('master:view')
  @ApiContract({
    summary: 'Lab and radiology services with their definition status',
    query: investigationServiceQuerySchema,
    response: investigationServiceListSchema,
  })
  services(@ZQuery(investigationServiceQuerySchema) q: { kind?: InvestigationKind }) {
    return this.tx((db) => this.definitions.listServices(db, q.kind));
  }

  @Get('services/:id/investigation-definitions')
  @RequirePermission('master:view')
  @ApiContract({ summary: 'Definition versions of a service', response: investigationDefinitionListSchema })
  versions(@Param('id', uuid) id: string) {
    return this.tx((db) => this.definitions.versions(db, id));
  }

  @Post('services/:id/investigation-definitions')
  @RequirePermission('investigation_definition:edit')
  @ApiContract({
    summary: 'Start a draft definition (from the published one or the service fields)',
    response: investigationDefinitionSchema,
    status: 201,
  })
  newDraft(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.definitions.newDraft(db, t, id));
  }

  @Put('investigation-definitions/:id')
  @RequirePermission('investigation_definition:edit')
  @ApiContract({
    summary: 'Save a draft definition',
    body: putDefinitionSchema,
    response: investigationDefinitionSchema,
  })
  put(
    @Param('id', uuid) id: string,
    @ZBody(putDefinitionSchema) body: z.infer<typeof putDefinitionSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.definitions.put(db, t, id, body.definition, version));
  }

  @Post('investigation-definitions/:id/publish')
  @HttpCode(200)
  @RequirePermission('investigation_definition:edit')
  @ApiContract({
    summary: 'Publish a draft (the previous published version is retired)',
    response: investigationDefinitionSchema,
  })
  publish(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.definitions.publish(db, t, id, version));
  }

  @Get('modalities')
  @RequirePermission('master:view')
  @ApiContract({ summary: 'Modalities', query: modalityQuerySchema, response: modalityListSchema })
  listModalities(@ZQuery(modalityQuerySchema) q: { branchId?: string }) {
    return this.tx((db) => this.modalities.list(db, q.branchId));
  }

  @Post('modalities')
  @RequirePermission('investigation_definition:edit')
  @ApiContract({
    summary: 'Create a modality',
    body: createModalitySchema,
    response: modalitySchema,
    status: 201,
  })
  createModality(@ZBody(createModalitySchema) body: z.infer<typeof createModalitySchema>) {
    return this.tx((db, t) => this.modalities.create(db, t, body));
  }

  @Patch('modalities/:id')
  @RequirePermission('investigation_definition:edit')
  @ApiContract({
    summary: 'Change or deactivate a modality',
    body: updateModalitySchema,
    response: modalitySchema,
  })
  updateModality(
    @Param('id', uuid) id: string,
    @ZBody(updateModalitySchema) body: z.infer<typeof updateModalitySchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.modalities.update(db, t, id, body, version));
  }

  @Get('modalities/:id/schedule')
  @RequirePermission('order:view')
  @ApiContract({
    summary: 'Bookings of a modality on a day',
    query: modalityScheduleQuerySchema,
    response: modalityScheduleSchema,
  })
  schedule(@Param('id', uuid) id: string, @ZQuery(modalityScheduleQuerySchema) q: { date: string }) {
    return this.tx((db, t) => this.processing.modalitySchedule(db, t, id, q.date));
  }
}

/** Laboratory processing (R12-3 to R12-9). */
@ApiTags('Laboratory')
@TenantApi()
@Controller('api/v1')
export class LabController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly processing: ProcessingService,
    private readonly results: ResultsService,
  ) {
    super(db);
  }

  @Get('lab/worklist')
  @RequirePermission('order:view')
  @ApiContract({
    summary: 'Laboratory worklist of a branch',
    query: investigationWorklistQuerySchema,
    response: investigationWorklistSchema,
  })
  worklist(@ZQuery(investigationWorklistQuerySchema) q: z.infer<typeof investigationWorklistQuerySchema>) {
    return this.tx((db, t) => this.processing.worklist(db, t, { ...q, kind: 'lab' }));
  }

  @Post('lab/collect')
  @RequirePermission('specimen:collect')
  @ApiContract({
    summary: 'Collect samples for lab orders of one visit (one specimen per sample type)',
    body: collectSchema,
    response: specimenListSchema,
    status: 201,
  })
  collect(@ZBody(collectSchema) body: z.infer<typeof collectSchema>) {
    return this.tx((db, t) => this.processing.collect(db, t, body.orderIds, body.collectedAt));
  }

  @Get('visits/:id/specimens')
  @RequirePermission('order:view')
  @ApiContract({ summary: 'Specimens of a visit', response: specimenListSchema })
  specimens(@Param('id', uuid) id: string) {
    return this.tx((db) => this.processing.forVisit(db, id));
  }

  @Get('specimens/labels')
  @RequirePermission('specimen:collect')
  @ApiContract({
    summary: 'Specimen labels (PDF, one 50 × 25 mm label per specimen)',
    query: labelQuerySchema,
  })
  async labels(@ZQuery(labelQuerySchema) q: { ids: string }, @Res({ passthrough: true }) res: Response) {
    const ids = [...new Set(q.ids.split(','))];
    for (const id of ids) uuid.transform(id, { type: 'query' });
    const bytes = await this.tx((db, t) => this.processing.labels(db, t, ids));
    return pdf(res, bytes, 'specimen-labels.pdf');
  }

  @Post('specimens/:id/receive')
  @HttpCode(200)
  @AllowWhenReadOnly()
  @RequirePermission('lab:process')
  @ApiContract({ summary: 'Receive a specimen in the laboratory (accession)', response: specimenSchema })
  receive(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.processing.receive(db, t, id, version));
  }

  @Post('specimens/:id/reject')
  @HttpCode(200)
  @AllowWhenReadOnly()
  @RequirePermission('lab:process')
  @ApiContract({
    summary: 'Reject a specimen with a reason (its orders go back to collection)',
    body: rejectSpecimenSchema,
    response: specimenSchema,
  })
  reject(
    @Param('id', uuid) id: string,
    @ZBody(rejectSpecimenSchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.processing.reject(db, t, id, version, body.reason));
  }

  @Post('lab/orders/:id/send-out')
  @HttpCode(200)
  @RequirePermission('lab:process')
  @ApiContract({
    summary: 'Send a received sample to an external laboratory',
    body: sendOutSchema,
    response: serviceOrderSchema,
  })
  sendOut(
    @Param('id', uuid) id: string,
    @ZBody(sendOutSchema) body: { externalLab: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.processing.sendOut(db, t, id, version, body.externalLab));
  }

  @Post('lab/orders/:id/results')
  @AllowWhenReadOnly()
  @RequirePermission('lab:process')
  @ApiContract({
    summary: 'Start the result of a lab order, or a correction of its released result (with a reason)',
    body: createResultSchema,
    response: investigationResultSchema,
    status: 201,
  })
  create(@Param('id', uuid) id: string, @ZBody(createResultSchema) body: z.infer<typeof createResultSchema>) {
    return this.tx((db, t) => this.results.create(db, t, 'lab', id, body.content, body.reason));
  }

  @Patch('lab/results/:id')
  @AllowWhenReadOnly()
  @RequirePermission('lab:process')
  @ApiContract({
    summary: 'Save a lab result in work',
    body: updateResultSchema,
    response: investigationResultSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateResultSchema) body: z.infer<typeof updateResultSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.results.update(db, t, 'lab', id, version, body.content));
  }

  @Post('lab/results/:id/submit')
  @HttpCode(200)
  @AllowWhenReadOnly()
  @RequirePermission('lab:process')
  @ApiContract({ summary: 'Submit a lab result for verification', response: investigationResultSchema })
  submit(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.results.submit(db, t, id, version));
  }

  @Post('lab/results/:id/verify')
  @HttpCode(200)
  @AllowWhenReadOnly()
  @RequirePermission('lab_result:verify')
  @ApiContract({ summary: 'Verify and release a lab result', response: investigationResultSchema })
  verify(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.results.release(db, t, 'lab', id, version));
  }
}

/** Radiology processing (R12-11, RD-01, RD-02). */
@ApiTags('Radiology')
@TenantApi()
@Controller('api/v1')
export class RadiologyController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly processing: ProcessingService,
    private readonly results: ResultsService,
  ) {
    super(db);
  }

  @Get('radiology/worklist')
  @RequirePermission('order:view')
  @ApiContract({
    summary: 'Radiology worklist of a branch',
    query: investigationWorklistQuerySchema,
    response: investigationWorklistSchema,
  })
  worklist(@ZQuery(investigationWorklistQuerySchema) q: z.infer<typeof investigationWorklistQuerySchema>) {
    return this.tx((db, t) => this.processing.worklist(db, t, { ...q, kind: 'radiology' }));
  }

  @Post('radiology/orders/:id/schedule')
  @HttpCode(200)
  @RequirePermission('radiology:schedule')
  @ApiContract({
    summary: 'Book a radiology order on a modality (overlaps refused; the patient is emailed)',
    body: scheduleOrderSchema,
    response: serviceOrderSchema,
  })
  schedule(
    @Param('id', uuid) id: string,
    @ZBody(scheduleOrderSchema) body: z.infer<typeof scheduleOrderSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.processing.schedule(db, t, id, version, body.modalityId, body.start));
  }

  @Post('radiology/orders/:id/start')
  @HttpCode(200)
  @AllowWhenReadOnly()
  @RequirePermission('radiology:perform')
  @ApiContract({ summary: 'Start the exam', response: serviceOrderSchema })
  start(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.processing.start(db, t, id, version));
  }

  @Post('radiology/orders/:id/reports')
  @AllowWhenReadOnly()
  @RequirePermission('radiology_report:write')
  @ApiContract({
    summary: 'Start the report of an exam, or a correction of its finalized report (with a reason)',
    body: createResultSchema,
    response: investigationResultSchema,
    status: 201,
  })
  create(@Param('id', uuid) id: string, @ZBody(createResultSchema) body: z.infer<typeof createResultSchema>) {
    return this.tx((db, t) => this.results.create(db, t, 'radiology', id, body.content, body.reason));
  }

  @Patch('radiology/reports/:id')
  @AllowWhenReadOnly()
  @RequirePermission('radiology_report:write')
  @ApiContract({
    summary: 'Save a report in work',
    body: updateResultSchema,
    response: investigationResultSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateResultSchema) body: z.infer<typeof updateResultSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.results.update(db, t, 'radiology', id, version, body.content));
  }

  @Post('radiology/reports/:id/finalize')
  @HttpCode(200)
  @AllowWhenReadOnly()
  @RequirePermission('radiology_report:write')
  @ApiContract({ summary: 'Finalize and release a report', response: investigationResultSchema })
  finalize(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.results.release(db, t, 'radiology', id, version));
  }
}

/** Reading released results, reports, critical results and attachments (RS-01, R12-7, R12-10, R12-12). */
@ApiTags('Results')
@TenantApi()
@Controller('api/v1')
export class ResultsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly results: ResultsService,
    private readonly reports: ReportsService,
    private readonly attachments: AttachmentsService,
  ) {
    super(db);
  }

  @Get('orders/:id/result-form')
  @RequirePermission('order:view')
  @ApiContract({
    summary: 'Result entry form: definition, patient, previous values and visible versions',
    response: resultFormSchema,
  })
  form(@Param('id', uuid) id: string) {
    return this.tx((db) => this.results.form(db, id));
  }

  @Get('orders/:id/results')
  @RequirePermission('result:view')
  @ApiContract({
    summary: 'Released versions of an order’s result (viewing is logged)',
    response: investigationResultListSchema,
  })
  forOrder(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.results.forOrder(db, t, id));
  }

  @Get('visits/:id/results')
  @RequirePermission('result:view')
  @ApiContract({
    summary: 'Released results of a visit (viewing is logged)',
    response: investigationResultListSchema,
  })
  forVisit(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.results.forVisit(db, t, id));
  }

  @Get('patients/:id/results')
  @RequirePermission('result:view')
  @ApiContract({
    summary: 'Released results of a patient across visits (viewing is logged)',
    query: patientResultsQuerySchema,
    response: investigationResultListSchema,
  })
  forPatient(
    @Param('id', uuid) id: string,
    @ZQuery(patientResultsQuerySchema) q: z.infer<typeof patientResultsQuerySchema>,
  ) {
    return this.tx((db, t) => this.results.forPatient(db, t, id, q));
  }

  @Get('results/critical')
  @RequirePermission('result:view')
  @ApiContract({
    summary: 'Critical results of my orders not yet acknowledged',
    response: investigationResultListSchema,
  })
  critical() {
    return this.tx((db) => this.results.criticalForMe(db));
  }

  @Post('results/:id/acknowledge')
  @HttpCode(200)
  @AllowWhenReadOnly()
  @RequirePermission('result:view')
  @ApiContract({
    summary: 'Acknowledge a critical result (clinicians)',
    body: acknowledgeResultSchema,
    response: investigationResultSchema,
  })
  acknowledge(@Param('id', uuid) id: string, @ZBody(acknowledgeResultSchema) body: { note?: string }) {
    return this.tx((db, t) => this.results.acknowledge(db, t, id, body.note));
  }

  @Get('results/:id/pdf')
  @RequirePermission('result:view')
  @ApiContract({ summary: 'Report PDF of a released version (printing is logged)' })
  async pdf(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    const { bytes, fileName } = await this.tx((db, t) => this.reports.pdfFor(db, t, id));
    return pdf(res, bytes, fileName);
  }

  @Get('visits/:id/lab-report')
  @RequirePermission('result:view')
  @ApiContract({ summary: 'Every released lab result of a visit in one PDF (printing is logged)' })
  async visitReport(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    const { bytes, fileName } = await this.tx((db, t) => this.reports.visitLabReport(db, t, id));
    return pdf(res, bytes, fileName);
  }

  @Post('results/:id/share')
  @HttpCode(202)
  @RequirePermission('result:view')
  @ApiContract({
    summary: "Email the released report to the patient's recorded address (queued)",
    body: shareDocumentSchema,
    response: shareResultSchema,
    status: 202,
  })
  share(@Param('id', uuid) id: string, @ZBody(shareDocumentSchema) _body: { channel: 'email' }) {
    return this.tx((db, t) => this.reports.share(db, t, id));
  }

  @Get('orders/:id/attachments')
  @RequirePermission('order:view')
  @ApiContract({ summary: 'Files attached to an order', response: orderAttachmentListSchema })
  listAttachments(@Param('id', uuid) id: string) {
    return this.tx((db) => this.attachments.list(db, id));
  }

  @Post('orders/:id/attachments')
  @RequirePermission('patient_document:create')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: DOCUMENT_MAX_BYTES + 1, files: 1, fields: 5 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'title'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'PDF, JPEG, PNG or WebP, at most 10 MB' },
        title: { type: 'string' },
      },
    },
  })
  @ApiContract({
    summary: 'Attach a file to a lab or radiology order (stored as a patient document)',
    response: orderAttachmentSchema,
    status: 201,
  })
  async attach(
    @Param('id', uuid) id: string,
    @ZBody(uploadAttachmentSchema) body: { title: string },
    @UploadedFile() file: File | undefined,
  ) {
    const prepared = await this.tx((db, t) => this.attachments.prepare(db, t, id, body.title, file));
    const stored = await this.attachments.store(tenant(), prepared.order.patientId, file!);
    const doc = await this.tx((db, t) => this.attachments.record(db, t, prepared, file!, stored));
    await this.attachments.countUsage(tenant(), file!.size);
    return doc;
  }
}
