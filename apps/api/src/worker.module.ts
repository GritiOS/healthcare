import { DynamicModule, Module } from '@nestjs/common';
import { AccessModule } from './modules/access';
import { AppointmentsModule } from './modules/appointments';
import { BillingModule } from './modules/billing';
import { OpdModule } from './modules/opd';
import { IpdModule } from './modules/ipd';
import { HrModule } from './modules/hr';
import { AnalyticsModule } from './modules/analytics';
import { IntegrationsModule } from './modules/integrations';
import { InteropModule } from './modules/interop';
import { SubscriptionsModule } from './modules/subscriptions';
import { OrganizationModule, OrganizationScopeResolver } from './modules/organization';
import { ConfigModule, Env } from './platform/config';
import { PlatformCoreModule } from './platform/core.module';
import { DatabaseModule } from './platform/database';
import { OutboxRelay } from './platform/events';
import { MaintenanceJobs } from './platform/jobs/maintenance';
import { NotificationJobs } from './platform/notifications';
import { StorageModule } from './platform/storage';
import { loggingModule } from './platform/logging';
import { RedisModule } from './platform/redis';
import { ScopesModule } from './platform/scopes';

/** Composition root of the worker process (outbox relay, event handlers, scheduled jobs). */
@Module({})
export class WorkerModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        ConfigModule.forRoot(env),
        loggingModule(env),
        DatabaseModule,
        RedisModule,
        ScopesModule.register({ imports: [OrganizationModule], resolver: OrganizationScopeResolver }),
        PlatformCoreModule,
        AccessModule,
        SubscriptionsModule,
        StorageModule,
        AppointmentsModule,
        BillingModule,
        OpdModule,
        IpdModule,
        HrModule,
        AnalyticsModule,
        IntegrationsModule,
        InteropModule,
      ],
      providers: [OutboxRelay, MaintenanceJobs, NotificationJobs],
    };
  }
}
