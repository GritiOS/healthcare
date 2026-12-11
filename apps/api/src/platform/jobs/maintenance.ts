import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { sql } from 'drizzle-orm';
import { AuditSealer } from '../audit/audit-sealer';
import { ENV, Env } from '../config/env';
import { DatabaseService } from '../database/database.service';

const QUEUE = 'platform-maintenance';

/** Scheduled platform maintenance: audit partitions ahead of time and audit sealing. */
@Injectable()
export class MaintenanceJobs implements OnModuleDestroy {
  private readonly logger = new Logger(MaintenanceJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly db: DatabaseService,
    private readonly sealer: AuditSealer,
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
    await this.queue.upsertJobScheduler('audit-seal', { every: 10 * 60 * 1000 }, { name: 'audit-seal' });
    this.worker = new Worker(
      QUEUE,
      async (job) => {
        if (job.name === 'audit-partitions')
          this.logger.log({ created: await this.ensureAuditPartitions() }, 'Audit partitions ensured');
        if (job.name === 'audit-seal')
          this.logger.log({ seals: await this.sealer.sealAll() }, 'Audit events sealed');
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
