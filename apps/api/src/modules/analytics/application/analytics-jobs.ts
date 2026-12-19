import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { and, eq, lte, sql } from 'drizzle-orm';
import { ENV, Env } from '../../../platform/config';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { NotificationRow, NotificationTemplates } from '../../../platform/notifications';
import { reportSchedules, reportSends } from '../infrastructure/schema';
import { REPORT_TEMPLATE, ReportSchedulesService } from './report-schedules.service';

const QUEUE = 'analytics-reports';

/** R16-9: sends the scheduled dashboard reports that are due, every 15 minutes in the worker process. */
@Injectable()
export class AnalyticsJobs implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AnalyticsJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly db: DatabaseService,
    private readonly templates: NotificationTemplates,
    private readonly schedules: ReportSchedulesService,
    private readonly entitlements: EntitlementService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.templates.register(REPORT_TEMPLATE, (db, n) => this.render(db, n));
  }

  /** Sends one tenant's due reports; returns the reports sent. */
  async runTenant(db: Db, tenantId: string, now = new Date()): Promise<number> {
    const due = await db
      .select()
      .from(reportSchedules)
      .where(and(eq(reportSchedules.isActive, true), lte(reportSchedules.nextRunAt, now)))
      .for('update', { skipLocked: true });
    if (!due.length) return 0;
    // Nothing is sent while the organization's plan has analytics turned off; the schedules move on (R16-11).
    const enabled = await this.entitlements.isFeatureEnabled(db, tenantId, 'module.analytics');
    let sent = 0;
    for (const row of due) {
      if (!enabled) await this.schedules.skip(db, tenantId, row);
      else if (await this.schedules.send(db, tenantId, row, row.nextRunAt, true)) sent += 1;
      else await this.schedules.skip(db, tenantId, row);
    }
    return sent;
  }

  async runAll(): Promise<number> {
    const tenants = await this.db.platformTransaction((db) =>
      db.execute<{ id: string }>(sql`SELECT id FROM platform.tenants WHERE status = 'active'`),
    );
    let total = 0;
    for (const { id } of tenants.rows)
      total += await this.db.tenantTransaction(id, (db) => this.runTenant(db, id));
    return total;
  }

  private async render(db: Db, n: NotificationRow) {
    const [s] = await db.select().from(reportSends).where(eq(reportSends.id, n.resourceId));
    if (!s) return null;
    return {
      subject: s.subject,
      text: s.summary,
      attachments: [
        {
          filename: `dashboard-${s.periodFrom}-${s.periodTo}.csv`,
          contentType: 'text/csv; charset=utf-8',
          content: Buffer.from(`\ufeff${s.csv}`, 'utf8'),
        },
      ],
    };
  }

  async start(): Promise<void> {
    const connection = { url: this.env.REDIS_URL, maxRetriesPerRequest: null } as const;
    this.queue = new Queue(QUEUE, { connection });
    await this.queue.upsertJobScheduler(
      'scheduled-reports',
      { every: 15 * 60 * 1000 },
      { name: 'scheduled-reports' },
    );
    this.worker = new Worker(
      QUEUE,
      async () => {
        const sent = await this.runAll();
        if (sent) this.logger.log({ sent }, 'Scheduled reports sent');
      },
      { connection, concurrency: 1 },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
