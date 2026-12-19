import { Injectable } from '@nestjs/common';
import type {
  AnalyticsScope,
  Dashboard,
  ReportFrequency,
  ReportSchedule,
  ReportScheduleInput,
  UpdateReportScheduleInput,
} from '@hms/contracts';
import { desc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { NotificationService } from '../../../platform/notifications';
import { ReportScheduleRow, reportSchedules, reportSends } from '../infrastructure/schema';
import { addDays, AnalyticsService, FIGURE_LABELS, figureValue } from './analytics.service';

export const REPORT_TEMPLATE = 'analytics.report';
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const TRUNC: Record<ReportFrequency, string> = { daily: 'day', weekly: 'week', monthly: 'month' };
const STEP: Record<ReportFrequency, string> = { daily: '1 day', weekly: '7 days', monthly: '1 month' };

/** The date in a time zone (YYYY-MM-DD). */
export const localDate = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    at,
  );

/** R16-9: the last whole period before a day: yesterday, the previous Monday to Sunday, or the previous month. */
export const reportPeriod = (frequency: ReportFrequency, today: string) => {
  if (frequency === 'daily') return { from: addDays(today, -1), to: addDays(today, -1) };
  if (frequency === 'weekly') {
    const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
    return { from: addDays(monday, -7), to: addDays(monday, -1) };
  }
  const to = addDays(`${today.slice(0, 7)}-01`, -1);
  return { from: `${to.slice(0, 7)}-01`, to };
};

const display = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
const rupees = (minor: number) =>
  `₹${(minor / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The email text: figures only, no patient-identifiable data (AN-03). */
export const reportSummary = (d: Dashboard) => {
  const lines = [
    `Dashboard of ${d.scope.name} for ${display(d.range.from)} to ${display(d.range.to)}, compared with ` +
      `${display(d.previousRange.from)} to ${display(d.previousRange.to)}.`,
    '',
  ];
  for (const f of FIGURE_LABELS) {
    const cur = figureValue(d.current, f.section, f.key);
    if (cur === null) continue;
    const prev = figureValue(d.previous, f.section, f.key);
    const show = (v: number) => (f.unit === 'money' ? rupees(v) : String(v));
    lines.push(`${f.label}: ${show(cur)}${prev === null ? '' : ` (previous ${show(prev)})`}`);
  }
  lines.push(
    '',
    'The attached CSV also has the comparison, departments, payers and the trend.',
    'A hospital administrator can pause this report under Analytics, Scheduled reports.',
  );
  return lines.join('\n');
};

/** R16-9 scheduled email reports of the dashboard; AN-03: only holders of `report_schedule:manage` save addresses. */
@Injectable()
export class ReportSchedulesService {
  constructor(
    private readonly analytics: AnalyticsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  private async names(db: Db, rows: ReportScheduleRow[]) {
    if (!rows.length) return new Map<string, string>();
    const ids = `{${[...new Set(rows.map((r) => r.scopeId))].join(',')}}`;
    const r = await db.execute<{ id: string; name: string }>(sql`
      SELECT id::text AS id, display_name AS name FROM app.organizations WHERE id = ANY(${ids}::uuid[])
      UNION ALL SELECT id::text, name FROM app.hospitals WHERE id = ANY(${ids}::uuid[])
      UNION ALL SELECT id::text, name FROM app.branches WHERE id = ANY(${ids}::uuid[])`);
    return new Map(r.rows.map((x) => [x.id, x.name]));
  }

  private describe(row: ReportScheduleRow, name: string): ReportSchedule {
    return {
      id: row.id,
      name: row.name,
      scope: { type: row.scopeType, id: row.scopeId, name },
      frequency: row.frequency,
      recipients: row.recipients,
      isActive: row.isActive,
      nextRunAt: row.nextRunAt.toISOString(),
      lastSentAt: row.lastSentAt?.toISOString() ?? null,
      version: row.version,
    };
  }

  /** The next 07:00 in the scope's time zone that starts a period (daily, Monday or the 1st) after a moment. */
  async nextRun(db: Db, frequency: ReportFrequency, timeZone: string, after = new Date()): Promise<Date> {
    const r = await db.execute<{ next: string }>(sql`
      WITH l AS (SELECT (${after.toISOString()}::timestamptz AT TIME ZONE ${timeZone}) AS t),
           c AS (SELECT date_trunc(${TRUNC[frequency]}, l.t) + interval '7 hours' AS c, l.t FROM l)
      SELECT extract(epoch FROM ((CASE WHEN c.c > c.t THEN c.c ELSE c.c + ${STEP[frequency]}::interval END)
                                 AT TIME ZONE ${timeZone})) AS next FROM c`);
    return new Date(Number(r.rows[0]!.next) * 1000);
  }

  private async scopeOf(db: Db, tenantId: string, type: AnalyticsScope, id: string | undefined) {
    const { scope, chain } = await this.analytics.authorizedScope(db, tenantId, type, id, 'analytics:view');
    this.access.assert('report_schedule:manage', chain, 'Report schedule');
    return scope;
  }

  private async load(db: Db, tenantId: string, id: string, lock = false) {
    const q = db.select().from(reportSchedules).where(eq(reportSchedules.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Report schedule');
    const chain =
      row.scopeType === 'organization'
        ? { organizationId: tenantId }
        : await this.access.chain(db, row.scopeType, row.scopeId);
    if (!chain || !this.access.covers('report_schedule:manage', chain))
      throw Errors.notFound('Report schedule');
    return row;
  }

  async list(db: Db, tenantId: string) {
    const rows = await db.select().from(reportSchedules).orderBy(reportSchedules.name, reportSchedules.id);
    const visible: ReportScheduleRow[] = [];
    for (const row of rows) {
      const chain =
        row.scopeType === 'organization'
          ? { organizationId: tenantId }
          : await this.access.chain(db, row.scopeType, row.scopeId);
      if (chain && this.access.covers('report_schedule:manage', chain)) visible.push(row);
    }
    const names = await this.names(db, visible);
    return { data: visible.map((r) => this.describe(r, names.get(r.scopeId) ?? '')) };
  }

  async create(db: Db, tenantId: string, input: ReportScheduleInput) {
    const scope = await this.scopeOf(db, tenantId, input.scopeType, input.scopeId);
    const recipients = [...new Set(input.recipients.map((r) => r.toLowerCase()))];
    const [row] = await db
      .insert(reportSchedules)
      .values({
        id: newId(),
        tenantId,
        name: input.name,
        scopeType: scope.type,
        scopeId: scope.id,
        frequency: input.frequency,
        recipients,
        nextRunAt: await this.nextRun(db, input.frequency, scope.timeZone),
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'report_schedule.created',
      resourceType: 'report_schedule',
      resourceId: row!.id,
      changes: {
        scopeType: scope.type,
        scopeId: scope.id,
        frequency: input.frequency,
        recipients: recipients.length,
      },
    });
    return this.describe(row!, scope.name);
  }

  async update(db: Db, tenantId: string, id: string, version: number, input: UpdateReportScheduleInput) {
    const before = await this.load(db, tenantId, id, true);
    if (before.version !== version) throw Errors.versionMismatch();
    const scope = await this.scopeOf(db, tenantId, before.scopeType, before.scopeId);
    const frequency = input.frequency ?? before.frequency;
    const restart =
      (input.frequency && input.frequency !== before.frequency) || (input.isActive && !before.isActive);
    const [after] = await db
      .update(reportSchedules)
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.recipients && { recipients: [...new Set(input.recipients.map((r) => r.toLowerCase()))] }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
        frequency,
        ...(restart && { nextRunAt: await this.nextRun(db, frequency, scope.timeZone) }),
        updatedAt: new Date(),
        updatedBy: actorId(),
        version: before.version + 1,
      })
      .where(eq(reportSchedules.id, id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action:
        input.isActive === false && before.isActive
          ? 'report_schedule.paused'
          : input.isActive && !before.isActive
            ? 'report_schedule.resumed'
            : 'report_schedule.updated',
      resourceType: 'report_schedule',
      resourceId: id,
      changes: { fields: Object.keys(input) },
    });
    return this.describe(after!, scope.name);
  }

  async sends(db: Db, tenantId: string, id: string) {
    await this.load(db, tenantId, id);
    const rows = await db
      .select()
      .from(reportSends)
      .where(eq(reportSends.scheduleId, id))
      .orderBy(desc(reportSends.sentAt), desc(reportSends.id))
      .limit(50);
    return {
      data: rows.map((s) => ({
        id: s.id,
        from: s.periodFrom,
        to: s.periodTo,
        recipients: s.recipients,
        sentAt: s.sentAt.toISOString(),
      })),
    };
  }

  /** Sends the last whole period now (a test send); the schedule keeps its next run. */
  async sendNow(db: Db, tenantId: string, id: string) {
    const row = await this.load(db, tenantId, id, true);
    await this.scopeOf(db, tenantId, row.scopeType, row.scopeId);
    const sent = await this.send(db, tenantId, row, new Date(), false);
    if (!sent) throw Errors.notFound('Report schedule');
    return sent;
  }

  /**
   * Computes the dashboard of the period before `at`, logs it and queues one email per recipient. Runs as the
   * system for due schedules: no pay figures in emails (HR-03).
   */
  async send(db: Db, tenantId: string, row: ReportScheduleRow, at: Date, advance: boolean) {
    const scope = await this.analytics.loadScope(db, tenantId, row.scopeType, row.scopeId);
    if (!scope) return null;
    const period = reportPeriod(row.frequency, localDate(at, scope.timeZone));
    const dashboard = await this.analytics.compute(db, scope, period.from, period.to, false);
    const [sent] = await db
      .insert(reportSends)
      .values({
        id: newId(),
        tenantId,
        scheduleId: row.id,
        periodFrom: period.from,
        periodTo: period.to,
        recipients: row.recipients,
        subject: `${row.name}: ${scope.name}, ${display(period.from)}${period.from === period.to ? '' : ` to ${display(period.to)}`}`,
        summary: reportSummary(dashboard),
        csv: this.analytics.toCsv(dashboard),
      })
      .returning();
    for (const recipient of row.recipients)
      await this.notifications.enqueue(db, tenantId, {
        channel: 'email',
        template: REPORT_TEMPLATE,
        recipient,
        resourceType: 'report_send',
        resourceId: sent!.id,
        branchId: scope.type === 'branch' ? scope.id : null,
        dedupeKey: `report:${sent!.id}:${recipient}`,
      });
    await db
      .update(reportSchedules)
      .set({
        lastSentAt: sent!.sentAt,
        ...(advance && { nextRunAt: await this.nextRun(db, row.frequency, scope.timeZone) }),
      })
      .where(eq(reportSchedules.id, row.id));
    await this.audit.record(db, {
      tenantId,
      action: 'report_schedule.sent',
      resourceType: 'report_schedule',
      resourceId: row.id,
      changes: { from: period.from, to: period.to, recipients: row.recipients.length },
    });
    return {
      id: sent!.id,
      from: period.from,
      to: period.to,
      recipients: row.recipients,
      sentAt: sent!.sentAt.toISOString(),
    };
  }

  /** Moves a due schedule on without sending (the organization's plan has analytics turned off). */
  async skip(db: Db, tenantId: string, row: ReportScheduleRow) {
    const scope = await this.analytics.loadScope(db, tenantId, row.scopeType, row.scopeId);
    await db
      .update(reportSchedules)
      .set({ nextRunAt: await this.nextRun(db, row.frequency, scope?.timeZone ?? 'UTC') })
      .where(eq(reportSchedules.id, row.id));
  }
}
