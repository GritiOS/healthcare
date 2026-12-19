import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  abdmConsentListSchema,
  abdmPatientSchema,
  abdmTransferListSchema,
  abhaOtpRequestedSchema,
  abhaOtpRequestSchema,
  abhaOtpVerifySchema,
  abhaVerifiedSchema,
  abhaVerifyDocumentSchema,
  analyzerMessageListSchema,
  consentRequestInputSchema,
  consentRequestListSchema,
  consentRequestSchema,
  FHIR_PATIENT_TYPES,
  FHIR_READ_TYPES,
  fhirEverythingQuerySchema,
  fhirResourceSchema,
  fhirSearchQuerySchema,
  type FhirReadType,
  hl7MessageInputSchema,
  hl7ResultSchema,
  imagingStudySchema,
  labAnalyzerInputSchema,
  labAnalyzerListSchema,
  labAnalyzerSchema,
  nhcxSubmissionListSchema,
  nhcxSubmissionSchema,
  receivedRecordListSchema,
  updateLabAnalyzerSchema,
} from '@hms/contracts';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { ApiContract, Errors, IfMatchVersion, Public, ZBody, ZQuery } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { ApiKeyGuard, RequireScope } from '../../integrations';
import { AbdmService } from '../application/abdm.service';
import { FhirService } from '../application/fhir.service';
import { ImagingService } from '../application/imaging.service';
import { LabInterfaceService } from '../application/lab-interface.service';
import { NhcxService } from '../application/nhcx.service';

const uuid = new ParseUUIDPipe({ errorHttpStatusCode: 404 });
type In<T extends z.ZodType> = z.infer<T>;
const FHIR_JSON = 'application/fhir+json; charset=utf-8';
type Body = Record<string, unknown>;

abstract class TenantController {
  constructor(
    protected readonly db: DatabaseService,
    protected readonly entitlements: EntitlementService,
  ) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>, feature?: string) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      if (feature) await this.entitlements.assertFeature(db, tenantId, feature);
      return fn(db, tenantId);
    });
  }
}

/** R16-40 FHIR R4 read API: staff sessions, the same permissions and scopes as the application. */
@ApiTags('FHIR R4')
@TenantApi()
@AllowWhenReadOnly()
@Controller('api/fhir/r4')
export class FhirController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly fhir: FhirService,
  ) {
    super(db, entitlements);
  }

  @Get('metadata')
  @Header('Content-Type', FHIR_JSON)
  @RequirePermission('patient:view')
  @ApiContract({ summary: 'CapabilityStatement of the read API', response: fhirResourceSchema })
  metadata() {
    return this.tx(async (_db, t) => this.fhir.capability(t));
  }

  @Get('Patient/:id/\\$everything')
  @Header('Content-Type', FHIR_JSON)
  @RequirePermission('patient:view')
  @ApiContract({
    summary: 'Everything of a patient the caller may read, as a searchset Bundle (with referenced resources)',
    query: fhirEverythingQuerySchema,
    response: fhirResourceSchema,
  })
  everything(
    @Param('id', uuid) id: string,
    @ZQuery(fhirEverythingQuerySchema) q: In<typeof fhirEverythingQuerySchema>,
  ) {
    return this.tx((db, t) => this.fhir.everything(db, t, id, q._type));
  }

  @Get(':type/:id')
  @Header('Content-Type', FHIR_JSON)
  @RequirePermission('patient:view')
  @ApiContract({ summary: 'Read one resource', response: fhirResourceSchema })
  read(@Param('type') type: string, @Param('id') id: string) {
    if (!(FHIR_READ_TYPES as readonly string[]).includes(type)) throw Errors.notFound('Resource type');
    if (!/^[A-Za-z0-9\-.]{1,64}$/.test(id)) throw Errors.notFound(type);
    return this.tx((db, t) => this.fhir.read(db, t, type as FhirReadType, id));
  }

  @Get(':type')
  @Header('Content-Type', FHIR_JSON)
  @RequirePermission('patient:view')
  @ApiContract({
    summary: 'Search a patient’s resources of one type (`?patient=`), as a searchset Bundle',
    query: fhirSearchQuerySchema,
    response: fhirResourceSchema,
  })
  search(@Param('type') type: string, @ZQuery(fhirSearchQuerySchema) q: In<typeof fhirSearchQuerySchema>) {
    if (!(FHIR_PATIENT_TYPES as readonly string[]).includes(type)) throw Errors.notFound('Resource type');
    return this.tx((db, t) => this.fhir.search(db, t, type, q.patient));
  }
}

/** R16-42 laboratory machines (needs `feature.module.laboratory`). */
@ApiTags('Laboratory interface')
@TenantApi()
@Controller('api/v1/lab/analyzers')
export class LabAnalyzersController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly lab: LabInterfaceService,
  ) {
    super(db, entitlements);
  }

  @Get()
  @RequirePermission('lab:process')
  @ApiContract({ summary: 'Analyzers at the branches the caller works in', response: labAnalyzerListSchema })
  list() {
    return this.tx((db) => this.lab.list(db), 'module.laboratory');
  }

  @Post()
  @RequirePermission('investigation_definition:edit')
  @ApiContract({
    summary: 'Register an analyzer with its code map',
    body: labAnalyzerInputSchema,
    response: labAnalyzerSchema,
    status: 201,
  })
  create(@ZBody(labAnalyzerInputSchema) body: In<typeof labAnalyzerInputSchema>) {
    return this.tx((db, t) => this.lab.create(db, t, body), 'module.laboratory');
  }

  @Patch(':id')
  @RequirePermission('investigation_definition:edit')
  @ApiContract({ summary: 'Edit an analyzer', body: updateLabAnalyzerSchema, response: labAnalyzerSchema })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateLabAnalyzerSchema) body: In<typeof updateLabAnalyzerSchema>,
    @IfMatchVersion() version: number,
  ) {
    return this.tx((db, t) => this.lab.update(db, t, id, version, body), 'module.laboratory');
  }

  @Get(':id/messages')
  @RequirePermission('lab:process')
  @ApiContract({ summary: 'HL7 messages received from the analyzer', response: analyzerMessageListSchema })
  messages(@Param('id', uuid) id: string) {
    return this.tx((db) => this.lab.messages(db, id), 'module.laboratory');
  }

  @Post(':id/messages')
  @HttpCode(200)
  @RequirePermission('lab:process')
  @ApiContract({
    summary: 'Upload an HL7 ORU^R01 result message; matching results are entered for verification (IO-02)',
    body: hl7MessageInputSchema,
    response: hl7ResultSchema,
  })
  receive(
    @Param('id', uuid) id: string,
    @ZBody(hl7MessageInputSchema) body: In<typeof hl7MessageInputSchema>,
  ) {
    return this.tx((db, t) => this.lab.receive(db, t, id, body.message), 'module.laboratory');
  }

  @Get(':id/worklist')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @RequirePermission('lab:process')
  @ApiContract({ summary: 'ORM^O01 work list of the samples waiting for the analyzer (HL7 text)' })
  worklist(@Param('id', uuid) id: string) {
    return this.tx((db) => this.lab.worklist(db, id), 'module.laboratory');
  }
}

/** Analyzer middleware posting results with an API key (`lab_results:write`). */
@ApiTags('External API v1')
@ApiBearerAuth()
@Public()
@UseGuards(ApiKeyGuard)
@Controller('api/ext/v1/lab/analyzers')
export class ExternalLabController {
  constructor(
    private readonly db: DatabaseService,
    private readonly entitlements: EntitlementService,
    private readonly lab: LabInterfaceService,
  ) {}

  @Post(':code/messages')
  @HttpCode(200)
  @RequireScope('lab_results:write')
  @ApiContract({
    summary: 'HL7 ORU^R01 results from analyzer middleware, entered for verification (IO-02)',
    body: hl7MessageInputSchema,
    response: hl7ResultSchema,
  })
  receive(@Param('code') code: string, @ZBody(hl7MessageInputSchema) body: In<typeof hl7MessageInputSchema>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, async (db) => {
      await this.entitlements.assertFeature(db, tenantId, 'module.laboratory');
      const analyzer = await this.lab.byCode(db, code);
      return this.lab.receive(db, tenantId, analyzer.id, body.message);
    });
  }
}

/** R16-43 image archive links (needs `feature.module.radiology`). */
@ApiTags('Image archive')
@TenantApi()
@Controller('api/v1/imaging/orders')
export class ImagingController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly imaging: ImagingService,
  ) {
    super(db, entitlements);
  }

  @Get(':id/study')
  @RequirePermission('order:view')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'The radiology order’s study and viewer link', response: imagingStudySchema })
  study(@Param('id', uuid) id: string) {
    return this.tx((db) => this.imaging.study(db, id), 'module.radiology');
  }

  @Post(':id/study')
  @HttpCode(200)
  @RequirePermission('radiology:perform')
  @ApiContract({
    summary: 'Find the order’s study in the archive by accession number and link it',
    response: imagingStudySchema,
  })
  link(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.imaging.link(db, t, id), 'module.radiology');
  }
}

/** R16-41 ABDM for staff (needs `feature.module.abdm`). */
@ApiTags('ABDM')
@TenantApi()
@Controller('api/v1/abdm')
export class AbdmController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly abdm: AbdmService,
  ) {
    super(db, entitlements);
  }

  @Get('patients/:id')
  @RequirePermission('patient:view')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'The patient’s ABHA, its verification and care contexts',
    response: abdmPatientSchema,
  })
  patient(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.abdm.patient(db, t, id));
  }

  @Post('patients/:id/abha/verify-document')
  @HttpCode(200)
  @RequirePermission('patient:edit')
  @ApiContract({
    summary: 'Record that staff saw the patient’s ABHA card or app',
    body: abhaVerifyDocumentSchema,
    response: abdmPatientSchema,
  })
  verifyDocument(
    @Param('id', uuid) id: string,
    @ZBody(abhaVerifyDocumentSchema) body: In<typeof abhaVerifyDocumentSchema>,
  ) {
    return this.tx((db, t) => this.abdm.verifyDocument(db, t, id, body.identifierId));
  }

  @Post('patients/:id/abha/otp')
  @HttpCode(200)
  @RequirePermission('patient:edit')
  @ApiContract({
    summary: 'Send an ABDM OTP to the mobile number linked to the ABHA number',
    body: abhaOtpRequestSchema,
    response: abhaOtpRequestedSchema,
  })
  requestOtp(
    @Param('id', uuid) id: string,
    @ZBody(abhaOtpRequestSchema) body: In<typeof abhaOtpRequestSchema>,
  ) {
    return this.tx((db, t) => this.abdm.requestOtp(db, t, id, body.abhaNumber));
  }

  @Post('patients/:id/abha/otp/verify')
  @HttpCode(200)
  @RequirePermission('patient:edit')
  @ApiContract({
    summary: 'Verify the ABHA with the OTP; the ABHA number and address are recorded as verified',
    body: abhaOtpVerifySchema,
    response: abhaVerifiedSchema,
  })
  verifyOtp(@Param('id', uuid) id: string, @ZBody(abhaOtpVerifySchema) body: In<typeof abhaOtpVerifySchema>) {
    return this.tx((db, t) => this.abdm.verifyOtp(db, t, id, body.txnId, body.otp));
  }

  @Post('patients/:id/care-contexts/link')
  @HttpCode(200)
  @RequirePermission('patient:edit')
  @ApiContract({
    summary: 'Link the patient’s visits to their ABHA (HIP-initiated linking)',
    response: abdmPatientSchema,
  })
  link(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.abdm.linkCareContexts(db, t, id));
  }

  @Get('patients/:id/consent-requests')
  @RequirePermission('abdm:request')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Consent requests for the patient’s records elsewhere',
    response: consentRequestListSchema,
  })
  consentRequests(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.abdm.consentRequests(db, t, id));
  }

  @Post('patients/:id/consent-requests')
  @RequirePermission('abdm:request')
  @ApiContract({
    summary: 'Ask the patient (through ABDM) for consent to fetch their records from other providers',
    body: consentRequestInputSchema,
    response: consentRequestSchema,
    status: 201,
  })
  requestConsent(
    @Param('id', uuid) id: string,
    @ZBody(consentRequestInputSchema) body: In<typeof consentRequestInputSchema>,
  ) {
    return this.tx((db, t) => this.abdm.requestConsent(db, t, id, body));
  }

  @Get('consents/:id/records')
  @RequirePermission('abdm:request')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Records received under a consent (read-only, until its erase time)',
    response: receivedRecordListSchema,
  })
  records(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.abdm.receivedRecords(db, t, id));
  }

  @Get('consents')
  @RequirePermission('abdm:view')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Consent artefacts received (HIP) and granted to our requests (HIU)',
    response: abdmConsentListSchema,
  })
  consents() {
    return this.tx((db, t) => this.abdm.consents(db, t));
  }

  @Get('transfers')
  @RequirePermission('abdm:view')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Log of records shared, refused and received (IO-01)',
    response: abdmTransferListSchema,
  })
  transfers() {
    return this.tx((db, t) => this.abdm.transfers(db, t));
  }
}

/**
 * The facility's ABDM bridge: the gateway's callbacks (HIE-CM v3), addressed by organization and the connection's
 * random token. Every handler answers 202 and works within the organization's data.
 */
@ApiTags('ABDM bridge')
@Public()
@Controller('api/v1/abdm-bridge/:tenantId/:token')
export class AbdmBridgeController {
  constructor(private readonly abdm: AbdmService) {}

  @Post('api/v3/hip/token/on-generate-token')
  @HttpCode(202)
  @ApiContract({ summary: 'Link token for HIP-initiated linking', status: 202 })
  onLinkToken(@Param('tenantId', uuid) t: string, @Param('token') token: string, @Body() body: Body) {
    return this.abdm.onLinkToken(t, token, body);
  }

  @Post('api/v3/link/on_carecontext')
  @HttpCode(202)
  @ApiContract({ summary: 'Result of linking care contexts', status: 202 })
  onCareContext(@Param('tenantId', uuid) t: string, @Param('token') token: string, @Body() body: Body) {
    return this.abdm.onCareContextLinked(t, token, body);
  }

  @Post('api/v3/consent/request/hip/notify')
  @HttpCode(202)
  @ApiContract({ summary: 'Consent artefact notified to the HIP', status: 202 })
  hipNotify(@Param('tenantId', uuid) t: string, @Param('token') token: string, @Body() body: Body) {
    return this.abdm.hipConsentNotify(t, token, body);
  }

  @Post('api/v3/hip/health-information/request')
  @HttpCode(202)
  @ApiContract({ summary: 'Request for health information under a consent (IO-01)', status: 202 })
  hipRequest(@Param('tenantId', uuid) t: string, @Param('token') token: string, @Body() body: Body) {
    return this.abdm.hipHealthInformationRequest(t, token, body);
  }

  @Post('api/v3/hiu/consent/request/on-init')
  @HttpCode(202)
  @ApiContract({ summary: 'Consent request accepted by the consent manager', status: 202 })
  hiuOnInit(@Param('tenantId', uuid) t: string, @Param('token') token: string, @Body() body: Body) {
    return this.abdm.hiuOnConsentInit(t, token, body);
  }

  @Post('api/v3/hiu/consent/request/notify')
  @HttpCode(202)
  @ApiContract({ summary: 'The patient’s decision on a consent request', status: 202 })
  hiuNotify(@Param('tenantId', uuid) t: string, @Param('token') token: string, @Body() body: Body) {
    return this.abdm.hiuConsentNotify(t, token, body);
  }

  @Post('api/v3/hiu/consent/on-fetch')
  @HttpCode(202)
  @ApiContract({ summary: 'Details of a granted consent artefact', status: 202 })
  hiuOnFetch(@Param('tenantId', uuid) t: string, @Param('token') token: string, @Body() body: Body) {
    return this.abdm.hiuOnConsentFetch(t, token, body);
  }

  @Post('api/v3/hiu/health-information/on-request')
  @HttpCode(202)
  @ApiContract({ summary: 'Transaction of a request for health information', status: 202 })
  hiuOnRequest(@Param('tenantId', uuid) t: string, @Param('token') token: string, @Body() body: Body) {
    return this.abdm.hiuOnHealthInformationRequest(t, token, body);
  }

  @Post('data-push')
  @HttpCode(202)
  @ApiContract({ summary: 'Encrypted health information pushed by an HIP', status: 202 })
  dataPush(@Param('tenantId', uuid) t: string, @Param('token') token: string, @Body() body: Body) {
    return this.abdm.hiuDataPush(t, token, body);
  }
}

/** R16-44 claim bundles and NHCX submissions (needs `feature.module.insurance`). */
@ApiTags('Insurance exchange')
@TenantApi()
@Controller('api/v1')
export class NhcxController extends TenantController {
  constructor(
    db: DatabaseService,
    entitlements: EntitlementService,
    private readonly nhcx: NhcxService,
  ) {
    super(db, entitlements);
  }

  @Get('claims/:id/fhir')
  @Header('Content-Type', FHIR_JSON)
  @RequirePermission('insurance:view')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'The claim as an NHCX claim bundle (FHIR)', response: fhirResourceSchema })
  claimBundle(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.nhcx.bundle(db, t, 'claim', id));
  }

  @Get('preauthorizations/:id/fhir')
  @Header('Content-Type', FHIR_JSON)
  @RequirePermission('insurance:view')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'The pre-authorization as an NHCX bundle (FHIR)', response: fhirResourceSchema })
  preauthBundle(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.nhcx.bundle(db, t, 'preauthorization', id));
  }

  @Get('claims/:id/nhcx')
  @RequirePermission('insurance:view')
  @AllowWhenReadOnly()
  @ApiContract({ summary: 'Submissions of the claim to the exchange', response: nhcxSubmissionListSchema })
  claimSubmissions(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.nhcx.submissions(db, t, 'claim', id));
  }

  @Get('preauthorizations/:id/nhcx')
  @RequirePermission('insurance:view')
  @AllowWhenReadOnly()
  @ApiContract({
    summary: 'Submissions of the pre-authorization to the exchange',
    response: nhcxSubmissionListSchema,
  })
  preauthSubmissions(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.nhcx.submissions(db, t, 'preauthorization', id));
  }

  @Post('claims/:id/nhcx')
  @RequirePermission('claim:manage')
  @ApiContract({
    summary: 'Submit the claim to the payer through the exchange',
    response: nhcxSubmissionSchema,
    status: 201,
  })
  submitClaim(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.nhcx.submit(db, t, 'claim', id));
  }

  @Post('preauthorizations/:id/nhcx')
  @RequirePermission('preauth:manage')
  @ApiContract({
    summary: 'Submit the pre-authorization to the payer through the exchange',
    response: nhcxSubmissionSchema,
    status: 201,
  })
  submitPreauth(@Param('id', uuid) id: string) {
    return this.tx((db, t) => this.nhcx.submit(db, t, 'preauthorization', id));
  }
}

/** The exchange's answers to submissions (HCX protocol `on_submit`), encrypted to the organization. */
@ApiTags('Insurance exchange')
@Public()
@Controller('api/v1/nhcx-bridge/:tenantId/:token')
export class NhcxBridgeController {
  constructor(private readonly nhcx: NhcxService) {}

  @Post('claim/on_submit')
  @HttpCode(202)
  @ApiContract({ summary: 'The payer’s answer to a claim', status: 202 })
  claim(
    @Param('tenantId', uuid) t: string,
    @Param('token') token: string,
    @Body() body: { payload?: string },
  ) {
    return this.nhcx.onSubmit(t, token, body);
  }

  @Post('preauth/on_submit')
  @HttpCode(202)
  @ApiContract({ summary: 'The payer’s answer to a pre-authorization', status: 202 })
  preauth(
    @Param('tenantId', uuid) t: string,
    @Param('token') token: string,
    @Body() body: { payload?: string },
  ) {
    return this.nhcx.onSubmit(t, token, body);
  }
}
