import { Module } from '@nestjs/common';
import { OrganizationModule } from '../organization';
import {
  PlatformCatalogController,
  PlatformSubscriptionsController,
  TenantSubscriptionController,
} from './api/controllers';
import { CatalogService } from './application/catalog.service';
import { InvoicesService } from './application/invoices.service';
import { SubscriptionJobs } from './application/jobs';
import { SubscriptionLifecycle } from './application/lifecycle.service';
import { ManualPaymentGateway, PAYMENT_GATEWAY } from './application/payment-gateway';
import { PlatformSettingsService } from './application/platform-settings.service';
import { SubscriptionsService } from './application/subscriptions.service';

/** Subscription engine (catalog module A, revenue side). */
@Module({
  imports: [OrganizationModule],
  controllers: [TenantSubscriptionController, PlatformCatalogController, PlatformSubscriptionsController],
  providers: [
    CatalogService,
    InvoicesService,
    SubscriptionsService,
    SubscriptionLifecycle,
    SubscriptionJobs,
    PlatformSettingsService,
    { provide: PAYMENT_GATEWAY, useClass: ManualPaymentGateway },
  ],
  exports: [SubscriptionsService, SubscriptionLifecycle, SubscriptionJobs],
})
export class SubscriptionsModule {}
