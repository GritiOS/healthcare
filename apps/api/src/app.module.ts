import { DynamicModule, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AccessModule, AccessResolver } from './modules/access';
import { MastersModule } from './modules/masters';
import { OrganizationModule, OrganizationScopeResolver } from './modules/organization';
import { PatientsModule } from './modules/patients';
import { AppointmentsModule } from './modules/appointments';
import { BillingModule } from './modules/billing';
import { ClinicalModule } from './modules/clinical';
import { DiagnosticsModule } from './modules/diagnostics';
import { InventoryModule } from './modules/inventory';
import { PharmacyModule } from './modules/pharmacy';
import { InsuranceModule } from './modules/insurance';
import { OtModule } from './modules/ot';
import { HrModule } from './modules/hr';
import { AnalyticsModule } from './modules/analytics';
import { EnterpriseModule } from './modules/enterprise';
import { IntegrationsModule } from './modules/integrations';
import { InteropModule } from './modules/interop';
import { OperationsModule } from './modules/operations';
import { FacilitiesModule } from './modules/facilities';
import { IpdModule } from './modules/ipd';
import { OrdersModule } from './modules/orders';
import { OpdModule } from './modules/opd';
import { NotificationsController } from './platform/notifications';
import { SubscriptionsModule } from './modules/subscriptions';
import { TenantsModule } from './modules/tenants';
import { AuditController, PlatformAuditController } from './platform/audit';
import { AuthenticationGuard } from './platform/auth';
import { PERMISSION_RESOLVER, PermissionGuard } from './platform/authorization';
import { ConfigModule, Env } from './platform/config';
import { PlatformCoreModule } from './platform/core.module';
import { DatabaseModule } from './platform/database';
import { HealthController } from './platform/health/health.controller';
import { EtagInterceptor } from './platform/http/etag.interceptor';
import { IdempotencyInterceptor } from './platform/http/idempotency.interceptor';
import { ProblemFilter } from './platform/http/problem.filter';
import { RequestContextMiddleware } from './platform/http/request-context.middleware';
import { RequestRateLimitGuard } from './platform/http/request-rate-limit.guard';
import { HttpMetrics } from './platform/metrics/http-metrics';
import { MetricsController } from './platform/metrics/metrics.controller';
import { loggingModule } from './platform/logging';
import { RedisModule } from './platform/redis';
import { ScopesModule } from './platform/scopes';
import { SettingsModule } from './platform/settings';
import { StorageModule } from './platform/storage';
import { RealmGuard } from './platform/tenancy';

/**
 * Composition root of the HTTP process. Global guards run in order: authentication → realm/tenant → permission.
 * Platform interfaces (scope and permission resolvers) are bound to their module implementations here.
 */
@Module({})
export class AppModule implements NestModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.forRoot(env),
        loggingModule(env),
        DatabaseModule,
        RedisModule,
        ScopesModule.register({ imports: [OrganizationModule], resolver: OrganizationScopeResolver }),
        PlatformCoreModule,
        StorageModule,
        OrganizationModule,
        AccessModule,
        SubscriptionsModule,
        TenantsModule,
        SettingsModule,
        MastersModule,
        PatientsModule,
        AppointmentsModule,
        BillingModule,
        OpdModule,
        ClinicalModule,
        OrdersModule,
        DiagnosticsModule,
        InventoryModule,
        PharmacyModule,
        IpdModule,
        InsuranceModule,
        OtModule,
        FacilitiesModule,
        HrModule,
        AnalyticsModule,
        EnterpriseModule,
        IntegrationsModule,
        InteropModule,
        OperationsModule,
      ],
      controllers: [
        HealthController,
        MetricsController,
        AuditController,
        PlatformAuditController,
        NotificationsController,
      ],
      providers: [
        HttpMetrics,
        { provide: PERMISSION_RESOLVER, useExisting: AccessResolver },
        { provide: APP_GUARD, useClass: AuthenticationGuard },
        { provide: APP_GUARD, useClass: RequestRateLimitGuard },
        { provide: APP_GUARD, useClass: RealmGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
        { provide: APP_INTERCEPTOR, useClass: EtagInterceptor },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*path');
  }
}
