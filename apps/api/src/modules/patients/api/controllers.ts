import {
  Controller,
  Delete,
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
  allergyStatusSchema,
  clinicalSummarySchema,
  ContactInput,
  contactInputSchema,
  consentListSchema,
  CoverageInput,
  coverageInputSchema,
  createPrivacyNoticeSchema,
  DOCUMENT_MAX_BYTES,
  documentListQuerySchema,
  duplicateCandidatesSchema,
  DuplicateCheckInput,
  duplicateCheckSchema,
  IdentifierInput,
  identifierInputSchema,
  mergePatientsSchema,
  patientDocumentSchema,
  patientMergeListSchema,
  patientMergeSchema,
  patientSchema,
  PatientSearchInput,
  patientSearchResultSchema,
  patientSearchSchema,
  privacyNoticeSchema,
  reasonBodySchema,
  RecordConsentInput,
  recordConsentSchema,
  RegisterPatientInput,
  registerPatientSchema,
  SUMMARY_KINDS,
  SUMMARY_SCHEMAS,
  summaryQuerySchema,
  SummaryKind,
  timelineQuerySchema,
  timelineSchema,
  updateContactSchema,
  updateCoverageSchema,
  UpdatePatientInput,
  updatePatientSchema,
  updatePrivacyNoticeSchema,
  UploadDocumentInput,
  uploadDocumentSchema,
  legalHoldSchema,
  archiveInputSchema,
  archiveResultSchema,
  archivedListSchema,
  recordAccessInputSchema,
  recordAccessListQuerySchema,
  recordAccessListSchema,
  recordAccessReviewInputSchema,
  recordAccessSchema,
  recordAccessStatusSchema,
  restoreInputSchema,
  retentionDueSchema,
} from '@hms/contracts';
import { sql } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditQueryService } from '../../../platform/audit';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { DatabaseService, Db } from '../../../platform/database';
import {
  ApiContract,
  Errors,
  IfMatchVersion,
  ZBody,
  ZodValidationPipe,
  ZQuery,
} from '../../../platform/http';
import { DocumentsService, UploadedFile as File } from '../application/documents.service';
import { MergeService, PatientLinkRegistry } from '../application/merge.service';
import { PatientsService } from '../application/patients.service';
import { PrivacyService } from '../application/privacy.service';
import { RecordAccessService } from '../application/record-access.service';
import { RetentionService } from '../application/retention.service';
import { SummaryService } from '../application/summary.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
const tenant = () => RequestContextStore.requireTenantId();
const kindPipe = new ZodValidationPipe(z.enum(SUMMARY_KINDS));
type Reason = { reason: string };

/** Actions that are access records rather than changes; kept in the audit log, left off the timeline. */
const ACCESS_ACTIONS = ['patient.viewed', 'patient.document_viewed'];

function parseEntry(kind: SummaryKind, mode: 'create' | 'update', body: unknown): Record<string, unknown> {
  const parsed = SUMMARY_SCHEMAS[kind][mode].safeParse(body);
  if (!parsed.success)
    throw Errors.validation(
      parsed.error.issues.map((i) => ({
        field: i.path.join('.') || 'body',
        code: i.code,
        message: i.message,
      })),
    );
  return parsed.data as Record<string, unknown>;
}

@ApiTags('Patients')
@TenantApi()
@Controller('api/v1/patients')
export class PatientsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly patients: PatientsService,
    private readonly summary: SummaryService,
    private readonly documents: DocumentsService,
    private readonly privacy: PrivacyService,
    private readonly merges: MergeService,
    private readonly auditQuery: AuditQueryService,
    private readonly links: PatientLinkRegistry,
  ) {}

  private tx<T>(
    fn: (
      db: Parameters<Parameters<DatabaseService['tenantTransaction']>[1]>[0],
      tenantId: string,
    ) => Promise<T>,
  ) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }

  @Post()
  @RequirePermission('patient:create')
  @ApiContract({
    summary: 'Register a patient (UHID issued from the numbering format; duplicates must be confirmed)',
    body: registerPatientSchema,
    response: patientSchema,
    status: 201,
  })
  register(@ZBody(registerPatientSchema) body: RegisterPatientInput) {
    return this.tx((db, t) => this.patients.register(db, t, body));
  }

  @Post('search')
  @HttpCode(200)
  @RequirePermission('patient:view')
  @ApiContract({
    summary: 'Search by UHID (also merged UHIDs), mobile, identifier or name (POST: no PHI in URLs)',
    body: patientSearchSchema,
    response: patientSearchResultSchema,
  })
  search(@ZBody(patientSearchSchema) body: PatientSearchInput) {
    return this.tx((db) => this.patients.search(db, body));
  }

  @Post('duplicate-check')
  @HttpCode(200)
  @RequirePermission('patient:view')
  @ApiContract({
    summary: 'Likely duplicates of the given details (name, birth, mobile, identifiers)',
    body: duplicateCheckSchema,
    response: duplicateCandidatesSchema,
  })
  async duplicates(@ZBody(duplicateCheckSchema) body: DuplicateCheckInput) {
    return { data: await this.tx((db) => this.patients.duplicates(db, body)) };
  }

  @Get(':id')
  @RequirePermission('patient:view')
  @ApiContract({ summary: 'Patient record (the view is logged)', response: patientSchema })
  get(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.patients.get(db, t, id));
  }

  @Patch(':id')
  @RequirePermission('patient:edit')
  @ApiContract({
    summary: 'Edit demographics; isUnknown=false completes an unknown patient',
    body: updatePatientSchema,
    response: patientSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updatePatientSchema) body: UpdatePatientInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.patients.update(db, t, id, body, version));
  }

  @Post(':id/identifiers')
  @RequirePermission('patient:edit')
  @ApiContract({
    summary: 'Add an identifier (ABHA, passport, …; Aadhaar is not stored)',
    body: identifierInputSchema,
    response: patientSchema,
    status: 201,
  })
  addIdentifier(@Param('id', uuid) id: string, @ZBody(identifierInputSchema) body: IdentifierInput) {
    return this.tx((db, t) => this.patients.addIdentifier(db, t, id, body));
  }

  @Post(':id/identifiers/:identifierId/deactivate')
  @HttpCode(200)
  @RequirePermission('patient:edit')
  @ApiContract({ summary: 'Deactivate an identifier', body: reasonBodySchema, response: patientSchema })
  deactivateIdentifier(
    @Param('id', uuid) id: string,
    @Param('identifierId', uuid) identifierId: string,
    @ZBody(reasonBodySchema) body: Reason,
  ) {
    return this.tx((db, t) => this.patients.deactivateIdentifier(db, t, id, identifierId, body.reason));
  }

  @Post(':id/contacts')
  @RequirePermission('patient:edit')
  @ApiContract({
    summary: 'Add a contact or related person',
    body: contactInputSchema,
    response: patientSchema,
    status: 201,
  })
  addContact(@Param('id', uuid) id: string, @ZBody(contactInputSchema) body: ContactInput) {
    return this.tx((db, t) => this.patients.addContact(db, t, id, body));
  }

  @Patch(':id/contacts/:contactId')
  @RequirePermission('patient:edit')
  @ApiContract({
    summary: 'Edit or deactivate a contact',
    body: updateContactSchema,
    response: patientSchema,
  })
  updateContact(
    @Param('id', uuid) id: string,
    @Param('contactId', uuid) contactId: string,
    @ZBody(updateContactSchema) body: z.infer<typeof updateContactSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.patients.updateContact(db, t, id, contactId, body, version));
  }

  @Post(':id/coverages')
  @RequirePermission('patient:edit')
  @ApiContract({
    summary: 'Add insurance coverage',
    body: coverageInputSchema,
    response: patientSchema,
    status: 201,
  })
  addCoverage(@Param('id', uuid) id: string, @ZBody(coverageInputSchema) body: CoverageInput) {
    return this.tx((db, t) => this.patients.addCoverage(db, t, id, body));
  }

  @Patch(':id/coverages/:coverageId')
  @RequirePermission('patient:edit')
  @ApiContract({
    summary: 'Edit or deactivate coverage',
    body: updateCoverageSchema,
    response: patientSchema,
  })
  updateCoverage(
    @Param('id', uuid) id: string,
    @Param('coverageId', uuid) coverageId: string,
    @ZBody(updateCoverageSchema) body: z.infer<typeof updateCoverageSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.patients.updateCoverage(db, t, id, coverageId, body, version));
  }

  // ------------------------------------------------------------------------------------------- clinical summary
  @Get(':id/summary')
  @RequirePermission('patient:view')
  @ApiContract({
    summary: 'Clinical summary: allergy status, allergies, current medications, histories',
    query: summaryQuerySchema,
    response: clinicalSummarySchema,
  })
  getSummary(@Param('id', uuid) id: string, @ZQuery(summaryQuerySchema) q: { includeErrored: boolean }) {
    return this.tx((db) => this.summary.get(db, id, q.includeErrored));
  }

  @Put(':id/summary/allergy-status')
  @RequirePermission('patient_summary:edit')
  @ApiContract({
    summary: 'Set allergy status to unknown or none known (If-Match: patient version)',
    body: allergyStatusSchema,
    response: clinicalSummarySchema,
  })
  setAllergyStatus(
    @Param('id', uuid) id: string,
    @ZBody(allergyStatusSchema) body: z.infer<typeof allergyStatusSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.summary.setAllergyStatus(db, t, id, body.allergyStatus, version));
  }

  @Post(':id/summary/:kind')
  @RequirePermission('patient_summary:edit')
  @ApiContract({
    summary: 'Add an allergy, medication or history entry (kind: allergies | medications | history)',
    body: z.union([
      SUMMARY_SCHEMAS.allergies.create,
      SUMMARY_SCHEMAS.medications.create,
      SUMMARY_SCHEMAS.history.create,
    ]),
    response: clinicalSummarySchema,
    status: 201,
  })
  addEntry(
    @Param('id', uuid) id: string,
    @Param('kind', kindPipe) kind: SummaryKind,
    @ZBody(z.unknown()) body: unknown,
  ) {
    const input = parseEntry(kind, 'create', body);
    return this.tx((db, t) => this.summary.add(db, t, id, kind, input));
  }

  @Patch(':id/summary/:kind/:entryId')
  @RequirePermission('patient_summary:edit')
  @ApiContract({
    summary: 'Correct an entry (audited)',
    body: z.union([
      SUMMARY_SCHEMAS.allergies.update,
      SUMMARY_SCHEMAS.medications.update,
      SUMMARY_SCHEMAS.history.update,
    ]),
    response: clinicalSummarySchema,
  })
  updateEntry(
    @Param('id', uuid) id: string,
    @Param('kind', kindPipe) kind: SummaryKind,
    @Param('entryId', uuid) entryId: string,
    @ZBody(z.unknown()) body: unknown,
    @IfMatchVersion() version: number,
  ) {
    const input = parseEntry(kind, 'update', body);
    return this.tx((db, t) => this.summary.update(db, t, id, kind, entryId, input, version));
  }

  @Post(':id/summary/:kind/:entryId/entered-in-error')
  @HttpCode(200)
  @RequirePermission('patient_summary:edit')
  @ApiContract({
    summary: 'Mark an entry entered in error (kept, hidden by default)',
    body: reasonBodySchema,
    response: clinicalSummarySchema,
  })
  entryInError(
    @Param('id', uuid) id: string,
    @Param('kind', kindPipe) kind: SummaryKind,
    @Param('entryId', uuid) entryId: string,
    @ZBody(reasonBodySchema) body: Reason,
  ) {
    return this.tx((db, t) => this.summary.enteredInError(db, t, id, kind, entryId, body.reason));
  }

  // --------------------------------------------------------------------------------------------------- documents
  @Get(':id/documents')
  @RequirePermission('patient:view')
  @ApiContract({
    summary: 'Documents (filtered by patients.historyVisibility)',
    query: documentListQuerySchema,
    response: z.object({ data: z.array(patientDocumentSchema) }),
  })
  listDocuments(
    @Param('id', uuid) id: string,
    @ZQuery(documentListQuerySchema) q: { includeErrored: boolean },
  ) {
    return this.tx((db, t) => this.documents.list(db, t, id, q.includeErrored));
  }

  @Post(':id/documents')
  @RequirePermission('patient_document:create')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: DOCUMENT_MAX_BYTES + 1, files: 1, fields: 10 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'branchId', 'category', 'title'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'PDF, JPEG, PNG or WebP, at most 10 MB' },
        branchId: { type: 'string', format: 'uuid' },
        category: { type: 'string' },
        title: { type: 'string' },
        documentDate: { type: 'string', format: 'date' },
        encounterId: { type: 'string', format: 'uuid', description: 'Attach to a visit of this patient' },
      },
    },
  })
  @ApiContract({
    summary: 'Upload a document (stored encrypted; type checked from the file)',
    response: patientDocumentSchema,
    status: 201,
  })
  async upload(
    @Param('id', uuid) id: string,
    @ZBody(uploadDocumentSchema) body: UploadDocumentInput,
    @UploadedFile() file: File | undefined,
  ) {
    const prepared = await this.tx((db, t) => this.documents.prepare(db, t, id, body, file));
    const stored = await this.documents.store(tenant(), id, file!);
    const doc = await this.tx((db, t) => this.documents.record(db, t, id, body, file!, prepared, stored));
    await this.documents.countUsage(tenant(), file!.size);
    return doc;
  }

  @Get(':id/documents/:documentId/content')
  @RequirePermission('patient:view')
  @ApiContract({ summary: 'Download a document (the access is logged)' })
  async download(
    @Param('id', uuid) id: string,
    @Param('documentId', uuid) documentId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const row = await this.tx((db, t) => this.documents.open(db, t, id, documentId));
    const bytes = await this.documents.read(row);
    res.setHeader('Content-Type', row.contentType);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(row.fileName)}`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(bytes);
  }

  @Post(':id/documents/:documentId/entered-in-error')
  @HttpCode(200)
  @RequirePermission('patient_document:create')
  @ApiContract({
    summary: 'Mark a document entered in error (uploader or administrator)',
    body: reasonBodySchema,
    response: patientDocumentSchema,
  })
  documentInError(
    @Param('id', uuid) id: string,
    @Param('documentId', uuid) documentId: string,
    @ZBody(reasonBodySchema) body: Reason,
  ) {
    return this.tx((db, t) => this.documents.enteredInError(db, t, id, documentId, body.reason));
  }

  // ---------------------------------------------------------------------------------------- consent, merges, timeline
  @Get(':id/consents')
  @RequirePermission('patient:view')
  @ApiContract({ summary: 'Privacy notice decisions, latest first', response: consentListSchema })
  consents(@Param('id', uuid) id: string) {
    return this.tx((db) => this.privacy.consents(db, id));
  }

  @Post(':id/consents')
  @RequirePermission('patient:edit')
  @ApiContract({
    summary: 'Record the patient’s decision on the privacy notice (append-only; never blocks treatment)',
    body: recordConsentSchema,
    response: consentListSchema,
    status: 201,
  })
  recordConsent(@Param('id', uuid) id: string, @ZBody(recordConsentSchema) body: RecordConsentInput) {
    return this.tx((db, t) => this.privacy.recordConsent(db, t, id, body));
  }

  @Post(':id/legal-hold')
  @HttpCode(200)
  @RequirePermission('mrd:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Place a legal hold: the record cannot be merged until released (R14-45)',
    body: legalHoldSchema,
    response: patientSchema,
  })
  placeLegalHold(@Param('id', uuid) id: string, @ZBody(legalHoldSchema) body: { reason: string }) {
    return this.tx((db, t) => this.patients.setLegalHold(db, t, id, true, body.reason));
  }

  @Post(':id/legal-hold/release')
  @HttpCode(200)
  @RequirePermission('mrd:manage')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Release a legal hold, with a reason',
    body: legalHoldSchema,
    response: patientSchema,
  })
  releaseLegalHold(@Param('id', uuid) id: string, @ZBody(legalHoldSchema) body: { reason: string }) {
    return this.tx((db, t) => this.patients.setLegalHold(db, t, id, false, body.reason));
  }

  @Get(':id/merges')
  @RequirePermission('patient:view')
  @ApiContract({ summary: 'Merges involving this patient', response: patientMergeListSchema })
  patientMerges(@Param('id', uuid) id: string) {
    return this.tx((db) => this.merges.forPatient(db, id));
  }

  @Get(':id/timeline')
  @RequirePermission('patient:view')
  @ApiContract({
    summary: 'Timeline of the record (including patients merged into it), newest first',
    query: timelineQuerySchema,
    response: timelineSchema,
  })
  timeline(
    @Param('id', uuid) id: string,
    @ZQuery(timelineQuerySchema) q: z.infer<typeof timelineQuerySchema>,
  ) {
    return this.tx(async (db) => {
      await this.patients.load(db, id);
      const ids = await this.merges.historyIds(db, id);
      const sets = [{ resourceType: 'patient', ids }];
      for (const src of this.links.timelineSources()) {
        const r = await db.execute<{ id: string }>(
          sql`SELECT id FROM ${sql.identifier('app')}.${sql.identifier(src.table)} WHERE patient_id IN (${sql.join(
            ids.map((x) => sql`${x}::uuid`),
            sql`, `,
          )})`,
        );
        sets.push({ resourceType: src.resourceType, ids: r.rows.map((x) => x.id) });
      }
      const page = await this.auditQuery.forResourceSets(db, sets, q, ACCESS_ACTIONS);
      return {
        data: page.data.map((e) => ({
          id: e.id,
          occurredAt: e.occurredAt,
          action: e.action,
          actorLabel: e.actorLabel,
          branchId: e.branchId,
          reason: e.reason,
          patientId: e.resourceType === 'patient' ? e.resourceId : id,
          changes: (e.changes as Record<string, unknown> | null) ?? null,
        })),
        page: page.page,
      };
    });
  }
}

@ApiTags('Patients')
@TenantApi()
@Controller('api/v1/patient-merges')
export class PatientMergesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly merges: MergeService,
  ) {}

  @Post()
  @RequirePermission('patient:merge')
  @ApiContract({
    summary: 'Merge a duplicate into the surviving patient (moves every linked record; reversible)',
    body: mergePatientsSchema,
    response: patientMergeSchema,
    status: 201,
  })
  merge(@ZBody(mergePatientsSchema) body: z.infer<typeof mergePatientsSchema>) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.merges.merge(db, tenantId, body));
  }

  @Post(':id/unmerge')
  @HttpCode(200)
  @RequirePermission('patient:merge')
  @ApiContract({
    summary: 'Undo a merge (moves exactly the moved records back)',
    body: reasonBodySchema,
    response: patientMergeSchema,
  })
  unmerge(@Param('id', uuid) id: string, @ZBody(reasonBodySchema) body: Reason) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.merges.unmerge(db, tenantId, id, body.reason));
  }
}

@ApiTags('Privacy notice')
@TenantApi()
@Controller('api/v1/privacy-notices')
export class PrivacyNoticesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly privacy: PrivacyService,
  ) {}

  @Get()
  @RequirePermission('privacy_notice:edit')
  @ApiContract({
    summary: 'All versions of the privacy notice',
    response: z.object({ data: z.array(privacyNoticeSchema) }),
  })
  list() {
    return this.db.tenantTransaction(tenant(), (db) => this.privacy.list(db));
  }

  @Get('current')
  @RequirePermission('patient:view')
  @ApiContract({
    summary: 'The published privacy notice, if any',
    response: z.object({ notice: privacyNoticeSchema.nullable() }),
  })
  current() {
    return this.db.tenantTransaction(tenant(), (db) => this.privacy.current(db));
  }

  @Post()
  @RequirePermission('privacy_notice:edit')
  @ApiContract({
    summary: 'Start a new draft version',
    body: createPrivacyNoticeSchema,
    response: privacyNoticeSchema,
    status: 201,
  })
  create(@ZBody(createPrivacyNoticeSchema) body: z.infer<typeof createPrivacyNoticeSchema>) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.privacy.create(db, tenantId, body));
  }

  @Patch(':id')
  @RequirePermission('privacy_notice:edit')
  @ApiContract({ summary: 'Edit the draft', body: updatePrivacyNoticeSchema, response: privacyNoticeSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updatePrivacyNoticeSchema) body: z.infer<typeof updatePrivacyNoticeSchema>,
    @IfMatchVersion() version: number,
  ) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.privacy.update(db, tenantId, id, body, version));
  }

  @Post(':id/publish')
  @HttpCode(200)
  @RequirePermission('privacy_notice:edit')
  @ApiContract({
    summary: 'Publish the draft (the previous version is retired)',
    response: privacyNoticeSchema,
  })
  publish(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.privacy.publish(db, tenantId, id, version));
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('privacy_notice:edit')
  @ApiContract({ summary: 'Delete the draft', status: 204 })
  async remove(@Param('id', uuid) id: string) {
    const tenantId = tenant();
    await this.db.tenantTransaction(tenantId, (db) => this.privacy.deleteDraft(db, tenantId, id));
  }
}

// ------------------------------------------------------------------------------------------------ Phase 16B
/** R16-22, R16-23: opening restricted records with a declared reason, and the privacy officer's review. */
@ApiTags('Patients')
@TenantApi()
@Controller('api/v1')
export class RecordAccessController {
  constructor(
    private readonly db: DatabaseService,
    private readonly recordAccess: RecordAccessService,
    private readonly patients: PatientsService,
  ) {}

  private tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }

  @Get('patients/:id/record-access')
  @RequirePermission('patient:view')
  @ApiContract({
    summary: "The caller's open break-glass or archived-record access to a patient",
    response: recordAccessStatusSchema,
  })
  status(@Param('id', uuid) id: string) {
    return this.tx((db) => this.recordAccess.status(db, id));
  }

  @Post('patients/:id/archived-access')
  @HttpCode(200)
  @RequirePermission('patient:view')
  @ApiContract({
    summary: 'Open an archived record for 24 hours with a reason (audited, R16-23)',
    body: recordAccessInputSchema,
    response: z.object({ id: z.string(), expiresAt: z.string() }),
  })
  openArchived(@Param('id', uuid) id: string, @ZBody(recordAccessInputSchema) body: { reason: string }) {
    return this.tx((db, t) => this.recordAccess.request(db, t, id, 'archived', body.reason));
  }

  @Get('record-access')
  @RequirePermission('privacy:review')
  @ApiContract({
    summary: 'Break-glass and archived-record access for review (organization-wide privacy officers)',
    query: recordAccessListQuerySchema,
    response: recordAccessListSchema,
  })
  list(@ZQuery(recordAccessListQuerySchema) q: z.infer<typeof recordAccessListQuerySchema>) {
    return this.tx((db) => this.recordAccess.list(db, q));
  }

  @Post('record-access/:id/review')
  @HttpCode(200)
  @RequirePermission('privacy:review')
  @ApiContract({
    summary: 'Record the review of an access: appropriate or inappropriate, once',
    body: recordAccessReviewInputSchema,
    response: recordAccessSchema,
  })
  review(
    @Param('id', uuid) id: string,
    @ZBody(recordAccessReviewInputSchema) body: z.infer<typeof recordAccessReviewInputSchema>,
  ) {
    return this.tx((db, t) => this.recordAccess.review(db, t, id, body));
  }
}

/** R16-23: records past their retention period, archiving and restoring (EN-03: nothing is deleted). */
@ApiTags('Patients')
@TenantApi()
@Controller('api/v1/retention')
export class RetentionController {
  constructor(
    private readonly db: DatabaseService,
    private readonly retention: RetentionService,
  ) {}

  private tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }

  @Get('due')
  @RequirePermission('retention:manage')
  @ApiContract({
    summary: 'Patients whose records have passed their retention period',
    response: retentionDueSchema,
  })
  due() {
    return this.tx((db, t) => this.retention.due(db, t));
  }

  @Post('archive')
  @HttpCode(200)
  @RequirePermission('retention:manage')
  @ApiContract({
    summary: 'Archive patients past their period; held, archived and not-yet-due records are skipped',
    body: archiveInputSchema,
    response: archiveResultSchema,
  })
  archive(@ZBody(archiveInputSchema) body: z.infer<typeof archiveInputSchema>) {
    return this.tx((db, t) => this.retention.archive(db, t, body));
  }

  @Get('archived')
  @RequirePermission('retention:manage')
  @ApiContract({ summary: 'Archived patients (latest 500)', response: archivedListSchema })
  archived() {
    return this.tx((db) => this.retention.archivedList(db));
  }

  @Post('archived/:patientId/restore')
  @HttpCode(200)
  @RequirePermission('retention:manage')
  @ApiContract({
    summary: 'Bring an archived patient back into everyday use',
    body: restoreInputSchema,
    response: z.object({ patientId: z.string() }),
  })
  restore(@Param('patientId', uuid) id: string, @ZBody(restoreInputSchema) body: { reason: string }) {
    return this.tx((db, t) => this.retention.restore(db, t, id, body.reason));
  }
}
