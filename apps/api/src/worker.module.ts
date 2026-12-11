import { DynamicModule, Module } from '@nestjs/common';
import { ConfigModule, Env } from './platform/config';
import { PlatformCoreModule } from './platform/core.module';
import { DatabaseModule } from './platform/database';
import { OutboxRelay } from './platform/events';
import { MaintenanceJobs } from './platform/jobs/maintenance';
import { loggingModule } from './platform/logging';
import { RedisModule } from './platform/redis';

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
        PlatformCoreModule,
      ],
      providers: [OutboxRelay, MaintenanceJobs],
    };
  }
}
