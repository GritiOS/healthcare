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
  addAddendumSchema,
  AmendClinicalDocumentInput,
  amendClinicalDocumentSchema,
  clinicalDocumentHistorySchema,
  clinicalDocumentListSchema,
  clinicalDocumentSchema,
  clinicalReasonSchema,
  clinicalSettingsSchema,
  CreateClinicalDocumentInput,
  createClinicalDocumentSchema,
  patientClinicalQuerySchema,
  RecordVitalsInput,
  recordVitalsSchema,
  shareDocumentSchema,
  shareResultSchema,
  SignClinicalDocumentInput,
  signClinicalDocumentSchema,
  updateClinicalDocumentSchema,
  visitDocumentsQuerySchema,
  recordAccessInputSchema,
  sensitiveRuleInputSchema,
  sensitiveRuleListSchema,
  sensitiveRuleSchema,
  updateSensitiveRuleSchema,
} from '@hms/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { ClinicalDocumentsService } from '../application/clinical-documents.service';
import { PrescriptionsService } from '../application/prescriptions.service';
import { SensitiveRecordsService } from '../application/sensitive-records.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type Reason = { reason: string };

abstract class TenantController {
  constructor(protected readonly db: DatabaseService) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }
}

/**
 * Clinical documents (Phase 10). Documentation continues in read-only subscription states: it is clinical
 * documentation of open encounters (SUBSCRIPTION_MATRIX §3.3 exemptions).
 */
@ApiTags('Clinical documents')
@TenantApi()
@Controller('api/v1')
export class ClinicalDocumentsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly docs: ClinicalDocumentsService,
  ) {
    super(db);
  }

  @Get('clinical-settings/:branchId')
  @RequirePermission('clinical_document:view')
  @ApiContract({
    summary: 'Temperature unit and organization vital ranges for a branch',
    response: clinicalSettingsSchema,
  })
  settings(@Param('branchId', uuid) branchId: string) {
    return this.tx((db, t) => this.docs.clinicalSettings(db, t, branchId));
  }

  @Get('visits/:id/documents')
  @RequirePermission('clinical_document:view')
  @ApiContract({
    summary: 'Current clinical documents of a visit, drafts included (viewing is logged)',
    query: visitDocumentsQuerySchema,
    response: clinicalDocumentListSchema,
  })
  forVisit(@Param('id', uuid) id: string, @ZQuery(visitDocumentsQuerySchema) q: { includeClosed?: boolean }) {
    return this.tx((db, t) => this.docs.forVisit(db, t, id, q.includeClosed));
  }

  @Post('visits/:id/vitals')
  @RequirePermission('vitals:record')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Record vitals (saved signed, R10-4)',
    body: recordVitalsSchema,
    response: clinicalDocumentSchema,
    status: 201,
  })
  vitals(@Param('id', uuid) id: string, @ZBody(recordVitalsSchema) body: RecordVitalsInput) {
    return this.tx((db, t) => this.docs.recordVitals(db, t, id, body));
  }

  @Post('visits/:id/documents')
  @RequirePermission('clinical_document:write')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Start a consultation note, template note, diagnosis or prescription (draft)',
    body: createClinicalDocumentSchema,
    response: clinicalDocumentSchema,
    status: 201,
  })
  create(
    @Param('id', uuid) id: string,
    @ZBody(createClinicalDocumentSchema) body: CreateClinicalDocumentInput,
  ) {
    return this.tx((db, t) => this.docs.create(db, t, id, body));
  }

  @Get('patients/:id/clinical-documents')
  @RequirePermission('clinical_document:view')
  @ApiContract({
    summary: 'Patient chart: signed documents across visits (viewing is logged)',
    query: patientClinicalQuerySchema,
    response: clinicalDocumentListSchema,
  })
  forPatient(
    @Param('id', uuid) id: string,
    @ZQuery(patientClinicalQuerySchema) q: z.infer<typeof patientClinicalQuerySchema>,
  ) {
    return this.tx((db, t) => this.docs.forPatient(db, t, id, q));
  }

  @Get('clinical-documents/:id')
  @RequirePermission('clinical_document:view')
  @ApiContract({
    summary: 'A document with every version (viewing is logged)',
    response: clinicalDocumentHistorySchema,
  })
  get(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.docs.get(db, t, id));
  }

  @Patch('clinical-documents/:id')
  @RequirePermission('clinical_document:write')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Edit a draft (author only)',
    body: updateClinicalDocumentSchema,
    response: clinicalDocumentSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateClinicalDocumentSchema) body: { content: Record<string, unknown> },
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.docs.update(db, t, id, version, body.content));
  }

  @Post('clinical-documents/:id/sign')
  @HttpCode(200)
  @RequirePermission('clinical_document:write')
  @AllowWhenReadOnly()
  @ApiContract({
    summary:
      'Sign a draft (author only; stores a content hash). Prescriptions: registration needed, allergy matches need a reason, the number is issued',
    body: signClinicalDocumentSchema,
    response: clinicalDocumentSchema,
  })
  sign(
    @Param('id', uuid) id: string,
    @ZBody(signClinicalDocumentSchema) body: SignClinicalDocumentInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.docs.sign(db, t, id, version, body));
  }

  @Post('clinical-documents/:id/discard')
  @HttpCode(200)
  @RequirePermission('clinical_document:write')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Discard a draft (kept, marked discarded)',
    body: clinicalReasonSchema,
    response: clinicalDocumentSchema,
  })
  discard(
    @Param('id', uuid) id: string,
    @ZBody(clinicalReasonSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.docs.discard(db, t, id, version, body.reason));
  }

  @Post('clinical-documents/:id/amend')
  @RequirePermission('clinical_document:view')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Amend a signed document: a new signed version with a reason (author only)',
    body: amendClinicalDocumentSchema,
    response: clinicalDocumentSchema,
    status: 201,
  })
  amend(
    @Param('id', uuid) id: string,
    @ZBody(amendClinicalDocumentSchema) body: AmendClinicalDocumentInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.docs.amend(db, t, id, version, body));
  }

  @Post('clinical-documents/:id/addenda')
  @RequirePermission('clinical_document:write')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Add an addendum to a signed version',
    body: addAddendumSchema,
    response: clinicalDocumentSchema,
    status: 201,
  })
  addendum(@Param('id', uuid) id: string, @ZBody(addAddendumSchema) body: { text: string }) {
    return this.tx((db, t) => this.docs.addendum(db, t, id, body.text));
  }

  @Post('clinical-documents/:id/entered-in-error')
  @HttpCode(200)
  @RequirePermission('clinical_document:void')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Mark a signed document entered in error (R10-9)',
    body: clinicalReasonSchema,
    response: clinicalDocumentSchema,
  })
  enteredInError(
    @Param('id', uuid) id: string,
    @ZBody(clinicalReasonSchema) body: Reason,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.docs.enteredInError(db, t, id, version, body.reason));
  }
}

const patientPrescriptionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Signed prescriptions for readers with `prescription:view` (pharmacists included), the PDF and email sharing. */
@ApiTags('Prescriptions')
@TenantApi()
@Controller('api/v1')
export class PrescriptionsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly prescriptions: PrescriptionsService,
  ) {
    super(db);
  }

  @Get('visits/:id/prescription')
  @RequirePermission('prescription:view')
  @ApiContract({
    summary: 'The signed prescription of a visit (viewing is logged)',
    response: clinicalDocumentListSchema,
  })
  forVisit(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.prescriptions.forVisit(db, t, id));
  }

  @Get('patients/:id/prescriptions')
  @RequirePermission('prescription:view')
  @ApiContract({
    summary: 'Signed prescriptions of a patient (viewing is logged)',
    query: patientPrescriptionsQuerySchema,
    response: clinicalDocumentListSchema,
  })
  forPatient(@Param('id', uuid) id: string, @ZQuery(patientPrescriptionsQuerySchema) q: { limit: number }) {
    return this.tx((db, t) => this.prescriptions.forPatient(db, t, id, q.limit));
  }

  @Get('clinical-documents/:id/pdf')
  @RequirePermission('prescription:view')
  @ApiContract({ summary: 'Prescription PDF of a signed version (printing is logged)' })
  async pdf(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    const { bytes, fileName } = await this.tx((db, t) => this.prescriptions.pdfFor(db, t, id));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(bytes);
  }

  @Post('clinical-documents/:id/share')
  @HttpCode(202)
  @RequirePermission('prescription:view')
  @ApiContract({
    summary: "Email the signed prescription to the patient's recorded address (queued)",
    body: shareDocumentSchema,
    response: shareResultSchema,
    status: 202,
  })
  share(@Param('id', uuid) id: string, @ZBody(shareDocumentSchema) _body: { channel: 'email' }) {
    return this.tx((db, t) => this.prescriptions.share(db, t, id));
  }
}

/** R16-22: which records are sensitive, and break-glass access to them (EN-02). */
@ApiTags('Clinical documents')
@TenantApi()
@Controller('api/v1')
export class SensitiveRecordsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly sensitive: SensitiveRecordsService,
  ) {
    super(db);
  }

  @Get('sensitive-rules')
  @RequirePermission('sensitive_record:configure')
  @ApiContract({
    summary: 'Departments, templates and diagnosis codes whose records are restricted',
    response: sensitiveRuleListSchema,
  })
  list() {
    return this.tx((db) => this.sensitive.list(db));
  }

  @Post('sensitive-rules')
  @RequirePermission('sensitive_record:configure')
  @ApiContract({
    summary: 'Mark a department, template or diagnosis code as sensitive (organization-wide holders)',
    body: sensitiveRuleInputSchema,
    response: sensitiveRuleSchema,
    status: 201,
  })
  create(@ZBody(sensitiveRuleInputSchema) body: z.infer<typeof sensitiveRuleInputSchema>) {
    return this.tx((db, t) => this.sensitive.create(db, t, body));
  }

  @Patch('sensitive-rules/:id')
  @RequirePermission('sensitive_record:configure')
  @ApiContract({
    summary: 'Rename or switch a sensitive rule on or off',
    body: updateSensitiveRuleSchema,
    response: sensitiveRuleSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateSensitiveRuleSchema) body: z.infer<typeof updateSensitiveRuleSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.sensitive.update(db, t, id, version, body));
  }

  @Post('patients/:id/break-glass')
  @HttpCode(200)
  @RequirePermission('clinical_document:view')
  @ApiContract({
    summary:
      "Open a patient's restricted records for an hour with a reason (break-glass; audited and reviewed)",
    body: recordAccessInputSchema,
    response: z.object({ id: z.string(), expiresAt: z.string() }),
  })
  breakGlass(@Param('id', uuid) id: string, @ZBody(recordAccessInputSchema) body: { reason: string }) {
    return this.tx((db, t) => this.sensitive.breakGlass(db, t, id, body.reason));
  }
}
