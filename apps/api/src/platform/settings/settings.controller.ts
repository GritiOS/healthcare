import { Controller, Delete, Get, HttpCode, Param, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  effectiveSettingSchema,
  effectiveSettingsSchema,
  putSettingSchema,
  PutSettingInput,
  settingsQuerySchema,
  settingScopeTypeSchema,
} from '@hms/contracts';
import { z } from 'zod';
import { TenantApi } from '../auth/realm';
import { RequirePermission } from '../authorization/permission';
import { RequestContextStore } from '../context/request-context';
import { DatabaseService } from '../database/database.service';
import { IfMatchVersion, OptionalIfMatchVersion } from '../http/decorators';
import { ApiContract, ZBody, ZQuery } from '../http/zod';
import { SettingsService } from './settings.service';

const deleteQuerySchema = z.object({ scopeType: settingScopeTypeSchema, scopeId: z.uuid().optional() });

@ApiTags('Settings')
@TenantApi()
@Controller('api/v1/settings')
export class SettingsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly settings: SettingsService,
  ) {}

  @Get()
  @RequirePermission('settings:view')
  @ApiContract({
    summary: 'Effective settings for a scope',
    query: settingsQuerySchema,
    response: effectiveSettingsSchema,
  })
  async list(@ZQuery(settingsQuerySchema) q: z.infer<typeof settingsQuerySchema>) {
    const tenantId = RequestContextStore.requireTenantId();
    const ref = { scopeType: q.scopeType, scopeId: q.scopeId ?? tenantId };
    const data = await this.db.tenantTransaction(tenantId, (db) =>
      this.settings.effective(db, tenantId, ref, 'settings:view'),
    );
    return { scopeType: ref.scopeType, scopeId: ref.scopeId, data };
  }

  @Put(':key')
  @RequirePermission('settings:edit')
  @ApiContract({
    summary: 'Set an override at a scope. If-Match is required when an override already exists.',
    body: putSettingSchema,
    response: effectiveSettingSchema,
  })
  put(
    @Param('key') key: string,
    @ZBody(putSettingSchema) body: PutSettingInput,
    @OptionalIfMatchVersion() version: number | undefined,
  ) {
    const tenantId = RequestContextStore.requireTenantId();
    const ref = { scopeType: body.scopeType, scopeId: body.scopeId ?? tenantId };
    return this.db.tenantTransaction(tenantId, (db) =>
      this.settings.put(db, tenantId, key, ref, body.value, version),
    );
  }

  @Delete(':key')
  @HttpCode(204)
  @RequirePermission('settings:edit')
  @ApiContract({
    summary: 'Remove an override so the value is inherited',
    query: deleteQuerySchema,
    status: 204,
  })
  async remove(
    @Param('key') key: string,
    @ZQuery(deleteQuerySchema) q: z.infer<typeof deleteQuerySchema>,
    @IfMatchVersion() version: number,
  ): Promise<void> {
    const tenantId = RequestContextStore.requireTenantId();
    const ref = { scopeType: q.scopeType, scopeId: q.scopeId ?? tenantId };
    await this.db.tenantTransaction(tenantId, (db) => this.settings.remove(db, tenantId, key, ref, version));
  }
}
