import { Global, Module } from '@nestjs/common';
import { AuditQueryService } from './audit/audit-query.service';
import { AuditSealer } from './audit/audit-sealer';
import { AuditService } from './audit/audit.service';
import { AccessTokenService } from './auth/access-token.service';
import { SessionRevocations } from './auth/session-revocations';
import { AccessService } from './authorization/access.service';
import { RateLimitService } from './http/rate-limit.service';
import { MailService } from './mail/mail.service';
import { TenantStatusCache } from './tenancy/tenant-status.cache';
import {
  DefaultsEntitlementProvider,
  ENTITLEMENT_PROVIDER,
  EntitlementService,
} from './entitlements/entitlement.service';
import { EventHandlerRegistry } from './events/event-handler.registry';
import { OutboxService } from './events/outbox.service';
import { NumberingService } from './numbering/numbering.service';

/** Shared platform services available to every module (MODULE_DEPENDENCIES.md §4). */
@Global()
@Module({
  providers: [
    AuditService,
    AuditQueryService,
    AuditSealer,
    AccessTokenService,
    SessionRevocations,
    AccessService,
    RateLimitService,
    MailService,
    TenantStatusCache,
    OutboxService,
    EventHandlerRegistry,
    NumberingService,
    EntitlementService,
    { provide: ENTITLEMENT_PROVIDER, useClass: DefaultsEntitlementProvider },
  ],
  exports: [
    AuditService,
    AuditQueryService,
    AuditSealer,
    OutboxService,
    EventHandlerRegistry,
    NumberingService,
    EntitlementService,
    AccessTokenService,
    SessionRevocations,
    AccessService,
    RateLimitService,
    MailService,
    TenantStatusCache,
  ],
})
export class PlatformCoreModule {}
