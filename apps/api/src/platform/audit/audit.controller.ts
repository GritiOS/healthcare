import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  auditListSchema,
  AuditQuery,
  auditQuerySchema,
  auditVerificationSchema,
  platformAuditQuerySchema,
} from '@hms/contracts';
import { z } from 'zod';
import { PlatformApi, TenantApi } from '../auth/realm';
import { RequirePermission } from '../authorization/permission';
import { RequestContextStore } from '../context/request-context';
import { DatabaseService } from '../database/database.service';
import { ApiContract, ZQuery } from '../http/zod';
import { AuditQueryService } from './audit-query.service';
import { AuditSealer } from './audit-sealer';

@ApiTags('Audit')
@TenantApi()
@Controller('api/v1/audit-events')
export class AuditController {
  constructor(
    private readonly db: DatabaseService,
    private readonly query: AuditQueryService,
  ) {}

  @Get()
  @RequirePermission('audit:view')
  @ApiContract({
    summary: 'Audit log of the organization (scope-filtered)',
    query: auditQuerySchema,
    response: auditListSchema,
  })
  list(@ZQuery(auditQuerySchema) q: AuditQuery) {
    const tenantId = RequestContextStore.requireTenantId();
    return this.db.tenantTransaction(tenantId, (db) => this.query.tenant(db, q));
  }
}

const platformQuery = platformAuditQuerySchema.extend({
  platformOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
const verifyQuery = z.object({ tenantId: z.uuid().optional() });

@ApiTags('Platform · Audit')
@PlatformApi()
@Controller('api/v1/platform/audit')
export class PlatformAuditController {
  constructor(
    private readonly db: DatabaseService,
    private readonly query: AuditQueryService,
    private readonly sealer: AuditSealer,
  ) {}

  @Get('events')
  @RequirePermission('platform.audit:view')
  @ApiContract({
    summary: 'Audit events across the platform',
    query: platformQuery,
    response: auditListSchema,
  })
  list(@ZQuery(platformQuery) q: z.infer<typeof platformQuery>) {
    return this.db.platformTransaction((db) => this.query.platform(db, q));
  }

  @Get('integrity')
  @RequirePermission('platform.audit:view')
  @ApiContract({
    summary: 'Verify the sealed audit chain of a tenant (or platform-level events)',
    query: verifyQuery,
    response: auditVerificationSchema,
  })
  verify(@ZQuery(verifyQuery) q: z.infer<typeof verifyQuery>) {
    return this.sealer.verify(q.tenantId ?? 'platform');
  }
}
