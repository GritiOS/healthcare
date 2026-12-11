import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { sql } from 'drizzle-orm';
import { ENV, Env } from '../config/env';
import { DatabaseService } from '../database/database.service';

const QUEUE = 'platform-maintenance';

/** Scheduled platform maintenance: keeps audit partitions created ahead of time. */
@Injectable()
export class MaintenanceJobs implements OnModuleDestroy {
  private readonly logger = new Logger(MaintenanceJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly db: DatabaseService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async ensureAuditPartitions(): Promise<number> {
    return this.db.platformTransaction(async (db) => {
      const { rows } = await db.execute<{ created: number }>(
        sql`SELECT audit.ensure_partitions(3) AS created`,
      );
      return Number(rows[0]?.created ?? 0);
    });
  }

  async start(): Promise<void> {
    const connection = { url: this.env.REDIS_URL, maxRetriesPerRequest: null } as const;
    this.queue = new Queue(QUEUE, { connection });
    await this.queue.upsertJobScheduler(
      'audit-partitions',
      { pattern: '15 2 * * *' },
      { name: 'audit-partitions' },
    );
    this.worker = new Worker(
      QUEUE,
      async (job) => {
        if (job.name === 'audit-partitions') {
          const created = await this.ensureAuditPartitions();
          this.logger.log({ created }, 'Audit partitions ensured');
        }
      },
      { connection },
    );
    await this.ensureAuditPartitions();
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
