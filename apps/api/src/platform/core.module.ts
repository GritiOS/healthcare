import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit/audit.service';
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
    OutboxService,
    EventHandlerRegistry,
    NumberingService,
    EntitlementService,
    { provide: ENTITLEMENT_PROVIDER, useClass: DefaultsEntitlementProvider },
  ],
  exports: [AuditService, OutboxService, EventHandlerRegistry, NumberingService, EntitlementService],
})
export class PlatformCoreModule {}
