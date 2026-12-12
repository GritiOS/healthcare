import { Injectable } from '@nestjs/common';
import type { CreateLeaveInput, Leave } from '@hms/contracts';
import { ACTIVE_APPOINTMENT_STATUSES } from '@hms/contracts';
import { and, asc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { appointments, doctorLeaves, LeaveRow } from '../infrastructure/schema';
import { AppointmentsService } from './appointments.service';
import { ScheduleSource } from './schedule-source';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;

/**
 * Doctor leave and schedule blocks (AP-05): they remove slots and list the appointments inside them for
 * rescheduling; they never cancel anything.
 */
@Injectable()
export class LeavesService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly source: ScheduleSource,
    private readonly appointments: AppointmentsService,
  ) {}

  /**
   * `schedule:edit` at the branch; leave for all branches needs it at every branch where the doctor works
   * (as for availability, Phase 06).
   */
  private async assertCanEdit(db: Db, doctorId: string, branchId: string | null) {
    const today = new Date().toISOString().slice(0, 10);
    const branches = branchId ? [branchId] : await this.source.branchesOf(db, doctorId, today);
    if (!branches.length) this.access.assertOrganization('schedule:edit');
    for (const b of branches) {
      const chain = await this.access.chain(db, 'branch', b);
      if (!chain)
        throw Errors.validation([{ field: 'branchId', code: 'not_found', message: 'Branch not found.' }]);
      this.access.assert('schedule:edit', chain, 'Branch');
    }
  }

  private async describe(db: Db, rows: LeaveRow[]): Promise<Leave[]> {
    const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const [doctors, branches] = await Promise.all([
      this.source.doctors(db, uniq(rows.map((r) => r.membershipId))),
      this.source.branchNames(db, uniq(rows.map((r) => r.branchId))),
    ]);
    return rows.map((r) => ({
      id: r.id,
      doctor: { id: r.membershipId, name: doctors.get(r.membershipId)?.name ?? '' },
      branch: r.branchId ? { id: r.branchId, name: branches.get(r.branchId) ?? '' } : null,
      kind: r.kind,
      startsAt: r.startsAt.toISOString(),
      endsAt: r.endsAt.toISOString(),
      reason: r.reason,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      version: r.version,
    }));
  }

  /** Appointments that fall inside the leave (AP-05). */
  async affected(db: Db, leave: LeaveRow) {
    const rows = await db
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.doctorMembershipId, leave.membershipId),
          inArray(appointments.status, [...ACTIVE_APPOINTMENT_STATUSES]),
          lt(appointments.startsAt, leave.endsAt),
          sql`${appointments.endsAt} > ${leave.startsAt}`,
          leave.branchId ? eq(appointments.branchId, leave.branchId) : undefined,
        ),
      )
      .orderBy(asc(appointments.startsAt));
    return this.appointments.describe(db, rows);
  }

  async create(db: Db, tenantId: string, input: CreateLeaveInput) {
    if (new Date(input.endsAt) <= new Date(input.startsAt))
      throw Errors.validation([
        { field: 'endsAt', code: 'before_start', message: 'The end must be after the start.' },
      ]);
    const doctor = await this.source.doctor(db, input.doctorId);
    if (!doctor || !doctor.isPrescriber)
      throw Errors.validation([{ field: 'doctorId', code: 'not_found', message: 'Doctor not found.' }]);
    await this.assertCanEdit(db, input.doctorId, input.branchId ?? null);
    const actor = actorId();
    const [row] = await db
      .insert(doctorLeaves)
      .values({
        id: newId(),
        tenantId,
        membershipId: input.doctorId,
        branchId: input.branchId ?? null,
        kind: input.kind,
        startsAt: new Date(input.startsAt),
        endsAt: new Date(input.endsAt),
        reason: input.reason,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    const affected = await this.affected(db, row!);
    await this.audit.record(db, {
      tenantId,
      action: `doctor_leave.created`,
      resourceType: 'doctor_leave',
      resourceId: row!.id,
      branchId: row!.branchId ?? undefined,
      changes: {
        doctorId: input.doctorId,
        kind: input.kind,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        affectedAppointments: affected.length,
      },
      reason: input.reason,
    });
    return { leave: (await this.describe(db, [row!]))[0]!, affected };
  }

  async list(
    db: Db,
    q: { doctorId?: string; branchId?: string; from?: string; to?: string; includeCancelled: boolean },
  ) {
    const rows = await db
      .select()
      .from(doctorLeaves)
      .where(
        and(
          q.doctorId ? eq(doctorLeaves.membershipId, q.doctorId) : undefined,
          q.branchId ? or(isNull(doctorLeaves.branchId), eq(doctorLeaves.branchId, q.branchId)) : undefined,
          q.from ? sql`${doctorLeaves.endsAt} > ${new Date(q.from)}` : undefined,
          q.to ? lt(doctorLeaves.startsAt, new Date(q.to)) : undefined,
          q.includeCancelled ? undefined : eq(doctorLeaves.status, 'active'),
        ),
      )
      .orderBy(asc(doctorLeaves.startsAt))
      .limit(500);
    return { data: await this.describe(db, rows) };
  }

  async get(db: Db, id: string) {
    const [row] = await db.select().from(doctorLeaves).where(eq(doctorLeaves.id, id));
    if (!row) throw Errors.notFound('Leave');
    return { leave: (await this.describe(db, [row]))[0]!, affected: await this.affected(db, row) };
  }

  async cancel(db: Db, tenantId: string, id: string, version: number) {
    const [row] = await db.select().from(doctorLeaves).where(eq(doctorLeaves.id, id));
    if (!row) throw Errors.notFound('Leave');
    await this.assertCanEdit(db, row.membershipId, row.branchId);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'active') throw Errors.invalidTransition('This leave is already cancelled.');
    const now = new Date();
    const [after] = await db
      .update(doctorLeaves)
      .set({
        status: 'cancelled',
        cancelledAt: now,
        cancelledBy: actorId(),
        version: sql`${doctorLeaves.version} + 1`,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(and(eq(doctorLeaves.id, id), eq(doctorLeaves.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'doctor_leave.cancelled',
      resourceType: 'doctor_leave',
      resourceId: id,
      branchId: row.branchId ?? undefined,
    });
    return (await this.describe(db, [after]))[0]!;
  }
}
