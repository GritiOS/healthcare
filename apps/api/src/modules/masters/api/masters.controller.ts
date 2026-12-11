import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Type } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  deactivateSchema,
  MASTER_SCHEMAS,
  MasterListQuery,
  masterListQuerySchema,
  masterPageSchema,
  MasterResource,
  MASTER_RESOURCES,
} from '@hms/contracts';
import { TenantApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { MastersService } from '../application/masters.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });

const TITLES: Record<MasterResource, string> = {
  specialties: 'specialty',
  'service-categories': 'service category',
  'patient-categories': 'patient category',
  'tax-codes': 'tax code',
  services: 'service',
  'visit-types': 'visit type',
  medicines: 'medicine',
  'diagnosis-terms': 'diagnosis term',
};

/** One controller per organization master, all sharing MastersService (`/api/v1/masters/{resource}`). */
function masterController(resource: MasterResource): Type<unknown> {
  const s = MASTER_SCHEMAS[resource];
  const noun = TITLES[resource];

  @ApiTags('Master data')
  @TenantApi()
  @Controller(`api/v1/masters/${resource}`)
  class MasterController {
    constructor(
      readonly db: DatabaseService,
      readonly masters: MastersService,
    ) {}

    @Get()
    @RequirePermission('master:view')
    @ApiContract({
      summary: `List ${noun} records`,
      query: masterListQuerySchema,
      response: masterPageSchema(s.item),
    })
    list(@ZQuery(masterListQuerySchema) q: MasterListQuery) {
      const tenantId = RequestContextStore.requireTenantId();
      return this.db.tenantTransaction(tenantId, (db) => this.masters.list(db, resource, q));
    }

    @Get(':id')
    @RequirePermission('master:view')
    @ApiContract({ summary: `Get a ${noun}`, response: s.item })
    get(@Param('id', uuid) id: string) {
      const tenantId = RequestContextStore.requireTenantId();
      return this.db.tenantTransaction(tenantId, (db) => this.masters.get(db, resource, id));
    }

    @Post()
    @RequirePermission('master:edit')
    @ApiContract({ summary: `Create a ${noun}`, body: s.create, response: s.item, status: 201 })
    create(@ZBody(s.create) body: Record<string, unknown>) {
      const tenantId = RequestContextStore.requireTenantId();
      return this.db.tenantTransaction(tenantId, (db) => this.masters.create(db, tenantId, resource, body));
    }

    @Patch(':id')
    @RequirePermission('master:edit')
    @ApiContract({ summary: `Update a ${noun}`, body: s.update, response: s.item })
    update(
      @Param('id', uuid) id: string,
      @ZBody(s.update) body: Record<string, unknown>,
      @IfMatchVersion() version: number,
    ) {
      const tenantId = RequestContextStore.requireTenantId();
      return this.db.tenantTransaction(tenantId, (db) =>
        this.masters.update(db, tenantId, resource, id, body, version),
      );
    }

    @Post(':id/deactivate')
    @HttpCode(200)
    @RequirePermission('master:edit')
    @ApiContract({
      summary: `Deactivate a ${noun} (history is kept)`,
      body: deactivateSchema,
      response: s.item,
    })
    deactivate(
      @Param('id', uuid) id: string,
      @ZBody(deactivateSchema) body: { reason: string },
      @IfMatchVersion() version: number,
    ) {
      const tenantId = RequestContextStore.requireTenantId();
      return this.db.tenantTransaction(tenantId, (db) =>
        this.masters.setActive(db, tenantId, resource, id, false, version, body.reason),
      );
    }

    @Post(':id/activate')
    @HttpCode(200)
    @RequirePermission('master:edit')
    @ApiContract({ summary: `Reactivate a ${noun}`, response: s.item })
    activate(@Param('id', uuid) id: string, @IfMatchVersion() version: number) {
      const tenantId = RequestContextStore.requireTenantId();
      return this.db.tenantTransaction(tenantId, (db) =>
        this.masters.setActive(db, tenantId, resource, id, true, version),
      );
    }
  }
  Object.defineProperty(MasterController, 'name', {
    value: `${resource.replace(/(^|-)([a-z])/g, (_m, _d, c: string) => c.toUpperCase())}MasterController`,
  });
  return MasterController;
}

export const MASTER_CONTROLLERS = MASTER_RESOURCES.map(masterController);
