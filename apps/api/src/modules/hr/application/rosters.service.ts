import { Injectable } from '@nestjs/common';
import type { PutRosterInput, ShiftInput, UpdateShiftInput, WorkShift } from '@hms/contracts';
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { RosterRow, rosterEntries, ShiftRow, shifts } from '../infrastructure/schema';
import { EmployeesService } from './employees.service';
import { actorId } from './hr-source';

const hm = (t: string) => t.slice(0, 5);
const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Length of a shift in minutes; an end at or before the start is the next day. */
export const shiftMinutes = (s: Pick<ShiftRow, 'startsAt' | 'endsAt'>) => {
  const d = minutesOf(s.endsAt) - minutesOf(s.startsAt);
  return d > 0 ? d : d + 1440;
};

/** Shifts per branch and the roster plan: a shift or a weekly off per employee and day (R15-62). */
@Injectable()
export class RostersService {
  constructor(
    private readonly audit: AuditService,
    private readonly employees: EmployeesService,
  ) {}

  describeShift(r: ShiftRow): WorkShift {
    return {
      id: r.id,
      branchId: r.branchId,
      code: r.code,
      name: r.name,
      startsAt: hm(r.startsAt),
      endsAt: hm(r.endsAt),
      crossesMidnight: minutesOf(r.endsAt) <= minutesOf(r.startsAt),
      minutes: shiftMinutes(r),
      lateGraceMinutes: r.lateGraceMinutes,
      isActive: r.isActive,
      version: r.version,
    };
  }

  // ------------------------------------------------------------------------------------------------ shifts
  async shifts(db: Db, branchId: string) {
    const rows = await db
      .select()
      .from(shifts)
      .where(eq(shifts.branchId, branchId))
      .orderBy(asc(shifts.startsAt), asc(shifts.code));
    return { data: rows.map((r) => this.describeShift(r)) };
  }

  async listShifts(db: Db, branchId: string) {
    await this.employees.assertBranchOrDepartment(db, branchId, 'roster:manage');
    return this.shifts(db, branchId);
  }

  async createShift(db: Db, tenantId: string, input: ShiftInput) {
    await this.employees.assertBranch(db, input.branchId, 'hr:configure');
    const actor = actorId();
    try {
      const [row] = await db
        .insert(shifts)
        .values({
          id: newId(),
          tenantId,
          branchId: input.branchId,
          code: input.code,
          name: input.name,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          lateGraceMinutes: input.lateGraceMinutes ?? 10,
          createdBy: actor,
          updatedBy: actor,
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'shift.created',
        resourceType: 'shift',
        resourceId: row!.id,
        branchId: input.branchId,
        changes: { code: input.code, startsAt: input.startsAt, endsAt: input.endsAt },
      });
      return this.describeShift(row!);
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('A shift with this code already exists at the branch.', { code: 'duplicate' });
      throw e;
    }
  }

  async updateShift(db: Db, tenantId: string, id: string, version: number, input: UpdateShiftInput) {
    const [before] = await db.select().from(shifts).where(eq(shifts.id, id)).for('update');
    if (!before) throw Errors.notFound('Shift');
    await this.employees.assertBranch(db, before.branchId, 'hr:configure');
    if (before.version !== version) throw Errors.versionMismatch();
    if ((input.startsAt ?? hm(before.startsAt)) === (input.endsAt ?? hm(before.endsAt)))
      throw Errors.validation([
        { field: 'endsAt', code: 'same', message: 'The shift must end at another time.' },
      ]);
    try {
      const [after] = await db
        .update(shifts)
        .set({ ...input, updatedAt: new Date(), updatedBy: actorId(), version: before.version + 1 })
        .where(eq(shifts.id, id))
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'shift.updated',
        resourceType: 'shift',
        resourceId: id,
        branchId: before.branchId,
        changes: { fields: Object.keys(input) },
      });
      return this.describeShift(after!);
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('A shift with this code already exists at the branch.', { code: 'duplicate' });
      throw e;
    }
  }

  // ------------------------------------------------------------------------------------------------ rosters
  async entries(db: Db, employeeIds: string[], from: string, to: string): Promise<RosterRow[]> {
    if (!employeeIds.length) return [];
    return db
      .select()
      .from(rosterEntries)
      .where(
        and(
          inArray(rosterEntries.employeeId, employeeIds),
          gte(rosterEntries.workDate, from),
          lte(rosterEntries.workDate, to),
        ),
      );
  }

  private async describeEntries(db: Db, rows: RosterRow[]) {
    const ids = [...new Set(rows.map((r) => r.shiftId).filter((x): x is string => !!x))];
    const list = ids.length ? await db.select().from(shifts).where(inArray(shifts.id, ids)) : [];
    const by = new Map(list.map((s) => [s.id, s]));
    return rows.map((r) => {
      const s = r.shiftId ? by.get(r.shiftId) : undefined;
      return {
        employeeId: r.employeeId,
        date: r.workDate,
        shift: s ? { id: s.id, code: s.code, name: s.name } : null,
        weeklyOff: r.weeklyOff,
      };
    });
  }

  async roster(db: Db, q: { branchId: string; departmentId?: string; from: string; to: string }) {
    await this.employees.assertBranchOrDepartment(db, q.branchId, 'roster:manage');
    const people = await this.employees.inScope(
      db,
      { branchId: q.branchId, departmentId: q.departmentId, activeOn: { from: q.from, to: q.to } },
      'roster:manage',
    );
    const names = await this.employees.names(db, people);
    const rows = await this.entries(
      db,
      people.map((p) => p.id),
      q.from,
      q.to,
    );
    return {
      employees: people.map((p) => ({
        id: p.id,
        number: p.number,
        name: names.get(p.id) ?? '',
        designation: p.designation,
      })),
      shifts: (await this.shifts(db, q.branchId)).data,
      entries: await this.describeEntries(db, rows),
    };
  }

  /** Saves roster cells: a shift, a weekly off, or neither (the cell is cleared). */
  async put(db: Db, tenantId: string, input: PutRosterInput) {
    const ids = [...new Set(input.entries.map((e) => e.employeeId))];
    const people = new Map<string, Awaited<ReturnType<EmployeesService['load']>>>();
    for (const id of ids) people.set(id, await this.employees.load(db, id, 'roster:manage'));
    const shiftIds = [...new Set(input.entries.map((e) => e.shiftId).filter((x): x is string => !!x))];
    const shiftRows = shiftIds.length
      ? await db.select().from(shifts).where(inArray(shifts.id, shiftIds))
      : [];
    const shiftBy = new Map(shiftRows.map((s) => [s.id, s]));
    const actor = actorId();
    let saved = 0;
    let cleared = 0;
    for (const [i, e] of input.entries.entries()) {
      const person = people.get(e.employeeId)!;
      if (e.date < person.joinedOn || (person.leftOn && e.date > person.leftOn))
        throw Errors.validation([
          {
            field: `entries.${i}.date`,
            code: 'not_employed',
            message: 'The employee is not employed on this day.',
          },
        ]);
      if (e.shiftId) {
        const s = shiftBy.get(e.shiftId);
        if (!s || s.branchId !== person.branchId || !s.isActive)
          throw Errors.validation([
            {
              field: `entries.${i}.shiftId`,
              code: 'not_found',
              message: "Choose an active shift of the employee's branch.",
            },
          ]);
      }
      if (!e.shiftId && !e.weeklyOff) {
        const r = await db
          .delete(rosterEntries)
          .where(and(eq(rosterEntries.employeeId, e.employeeId), eq(rosterEntries.workDate, e.date)))
          .returning({ id: rosterEntries.id });
        cleared += r.length;
        continue;
      }
      await db
        .insert(rosterEntries)
        .values({
          id: newId(),
          tenantId,
          employeeId: e.employeeId,
          workDate: e.date,
          shiftId: e.shiftId ?? null,
          weeklyOff: !!e.weeklyOff,
          updatedBy: actor,
        })
        .onConflictDoUpdate({
          target: [rosterEntries.tenantId, rosterEntries.employeeId, rosterEntries.workDate],
          set: {
            shiftId: e.shiftId ?? null,
            weeklyOff: !!e.weeklyOff,
            updatedAt: new Date(),
            updatedBy: actor,
          },
        });
      saved += 1;
    }
    const dates = input.entries.map((e) => e.date).sort();
    await this.audit.record(db, {
      tenantId,
      action: 'roster.saved',
      resourceType: 'roster',
      branchId: [...people.values()][0]!.branchId,
      changes: { employees: ids.length, from: dates[0], to: dates[dates.length - 1], saved, cleared },
    });
    return { saved, cleared };
  }

  async mine(db: Db, q: { from: string; to: string }) {
    const me = await this.employees.requireMine(db);
    return { entries: await this.describeEntries(db, await this.entries(db, [me.id], q.from, q.to)) };
  }

  /** Shifts by id, for attendance. */
  async shiftsById(db: Db, ids: (string | null)[]) {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    const rows = list.length ? await db.select().from(shifts).where(inArray(shifts.id, list)) : [];
    return new Map(rows.map((s) => [s.id, s]));
  }
}
