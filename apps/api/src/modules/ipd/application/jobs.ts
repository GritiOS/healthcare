import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { sql } from 'drizzle-orm';
import { ENV, Env } from '../../../platform/config';
import { DatabaseService } from '../../../platform/database';
import { BedChargesService } from './bed-charges.service';

const QUEUE = 'ipd-bed-days';

/**
 * R14-7: posts the completed bed days of open admissions. Runs every hour so each branch's midnight is covered in
 * its own time zone; posting is idempotent (worker process).
 */
@Injectable()
export class IpdJobs implements OnModuleDestroy {
  private readonly logger = new Logger(IpdJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly db: DatabaseService,
    private readonly bedCharges: BedChargesService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async postBedDays(): Promise<number> {
    const tenants = await this.db.platformTransaction((db) =>
      db.execute<{ id: string }>(sql`SELECT id FROM platform.tenants WHERE status = 'active'`),
    );
    let total = 0;
    for (const { id } of tenants.rows)
      total += await this.db.tenantTransaction(id, (db) => this.bedCharges.postAll(db, id));
    return total;
  }

  async start(): Promise<void> {
    const connection = { url: this.env.REDIS_URL, maxRetriesPerRequest: null } as const;
    this.queue = new Queue(QUEUE, { connection });
    await this.queue.upsertJobScheduler('bed-days', { every: 60 * 60 * 1000 }, { name: 'bed-days' });
    this.worker = new Worker(
      QUEUE,
      async () => {
        const posted = await this.postBedDays();
        if (posted) this.logger.log({ posted }, 'Bed days posted');
      },
      { connection, concurrency: 1 },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
