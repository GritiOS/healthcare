import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { ENV, Env } from '../../../platform/config';
import { DatabaseService, Db } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { NotificationRow, NotificationService, NotificationTemplates } from '../../../platform/notifications';
import { employeeCredentials, employees } from '../infrastructure/schema';
import { addDays, HrSource } from './hr-source';

const QUEUE = 'hr-credential-alerts';
export const CREDENTIAL_TEMPLATE = 'hr.credential_expiring';
const date = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

/**
 * R15-61: emails the employee and the HR mailbox (`hr.alertEmail`) when a registration or licence is within
 * `hr.credentialAlertDays` of expiry, once per expiry date. Runs every six hours in the worker process.
 */
@Injectable()
export class HrJobs implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HrJobs.name);
  private queue?: Queue;
  private worker?: Worker;

  constructor(
    private readonly db: DatabaseService,
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplates,
    private readonly source: HrSource,
    private readonly entitlements: EntitlementService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.templates.register(CREDENTIAL_TEMPLATE, (db, n) => this.render(db, n));
  }

  /** Queues alerts for one tenant; returns the credentials alerted. */
  async alertTenant(db: Db, tenantId: string): Promise<number> {
    // Nothing is sent for an organization whose plan has HR turned off (m7).
    if (!(await this.entitlements.isFeatureEnabled(db, tenantId, 'module.hr'))) return 0;
    const days = await this.source.setting<number>(db, tenantId, 'hr.credentialAlertDays');
    const mailbox = await this.source.setting<string>(db, tenantId, 'hr.alertEmail');
    const today = await this.source.orgToday(db, tenantId);
    const due = await db
      .select({ credential: employeeCredentials, employee: employees })
      .from(employeeCredentials)
      .innerJoin(employees, eq(employees.id, employeeCredentials.employeeId))
      .where(
        and(
          eq(employeeCredentials.isActive, true),
          lte(employeeCredentials.expiresOn, addDays(today, days)),
          or(
            isNull(employeeCredentials.alertedFor),
            sql`${employeeCredentials.alertedFor} <> ${employeeCredentials.expiresOn}`,
          ),
          or(isNull(employees.leftOn), sql`${employees.leftOn} >= ${today}::date`),
        ),
      );
    if (!due.length) return 0;
    const members = await this.source.members(
      db,
      due.map((d) => d.employee.membershipId),
    );
    for (const { credential: c, employee: e } of due) {
      const own = e.membershipId ? members.get(e.membershipId)?.email : e.email;
      const recipients = [...new Set([own, mailbox].filter((x): x is string => !!x))];
      for (const recipient of recipients)
        await this.notifications.enqueue(db, tenantId, {
          channel: 'email',
          template: CREDENTIAL_TEMPLATE,
          recipient,
          resourceType: 'employee_credential',
          resourceId: c.id,
          branchId: e.branchId,
          essential: true,
          dedupeKey: `credential:${c.id}:${c.expiresOn}:${recipient}`,
        });
      await db
        .update(employeeCredentials)
        .set({ alertedFor: c.expiresOn })
        .where(eq(employeeCredentials.id, c.id));
    }
    return due.length;
  }

  async alertAll(): Promise<number> {
    const tenants = await this.db.platformTransaction((db) =>
      db.execute<{ id: string }>(sql`SELECT id FROM platform.tenants WHERE status = 'active'`),
    );
    let total = 0;
    for (const { id } of tenants.rows)
      total += await this.db.tenantTransaction(id, (db) => this.alertTenant(db, id));
    return total;
  }

  private async render(db: Db, n: NotificationRow) {
    const [row] = await db
      .select({ credential: employeeCredentials, employee: employees })
      .from(employeeCredentials)
      .innerJoin(employees, eq(employees.id, employeeCredentials.employeeId))
      .where(eq(employeeCredentials.id, n.resourceId));
    if (!row || !row.credential.isActive || !row.credential.expiresOn) return null;
    const { credential: c, employee: e } = row;
    const name = e.membershipId
      ? ((await this.source.members(db, [e.membershipId])).get(e.membershipId)?.name ?? '')
      : (e.fullName ?? '');
    const expired = c.expiresOn! < (await this.source.orgToday(db, n.tenantId));
    const what = [c.title, c.number ? `(${c.number})` : null].filter(Boolean).join(' ');
    return {
      subject: `${expired ? 'Expired' : 'Expiring'}: ${c.title} of ${name}`,
      text: [
        `The ${what} of ${name} (${e.number}) ${expired ? 'expired' : 'expires'} on ${date(c.expiresOn!)}.`,
        '',
        'Please renew it and update the employee record in HR.',
      ].join('\n'),
    };
  }

  async start(): Promise<void> {
    const connection = { url: this.env.REDIS_URL, maxRetriesPerRequest: null } as const;
    this.queue = new Queue(QUEUE, { connection });
    await this.queue.upsertJobScheduler(
      'credential-alerts',
      { every: 6 * 60 * 60 * 1000 },
      { name: 'credential-alerts' },
    );
    this.worker = new Worker(
      QUEUE,
      async () => {
        const alerted = await this.alertAll();
        if (alerted) this.logger.log({ alerted }, 'Credential expiry alerts queued');
      },
      { connection, concurrency: 1 },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
