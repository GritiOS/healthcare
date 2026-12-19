import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { RoleTemplateSyncJob } from './modules/access';
import { SubscriptionJobs } from './modules/subscriptions';
import { AppointmentJobs } from './modules/appointments';
import { OpdJobs } from './modules/opd';
import { IpdJobs } from './modules/ipd';
import { HrJobs } from './modules/hr';
import { AnalyticsJobs } from './modules/analytics';
import { WebhooksService } from './modules/integrations';
import { NotificationJobs } from './platform/notifications';
import { OutboxRelay } from './platform/events';
import { MaintenanceJobs } from './platform/jobs/maintenance';
import { loadEnv } from './platform/config';
import { WorkerModule } from './worker.module';

async function main(): Promise<void> {
  const env = loadEnv();
  const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(env), { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  await app.get(RoleTemplateSyncJob).run();
  await app.get(MaintenanceJobs).start();
  await app.get(SubscriptionJobs).start();
  await app.get(NotificationJobs).start();
  await app.get(AppointmentJobs).start();
  await app.get(OpdJobs).start();
  await app.get(IpdJobs).start();
  await app.get(HrJobs).start();
  await app.get(AnalyticsJobs).start();
  await app.get(WebhooksService).start();
  app.get(OutboxRelay).start();
}

main().catch((err: Error) => {
  // eslint-disable-next-line no-console
  console.error(`Start-up failed: ${err.message}`);
  process.exit(1);
});
