import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  reasonBodySchema,
  registerTenantSchema,
  RegisterTenantInput,
  tenantListQuerySchema,
  tenantListSchema,
  tenantSchema,
  updateTenantSchema,
  UpdateTenantInput,
} from '@hms/contracts';
import { z } from 'zod';
import { PlatformApi } from '../../../platform/auth';
import { RequirePermission } from '../../../platform/authorization';
import { ApiContract, IfMatchVersion, ZBody, ZQuery } from '../../../platform/http';
import { TenantsService } from '../application/tenants.service';

const uuid = new ParseUUIDPipe({ version: '7', errorHttpStatusCode: 404 });
const registeredTenantSchema = tenantSchema.extend({
  hospitalId: z.string(),
  branchId: z.string(),
  ownerMembershipId: z.string(),
});

@ApiTags('Platform · Tenants')
@PlatformApi()
@Controller('api/v1/platform/tenants')
export class TenantsController {
  constructor(private readonly tenants: TenantsService) {}

  @Post()
  @RequirePermission('platform.tenant:create')
  @ApiContract({
    summary:
      'Register an organization: creates the tenant, organization, default hospital and default branch',
    body: registerTenantSchema,
    response: registeredTenantSchema,
    status: 201,
  })
  register(@ZBody(registerTenantSchema) body: RegisterTenantInput) {
    return this.tenants.register(body);
  }

  @Get()
  @RequirePermission('platform.tenant:view')
  @ApiContract({ summary: 'List tenants', query: tenantListQuerySchema, response: tenantListSchema })
  list(@ZQuery(tenantListQuerySchema) q: z.infer<typeof tenantListQuerySchema>) {
    return this.tenants.list(q);
  }

  @Get(':tenantId')
  @RequirePermission('platform.tenant:view')
  @ApiContract({ summary: 'Get a tenant', response: tenantSchema })
  get(@Param('tenantId', uuid) id: string) {
    return this.tenants.get(id);
  }

  @Patch(':tenantId')
  @RequirePermission('platform.tenant:edit')
  @ApiContract({ summary: 'Update tenant details', body: updateTenantSchema, response: tenantSchema })
  update(
    @Param('tenantId', uuid) id: string,
    @ZBody(updateTenantSchema) body: UpdateTenantInput,
    @IfMatchVersion() version: number,
  ) {
    return this.tenants.update(id, body, version);
  }

  @Post(':tenantId/suspend')
  @HttpCode(200)
  @RequirePermission('platform.tenant:status')
  @ApiContract({
    summary: 'Suspend a tenant (data retained)',
    body: reasonBodySchema,
    response: tenantSchema,
  })
  suspend(
    @Param('tenantId', uuid) id: string,
    @ZBody(reasonBodySchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tenants.changeStatus(id, 'suspend', body.reason, version);
  }

  @Post(':tenantId/reactivate')
  @HttpCode(200)
  @RequirePermission('platform.tenant:status')
  @ApiContract({
    summary: 'Reactivate a suspended or deactivated tenant',
    body: reasonBodySchema,
    response: tenantSchema,
  })
  reactivate(
    @Param('tenantId', uuid) id: string,
    @ZBody(reasonBodySchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tenants.changeStatus(id, 'reactivate', body.reason, version);
  }

  @Post(':tenantId/deactivate')
  @HttpCode(200)
  @RequirePermission('platform.tenant:status')
  @ApiContract({
    summary: 'Deactivate a tenant (data retained, never deleted)',
    body: reasonBodySchema,
    response: tenantSchema,
  })
  deactivate(
    @Param('tenantId', uuid) id: string,
    @ZBody(reasonBodySchema) body: { reason: string },
    @IfMatchVersion() version: number,
  ) {
    return this.tenants.changeStatus(id, 'deactivate', body.reason, version);
  }
}
