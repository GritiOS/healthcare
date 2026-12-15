import { Injectable } from '@nestjs/common';
import type { HousekeepingInput, HousekeepingTask } from '@hms/contracts';
import { and, desc, eq, inArray, SQL, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { Errors } from '../../../platform/http';
import { BedEvent, BedHousekeeping, BedHousekeepingListener } from '../../ipd';
import { HousekeepingRow, HousekeepingStatus, housekeepingTasks } from '../infrastructure/schema';
import { actorId, FacilitiesSource, iso } from './facilities-source';

const OPEN: HousekeepingStatus[] = ['open', 'in_progress'];
const minutes = (r: HousekeepingRow) =>
  r.doneAt ? Math.round((r.doneAt.getTime() - r.createdAt.getTime()) / 60000) : null;

/**
 * Housekeeping tasks (R15-46): a bed left by a patient (bed status `cleaning`, Phase 14A) raises a bed-cleaning task;
 * area and other tasks are raised by hand. Tasks are assigned, started and done; a bed task done marks the bed clean,
 * and a bed marked clean on the bed board closes its task. Turnaround is the time from raised to done.
 */
@Injectable()
export class HousekeepingService implements BedHousekeepingListener {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly beds: BedHousekeeping,
    private readonly source: FacilitiesSource,
  ) {}

  async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
  }

  // ------------------------------------------------------------------------------------------------ bed hook
  async cleaning(db: Db, bed: BedEvent): Promise<void> {
    if (!(await this.entitlements.isFeatureEnabled(db, bed.tenantId, 'module.stores'))) return;
    const branch = await this.source.branch(db, bed.branchId);
    if (!branch) return;
    await db
      .insert(housekeepingTasks)
      .values({
        id: newId(),
        tenantId: bed.tenantId,
        hospitalId: branch.hospitalId,
        branchId: bed.branchId,
        kind: 'bed_cleaning',
        bedId: bed.bedId,
        wardId: bed.wardId,
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .onConflictDoNothing();
  }

  async cleaned(db: Db, bed: BedEvent): Promise<void> {
    await db
      .update(housekeepingTasks)
      .set({
        status: 'done',
        doneAt: new Date(),
        doneBy: actorId(),
        version: sql`${housekeepingTasks.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(housekeepingTasks.bedId, bed.bedId), inArray(housekeepingTasks.status, OPEN)));
  }

  // ------------------------------------------------------------------------------------------------ tasks
  async describe(db: Db, rows: HousekeepingRow[]): Promise<HousekeepingTask[]> {
    const beds = await this.source.beds(
      db,
      rows.map((r) => r.bedId),
    );
    const [wards, people] = await Promise.all([
      this.source.wards(db, [...rows.map((r) => r.wardId), ...[...beds.values()].map((b) => b.wardId)]),
      this.source.members(db, [
        ...rows.map((r) => r.assignedTo),
        ...rows.map((r) => r.createdBy),
        ...rows.map((r) => r.doneBy),
      ]),
    ]);
    const ward = (id: string | null) => {
      const w = id ? wards.get(id) : undefined;
      return w ? { id: w.id, name: w.name } : null;
    };
    const person = (id: string | null) => {
      const p = id ? people.get(id) : undefined;
      return p ? { id: p.id, name: p.name } : null;
    };
    return rows.map((r) => {
      const b = r.bedId ? beds.get(r.bedId) : undefined;
      return {
        id: r.id,
        branchId: r.branchId,
        kind: r.kind,
        bed: b ? { id: b.id, code: b.code, ward: ward(b.wardId) ?? { id: b.wardId, name: '' } } : null,
        ward: ward(r.wardId),
        area: r.area,
        description: r.description,
        status: r.status,
        assignedTo: person(r.assignedTo),
        createdAt: r.createdAt.toISOString(),
        createdBy: person(r.createdBy),
        startedAt: iso(r.startedAt),
        doneAt: iso(r.doneAt),
        doneBy: person(r.doneBy),
        cancelReason: r.cancelReason,
        turnaroundMinutes: minutes(r),
        version: r.version,
      };
    });
  }

  async list(
    db: Db,
    tenantId: string,
    q: { branchId: string; status?: HousekeepingStatus; open: boolean; from?: string; to?: string },
  ): Promise<{ data: HousekeepingTask[]; averageTurnaroundMinutes: number | null }> {
    await this.assertBranch(db, q.branchId, 'housekeeping:view');
    const where: SQL[] = [eq(housekeepingTasks.branchId, q.branchId)];
    if (q.status) where.push(eq(housekeepingTasks.status, q.status));
    if (q.open) where.push(inArray(housekeepingTasks.status, OPEN));
    if (q.from || q.to) {
      const { tz } = await this.source.today(db, tenantId, q.branchId);
      if (q.from)
        where.push(sql`(${housekeepingTasks.createdAt} AT TIME ZONE ${tz})::date >= ${q.from}::date`);
      if (q.to) where.push(sql`(${housekeepingTasks.createdAt} AT TIME ZONE ${tz})::date <= ${q.to}::date`);
    }
    const rows = await db
      .select()
      .from(housekeepingTasks)
      .where(and(...where))
      .orderBy(desc(housekeepingTasks.createdAt))
      .limit(500);
    const done = rows.map(minutes).filter((m): m is number => m !== null);
    return {
      data: await this.describe(db, rows),
      averageTurnaroundMinutes: done.length
        ? Math.round(done.reduce((a, b) => a + b, 0) / done.length)
        : null,
    };
  }

  private async load(db: Db, id: string): Promise<HousekeepingRow> {
    const [row] = await db.select().from(housekeepingTasks).where(eq(housekeepingTasks.id, id)).for('update');
    if (!row) throw Errors.notFound('Task');
    const chain = await this.access.chain(db, 'branch', row.branchId);
    if (!chain || !this.access.covers('housekeeping:view', chain)) throw Errors.notFound('Task');
    this.access.assert('housekeeping:manage', chain, 'Task');
    return row;
  }

  private async assignee(db: Db, id: string | null | undefined, field = 'assignedTo') {
    if (id && !(await this.source.members(db, [id])).get(id)?.active)
      throw Errors.validation([{ field, code: 'not_found', message: 'Choose an active staff member.' }]);
  }

  async create(db: Db, tenantId: string, input: HousekeepingInput): Promise<HousekeepingTask> {
    await this.assertBranch(db, input.branchId, 'housekeeping:manage');
    const branch = await this.source.branch(db, input.branchId);
    if (!branch) throw Errors.notFound('Branch');
    if (input.wardId) {
      const w = (await this.source.wards(db, [input.wardId])).get(input.wardId);
      if (!w?.isActive || w.branchId !== input.branchId)
        throw Errors.validation([
          { field: 'wardId', code: 'not_found', message: 'Choose an active ward of this branch.' },
        ]);
    }
    await this.assignee(db, input.assignedTo);
    const [row] = await db
      .insert(housekeepingTasks)
      .values({
        id: newId(),
        tenantId,
        hospitalId: branch.hospitalId,
        branchId: input.branchId,
        kind: input.kind,
        wardId: input.wardId ?? null,
        area: input.area,
        description: input.description ?? null,
        assignedTo: input.assignedTo ?? null,
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'housekeeping.task_created',
      resourceType: 'housekeeping_task',
      resourceId: row!.id,
      branchId: row!.branchId,
      changes: { kind: input.kind, area: input.area },
    });
    return (await this.describe(db, [row!]))[0]!;
  }

  private async save(
    db: Db,
    tenantId: string,
    row: HousekeepingRow,
    version: number,
    set: Partial<HousekeepingRow>,
    action: string,
    reason?: string,
  ): Promise<HousekeepingTask> {
    const [after] = await db
      .update(housekeepingTasks)
      .set({ ...set, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(housekeepingTasks.id, row.id), eq(housekeepingTasks.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: `housekeeping.${action}`,
      resourceType: 'housekeeping_task',
      resourceId: row.id,
      branchId: row.branchId,
      reason,
    });
    return (await this.describe(db, [after]))[0]!;
  }

  async assign(db: Db, tenantId: string, id: string, version: number, assignedTo: string | null) {
    const row = await this.load(db, id);
    if (row.version !== version) throw Errors.versionMismatch();
    if (!OPEN.includes(row.status)) throw Errors.invalidTransition('This task is closed.');
    await this.assignee(db, assignedTo);
    return this.save(db, tenantId, row, version, { assignedTo }, 'task_assigned');
  }

  async start(db: Db, tenantId: string, id: string, version: number) {
    const row = await this.load(db, id);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'open') throw Errors.invalidTransition('Only an open task can be started.');
    return this.save(
      db,
      tenantId,
      row,
      version,
      { status: 'in_progress', startedAt: new Date(), assignedTo: row.assignedTo ?? actorId() },
      'task_started',
    );
  }

  /** Done; a bed-cleaning task also marks its bed clean (available) if it is still in cleaning. */
  async done(db: Db, tenantId: string, id: string, version: number) {
    const row = await this.load(db, id);
    if (row.version !== version) throw Errors.versionMismatch();
    if (!OPEN.includes(row.status)) throw Errors.invalidTransition('This task is already closed.');
    const out = await this.save(
      db,
      tenantId,
      row,
      version,
      { status: 'done', doneAt: new Date(), doneBy: actorId(), startedAt: row.startedAt ?? new Date() },
      'task_done',
    );
    if (row.bedId) await this.beds.markClean(db, row.bedId);
    return out;
  }

  /** Cancels an area or other task. A bed-cleaning task closes when the bed is cleaned, so it cannot be cancelled. */
  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const row = await this.load(db, id);
    if (row.version !== version) throw Errors.versionMismatch();
    if (!OPEN.includes(row.status)) throw Errors.invalidTransition('This task is already closed.');
    if (row.kind === 'bed_cleaning')
      throw Errors.invalidTransition(
        'A bed-cleaning task closes when the bed is cleaned; it cannot be cancelled.',
      );
    return this.save(
      db,
      tenantId,
      row,
      version,
      { status: 'cancelled', cancelReason: reason },
      'task_cancelled',
      reason,
    );
  }
}
