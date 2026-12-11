import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { ENV, Env } from '../../../platform/config';
import { SubscriptionLifecycle } from './lifecycle.service';

const QUEUE = 'subscription-lifecycle';

/** Hourly lifecycle run in the worker process (one run at a time across worker replicas via BullMQ). */
@Injectable()
export class SubscriptionJobs implements OnModuleDestroy {
  private readonly logger = new Logger(SubscriptionJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly lifecycle: SubscriptionLifecycle,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async start(): Promise<void> {
    const connection = { url: this.env.REDIS_URL, maxRetriesPerRequest: null } as const;
    this.queue = new Queue(QUEUE, { connection });
    await this.queue.upsertJobScheduler('hourly', { every: 60 * 60 * 1000 }, { name: 'run' });
    this.worker = new Worker(
      QUEUE,
      async () => this.logger.log(await this.lifecycle.run(), 'Subscription lifecycle run'),
      { connection, concurrency: 1 },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
