import { Injectable } from '@nestjs/common';
import type { PutAvailabilityInput, PutBranchHoursInput } from '@hms/contracts';
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { availabilityViolations, overlappingSessions, Session } from '../domain/rules';
import { branchHours, doctorAvailability, holidays } from '../infrastructure/schema';

const hhmm = (t: string) => t.slice(0, 5);

/** Branch working hours, holidays and doctor weekly availability (MD-09). Slots and leaves: Phase 08. */
@Injectable()
export class SchedulesService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  private async branchChain(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
    return chain;
  }

  async hoursByBranch(db: Db, branchIds: string[]): Promise<Map<string, Session[]>> {
    const map = new Map<string, Session[]>(branchIds.map((id) => [id, []]));
    if (!branchIds.length) return map;
    const rows = await db
      .select()
      .from(branchHours)
      .where(inArray(branchHours.branchId, branchIds))
      .orderBy(asc(branchHours.weekday), asc(branchHours.opensAt));
    for (const r of rows)
      map.get(r.branchId)!.push({ weekday: r.weekday, opensAt: hhmm(r.opensAt), closesAt: hhmm(r.closesAt) });
    return map;
  }

  async getHours(db: Db, branchId: string) {
    await this.branchChain(db, branchId, 'master:view');
    return { branchId, sessions: (await this.hoursByBranch(db, [branchId])).get(branchId)! };
  }

  async putHours(db: Db, tenantId: string, branchId: string, input: PutBranchHoursInput) {
    await this.branchChain(db, branchId, 'schedule:edit');
    const bad = overlappingSessions(input.sessions);
    if (bad.length)
      throw Errors.validation(
        bad.map((i) => ({
          field: `sessions.${i}.opensAt`,
          code: 'overlap',
          message: 'Overlaps another session on the same day.',
        })),
      );
    // Existing doctor availability must still fit (MD-09).
    const avail = await db.select().from(doctorAvailability).where(eq(doctorAvailability.branchId, branchId));
    const violations = availabilityViolations(
      avail.map((a) => ({ ...a, startsAt: hhmm(a.startsAt), endsAt: hhmm(a.endsAt) })),
      new Map([[branchId, input.sessions]]),
    ).filter((v) => v.message.startsWith('Outside'));
    if (violations.length)
      throw Errors.conflict(
        `${violations.length} doctor availability period(s) would fall outside these hours. Change the doctors' availability first.`,
      );
    await db.delete(branchHours).where(eq(branchHours.branchId, branchId));
    const actor = RequestContextStore.get()?.actor?.id ?? null;
    if (input.sessions.length)
      await db
        .insert(branchHours)
        .values(input.sessions.map((s) => ({ id: newId(), tenantId, branchId, ...s, createdBy: actor })));
    await this.audit.record(db, {
      tenantId,
      action: 'branch.hours_changed',
      resourceType: 'branch',
      resourceId: branchId,
      branchId,
      changes: { sessions: { from: null, to: input.sessions } },
    });
    return this.getHours(db, branchId);
  }

  async listHolidays(db: Db, branchId: string, year?: number) {
    await this.branchChain(db, branchId, 'master:view');
    const rows = await db
      .select()
      .from(holidays)
      .where(
        and(
          eq(holidays.branchId, branchId),
          year ? gte(holidays.date, `${year}-01-01`) : undefined,
          year ? lte(holidays.date, `${year}-12-31`) : undefined,
        ),
      )
      .orderBy(asc(holidays.date));
    return rows.map((r) => ({ id: r.id, branchId: r.branchId, date: r.date, name: r.name }));
  }

  async addHoliday(db: Db, tenantId: string, branchId: string, input: { date: string; name: string }) {
    await this.branchChain(db, branchId, 'schedule:edit');
    const [row] = await db
      .insert(holidays)
      .values({
        id: newId(),
        tenantId,
        branchId,
        ...input,
        createdBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) throw Errors.conflict('This date is already a holiday for the branch.', { field: 'date' });
    await this.audit.record(db, {
      tenantId,
      action: 'holiday.created',
      resourceType: 'holiday',
      resourceId: row.id,
      branchId,
      changes: { date: input.date, name: input.name },
    });
    return { id: row.id, branchId, date: row.date, name: row.name };
  }

  async removeHoliday(db: Db, tenantId: string, id: string) {
    const [row] = await db.select().from(holidays).where(eq(holidays.id, id));
    if (!row) throw Errors.notFound('Holiday');
    await this.branchChain(db, row.branchId, 'schedule:edit');
    await db.delete(holidays).where(eq(holidays.id, id));
    await this.audit.record(db, {
      tenantId,
      action: 'holiday.deleted',
      resourceType: 'holiday',
      resourceId: id,
      branchId: row.branchId,
      changes: { date: row.date, name: row.name },
    });
  }

  async getAvailability(db: Db, membershipId: string) {
    const rows = await db
      .select()
      .from(doctorAvailability)
      .where(eq(doctorAvailability.membershipId, membershipId))
      .orderBy(asc(doctorAvailability.weekday), asc(doctorAvailability.startsAt));
    return {
      membershipId,
      rows: rows.map((r) => ({
        id: r.id,
        branchId: r.branchId,
        weekday: r.weekday,
        startsAt: hhmm(r.startsAt),
        endsAt: hhmm(r.endsAt),
        slotMinutes: r.slotMinutes,
        validFrom: r.validFrom,
        validTo: r.validTo,
      })),
    };
  }

  /** Replaces a doctor's weekly availability (all branches). Needs schedule:edit at every branch touched. */
  async putAvailability(db: Db, tenantId: string, membershipId: string, input: PutAvailabilityInput) {
    const before = await db
      .select()
      .from(doctorAvailability)
      .where(eq(doctorAvailability.membershipId, membershipId));
    const branchIds = [...new Set([...before.map((r) => r.branchId), ...input.rows.map((r) => r.branchId)])];
    for (const [i, id] of branchIds.entries()) {
      const chain = await this.access.chain(db, 'branch', id);
      if (!chain)
        throw Errors.validation([
          {
            field: `rows.${input.rows.findIndex((r) => r.branchId === id)}.branchId`,
            code: 'not_found',
            message: 'Branch not found.',
          },
        ]);
      this.access.assert('schedule:edit', chain, `Branch ${i + 1}`);
    }
    const violations = availabilityViolations(input.rows, await this.hoursByBranch(db, branchIds));
    if (violations.length)
      throw Errors.validation(
        violations.map((v) => ({
          field: `rows.${v.index}.${v.field}`,
          code: 'schedule',
          message: v.message,
        })),
      );
    await db.delete(doctorAvailability).where(eq(doctorAvailability.membershipId, membershipId));
    const actor = RequestContextStore.get()?.actor?.id ?? null;
    if (input.rows.length)
      await db.insert(doctorAvailability).values(
        input.rows.map((r) => ({
          id: newId(),
          tenantId,
          membershipId,
          ...r,
          validTo: r.validTo ?? null,
          createdBy: actor,
        })),
      );
    await this.audit.record(db, {
      tenantId,
      action: 'doctor.availability_changed',
      resourceType: 'membership',
      resourceId: membershipId,
      changes: { rows: { from: before.length, to: input.rows.length } },
    });
    return this.getAvailability(db, membershipId);
  }
}
