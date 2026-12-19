import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  configCopyInputSchema,
  configCopyListSchema,
  configCopyPreviewSchema,
  configCopySchema,
  organizationExportListSchema,
  organizationExportSchema,
} from '@hms/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService, Db } from '../../../platform/database';
import { ApiContract, ZBody } from '../../../platform/http';
import { AllowWhenReadOnly } from '../../../platform/tenancy';
import { ConfigurationCopyService } from '../application/configuration-copy.service';
import { OrganizationExportService } from '../application/organization-export.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
type In<T extends z.ZodType> = z.infer<T>;

abstract class TenantController {
  constructor(protected readonly db: DatabaseService) {}
  protected tx<T>(fn: (db: Db, tenantId: string) => Promise<T>) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => fn(db, tenantId));
  }
}

/** R16-24: the owner's export of the organization's data; allowed in the read-only window (D-10). */
@ApiTags('Enterprise')
@TenantApi()
@Controller('api/v1/organization/exports')
export class OrganizationExportsController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly exports: OrganizationExportService,
  ) {
    super(db);
  }

  @Get()
  @AllowWhenReadOnly()
  @RequirePermission('organization:export')
  @ApiContract({
    summary: 'Recent exports of the organization (latest 20)',
    response: organizationExportListSchema,
  })
  list() {
    return this.tx((db) => this.exports.list(db));
  }

  @Post()
  @AllowWhenReadOnly()
  @RequirePermission('organization:export')
  @ApiContract({
    summary:
      "Export the organization's patients, visits, documents index, bills and payments as CSV files in a ZIP",
    response: organizationExportSchema,
    status: 201,
  })
  create() {
    return this.tx((db, t) => this.exports.create(db, t));
  }

  @Get(':id/file')
  @AllowWhenReadOnly()
  @RequirePermission('organization:export')
  @ApiContract({ summary: 'Download an export (for 24 hours; audited)' })
  async file(@Param('id', uuid) id: string, @Res({ passthrough: true }) res: Response) {
    const file = await this.tx((db, t) => this.exports.file(db, t, id));
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(file.bytes);
  }
}

/** R16-21: configuration copied between hospitals or branches, previewed first and logged. */
@ApiTags('Enterprise')
@TenantApi()
@Controller('api/v1/configuration-copies')
export class ConfigurationCopiesController extends TenantController {
  constructor(
    db: DatabaseService,
    private readonly copies: ConfigurationCopyService,
  ) {
    super(db);
  }

  @Get()
  @RequirePermission('configuration:copy')
  @ApiContract({ summary: 'Configuration copies made (latest 50)', response: configCopyListSchema })
  list() {
    return this.tx((db) => this.copies.list(db));
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermission('configuration:copy')
  @ApiContract({
    summary: 'What a copy would add, change or leave as it is',
    body: configCopyInputSchema,
    response: configCopyPreviewSchema,
  })
  preview(@ZBody(configCopyInputSchema) body: In<typeof configCopyInputSchema>) {
    return this.tx((db, t) => this.copies.preview(db, t, body));
  }

  @Post()
  @RequirePermission('configuration:copy')
  @ApiContract({
    summary:
      'Copy settings, tariffs, departments, opening hours, holidays or shifts to another hospital or branch',
    body: configCopyInputSchema,
    response: configCopyPreviewSchema.extend({ copy: configCopySchema }),
    status: 201,
  })
  copy(@ZBody(configCopyInputSchema) body: In<typeof configCopyInputSchema>) {
    return this.tx((db, t) => this.copies.copy(db, t, body));
  }
}
