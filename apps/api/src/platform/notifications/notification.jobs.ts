import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { ENV, Env } from '../config/env';
import { NotificationService } from './notification.service';

const QUEUE = 'notifications-dispatch';

/** Sends due notifications every minute (worker process). */
@Injectable()
export class NotificationJobs implements OnModuleDestroy {
  private readonly logger = new Logger(NotificationJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly notifications: NotificationService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async start(): Promise<void> {
    const connection = { url: this.env.REDIS_URL, maxRetriesPerRequest: null } as const;
    this.queue = new Queue(QUEUE, { connection });
    await this.queue.upsertJobScheduler('dispatch', { every: 60 * 1000 }, { name: 'dispatch' });
    this.worker = new Worker(
      QUEUE,
      async () => {
        const r = await this.notifications.dispatchDue();
        if (r.sent || r.skipped || r.failed) this.logger.log(r, 'Notifications dispatched');
      },
      { connection, concurrency: 1 },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
