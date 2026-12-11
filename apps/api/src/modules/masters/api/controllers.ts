import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  availabilitySchema,
  branchHoursSchema,
  clinicalTemplateListSchema,
  clinicalTemplateSchema,
  codeSearchQuerySchema,
  codeSearchResultSchema,
  codeSystemListSchema,
  codeSystemVersionSchema,
  createClinicalTemplateSchema,
  createCodeSystemVersionSchema,
  createHolidaySchema,
  CreateTariffInput,
  createTariffSchema,
  deactivateSchema,
  doctorListQuerySchema,
  doctorListSchema,
  doctorSchema,
  holidayListQuerySchema,
  holidayListSchema,
  holidaySchema,
  importCodesSchema,
  importMedicinesSchema,
  importResultSchema,
  importServicesSchema,
  importTariffsSchema,
  numberingPreviewQuerySchema,
  numberingPreviewSchema,
  PutAvailabilityInput,
  putAvailabilitySchema,
  PutBranchHoursInput,
  putBranchHoursSchema,
  PutDoctorProfileInput,
  putDoctorProfileSchema,
  putTemplateDefinitionSchema,
  TemplateDefinition,
  tariffListQuerySchema,
  tariffListSchema,
  tariffResolutionSchema,
  tariffResolveQuerySchema,
  tariffSchema,
  templateListQuerySchema,
  updateClinicalTemplateSchema,
} from '@hms/contracts';
import { z } from 'zod';
import { PlatformApi, TenantApi } from '../../../platform/auth';
import { AccessService, RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database';
import {
  ApiContract,
  Errors,
  IfMatchVersion,
  OptionalIfMatchVersion,
  ZBody,
  ZQuery,
} from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { DoctorsService } from '../application/doctors.service';
import { ImportsService } from '../application/imports.service';
import { SchedulesService } from '../application/schedules.service';
import { TariffsService } from '../application/tariffs.service';
import { TemplatesService } from '../application/templates.service';
import { TerminologyService } from '../application/terminology.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
const anyUuid = new ParseUUIDPipe({ errorHttpStatusCode: 404 });
const systemParam = z.enum(['icd10', 'drug_reference']);
const tenant = () => RequestContextStore.requireTenantId();

@ApiTags('Tariffs')
@TenantApi()
@Controller('api/v1/tariffs')
export class TariffsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly tariffs: TariffsService,
  ) {}

  @Get()
  @RequirePermission('master:view')
  @ApiContract({
    summary: 'List tariffs (current ones by default)',
    query: tariffListQuerySchema,
    response: tariffListSchema,
  })
  async list(@ZQuery(tariffListQuerySchema) q: z.infer<typeof tariffListQuerySchema>) {
    return { data: await this.db.tenantTransaction(tenant(), (db) => this.tariffs.list(db, q)) };
  }

  @Get('resolve')
  @RequirePermission('master:view')
  @ApiContract({
    summary: 'Price of a service at a branch (branch → hospital → organization; patient category first)',
    query: tariffResolveQuerySchema,
    response: tariffResolutionSchema,
  })
  async resolve(@ZQuery(tariffResolveQuerySchema) q: z.infer<typeof tariffResolveQuerySchema>) {
    const tenantId = tenant();
    return {
      tariff: await this.db.tenantTransaction(tenantId, (db) => this.tariffs.resolve(db, tenantId, q)),
    };
  }

  @Post()
  @RequirePermission('tariff:edit')
  @ApiContract({
    summary: 'Set a price from a date (closes the previous price; past prices are never changed)',
    body: createTariffSchema,
    response: tariffSchema,
    status: 201,
  })
  create(@ZBody(createTariffSchema) body: CreateTariffInput) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.tariffs.create(db, tenantId, body));
  }
}

@ApiTags('Doctors')
@TenantApi()
@Controller('api/v1/doctors')
export class DoctorsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly doctors: DoctorsService,
  ) {}

  @Get()
  @RequirePermission('master:view')
  @ApiContract({
    summary: 'Prescribers with their doctor profiles',
    query: doctorListQuerySchema,
    response: doctorListSchema,
  })
  async list(@ZQuery(doctorListQuerySchema) q: z.infer<typeof doctorListQuerySchema>) {
    return { data: await this.db.tenantTransaction(tenant(), (db) => this.doctors.list(db, q)) };
  }

  @Get(':membershipId')
  @RequirePermission('master:view')
  @ApiContract({ summary: 'A doctor with profile', response: doctorSchema })
  get(@Param('membershipId', uuid) id: string) {
    return this.db.tenantTransaction(tenant(), (db) => this.doctors.get(db, id));
  }

  @Put(':membershipId/profile')
  @RequirePermission('user:edit')
  @ApiContract({
    summary: 'Create or replace a doctor profile (If-Match optional on first save)',
    body: putDoctorProfileSchema,
    response: doctorSchema,
  })
  putProfile(
    @Param('membershipId', uuid) id: string,
    @ZBody(putDoctorProfileSchema) body: PutDoctorProfileInput,
    @OptionalIfMatchVersion() version?: number,
  ) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.doctors.putProfile(db, tenantId, id, body, version),
    );
  }

  @Get(':membershipId/availability')
  @RequirePermission('master:view')
  @ApiContract({ summary: 'Weekly availability of a doctor', response: availabilitySchema })
  availability(@Param('membershipId', uuid) id: string) {
    return this.db.tenantTransaction(tenant(), (db) => this.doctors.getAvailability(db, id));
  }

  @Put(':membershipId/availability')
  @RequirePermission('schedule:edit')
  @ApiContract({
    summary: 'Replace weekly availability (must sit inside branch hours, no overlaps)',
    body: putAvailabilitySchema,
    response: availabilitySchema,
  })
  putAvailability(
    @Param('membershipId', uuid) id: string,
    @ZBody(putAvailabilitySchema) body: PutAvailabilityInput,
  ) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.doctors.putAvailability(db, tenantId, id, body));
  }
}

@ApiTags('Branch schedules')
@TenantApi()
@Controller('api/v1/branches')
export class BranchSchedulesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly schedules: SchedulesService,
  ) {}

  @Get(':id/hours')
  @RequirePermission('master:view')
  @ApiContract({ summary: 'Working hours of a branch', response: branchHoursSchema })
  hours(@Param('id', uuid) id: string) {
    return this.db.tenantTransaction(tenant(), (db) => this.schedules.getHours(db, id));
  }

  @Put(':id/hours')
  @RequirePermission('schedule:edit')
  @ApiContract({
    summary: 'Replace the weekly working hours of a branch',
    body: putBranchHoursSchema,
    response: branchHoursSchema,
  })
  putHours(@Param('id', uuid) id: string, @ZBody(putBranchHoursSchema) body: PutBranchHoursInput) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.schedules.putHours(db, tenantId, id, body));
  }

  @Get(':id/holidays')
  @RequirePermission('master:view')
  @ApiContract({
    summary: 'Holidays of a branch',
    query: holidayListQuerySchema,
    response: holidayListSchema,
  })
  async holidays(@Param('id', uuid) id: string, @ZQuery(holidayListQuerySchema) q: { year?: number }) {
    return {
      data: await this.db.tenantTransaction(tenant(), (db) => this.schedules.listHolidays(db, id, q.year)),
    };
  }

  @Post(':id/holidays')
  @RequirePermission('schedule:edit')
  @ApiContract({
    summary: 'Add a branch holiday',
    body: createHolidaySchema,
    response: holidaySchema,
    status: 201,
  })
  addHoliday(
    @Param('id', uuid) id: string,
    @ZBody(createHolidaySchema) body: { date: string; name: string },
  ) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.schedules.addHoliday(db, tenantId, id, body));
  }

  @Delete('holidays/:holidayId')
  @HttpCode(204)
  @RequirePermission('schedule:edit')
  @ApiContract({ summary: 'Remove a branch holiday', status: 204 })
  async removeHoliday(@Param('holidayId', uuid) id: string) {
    const tenantId = tenant();
    await this.db.tenantTransaction(tenantId, (db) => this.schedules.removeHoliday(db, tenantId, id));
  }
}

@ApiTags('Clinical templates')
@TenantApi()
@Controller('api/v1')
export class TemplatesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly templates: TemplatesService,
  ) {}

  @Get('clinical-templates')
  @RequirePermission('master:view')
  @ApiContract({
    summary: 'Clinical templates with their versions',
    query: templateListQuerySchema,
    response: clinicalTemplateListSchema,
  })
  async list(@ZQuery(templateListQuerySchema) q: z.infer<typeof templateListQuerySchema>) {
    return { data: await this.db.tenantTransaction(tenant(), (db) => this.templates.list(db, q)) };
  }

  @Get('clinical-templates/:id')
  @RequirePermission('master:view')
  @ApiContract({ summary: 'A clinical template', response: clinicalTemplateSchema })
  get(@Param('id', uuid) id: string) {
    return this.db.tenantTransaction(tenant(), (db) => this.templates.get(db, id));
  }

  @Post('clinical-templates')
  @RequirePermission('clinical_template:edit')
  @ApiContract({
    summary: 'Create a template (starts with an empty draft)',
    body: createClinicalTemplateSchema,
    response: clinicalTemplateSchema,
    status: 201,
  })
  create(@ZBody(createClinicalTemplateSchema) body: z.infer<typeof createClinicalTemplateSchema>) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.templates.create(db, tenantId, body));
  }

  @Patch('clinical-templates/:id')
  @RequirePermission('clinical_template:edit')
  @ApiContract({
    summary: 'Update template details',
    body: updateClinicalTemplateSchema,
    response: clinicalTemplateSchema,
  })
  update(
    @Param('id', uuid) id: string,
    @ZBody(updateClinicalTemplateSchema) body: z.infer<typeof updateClinicalTemplateSchema>,
    @IfMatchVersion() version: number,
  ) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.templates.update(db, tenantId, id, body, version),
    );
  }

  @Post('clinical-templates/:id/deactivate')
  @HttpCode(200)
  @RequirePermission('clinical_template:edit')
  @ApiContract({ summary: 'Deactivate a template', body: deactivateSchema, response: clinicalTemplateSchema })
  deactivate(
    @Param('id', uuid) id: string,
    @ZBody(deactivateSchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.templates.setActive(db, tenantId, id, false, version, body.reason),
    );
  }

  @Post('clinical-templates/:id/activate')
  @HttpCode(200)
  @RequirePermission('clinical_template:edit')
  @ApiContract({ summary: 'Reactivate a template', response: clinicalTemplateSchema })
  activate(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.templates.setActive(db, tenantId, id, true, version),
    );
  }

  @Post('clinical-templates/:id/drafts')
  @HttpCode(201)
  @RequirePermission('clinical_template:edit')
  @ApiContract({
    summary: 'Start a new draft from the published version',
    response: clinicalTemplateSchema,
    status: 201,
  })
  newDraft(@Param('id', uuid) id: string) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.templates.newDraft(db, tenantId, id));
  }

  @Put('template-versions/:id')
  @RequirePermission('clinical_template:edit')
  @ApiContract({
    summary: 'Save the fields of a draft',
    body: putTemplateDefinitionSchema,
    response: clinicalTemplateSchema,
  })
  putDefinition(
    @Param('id', uuid) id: string,
    @ZBody(putTemplateDefinitionSchema) body: { definition: TemplateDefinition },
    @IfMatchVersion() version: number,
  ) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) =>
      this.templates.putDefinition(db, tenantId, id, body.definition, version),
    );
  }

  @Post('template-versions/:id/publish')
  @HttpCode(200)
  @RequirePermission('clinical_template:edit')
  @ApiContract({
    summary: 'Publish a draft (the previous version is retired, never changed)',
    response: clinicalTemplateSchema,
  })
  publish(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.templates.publish(db, tenantId, id, version));
  }

  @Delete('template-versions/:id')
  @RequirePermission('clinical_template:edit')
  @ApiContract({ summary: 'Discard a draft', response: clinicalTemplateSchema })
  deleteDraft(@Param('id', uuid) id: string) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.templates.deleteDraft(db, tenantId, id));
  }
}

@ApiTags('Master data')
@TenantApi()
@Controller('api/v1')
export class MasterToolsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly terminology: TerminologyService,
    private readonly numbers: DocumentNumberService,
    private readonly imports: ImportsService,
    private readonly access: AccessService,
  ) {}

  @Get('terminology/:system/search')
  @RequirePermission('master:view')
  @ApiContract({
    summary: 'Search the published ICD-10 or drug reference list',
    query: codeSearchQuerySchema,
    response: codeSearchResultSchema,
  })
  search(
    @Param('system') system: string,
    @ZQuery(codeSearchQuerySchema) q: z.infer<typeof codeSearchQuerySchema>,
  ) {
    const parsed = systemParam.safeParse(system);
    if (!parsed.success) throw Errors.notFound('Code system');
    return this.db.tenantTransaction(tenant(), (db) => this.terminology.search(db, parsed.data, q));
  }

  @Get('numbering/preview')
  @RequirePermission('settings:view')
  @ApiContract({
    summary: 'The next document number at a branch (not consumed)',
    query: numberingPreviewQuerySchema,
    response: numberingPreviewSchema,
  })
  preview(@ZQuery(numberingPreviewQuerySchema) q: z.infer<typeof numberingPreviewQuerySchema>) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, async (db) => {
      const chain = await this.access.chain(db, 'branch', q.branchId);
      if (!chain) throw Errors.notFound('Branch');
      this.access.assert('settings:view', chain, 'Branch');
      const r = await this.numbers.preview(db, tenantId, q.documentType, q.branchId);
      return { documentType: q.documentType, next: r.number, format: r.format };
    });
  }

  @Post('imports/services')
  @HttpCode(200)
  @RequirePermission('master:edit')
  @ApiContract({
    summary: 'Import services (all or nothing)',
    body: importServicesSchema,
    response: importResultSchema,
  })
  importServices(@ZBody(importServicesSchema) body: z.infer<typeof importServicesSchema>) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.imports.services(db, tenantId, body.rows));
  }

  @Post('imports/medicines')
  @HttpCode(200)
  @RequirePermission('master:edit')
  @ApiContract({
    summary: 'Import medicines (all or nothing)',
    body: importMedicinesSchema,
    response: importResultSchema,
  })
  importMedicines(@ZBody(importMedicinesSchema) body: z.infer<typeof importMedicinesSchema>) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.imports.medicines(db, tenantId, body.rows));
  }

  @Post('imports/tariffs')
  @HttpCode(200)
  @RequirePermission('tariff:edit')
  @ApiContract({
    summary: 'Import tariffs (all or nothing)',
    body: importTariffsSchema,
    response: importResultSchema,
  })
  importTariffs(@ZBody(importTariffsSchema) body: z.infer<typeof importTariffsSchema>) {
    const tenantId = tenant();
    return this.db.tenantTransaction(tenantId, (db) => this.imports.tariffs(db, tenantId, body.rows));
  }
}

@ApiTags('Platform · Terminology')
@PlatformApi()
@Controller('api/v1/platform/code-systems')
export class PlatformTerminologyController {
  constructor(
    private readonly db: DatabaseService,
    private readonly terminology: TerminologyService,
  ) {}

  @Get()
  @RequirePermission('platform.terminology:edit')
  @ApiContract({ summary: 'Code systems with their versions', response: codeSystemListSchema })
  async list() {
    return { data: await this.db.platformTransaction((db) => this.terminology.systems(db)) };
  }

  @Post(':system/versions')
  @RequirePermission('platform.terminology:edit')
  @ApiContract({
    summary: 'Start a draft version (the source and licence must be recorded)',
    body: createCodeSystemVersionSchema,
    response: codeSystemVersionSchema,
    status: 201,
  })
  createVersion(
    @Param('system') system: string,
    @ZBody(createCodeSystemVersionSchema) body: { label: string; sourceNote: string },
  ) {
    return this.db.platformTransaction((db) => this.terminology.createVersion(db, system, body));
  }

  @Post('versions/:id/codes')
  @HttpCode(200)
  @RequirePermission('platform.terminology:edit')
  @ApiContract({
    summary: 'Add or replace codes in a draft (batches of up to 5000)',
    body: importCodesSchema,
    response: codeSystemVersionSchema,
  })
  importCodes(
    @Param('id', anyUuid) id: string,
    @ZBody(importCodesSchema) body: z.infer<typeof importCodesSchema>,
  ) {
    return this.db.platformTransaction((db) => this.terminology.importCodes(db, id, body.codes));
  }

  @Post('versions/:id/publish')
  @HttpCode(200)
  @RequirePermission('platform.terminology:edit')
  @ApiContract({
    summary: 'Publish a draft (the previous version is superseded and kept)',
    response: codeSystemVersionSchema,
  })
  publish(@Param('id', anyUuid) id: string, @IfMatchVersion() version: number) {
    return this.db.platformTransaction((db) => this.terminology.publish(db, id, version));
  }

  @Delete('versions/:id')
  @HttpCode(204)
  @RequirePermission('platform.terminology:edit')
  @ApiContract({ summary: 'Discard a draft version', status: 204 })
  async deleteDraft(@Param('id', anyUuid) id: string) {
    await this.db.platformTransaction((db) => this.terminology.deleteDraft(db, id));
  }
}
