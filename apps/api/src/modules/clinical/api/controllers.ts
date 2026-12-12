import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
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
  updateClinicalDocumentSchema,
  visitDocumentsQuerySchema,
} from '@hms/contracts';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { ClinicalDocumentsService } from '../application/clinical-documents.service';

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
    summary: 'Start a consultation note or template note (draft)',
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
    summary: 'Sign a draft (author only; stores a content hash)',
    response: clinicalDocumentSchema,
  })
  sign(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    return this.tx((db, t) => this.docs.sign(db, t, id, version));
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
