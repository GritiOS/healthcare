import { Injectable } from '@nestjs/common';
import type {
  AttendanceEntry,
  AttendanceInput,
  AttendanceStatus,
  UpdateAttendanceInput,
} from '@hms/contracts';
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { csvFields, localTime, minutesBetween, zonedInstant } from '../domain/time';
import {
  attendance,
  AttendanceRow,
  EmployeeRow,
  leaveRequests,
  leaveTypes,
  payrollRuns,
  payslips,
  RosterRow,
  ShiftRow,
} from '../infrastructure/schema';
import { EmployeesService } from './employees.service';
import { actorId, datesBetween, HrSource, monthBounds } from './hr-source';
import { RostersService, shiftMinutes } from './rosters.service';

const WITH_TIMES: AttendanceStatus[] = ['present', 'half_day'];
const CODES: Record<string, AttendanceStatus> = {
  p: 'present',
  present: 'present',
  a: 'absent',
  absent: 'absent',
  hd: 'half_day',
  half_day: 'half_day',
  'half day': 'half_day',
  l: 'leave',
  leave: 'leave',
  wo: 'weekly_off',
  weekly_off: 'weekly_off',
  'weekly off': 'weekly_off',
  h: 'holiday',
  holiday: 'holiday',
};
const MAX_IMPORT_ROWS = 5000;

export interface ApprovedLeave {
  id: string;
  employeeId: string;
  from: string;
  to: string;
  halfDay: boolean;
  type: string;
  isPaid: boolean;
}

export interface MonthCounts {
  present: number;
  absent: number;
  halfDay: number;
  leave: number;
  weeklyOff: number;
  holiday: number;
  unmarked: number;
  lateDays: number;
  overtimeMinutes: number;
}

/** A month of one employee: the counts shown on screen and the loss-of-pay days payroll uses. */
export interface MonthSheet {
  counts: MonthCounts;
  /** Days in the month the employee was not employed. */
  outside: number;
  /** Loss-of-pay days: absences, half days, unpaid leave, days outside employment and (by setting) unmarked days. */
  lop: number;
}

const zero = (): MonthCounts => ({
  present: 0,
  absent: 0,
  halfDay: 0,
  leave: 0,
  weeklyOff: 0,
  holiday: 0,
  unmarked: 0,
  lateDays: 0,
  overtimeMinutes: 0,
});

/**
 * Attendance (R15-63): one entry per employee and day, entered by hand or imported from a biometric export. Late and
 * overtime minutes come from the rostered shift. Approved leave is not copied into attendance: a day with no entry
 * and approved leave counts as leave, and an entry, when there is one, wins. Entries are final once the branch's
 * payroll for that month is approved.
 */
@Injectable()
export class AttendanceService {
  constructor(
    private readonly audit: AuditService,
    private readonly employees: EmployeesService,
    private readonly rosters: RostersService,
    private readonly source: HrSource,
  ) {}

  // ------------------------------------------------------------------------------------------------ helpers
  /** The branch's payroll for the month is approved: attendance and leave of that month are final. */
  async locked(db: Db, branchId: string, year: number, month: number): Promise<boolean> {
    const [run] = await db
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .where(
        and(
          eq(payrollRuns.branchId, branchId),
          eq(payrollRuns.year, year),
          eq(payrollRuns.month, month),
          eq(payrollRuns.status, 'approved'),
        ),
      );
    return !!run;
  }

  async lockedOn(db: Db, branchId: string, date: string) {
    return this.locked(db, branchId, Number(date.slice(0, 4)), Number(date.slice(5, 7)));
  }

  /** An approved payroll run holds the employee's payslip for the month, at whichever branch (M5). */
  private async paidIn(db: Db, employeeId: string, year: number, month: number): Promise<boolean> {
    const [slip] = await db
      .select({ id: payslips.id })
      .from(payslips)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.runId))
      .where(
        and(
          eq(payslips.employeeId, employeeId),
          eq(payrollRuns.year, year),
          eq(payrollRuns.month, month),
          eq(payrollRuns.status, 'approved'),
        ),
      );
    return !!slip;
  }

  /**
   * Refuses a change in any month of the range that is final for the employee: the payroll of their branch is
   * approved, or an approved run of another branch paid them (after a transfer, M5).
   */
  async assertOpen(db: Db, e: Pick<EmployeeRow, 'id' | 'branchId'>, from: string, to: string) {
    const months = new Set(datesBetween(from, to).map((d) => d.slice(0, 7)));
    for (const m of months) {
      const [year, month] = [Number(m.slice(0, 4)), Number(m.slice(5, 7))];
      if ((await this.locked(db, e.branchId, year, month)) || (await this.paidIn(db, e.id, year, month)))
        throw Errors.conflict('Payroll for this month is approved; its attendance and leave are final.', {
          code: 'payroll_locked',
        });
    }
  }

  async approvedLeave(db: Db, employeeIds: string[], from: string, to: string): Promise<ApprovedLeave[]> {
    if (!employeeIds.length) return [];
    const rows = await db
      .select({
        id: leaveRequests.id,
        employeeId: leaveRequests.employeeId,
        from: leaveRequests.fromDate,
        to: leaveRequests.toDate,
        halfDay: leaveRequests.halfDay,
        type: leaveTypes.name,
        isPaid: leaveTypes.isPaid,
      })
      .from(leaveRequests)
      .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
      .where(
        and(
          inArray(leaveRequests.employeeId, employeeIds),
          eq(leaveRequests.status, 'approved'),
          lte(leaveRequests.fromDate, to),
          gte(leaveRequests.toDate, from),
        ),
      );
    return rows;
  }

  private async rows(db: Db, employeeIds: string[], from: string, to: string): Promise<AttendanceRow[]> {
    if (!employeeIds.length) return [];
    return db
      .select()
      .from(attendance)
      .where(
        and(
          inArray(attendance.employeeId, employeeIds),
          gte(attendance.workDate, from),
          lte(attendance.workDate, to),
        ),
      )
      .orderBy(asc(attendance.workDate));
  }

  async describe(db: Db, rows: AttendanceRow[]): Promise<AttendanceEntry[]> {
    const shifts = await this.rosters.shiftsById(
      db,
      rows.map((r) => r.shiftId),
    );
    return rows.map((r) => {
      const s = r.shiftId ? shifts.get(r.shiftId) : undefined;
      return {
        id: r.id,
        date: r.workDate,
        status: r.status,
        shift: s ? { id: s.id, code: s.code } : null,
        inAt: r.inAt?.toISOString() ?? null,
        outAt: r.outAt?.toISOString() ?? null,
        lateMinutes: r.lateMinutes,
        overtimeMinutes: r.overtimeMinutes,
        source: r.source,
        note: r.note,
        version: r.version,
      };
    });
  }

  /** In and out instants, late and overtime minutes, from local times and the rostered shift. */
  private timing(
    date: string,
    tz: string,
    status: AttendanceStatus,
    inTime: string | null,
    outTime: string | null,
    shift: ShiftRow | undefined,
    field = '',
  ) {
    if (!WITH_TIMES.includes(status) && (inTime || outTime))
      throw Errors.validation([
        {
          field: `${field}inTime`,
          code: 'no_times',
          message: 'Only a present or half day has in and out times.',
        },
      ]);
    if (outTime && !inTime)
      throw Errors.validation([
        { field: `${field}inTime`, code: 'required', message: 'Give the in time too.' },
      ]);
    const inAt = inTime ? zonedInstant(date, inTime, tz) : null;
    let outAt = outTime ? zonedInstant(date, outTime, tz) : null;
    // An out time at or before the in time is the next morning (a night shift).
    if (inAt && outAt && outAt <= inAt) outAt = new Date(outAt.getTime() + 86_400_000);
    let lateMinutes = 0;
    let overtimeMinutes = 0;
    if (shift && inAt) {
      const start = zonedInstant(date, shift.startsAt, tz);
      lateMinutes = Math.max(0, minutesBetween(start, inAt) - shift.lateGraceMinutes);
      if (outAt && status === 'present')
        overtimeMinutes = Math.max(0, minutesBetween(inAt, outAt) - shiftMinutes(shift));
    }
    return { inAt, outAt, lateMinutes, overtimeMinutes };
  }

  private async rosterOn(db: Db, employeeId: string, date: string) {
    const [entry] = await this.rosters.entries(db, [employeeId], date, date);
    const shift = entry?.shiftId
      ? (await this.rosters.shiftsById(db, [entry.shiftId])).get(entry.shiftId)
      : undefined;
    return shift;
  }

  private async checkDay(db: Db, tenantId: string, e: EmployeeRow, date: string, field = 'date') {
    if (date < e.joinedOn || (e.leftOn && date > e.leftOn))
      throw Errors.validation([
        { field, code: 'not_employed', message: 'The employee is not employed on this day.' },
      ]);
    const today = await this.source.today(db, await this.source.timeZone(db, tenantId, e.branchId));
    if (date > today)
      throw Errors.validation([
        { field, code: 'future', message: 'Attendance cannot be marked for a future day.' },
      ]);
    await this.assertOpen(db, e, date, date);
  }

  // ------------------------------------------------------------------------------------------------ day and month
  async day(db: Db, tenantId: string, q: { branchId: string; departmentId?: string; date: string }) {
    await this.employees.assertBranchOrDepartment(db, q.branchId, 'attendance:manage');
    const people = await this.employees.inScope(
      db,
      { branchId: q.branchId, departmentId: q.departmentId, activeOn: { from: q.date, to: q.date } },
      'attendance:manage',
    );
    const ids = people.map((p) => p.id);
    const [names, roster, leave, rows] = await Promise.all([
      this.employees.names(db, people),
      this.rosters.entries(db, ids, q.date, q.date),
      this.approvedLeave(db, ids, q.date, q.date),
      this.rows(db, ids, q.date, q.date),
    ]);
    const shifts = await this.rosters.shiftsById(
      db,
      roster.map((r) => r.shiftId),
    );
    const rosterBy = new Map(roster.map((r) => [r.employeeId, r]));
    const leaveBy = new Map(leave.map((l) => [l.employeeId, l]));
    const entries = await this.describe(db, rows);
    const entryBy = new Map(rows.map((r, i) => [r.employeeId, entries[i]!]));
    return {
      date: q.date,
      locked: await this.lockedOn(db, q.branchId, q.date),
      data: people.map((p) => {
        const r = rosterBy.get(p.id);
        const s = r?.shiftId ? shifts.get(r.shiftId) : undefined;
        const l = leaveBy.get(p.id);
        return {
          employee: { id: p.id, number: p.number, name: names.get(p.id) ?? '', designation: p.designation },
          rostered: s ? { code: s.code, name: s.name } : null,
          weeklyOff: !!r?.weeklyOff,
          leave: l ? { id: l.id, type: l.type, halfDay: l.halfDay } : null,
          entry: entryBy.get(p.id) ?? null,
        };
      }),
    };
  }

  /**
   * Counts for each employee over a month, and the loss-of-pay days payroll uses (R15-65): absent days, half of each
   * half day not covered by paid half-day leave, unpaid leave, days outside employment, and unmarked days when
   * `payroll.unmarkedDays` is `loss_of_pay`.
   */
  async sheets(
    db: Db,
    tenantId: string,
    branchId: string,
    people: EmployeeRow[],
    year: number,
    month: number,
  ): Promise<Map<string, MonthSheet>> {
    const { first, last } = monthBounds(year, month);
    const ids = people.map((p) => p.id);
    const [rows, roster, leave, unmarkedRule, holidays] = await Promise.all([
      this.rows(db, ids, first, last),
      this.rosters.entries(db, ids, first, last),
      this.approvedLeave(db, ids, first, last),
      this.source.setting<'paid' | 'loss_of_pay'>(db, tenantId, 'payroll.unmarkedDays', branchId),
      this.source.holidays(db, branchId, first, last),
    ]);
    const key = (id: string, d: string) => `${id}|${d}`;
    const rowBy = new Map(rows.map((r) => [key(r.employeeId, r.workDate), r]));
    const rosterBy = new Map<string, RosterRow>(roster.map((r) => [key(r.employeeId, r.workDate), r]));
    const leaveOn = (id: string, d: string) =>
      leave.find((l) => l.employeeId === id && l.from <= d && l.to >= d);
    const unmarkedLop = unmarkedRule === 'loss_of_pay' ? 1 : 0;
    const out = new Map<string, MonthSheet>();
    for (const p of people) {
      const counts = zero();
      let outside = 0;
      let lop = 0;
      for (const d of datesBetween(first, last)) {
        if (d < p.joinedOn || (p.leftOn && d > p.leftOn)) {
          outside += 1;
          lop += 1;
          continue;
        }
        const row = rowBy.get(key(p.id, d));
        const l = leaveOn(p.id, d);
        const leavePart = l ? (l.halfDay ? 0.5 : 1) : 0;
        const leaveLop = l && !l.isPaid ? leavePart : 0;
        if (row) {
          if (row.lateMinutes > 0) counts.lateDays += 1;
          counts.overtimeMinutes += row.overtimeMinutes;
          switch (row.status) {
            case 'present':
              counts.present += 1;
              break;
            case 'absent':
              // Approved leave covers an absence marked before it was approved, for example by an import (M1).
              counts.absent += 1 - leavePart;
              counts.leave += leavePart;
              lop += 1 - leavePart + leaveLop;
              break;
            case 'half_day':
              counts.halfDay += 1;
              // The missing half is covered by approved leave when there is any.
              lop += l ? leaveLop * (l.halfDay ? 1 : 0.5) : 0.5;
              break;
            case 'leave':
              // A day marked as leave is paid only as far as approved leave covers it (M2).
              counts.leave += 1;
              lop += 1 - leavePart + leaveLop;
              break;
            case 'weekly_off':
              counts.weeklyOff += 1;
              break;
            case 'holiday':
              counts.holiday += 1;
              break;
          }
          continue;
        }
        if (l) {
          counts.leave += leavePart;
          lop += leaveLop;
          if (l.halfDay) {
            counts.unmarked += 0.5;
            lop += 0.5 * unmarkedLop;
          }
          continue;
        }
        if (rosterBy.get(key(p.id, d))?.weeklyOff) {
          counts.weeklyOff += 1;
          continue;
        }
        // Q-2: a branch holiday without an entry is a paid day off.
        if (holidays.has(d)) {
          counts.holiday += 1;
          continue;
        }
        counts.unmarked += 1;
        lop += unmarkedLop;
      }
      out.set(p.id, { counts, outside, lop });
    }
    return out;
  }

  async month(
    db: Db,
    tenantId: string,
    q: { branchId: string; departmentId?: string; year: number; month: number },
  ) {
    await this.employees.assertBranchOrDepartment(db, q.branchId, 'attendance:manage');
    const { first, last } = monthBounds(q.year, q.month);
    const people = await this.employees.inScope(
      db,
      { branchId: q.branchId, departmentId: q.departmentId, activeOn: { from: first, to: last } },
      'attendance:manage',
    );
    const [names, sheets] = await Promise.all([
      this.employees.names(db, people),
      this.sheets(db, tenantId, q.branchId, people, q.year, q.month),
    ]);
    return {
      data: people.map((p) => ({
        employee: { id: p.id, number: p.number, name: names.get(p.id) ?? '' },
        counts: sheets.get(p.id)!.counts,
      })),
    };
  }

  // ------------------------------------------------------------------------------------------------ entries
  async create(db: Db, tenantId: string, input: AttendanceInput) {
    const e = await this.employees.load(db, input.employeeId, 'attendance:manage');
    await this.checkDay(db, tenantId, e, input.date);
    const tz = await this.source.timeZone(db, tenantId, e.branchId);
    const shift = await this.rosterOn(db, e.id, input.date);
    const t = this.timing(input.date, tz, input.status, input.inTime ?? null, input.outTime ?? null, shift);
    const [existing] = await db
      .select({ id: attendance.id })
      .from(attendance)
      .where(and(eq(attendance.employeeId, e.id), eq(attendance.workDate, input.date)));
    const duplicate = () =>
      Errors.conflict('Attendance for this day is already marked; change that entry instead.', {
        code: 'duplicate',
      });
    if (existing) throw duplicate();
    const actor = actorId();
    let row: AttendanceRow | undefined;
    try {
      [row] = await db
        .insert(attendance)
        .values({
          id: newId(),
          tenantId,
          employeeId: e.id,
          workDate: input.date,
          status: input.status,
          shiftId: shift?.id ?? null,
          ...t,
          source: 'manual',
          note: input.note ?? null,
          createdBy: actor,
          updatedBy: actor,
        })
        .returning();
    } catch (err) {
      // Marked at the same moment by someone else (m4).
      if (isPgError(err, PG.UNIQUE_VIOLATION)) throw duplicate();
      throw err;
    }
    await this.audit.record(db, {
      tenantId,
      action: 'attendance.marked',
      resourceType: 'attendance',
      resourceId: row!.id,
      branchId: e.branchId,
      changes: { employeeId: e.id, date: input.date, status: input.status },
    });
    return (await this.describe(db, [row!]))[0]!;
  }

  async update(db: Db, tenantId: string, id: string, version: number, input: UpdateAttendanceInput) {
    const [before] = await db.select().from(attendance).where(eq(attendance.id, id)).for('update');
    if (!before) throw Errors.notFound('Attendance entry');
    const e = await this.employees.load(db, before.employeeId, 'attendance:manage').catch(() => {
      throw Errors.notFound('Attendance entry');
    });
    if (before.version !== version) throw Errors.versionMismatch();
    await this.assertOpen(db, e, before.workDate, before.workDate);
    const tz = await this.source.timeZone(db, tenantId, e.branchId);
    const status = input.status ?? before.status;
    const keepTimes = WITH_TIMES.includes(status);
    const inTime =
      input.inTime !== undefined
        ? input.inTime
        : keepTimes && before.inAt
          ? localTime(before.inAt, tz)
          : null;
    const outTime =
      input.outTime !== undefined
        ? input.outTime
        : keepTimes && before.outAt
          ? localTime(before.outAt, tz)
          : null;
    const shift = await this.rosterOn(db, e.id, before.workDate);
    const t = this.timing(before.workDate, tz, status, inTime, outTime, shift);
    const [after] = await db
      .update(attendance)
      .set({
        status,
        shiftId: shift?.id ?? null,
        ...t,
        ...(input.note !== undefined && { note: input.note }),
        source: 'manual',
        updatedAt: new Date(),
        updatedBy: actorId(),
        version: before.version + 1,
      })
      .where(eq(attendance.id, id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'attendance.changed',
      resourceType: 'attendance',
      resourceId: id,
      branchId: e.branchId,
      changes: { date: before.workDate, from: before.status, to: status, fields: Object.keys(input) },
    });
    return (await this.describe(db, [after!]))[0]!;
  }

  /**
   * Imports a biometric or spreadsheet export: a header naming employee (number), date, status and optionally in and
   * out. Status is a code (P, A, HD, L, WO, H) or the full name; dates are YYYY-MM-DD or DD/MM/YYYY. All rows are
   * checked first and nothing is saved when any row is wrong. A row for a day already marked replaces that entry.
   */
  async import(db: Db, tenantId: string, input: { branchId: string; csv: string }) {
    await this.employees.assertBranchOrDepartment(db, input.branchId, 'attendance:manage');
    const lines = input.csv
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .map((l, i) => ({ text: l, no: i + 1 }))
      .filter((l) => l.text.trim() !== '');
    const fail = (message: string, code = 'invalid') => Errors.validation([{ field: 'csv', code, message }]);
    if (lines.length < 2) throw fail('The file needs a header and at least one row.', 'empty');
    if (lines.length - 1 > MAX_IMPORT_ROWS)
      throw fail(`Import at most ${MAX_IMPORT_ROWS} rows at a time.`, 'too_many');
    const header = csvFields(lines[0]!.text).map((h) => h.toLowerCase().replace(/[^a-z]/g, ''));
    const col = (...names: string[]) => header.findIndex((h) => names.includes(h));
    const cEmployee = col('employee', 'employeeno', 'employeenumber', 'empno', 'code');
    const cDate = col('date', 'day');
    const cStatus = col('status');
    const cIn = col('in', 'intime', 'checkin');
    const cOut = col('out', 'outtime', 'checkout');
    if (cEmployee < 0 || cDate < 0 || cStatus < 0)
      throw fail('The header must name the employee, date and status columns.', 'header');

    const people = await this.employees.inScope(db, { branchId: input.branchId }, 'attendance:manage');
    const byNumber = new Map(people.map((p) => [p.number.toLowerCase(), p]));
    const tz = await this.source.timeZone(db, tenantId, input.branchId);
    const today = await this.source.today(db, tz);
    const errors: { field: string; code: string; message: string }[] = [];
    const parsed: {
      e: EmployeeRow;
      date: string;
      status: AttendanceStatus;
      inTime: string | null;
      outTime: string | null;
      line: number;
    }[] = [];
    const seen = new Set<string>();
    const time = (v: string | undefined) => {
      if (!v) return null;
      const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(v);
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return undefined;
      return `${m[1]!.padStart(2, '0')}:${m[2]}`;
    };
    for (const l of lines.slice(1)) {
      const f = csvFields(l.text);
      const err = (message: string, code = 'invalid') => {
        errors.push({ field: `csv.line${l.no}`, code, message: `Line ${l.no}: ${message}` });
      };
      const e = byNumber.get((f[cEmployee] ?? '').toLowerCase());
      if (!e) {
        err(`no employee "${f[cEmployee] ?? ''}" at this branch.`, 'unknown_employee');
        continue;
      }
      const raw = f[cDate] ?? '';
      const dm = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
      const date = dm ? `${dm[3]}-${dm[2]}-${dm[1]}` : raw;
      // A date that does not exist (30 February) is refused here, not rolled over (m3).
      const valid =
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) &&
        new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
      if (!valid) {
        err(`"${raw}" is not a date.`, 'date');
        continue;
      }
      const status = CODES[(f[cStatus] ?? '').toLowerCase()];
      if (!status) {
        err(`"${f[cStatus] ?? ''}" is not a status (P, A, HD, L, WO or H).`, 'status');
        continue;
      }
      const inTime = time(cIn >= 0 ? f[cIn] : undefined);
      const outTime = time(cOut >= 0 ? f[cOut] : undefined);
      if (inTime === undefined || outTime === undefined) {
        err('times are written HH:MM.', 'time');
        continue;
      }
      if (date < e.joinedOn || (e.leftOn && date > e.leftOn)) {
        err(`${e.number} is not employed on ${date}.`, 'not_employed');
        continue;
      }
      if (date > today) {
        err(`${date} is in the future.`, 'future');
        continue;
      }
      if (seen.has(`${e.id}|${date}`)) {
        err(`${e.number} on ${date} appears twice.`, 'duplicate');
        continue;
      }
      if (!WITH_TIMES.includes(status) && (inTime || outTime)) {
        err('only a present or half day has in and out times.', 'no_times');
        continue;
      }
      if (outTime && !inTime) {
        err('an out time needs an in time.', 'time');
        continue;
      }
      seen.add(`${e.id}|${date}`);
      parsed.push({ e, date, status, inTime, outTime, line: l.no });
    }
    if (errors.length) throw Errors.validation(errors.slice(0, 50));
    const dates = parsed.map((p) => p.date).sort();
    for (const id of new Set(parsed.map((p) => p.e.id))) {
      const own = parsed
        .filter((p) => p.e.id === id)
        .map((p) => p.date)
        .sort();
      await this.assertOpen(db, parsed.find((p) => p.e.id === id)!.e, own[0]!, own[own.length - 1]!);
    }

    const ids = [...new Set(parsed.map((p) => p.e.id))];
    const from = dates[0]!;
    const to = dates[dates.length - 1]!;
    const [existing, roster] = await Promise.all([
      this.rows(db, ids, from, to),
      this.rosters.entries(db, ids, from, to),
    ]);
    const shifts = await this.rosters.shiftsById(
      db,
      roster.map((r) => r.shiftId),
    );
    const existingBy = new Map(existing.map((r) => [`${r.employeeId}|${r.workDate}`, r]));
    const rosterBy = new Map(roster.map((r) => [`${r.employeeId}|${r.workDate}`, r]));
    const actor = actorId();
    let created = 0;
    let updated = 0;
    for (const p of parsed) {
      const k = `${p.e.id}|${p.date}`;
      const r = rosterBy.get(k);
      const shift = r?.shiftId ? shifts.get(r.shiftId) : undefined;
      const t = this.timing(p.date, tz, p.status, p.inTime, p.outTime, shift, `csv.line${p.line}.`);
      const before = existingBy.get(k);
      if (before) {
        await db
          .update(attendance)
          .set({
            status: p.status,
            shiftId: shift?.id ?? null,
            ...t,
            source: 'import',
            updatedAt: new Date(),
            updatedBy: actor,
            version: before.version + 1,
          })
          .where(eq(attendance.id, before.id));
        updated += 1;
      } else {
        await db.insert(attendance).values({
          id: newId(),
          tenantId,
          employeeId: p.e.id,
          workDate: p.date,
          status: p.status,
          shiftId: shift?.id ?? null,
          ...t,
          source: 'import',
          createdBy: actor,
          updatedBy: actor,
        });
        created += 1;
      }
    }
    await this.audit.record(db, {
      tenantId,
      action: 'attendance.imported',
      resourceType: 'attendance',
      branchId: input.branchId,
      changes: { rows: parsed.length, created, updated, from, to },
    });
    return { created, updated };
  }

  // ------------------------------------------------------------------------------------------------ self-service
  async mine(db: Db, tenantId: string, q: { year: number; month: number }) {
    const me = await this.employees.requireMine(db);
    const { first, last } = monthBounds(q.year, q.month);
    const sheets = await this.sheets(db, tenantId, me.branchId, [me], q.year, q.month);
    return {
      counts: sheets.get(me.id)!.counts,
      data: await this.describe(db, await this.rows(db, [me.id], first, last)),
    };
  }
}
