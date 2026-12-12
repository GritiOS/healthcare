import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { sql } from 'drizzle-orm';
import { ENV, Env } from '../../../platform/config';
import { DatabaseService } from '../../../platform/database';
import { EncountersService } from './encounters.service';

const QUEUE = 'opd-day-end';

/** R9-9: closes visits never seen on an earlier day, every 15 minutes (worker process). */
@Injectable()
export class OpdJobs implements OnModuleDestroy {
  private readonly logger = new Logger(OpdJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly db: DatabaseService,
    private readonly encounters: EncountersService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async closeUnseen(): Promise<number> {
    const tenants = await this.db.platformTransaction((db) =>
      db.execute<{ id: string }>(sql`SELECT id FROM platform.tenants WHERE status = 'active'`),
    );
    let total = 0;
    for (const { id } of tenants.rows)
      total += await this.db.tenantTransaction(id, (db) => this.encounters.closeUnseen(db, id));
    return total;
  }

  async start(): Promise<void> {
    const connection = { url: this.env.REDIS_URL, maxRetriesPerRequest: null } as const;
    this.queue = new Queue(QUEUE, { connection });
    await this.queue.upsertJobScheduler('day-end', { every: 15 * 60 * 1000 }, { name: 'day-end' });
    this.worker = new Worker(
      QUEUE,
      async () => {
        const closed = await this.closeUnseen();
        if (closed) this.logger.log({ closed }, 'Unseen visits closed at day end');
      },
      { connection, concurrency: 1 },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
