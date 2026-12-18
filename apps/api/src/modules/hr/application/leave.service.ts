import { Injectable } from '@nestjs/common';
import type {
  LeaveAdjustmentInput,
  LeaveRequest,
  LeaveTypeInput,
  OwnLeaveRequestInput,
  UpdateLeaveTypeInput,
} from '@hms/contracts';
import { and, asc, desc, eq, gte, inArray, lte, or } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import {
  EmployeeRow,
  employees,
  leaveAdjustments,
  LeaveRequestRow,
  leaveRequests,
  LeaveTypeRow,
  leaveTypes,
} from '../infrastructure/schema';
import { AttendanceService } from './attendance.service';
import { EmployeesService } from './employees.service';
import { actorId, datesBetween, HrSource, iso, uniq } from './hr-source';
import { RostersService } from './rosters.service';

const round1 = (n: number) => Math.round(n * 10) / 10;
const yearOf = (date: string) => Number(date.slice(0, 4));
const monthOf = (date: string) => Number(date.slice(5, 7));

/**
 * The allowance of a leave type for a year. Q-3: a prorated type gives the share of whole months employed in the
 * year someone joins or leaves (the joining and leaving months count), rounded down to half days.
 */
export const allowanceFor = (
  t: Pick<LeaveTypeRow, 'yearlyDays' | 'prorated'>,
  e: Pick<EmployeeRow, 'joinedOn' | 'leftOn'>,
  year: number,
) => {
  if (!t.prorated) return t.yearlyDays;
  const start = yearOf(e.joinedOn) > year ? 13 : yearOf(e.joinedOn) === year ? monthOf(e.joinedOn) : 1;
  const end = !e.leftOn || yearOf(e.leftOn) > year ? 12 : yearOf(e.leftOn) === year ? monthOf(e.leftOn) : 0;
  const months = Math.max(0, end - start + 1);
  return Math.floor(((t.yearlyDays * months) / 12) * 2) / 2;
};

/**
 * Leave (R15-64): leave types for the organization, requests with approval by a holder of `leave:approve` over the
 * employee or by their reporting manager, and calendar-year balances worked out on the fly: the yearly allowance,
 * what was carried from the year before (up to the type's limit), adjustments, less approved leave. A type with no
 * yearly allowance (for example unpaid leave) keeps no balance. Leave days are calendar days less rostered weekly
 * offs.
 */
@Injectable()
export class LeaveService {
  constructor(
    private readonly access: AccessService,
    private readonly attendance: AttendanceService,
    private readonly audit: AuditService,
    private readonly employees: EmployeesService,
    private readonly rosters: RostersService,
    private readonly source: HrSource,
  ) {}

  // ------------------------------------------------------------------------------------------------ types
  describeType(r: LeaveTypeRow) {
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      yearlyDays: r.yearlyDays,
      carryForwardMax: r.carryForwardMax,
      isPaid: r.isPaid,
      prorated: r.prorated,
      isActive: r.isActive,
      version: r.version,
    };
  }

  async types(db: Db) {
    const rows = await db.select().from(leaveTypes).orderBy(asc(leaveTypes.code));
    return { data: rows.map((r) => this.describeType(r)) };
  }

  async createType(db: Db, tenantId: string, input: LeaveTypeInput) {
    this.access.assertOrganization('hr:configure');
    const actor = actorId();
    try {
      const [row] = await db
        .insert(leaveTypes)
        .values({
          id: newId(),
          tenantId,
          code: input.code,
          name: input.name,
          yearlyDays: input.yearlyDays,
          carryForwardMax: input.carryForwardMax ?? 0,
          isPaid: input.isPaid ?? true,
          prorated: input.prorated ?? false,
          createdBy: actor,
          updatedBy: actor,
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'leave_type.created',
        resourceType: 'leave_type',
        resourceId: row!.id,
        changes: { code: input.code, yearlyDays: input.yearlyDays, isPaid: input.isPaid ?? true },
      });
      return this.describeType(row!);
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('A leave type with this code already exists.', { code: 'duplicate' });
      throw e;
    }
  }

  async updateType(db: Db, tenantId: string, id: string, version: number, input: UpdateLeaveTypeInput) {
    this.access.assertOrganization('hr:configure');
    const [before] = await db.select().from(leaveTypes).where(eq(leaveTypes.id, id)).for('update');
    if (!before) throw Errors.notFound('Leave type');
    if (before.version !== version) throw Errors.versionMismatch();
    try {
      const [after] = await db
        .update(leaveTypes)
        .set({ ...input, updatedAt: new Date(), updatedBy: actorId(), version: before.version + 1 })
        .where(eq(leaveTypes.id, id))
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'leave_type.updated',
        resourceType: 'leave_type',
        resourceId: id,
        changes: { fields: Object.keys(input) },
      });
      return this.describeType(after!);
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('A leave type with this code already exists.', { code: 'duplicate' });
      throw e;
    }
  }

  // ------------------------------------------------------------------------------------------------ balances
  /** Balances of each active leave type (and any other with leave in the year) for one employee and year. */
  async balancesOf(db: Db, e: EmployeeRow, year: number) {
    const types = await db.select().from(leaveTypes).orderBy(asc(leaveTypes.code));
    const firstYear = Math.max(Number(e.joinedOn.slice(0, 4)), year - 10);
    const [requests, adjustments] = await Promise.all([
      db
        .select()
        .from(leaveRequests)
        .where(
          and(
            eq(leaveRequests.employeeId, e.id),
            inArray(leaveRequests.status, ['pending', 'approved']),
            gte(leaveRequests.fromDate, `${firstYear}-01-01`),
            lte(leaveRequests.fromDate, `${year}-12-31`),
          ),
        ),
      db
        .select()
        .from(leaveAdjustments)
        .where(
          and(
            eq(leaveAdjustments.employeeId, e.id),
            gte(leaveAdjustments.year, firstYear),
            lte(leaveAdjustments.year, year),
          ),
        ),
    ]);
    const data = [];
    for (const t of types) {
      const ofType = requests.filter((r) => r.leaveTypeId === t.id);
      const sum = (rows: { days: number }[]) => round1(rows.reduce((a, r) => a + r.days, 0));
      const inYear = (y: number) => ofType.filter((r) => Number(r.fromDate.slice(0, 4)) === y);
      const adjusted = (y: number) => sum(adjustments.filter((a) => a.leaveTypeId === t.id && a.year === y));
      const taken = (y: number) => sum(inYear(y).filter((r) => r.status === 'approved'));
      const pending = sum(inYear(year).filter((r) => r.status === 'pending'));
      const tracked = t.yearlyDays > 0;
      if (!t.isActive && !inYear(year).length) continue;
      let carried = 0;
      for (let y = firstYear; y < year; y++) {
        const left = allowanceFor(t, e, y) + carried + adjusted(y) - taken(y);
        carried = round1(Math.min(t.carryForwardMax, Math.max(0, left)));
      }
      const entitled = tracked ? allowanceFor(t, e, year) : 0;
      const carry = tracked ? carried : 0;
      data.push({
        leaveType: { id: t.id, code: t.code, name: t.name, isPaid: t.isPaid },
        tracked,
        entitled,
        carried: carry,
        adjusted: tracked ? adjusted(year) : 0,
        taken: taken(year),
        pending,
        balance: tracked ? round1(entitled + carry + adjusted(year) - taken(year)) : 0,
      });
    }
    return { year, data };
  }

  async balances(db: Db, tenantId: string, employeeId: string, year?: number) {
    const e = await this.employees.load(db, employeeId, 'employee:view');
    return this.balancesOf(db, e, year ?? (await this.thisYear(db, tenantId, e)));
  }

  private async thisDay(db: Db, tenantId: string, e: EmployeeRow) {
    return this.source.today(db, await this.source.timeZone(db, tenantId, e.branchId));
  }

  private async thisYear(db: Db, tenantId: string, e: EmployeeRow) {
    return yearOf(await this.thisDay(db, tenantId, e));
  }

  async adjust(db: Db, tenantId: string, employeeId: string, input: LeaveAdjustmentInput) {
    const e = await this.employees.load(db, employeeId, 'attendance:manage');
    const [type] = await db.select().from(leaveTypes).where(eq(leaveTypes.id, input.leaveTypeId));
    if (!type || type.yearlyDays <= 0)
      throw Errors.validation([
        { field: 'leaveTypeId', code: 'not_tracked', message: 'Choose a leave type that keeps a balance.' },
      ]);
    const actor = actorId();
    await db.insert(leaveAdjustments).values({
      id: newId(),
      tenantId,
      employeeId,
      leaveTypeId: input.leaveTypeId,
      year: input.year,
      days: input.days,
      reason: input.reason,
      createdBy: actor!,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'leave.adjusted',
      resourceType: 'employee',
      resourceId: employeeId,
      branchId: e.branchId,
      changes: { leaveType: type.code, year: input.year, days: input.days },
      reason: input.reason,
    });
    return this.balancesOf(db, e, input.year);
  }

  // ------------------------------------------------------------------------------------------------ requests
  async describe(db: Db, rows: LeaveRequestRow[]): Promise<LeaveRequest[]> {
    if (!rows.length) return [];
    const people = await db
      .select()
      .from(employees)
      .where(inArray(employees.id, uniq(rows.map((r) => r.employeeId))));
    const types = await db
      .select()
      .from(leaveTypes)
      .where(inArray(leaveTypes.id, uniq(rows.map((r) => r.leaveTypeId))));
    const deciders = await this.source.members(
      db,
      rows.map((r) => r.decidedBy),
    );
    const [names, departments] = await Promise.all([
      this.employees.names(db, people),
      this.source.departments(
        db,
        people.map((p) => p.departmentId),
      ),
    ]);
    const personBy = new Map(people.map((p) => [p.id, p]));
    const typeBy = new Map(types.map((t) => [t.id, t]));
    return rows.map((r) => {
      const p = personBy.get(r.employeeId)!;
      const t = typeBy.get(r.leaveTypeId)!;
      return {
        id: r.id,
        employee: {
          id: p.id,
          number: p.number,
          name: names.get(p.id) ?? '',
          department: p.departmentId ? (departments.get(p.departmentId)?.name ?? null) : null,
        },
        leaveType: { id: t.id, code: t.code, name: t.name, isPaid: t.isPaid },
        from: r.fromDate,
        to: r.toDate,
        halfDay: r.halfDay,
        days: r.days,
        reason: r.reason,
        status: r.status,
        decidedAt: iso(r.decidedAt),
        decidedBy: r.decidedBy ? (deciders.get(r.decidedBy)?.name ?? null) : null,
        decisionNote: r.decisionNote,
        createdAt: r.createdAt.toISOString(),
        version: r.version,
      };
    });
  }

  /** Days of leave: calendar days less rostered weekly offs and branch holidays (Q-2); a half day is half. */
  private async countDays(db: Db, e: EmployeeRow, from: string, to: string, halfDay: boolean) {
    const [roster, holidays] = await Promise.all([
      this.rosters.entries(db, [e.id], from, to),
      this.source.holidays(db, e.branchId, from, to),
    ]);
    const offs = new Set(roster.filter((r) => r.weeklyOff).map((r) => r.workDate));
    const working = datesBetween(from, to).filter((d) => !offs.has(d) && !holidays.has(d)).length;
    return halfDay ? (working ? 0.5 : 0) : working;
  }

  /** Requests and approvals of one employee are checked one at a time, so two cannot both pass the balance (m4). */
  private async lockEmployee(db: Db, id: string) {
    await db.select({ id: employees.id }).from(employees).where(eq(employees.id, id)).for('update');
  }

  private async submit(db: Db, tenantId: string, e: EmployeeRow, input: OwnLeaveRequestInput, self: boolean) {
    await this.lockEmployee(db, e.id);
    const field = (f: string, code: string, message: string) =>
      Errors.validation([{ field: f, code, message }]);
    if (input.from.slice(0, 4) !== input.to.slice(0, 4))
      throw field('to', 'year', 'Request leave within one calendar year; split it at the new year.');
    if (input.from < e.joinedOn || (e.leftOn && input.to > e.leftOn))
      throw field('from', 'not_employed', 'The employee is not employed on these days.');
    const [type] = await db.select().from(leaveTypes).where(eq(leaveTypes.id, input.leaveTypeId));
    if (!type || !type.isActive) throw field('leaveTypeId', 'not_found', 'Choose an active leave type.');
    const days = await this.countDays(db, e, input.from, input.to, input.halfDay);
    if (!days) throw field('to', 'no_days', 'These days are all weekly offs or holidays.');
    await this.attendance.assertOpen(db, e, input.from, input.to);
    const [overlap] = await db
      .select({ id: leaveRequests.id })
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.employeeId, e.id),
          inArray(leaveRequests.status, ['pending', 'approved']),
          lte(leaveRequests.fromDate, input.to),
          gte(leaveRequests.toDate, input.from),
        ),
      );
    if (overlap)
      throw Errors.conflict('Leave is already requested for some of these days.', { code: 'overlap' });
    await this.assertBalance(db, e, type, Number(input.from.slice(0, 4)), days, true);
    const actor = actorId();
    const [row] = await db
      .insert(leaveRequests)
      .values({
        id: newId(),
        tenantId,
        employeeId: e.id,
        leaveTypeId: type.id,
        fromDate: input.from,
        toDate: input.to,
        halfDay: input.halfDay,
        days,
        reason: input.reason,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'leave.requested',
      resourceType: 'leave_request',
      resourceId: row!.id,
      branchId: e.branchId,
      changes: { employeeId: e.id, leaveType: type.code, from: input.from, to: input.to, days, self },
    });
    return (await this.describe(db, [row!]))[0]!;
  }

  /** Refuses leave beyond the balance of a tracked type; pending requests count against it when asked. */
  private async assertBalance(
    db: Db,
    e: EmployeeRow,
    type: LeaveTypeRow,
    year: number,
    days: number,
    countPending: boolean,
  ) {
    if (type.yearlyDays <= 0) return;
    const b = (await this.balancesOf(db, e, year)).data.find((x) => x.leaveType.id === type.id);
    const available = (b?.balance ?? 0) - (countPending ? (b?.pending ?? 0) : 0);
    if (days > available + 1e-9)
      throw Errors.conflict(`Only ${Math.max(0, round1(available))} day(s) of ${type.name} are available.`, {
        code: 'insufficient_balance',
      });
  }

  /** HR enters leave for an employee (for example from a paper form). */
  async create(db: Db, tenantId: string, input: OwnLeaveRequestInput & { employeeId: string }) {
    const e = await this.employees.load(db, input.employeeId, 'attendance:manage');
    return this.submit(db, tenantId, e, input, false);
  }

  async requestOwn(db: Db, tenantId: string, input: OwnLeaveRequestInput) {
    const me = await this.employees.requireMine(db);
    if (me.leftOn) throw Errors.invalidTransition('Your employment has ended.');
    return this.submit(db, tenantId, me, input, true);
  }

  /** May the caller decide this employee's leave: `leave:approve` over them, or as their reporting manager. */
  private async mayDecide(db: Db, e: EmployeeRow) {
    if (await this.employees.can(db, e, 'leave:approve')) return true;
    const me = await this.employees.mine(db);
    return !!me && e.reportsTo === me.id;
  }

  private async loadForDecision(db: Db, id: string) {
    const [row] = await db.select().from(leaveRequests).where(eq(leaveRequests.id, id)).for('update');
    if (!row) throw Errors.notFound('Leave request');
    const e = (await this.employees.find(db, row.employeeId))!;
    if (!(await this.mayDecide(db, e))) throw Errors.notFound('Leave request');
    const me = await this.employees.mine(db);
    return { row, e, own: !!me && me.id === e.id };
  }

  async approve(db: Db, tenantId: string, id: string, version: number, note?: string) {
    const { row, e, own } = await this.loadForDecision(db, id);
    if (row.version !== version) throw Errors.versionMismatch();
    if (own) throw Errors.invalidTransition('You cannot approve your own leave.');
    if (row.status !== 'pending') throw Errors.invalidTransition('Only a pending request can be approved.');
    await this.lockEmployee(db, e.id);
    await this.attendance.assertOpen(db, e, row.fromDate, row.toDate);
    const [type] = await db.select().from(leaveTypes).where(eq(leaveTypes.id, row.leaveTypeId));
    await this.assertBalance(db, e, type!, Number(row.fromDate.slice(0, 4)), row.days, false);
    return this.decide(db, tenantId, row, e, 'approved', note ?? null);
  }

  async reject(db: Db, tenantId: string, id: string, version: number, note: string) {
    const { row, e, own } = await this.loadForDecision(db, id);
    if (row.version !== version) throw Errors.versionMismatch();
    if (own) throw Errors.invalidTransition('You cannot decide your own leave.');
    if (row.status !== 'pending') throw Errors.invalidTransition('Only a pending request can be rejected.');
    return this.decide(db, tenantId, row, e, 'rejected', note);
  }

  private async decide(
    db: Db,
    tenantId: string,
    row: LeaveRequestRow,
    e: EmployeeRow,
    status: 'approved' | 'rejected',
    note: string | null,
  ) {
    const actor = actorId();
    const [after] = await db
      .update(leaveRequests)
      .set({
        status,
        decidedAt: new Date(),
        decidedBy: actor,
        decisionNote: note,
        updatedAt: new Date(),
        updatedBy: actor,
        version: row.version + 1,
      })
      .where(eq(leaveRequests.id, row.id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: `leave.${status}`,
      resourceType: 'leave_request',
      resourceId: row.id,
      branchId: e.branchId,
      changes: { employeeId: e.id, from: row.fromDate, to: row.toDate, days: row.days },
      reason: note ?? undefined,
    });
    return (await this.describe(db, [after!]))[0]!;
  }

  private async cancelRow(db: Db, tenantId: string, row: LeaveRequestRow, e: EmployeeRow, reason?: string) {
    if (row.status !== 'pending' && row.status !== 'approved')
      throw Errors.invalidTransition('This request is already closed.');
    if (row.status === 'approved') await this.attendance.assertOpen(db, e, row.fromDate, row.toDate);
    const [after] = await db
      .update(leaveRequests)
      .set({ status: 'cancelled', updatedAt: new Date(), updatedBy: actorId(), version: row.version + 1 })
      .where(eq(leaveRequests.id, row.id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'leave.cancelled',
      resourceType: 'leave_request',
      resourceId: row.id,
      branchId: e.branchId,
      changes: { employeeId: e.id, from: row.fromDate, to: row.toDate, was: row.status },
      reason,
    });
    return (await this.describe(db, [after!]))[0]!;
  }

  /** An approver cancels a request (for example leave cut short), with the reason (m10). */
  async cancel(db: Db, tenantId: string, id: string, version: number, note: string) {
    const { row, e } = await this.loadForDecision(db, id);
    if (row.version !== version) throw Errors.versionMismatch();
    return this.cancelRow(db, tenantId, row, e, note);
  }

  async cancelOwn(db: Db, tenantId: string, id: string, version: number) {
    const me = await this.employees.requireMine(db);
    const [row] = await db.select().from(leaveRequests).where(eq(leaveRequests.id, id)).for('update');
    if (!row || row.employeeId !== me.id) throw Errors.notFound('Leave request');
    if (row.version !== version) throw Errors.versionMismatch();
    // M7: approved leave is given back only before it starts; after that an approver cancels it with a reason.
    if (row.status === 'approved' && row.fromDate <= (await this.thisDay(db, tenantId, me)))
      throw Errors.invalidTransition('Leave that has started can be cancelled only by an approver.');
    return this.cancelRow(db, tenantId, row, me);
  }

  /** Requests of the branch's employees the caller may decide: by `leave:approve`, or as their manager. */
  async list(
    db: Db,
    q: {
      branchId: string;
      status?: LeaveRequestRow['status'];
      employeeId?: string;
      from?: string;
      to?: string;
    },
  ) {
    const people = await this.employees.inScope(db, { branchId: q.branchId }, 'leave:approve');
    const me = await this.employees.mine(db);
    const ids = new Set(people.map((p) => p.id));
    if (me) {
      const reports = await db
        .select({ id: employees.id })
        .from(employees)
        .where(and(eq(employees.reportsTo, me.id), eq(employees.branchId, q.branchId)));
      for (const r of reports) ids.add(r.id);
    }
    if (q.employeeId) {
      if (!ids.has(q.employeeId)) return { data: [] };
      ids.clear();
      ids.add(q.employeeId);
    }
    if (!ids.size) return { data: [] };
    const rows = await db
      .select()
      .from(leaveRequests)
      .where(
        and(
          inArray(leaveRequests.employeeId, [...ids]),
          q.status ? eq(leaveRequests.status, q.status) : undefined,
          q.to ? lte(leaveRequests.fromDate, q.to) : undefined,
          q.from ? gte(leaveRequests.toDate, q.from) : undefined,
        ),
      )
      .orderBy(desc(leaveRequests.fromDate))
      .limit(500);
    return { data: await this.describe(db, rows) };
  }

  async mine(db: Db, tenantId: string, year?: number) {
    const me = await this.employees.requireMine(db);
    const y = year ?? (await this.thisYear(db, tenantId, me));
    const rows = await db
      .select()
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.employeeId, me.id),
          or(
            and(gte(leaveRequests.fromDate, `${y}-01-01`), lte(leaveRequests.fromDate, `${y}-12-31`)),
            eq(leaveRequests.status, 'pending'),
          ),
        ),
      )
      .orderBy(desc(leaveRequests.fromDate));
    const types = await db
      .select()
      .from(leaveTypes)
      .where(eq(leaveTypes.isActive, true))
      .orderBy(asc(leaveTypes.code));
    return {
      balances: await this.balancesOf(db, me, y),
      requests: await this.describe(db, rows),
      leaveTypes: types.map((t) => this.describeType(t)),
    };
  }
}
