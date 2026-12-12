import { Injectable } from '@nestjs/common';
import type { ScheduleDay } from '@hms/contracts';
import { ACTIVE_APPOINTMENT_STATUSES } from '@hms/contracts';
import { and, asc, eq, gte, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../../../platform/database';
import { SettingsService } from '../../../platform/settings';
import { addDays, buildDay, localDate, zonedInstant } from '../domain/rules';
import { appointments, doctorLeaves } from '../infrastructure/schema';
import { ScheduleSource } from './schedule-source';

export interface BranchSettings {
  timeZone: string;
  slotCapacity: number;
  overbookPerSession: number;
  bookingHorizonDays: number;
  noShowGraceMinutes: number;
  queueOrder: 'arrival' | 'appointments_first';
  emailEnabled: boolean;
  reminderHours: number;
  onlineEnabled: boolean;
  autoConfirm: boolean;
  maxDaysAhead: number;
  minNoticeHours: number;
  cancelCutoffHours: number;
  maxActivePerContact: number;
}

/**
 * Scheduling service (ADR-0015): slots from availability, holidays and leave; one implementation shared by desk and
 * online booking (and later by radiology, OT and telemedicine).
 */
@Injectable()
export class SchedulingService {
  constructor(
    private readonly settings: SettingsService,
    private readonly source: ScheduleSource,
  ) {}

  async branchSettings(db: Db, tenantId: string, branchId: string): Promise<BranchSettings> {
    const all = await this.settings.effective(db, tenantId, { scopeType: 'branch', scopeId: branchId });
    const v = <T>(key: string) => all.find((s) => s.key === key)!.value as T;
    return {
      timeZone: v('general.timeZone'),
      slotCapacity: v('appointments.slotCapacity'),
      overbookPerSession: v('appointments.overbookPerSession'),
      bookingHorizonDays: v('appointments.bookingHorizonDays'),
      noShowGraceMinutes: v('appointments.noShowGraceMinutes'),
      queueOrder: v('queue.order'),
      emailEnabled: v('notifications.emailEnabled'),
      reminderHours: v('notifications.appointmentReminderHours'),
      onlineEnabled: v('booking.onlineEnabled'),
      autoConfirm: v('booking.autoConfirm'),
      maxDaysAhead: v('booking.maxDaysAhead'),
      minNoticeHours: v('booking.minNoticeHours'),
      cancelCutoffHours: v('booking.cancelCutoffHours'),
      maxActivePerContact: v('booking.maxActivePerContact'),
    };
  }

  /** Serializes bookings for one doctor and day across concurrent transactions (AP-01). */
  async lockDoctorDay(db: Db, doctorId: string, date: string): Promise<void> {
    await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`appt:${doctorId}:${date}`}, 0))`);
  }

  /** Active leave of a doctor overlapping [from, to), for the branch or all branches. */
  async leaves(db: Db, doctorId: string, branchId: string | null, from: Date, to: Date) {
    return db
      .select()
      .from(doctorLeaves)
      .where(
        and(
          eq(doctorLeaves.membershipId, doctorId),
          eq(doctorLeaves.status, 'active'),
          lt(doctorLeaves.startsAt, to),
          sql`${doctorLeaves.endsAt} > ${from}`,
          branchId ? or(isNull(doctorLeaves.branchId), eq(doctorLeaves.branchId, branchId)) : undefined,
        ),
      )
      .orderBy(asc(doctorLeaves.startsAt));
  }

  /** One doctor's slots at a branch on a date. */
  async doctorDay(
    db: Db,
    s: BranchSettings,
    branchId: string,
    doctorId: string,
    date: string,
    opts: { now?: Date; excludeAppointmentId?: string } = {},
  ) {
    const dayStart = zonedInstant(date, '00:00', s.timeZone);
    const dayEnd = zonedInstant(addDays(date, 1), '00:00', s.timeZone);
    const holiday = await this.source.holiday(db, branchId, date);
    const sessions = holiday ? [] : await this.source.sessions(db, doctorId, branchId, date);
    const leaves = await this.leaves(db, doctorId, branchId, dayStart, dayEnd);
    const booked = await db
      .select({ startsAt: appointments.startsAt, overbooked: appointments.overbooked })
      .from(appointments)
      .where(
        and(
          eq(appointments.doctorMembershipId, doctorId),
          inArray(appointments.status, [...ACTIVE_APPOINTMENT_STATUSES]),
          gte(appointments.startsAt, dayStart),
          lt(appointments.startsAt, dayEnd),
          opts.excludeAppointmentId ? ne(appointments.id, opts.excludeAppointmentId) : undefined,
        ),
      );
    const day = buildDay({
      date,
      timeZone: s.timeZone,
      sessions,
      leaves,
      booked,
      capacity: s.slotCapacity,
      overbookLimit: s.overbookPerSession,
      now: opts.now ?? new Date(),
    });
    return { ...day, holiday, leaves };
  }

  /** Day view for the calendar: every doctor working at the branch that day (or one doctor). */
  async day(
    db: Db,
    tenantId: string,
    branchId: string,
    date: string,
    doctorId?: string,
  ): Promise<ScheduleDay> {
    const s = await this.branchSettings(db, tenantId, branchId);
    const ids = doctorId ? [doctorId] : await this.source.doctorsOn(db, branchId, date);
    const doctors = await this.source.doctors(db, ids);
    const out: ScheduleDay['doctors'] = [];
    let holiday: { name: string } | null = null;
    for (const id of ids) {
      const d = doctors.get(id);
      if (!d) continue;
      const day = await this.doctorDay(db, s, branchId, id, date);
      holiday = day.holiday;
      out.push({
        doctorId: id,
        name: d.name,
        sessions: day.sessions.map((x) => ({
          startsAt: x.startsAt.toISOString(),
          endsAt: x.endsAt.toISOString(),
          overbookLimit: x.overbookLimit,
          overbooked: x.overbooked,
        })),
        leaves: day.leaves.map((l) => ({
          id: l.id,
          kind: l.kind,
          startsAt: l.startsAt.toISOString(),
          endsAt: l.endsAt.toISOString(),
          reason: l.reason,
        })),
        slots: day.slots.map((x) => ({
          startsAt: x.startsAt.toISOString(),
          endsAt: x.endsAt.toISOString(),
          capacity: x.capacity,
          booked: x.booked,
          available: x.available,
          unavailableReason: x.unavailableReason,
        })),
      });
    }
    if (!ids.length) holiday = await this.source.holiday(db, branchId, date);
    out.sort((a, b) => a.name.localeCompare(b.name));
    return { date, timeZone: s.timeZone, holiday, doctors: out };
  }

  today(s: BranchSettings, now = new Date()): string {
    return localDate(now, s.timeZone);
  }
}
