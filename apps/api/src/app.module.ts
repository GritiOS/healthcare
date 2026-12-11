import { DynamicModule, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AuthenticationGuard } from './platform/auth';
import { PermissionGuard } from './platform/authorization';
import { ConfigModule, Env } from './platform/config';
import { PlatformCoreModule } from './platform/core.module';
import { DatabaseModule } from './platform/database';
import { HealthController } from './platform/health/health.controller';
import { EtagInterceptor } from './platform/http/etag.interceptor';
import { IdempotencyInterceptor } from './platform/http/idempotency.interceptor';
import { ProblemFilter } from './platform/http/problem.filter';
import { RequestContextMiddleware } from './platform/http/request-context.middleware';
import { loggingModule } from './platform/logging';
import { RedisModule } from './platform/redis';
import { SettingsModule } from './platform/settings';
import { TenantGuard } from './platform/tenancy';
import { OrganizationModule, OrganizationScopeResolver } from './modules/organization';
import { TenantsModule } from './modules/tenants';

/** Composition root of the HTTP process. Global guards run in order: authentication → tenant → permission. */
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
        PlatformCoreModule,
        OrganizationModule,
        TenantsModule,
        SettingsModule.register({ imports: [OrganizationModule], resolver: OrganizationScopeResolver }),
      ],
      controllers: [HealthController],
      providers: [
        { provide: APP_GUARD, useClass: AuthenticationGuard },
        { provide: APP_GUARD, useClass: TenantGuard },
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
