import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { sql } from 'drizzle-orm';
import { ENV, Env } from '../../../platform/config';
import { DatabaseService } from '../../../platform/database';
import { AppointmentsService } from './appointments.service';

const QUEUE = 'appointments-no-show';

/** AP-07: marks no-shows every 15 minutes (worker process). */
@Injectable()
export class AppointmentJobs implements OnModuleDestroy {
  private readonly logger = new Logger(AppointmentJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly db: DatabaseService,
    private readonly appointments: AppointmentsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async markNoShows(now = new Date()): Promise<number> {
    const tenants = await this.db.platformTransaction((db) =>
      db.execute<{ id: string }>(sql`SELECT id FROM platform.tenants WHERE status = 'active'`),
    );
    let total = 0;
    for (const { id } of tenants.rows)
      total += await this.db.tenantTransaction(id, (db) => this.appointments.markNoShows(db, id, now));
    return total;
  }

  async start(): Promise<void> {
    const connection = { url: this.env.REDIS_URL, maxRetriesPerRequest: null } as const;
    this.queue = new Queue(QUEUE, { connection });
    await this.queue.upsertJobScheduler('no-show', { every: 15 * 60 * 1000 }, { name: 'no-show' });
    this.worker = new Worker(
      QUEUE,
      async () => {
        const marked = await this.markNoShows();
        if (marked) this.logger.log({ marked }, 'Appointments marked as no-show');
      },
      { connection, concurrency: 1 },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
