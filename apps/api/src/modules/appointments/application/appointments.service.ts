import { Injectable } from '@nestjs/common';
import type {
  Appointment,
  AppointmentListQuery,
  BookAppointmentInput,
  RescheduleAppointmentInput,
} from '@hms/contracts';
import { ACTIVE_APPOINTMENT_STATUSES } from '@hms/contracts';
import { and, asc, desc, eq, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import { AuditService, diffChanges } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Cursor, Errors, page } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { PatientsService } from '../../patients';
import { addDays, localDate, place, zonedInstant } from '../domain/rules';
import { AppointmentRow, appointments, queueEntries } from '../infrastructure/schema';
import { AppointmentNotifier } from './notifier';
import { ScheduleSource } from './schedule-source';
import { BranchSettings, SchedulingService } from './scheduling.service';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export interface PlaceInput {
  branchId: string;
  doctorId: string;
  startsAt: Date;
  overbookReason?: string;
  patientId: string | null;
  source: AppointmentRow['source'];
  status: 'booked' | 'requested';
  visitTypeId?: string | null;
  notes?: string | null;
  requester?: { name: string; sex: string; birthYear: number; mobile: string | null; email: string };
  rescheduledFromId?: string;
  /** Online bookings: earliest allowed start and last bookable day (AP-02). */
  online?: boolean;
  excludeAppointmentId?: string;
}

const PLACEMENT_MESSAGES: Record<string, string> = {
  not_a_slot: 'The doctor has no slot at this time.',
  past: 'This slot is in the past.',
  leave: 'The doctor is on leave at this time.',
  block: 'This time is blocked in the doctor’s schedule.',
  slot_full: 'This slot is full. Choose another slot or overbook with a reason.',
  overbook_limit: 'The overbooking limit for this session has been reached.',
};

/**
 * Appointments (Phase 08, AP-01…AP-07, AP-11): booking at the desk and online, confirmation, rescheduling,
 * cancellation, check-in (token and queue entry), no-show.
 */
@Injectable()
export class AppointmentsService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly numbers: DocumentNumberService,
    private readonly scheduling: SchedulingService,
    private readonly source: ScheduleSource,
    private readonly patients: PatientsService,
    private readonly notifier: AppointmentNotifier,
  ) {}

  // ------------------------------------------------------------------------------------------------------ loading
  async load(db: Db, id: string): Promise<AppointmentRow> {
    const [row] = await db.select().from(appointments).where(eq(appointments.id, id));
    if (!row) throw Errors.notFound('Appointment');
    return row;
  }

  /** Loads an appointment the caller may act on with `permission` at its branch. */
  async loadFor(db: Db, id: string, permission: string): Promise<AppointmentRow> {
    const row = await this.load(db, id);
    const chain = await this.access.chain(db, 'branch', row.branchId);
    if (!chain) throw Errors.notFound('Appointment');
    this.access.assert(permission, chain, 'Appointment');
    return row;
  }

  /** Active branch in scope for the permission; returns its hospital. */
  async branchFor(db: Db, branchId: string, permission: string, field = 'branchId') {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.validation([{ field, code: 'not_found', message: 'Branch not found.' }]);
    this.access.assert(permission, chain, 'Branch');
    const b = await this.source.branch(db, branchId);
    if (!b?.isActive)
      throw Errors.validation([{ field, code: 'inactive', message: 'The branch is inactive.' }]);
    return b;
  }

  async describe(db: Db, rows: AppointmentRow[]): Promise<Appointment[]> {
    const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const [branches, doctors, patients, types, tokens] = await Promise.all([
      this.source.branchNames(db, uniq(rows.map((r) => r.branchId))),
      this.source.doctors(db, uniq(rows.map((r) => r.doctorMembershipId))),
      this.source.patients(db, uniq(rows.map((r) => r.patientId))),
      this.source.visitTypes(db, uniq(rows.map((r) => r.visitTypeId))),
      rows.length
        ? db
            .select({
              id: queueEntries.id,
              appointmentId: queueEntries.appointmentId,
              number: queueEntries.tokenNumber,
              status: queueEntries.status,
            })
            .from(queueEntries)
            .where(
              inArray(
                queueEntries.appointmentId,
                rows.map((r) => r.id),
              ),
            )
        : Promise.resolve([]),
    ]);
    return rows.map((r) => {
      const p = r.patientId ? patients.get(r.patientId) : undefined;
      const t = tokens.find((x) => x.appointmentId === r.id);
      const vt = r.visitTypeId ? types.get(r.visitTypeId) : undefined;
      return {
        id: r.id,
        number: r.number,
        status: r.status,
        source: r.source,
        hospitalId: r.hospitalId,
        branch: { id: r.branchId, name: branches.get(r.branchId) ?? '' },
        doctor: { id: r.doctorMembershipId, name: doctors.get(r.doctorMembershipId)?.name ?? '' },
        visitType: vt ? { id: vt.id, name: vt.name } : null,
        patient: p ? { id: p.id, name: p.name, uhid: p.uhid, mobile: p.mobile } : null,
        requester:
          r.source === 'online' && r.requesterName && r.requesterEmail
            ? {
                name: r.requesterName,
                sex: r.requesterSex,
                birthYear: r.requesterBirthYear,
                mobile: r.requesterMobile,
                email: r.requesterEmail,
              }
            : null,
        startsAt: r.startsAt.toISOString(),
        endsAt: r.endsAt.toISOString(),
        overbooked: r.overbooked,
        overbookReason: r.overbookReason,
        notes: r.notes,
        rescheduledFromId: r.rescheduledFromId,
        rescheduledToId: r.rescheduledToId,
        cancelReason: r.cancelReason,
        cancelledByPatient: r.cancelledByPatient,
        cancelledAt: iso(r.cancelledAt),
        confirmedAt: iso(r.confirmedAt),
        checkedInAt: iso(r.checkedInAt),
        noShowAt: iso(r.noShowAt),
        token: t ? { id: t.id, number: t.number, status: t.status } : null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
        version: r.version,
      };
    });
  }

  async one(db: Db, row: AppointmentRow): Promise<Appointment> {
    return (await this.describe(db, [row]))[0]!;
  }

  async get(db: Db, id: string): Promise<Appointment> {
    return this.one(db, await this.loadFor(db, id, 'appointment:view'));
  }

  async list(db: Db, q: AppointmentListQuery) {
    if (q.branchId) await this.branchFor(db, q.branchId, 'appointment:view');
    const filter = await this.access.listFilter(db, 'appointment:view');
    const after = Cursor.decode(q.cursor);
    const ascending = !q.patientId;
    const rows = await db
      .select()
      .from(appointments)
      .where(
        and(
          q.branchId ? eq(appointments.branchId, q.branchId) : undefined,
          q.doctorId ? eq(appointments.doctorMembershipId, q.doctorId) : undefined,
          q.patientId ? eq(appointments.patientId, q.patientId) : undefined,
          q.status ? eq(appointments.status, q.status) : undefined,
          q.from ? gte(appointments.startsAt, new Date(q.from)) : undefined,
          q.to ? lt(appointments.startsAt, new Date(q.to)) : undefined,
          filter.all
            ? undefined
            : filter.branchIds.size || filter.hospitalIds.size
              ? sql`(${appointments.branchId} IN (${sql.join(
                  [...filter.branchIds, '00000000-0000-0000-0000-000000000000'].map((x) => sql`${x}::uuid`),
                  sql`, `,
                )}) OR ${appointments.hospitalId} IN (${sql.join(
                  [...filter.hospitalIds, '00000000-0000-0000-0000-000000000000'].map((x) => sql`${x}::uuid`),
                  sql`, `,
                )}))`
              : sql`false`,
          after
            ? sql`(${appointments.startsAt}, ${appointments.id}) ${sql.raw(ascending ? '>' : '<')} (SELECT starts_at, id FROM app.appointments WHERE id = ${after})`
            : undefined,
        ),
      )
      .orderBy(
        ascending ? asc(appointments.startsAt) : desc(appointments.startsAt),
        ascending ? asc(appointments.id) : desc(appointments.id),
      )
      .limit(q.limit + 1);
    const p = page(rows, q.limit);
    return { data: await this.describe(db, p.data), page: p.page };
  }

  // ------------------------------------------------------------------------------------------------------ booking
  private placementError(code: string): never {
    if (code === 'slot_full' || code === 'overbook_limit')
      throw Errors.conflict(PLACEMENT_MESSAGES[code]!, { code });
    throw Errors.validation([{ field: 'startsAt', code, message: PLACEMENT_MESSAGES[code]! }]);
  }

  /**
   * Places an appointment in a slot (AP-01, AP-02, AP-05): one implementation for desk, online and reschedule.
   * Bookings for the doctor's day are serialized by an advisory lock.
   */
  async place(db: Db, tenantId: string, s: BranchSettings, input: PlaceInput): Promise<AppointmentRow> {
    const doctor = await this.source.doctor(db, input.doctorId);
    if (!doctor || !doctor.isPrescriber || doctor.status !== 'active')
      throw Errors.validation([
        { field: 'doctorId', code: 'not_found', message: 'Doctor not found or inactive.' },
      ]);
    if (input.visitTypeId) {
      const vt = (await this.source.visitTypes(db, [input.visitTypeId])).get(input.visitTypeId);
      if (!vt?.isActive)
        throw Errors.validation([
          { field: 'visitTypeId', code: 'not_found', message: 'Visit type not found or inactive.' },
        ]);
    }
    const now = new Date();
    const date = localDate(input.startsAt, s.timeZone);
    const today = localDate(now, s.timeZone);
    const horizon = input.online ? s.maxDaysAhead : s.bookingHorizonDays;
    if (date > addDays(today, horizon))
      throw Errors.validation([
        { field: 'startsAt', code: 'too_far', message: `Bookings are open up to ${horizon} days ahead.` },
      ]);
    if (input.online && input.startsAt.getTime() < now.getTime() + s.minNoticeHours * 3_600_000)
      throw Errors.validation([
        { field: 'startsAt', code: 'too_soon', message: `Book at least ${s.minNoticeHours} hours ahead.` },
      ]);

    await this.scheduling.lockDoctorDay(db, input.doctorId, date);
    const day = await this.scheduling.doctorDay(db, s, input.branchId, input.doctorId, date, {
      now,
      excludeAppointmentId: input.excludeAppointmentId,
    });
    if (day.holiday)
      throw Errors.validation([
        { field: 'startsAt', code: 'holiday', message: `The branch is closed (${day.holiday.name}).` },
      ]);
    const placed = place(day, input.startsAt, !!input.overbookReason && !input.online);
    if (!placed.ok) this.placementError(placed.code);

    const dayStart = zonedInstant(date, '00:00', s.timeZone);
    const dayEnd = zonedInstant(addDays(date, 1), '00:00', s.timeZone);
    // One active appointment per patient (or online contact) with the doctor per day.
    const [dup] = await db
      .select({ id: appointments.id })
      .from(appointments)
      .where(
        and(
          eq(appointments.doctorMembershipId, input.doctorId),
          inArray(appointments.status, [...ACTIVE_APPOINTMENT_STATUSES]),
          gte(appointments.startsAt, dayStart),
          lt(appointments.startsAt, dayEnd),
          input.excludeAppointmentId ? sql`${appointments.id} <> ${input.excludeAppointmentId}` : undefined,
          input.patientId
            ? eq(appointments.patientId, input.patientId)
            : sql`lower(${appointments.requesterEmail}) = lower(${input.requester!.email})`,
        ),
      );
    if (dup)
      throw Errors.conflict('This patient already has an appointment with the doctor on this day.', {
        code: 'already_booked',
      });

    const branch = (await this.source.branch(db, input.branchId))!;
    const { number } = await this.numbers.issue(db, tenantId, 'appointment', input.branchId);
    const actor = actorId();
    const [row] = await db
      .insert(appointments)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: branch.hospitalId,
        branchId: input.branchId,
        doctorMembershipId: input.doctorId,
        visitTypeId: input.visitTypeId ?? null,
        patientId: input.patientId,
        startsAt: placed.slot.startsAt,
        endsAt: placed.slot.endsAt,
        status: input.status,
        source: input.source,
        overbooked: placed.overbooked,
        overbookReason: placed.overbooked ? input.overbookReason! : null,
        notes: input.notes ?? null,
        requesterName: input.requester?.name ?? null,
        requesterSex: input.requester?.sex ?? null,
        requesterBirthYear: input.requester?.birthYear ?? null,
        requesterMobile: input.requester?.mobile ?? null,
        requesterEmail: input.requester?.email ?? null,
        rescheduledFromId: input.rescheduledFromId ?? null,
        confirmedAt: input.status === 'booked' ? now : null,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    return row!;
  }

  async book(db: Db, tenantId: string, input: BookAppointmentInput): Promise<Appointment> {
    await this.branchFor(db, input.branchId, 'appointment:book');
    await this.patients.loadActive(db, input.patientId);
    const s = await this.scheduling.branchSettings(db, tenantId, input.branchId);
    const row = await this.place(db, tenantId, s, {
      branchId: input.branchId,
      doctorId: input.doctorId,
      startsAt: new Date(input.startsAt),
      overbookReason: input.overbook?.reason,
      patientId: input.patientId,
      source: input.source,
      status: 'booked',
      visitTypeId: input.visitTypeId,
      notes: input.notes,
    });
    if (input.waitlistEntryId) await this.closeWaitlist(db, input.waitlistEntryId, row);
    await this.audit.record(db, {
      tenantId,
      action: 'appointment.booked',
      resourceType: 'appointment',
      resourceId: row.id,
      branchId: row.branchId,
      changes: {
        number: row.number,
        patientId: row.patientId,
        doctorId: row.doctorMembershipId,
        startsAt: row.startsAt.toISOString(),
        source: row.source,
        ...(row.overbooked ? { overbookReason: row.overbookReason } : {}),
      },
    });
    await this.notifier.notify(db, tenantId, row, s, 'booked');
    return this.one(db, row);
  }

  private async closeWaitlist(db: Db, entryId: string, a: AppointmentRow) {
    const r = await db.execute<{ id: string }>(
      sql`UPDATE app.waitlist_entries SET status = 'booked', appointment_id = ${a.id}, updated_at = now(),
                 updated_by = ${actorId()}, version = version + 1
           WHERE id = ${entryId} AND status = 'waiting' AND patient_id = ${a.patientId} AND branch_id = ${a.branchId}
           RETURNING id`,
    );
    if (!r.rows.length)
      throw Errors.validation([
        {
          field: 'waitlistEntryId',
          code: 'not_found',
          message: 'Waitlist entry not found, already closed, or for another patient or branch.',
        },
      ]);
  }

  // ---------------------------------------------------------------------------------------------- state changes
  private async transition(
    db: Db,
    row: AppointmentRow,
    expectedVersion: number,
    from: AppointmentRow['status'][],
    set: Partial<AppointmentRow>,
    message: string,
  ): Promise<AppointmentRow> {
    if (row.version !== expectedVersion) throw Errors.versionMismatch();
    if (!from.includes(row.status)) throw Errors.invalidTransition(message);
    const [after] = await db
      .update(appointments)
      .set({ ...set, version: sql`${appointments.version} + 1`, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(appointments.id, row.id), eq(appointments.version, expectedVersion)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    return after;
  }

  private record(
    db: Db,
    tenantId: string,
    a: AppointmentRow,
    action: string,
    changes?: Record<string, unknown>,
    reason?: string,
  ) {
    return this.audit.record(db, {
      tenantId,
      action: `appointment.${action}`,
      resourceType: 'appointment',
      resourceId: a.id,
      branchId: a.branchId,
      changes,
      reason,
    });
  }

  async confirm(db: Db, tenantId: string, id: string, version: number) {
    const row = await this.loadFor(db, id, 'appointment:book');
    const after = await this.transition(
      db,
      row,
      version,
      ['requested'],
      { status: 'booked', confirmedAt: new Date() },
      'Only requested appointments can be confirmed.',
    );
    await this.record(db, tenantId, after, 'confirmed');
    await this.notifier.notify(
      db,
      tenantId,
      after,
      await this.scheduling.branchSettings(db, tenantId, after.branchId),
      'confirmed',
    );
    return this.one(db, after);
  }

  async cancel(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    reason: string,
    opts: { byPatient?: boolean; row?: AppointmentRow; action?: string } = {},
  ) {
    const row = opts.row ?? (await this.loadFor(db, id, 'appointment:book'));
    const after = await this.transition(
      db,
      row,
      version,
      ['requested', 'booked'],
      {
        status: 'cancelled',
        cancelReason: reason,
        cancelledAt: new Date(),
        cancelledByPatient: !!opts.byPatient,
      },
      'Only requested or booked appointments can be cancelled.',
    );
    await this.record(
      db,
      tenantId,
      after,
      opts.action ?? 'cancelled',
      { byPatient: !!opts.byPatient },
      reason,
    );
    await this.notifier.notify(
      db,
      tenantId,
      after,
      await this.scheduling.branchSettings(db, tenantId, after.branchId),
      'cancelled',
    );
    return this.one(db, after);
  }

  async reject(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const row = await this.loadFor(db, id, 'appointment:book');
    if (row.status !== 'requested') throw Errors.invalidTransition('Only online requests can be rejected.');
    return this.cancel(db, tenantId, id, version, reason, { row, action: 'rejected' });
  }

  /** AP-04: a new appointment linked to the old one, which keeps its time and becomes Rescheduled. */
  async reschedule(db: Db, tenantId: string, id: string, version: number, input: RescheduleAppointmentInput) {
    const row = await this.loadFor(db, id, 'appointment:book');
    if (row.version !== version) throw Errors.versionMismatch();
    if (!['requested', 'booked'].includes(row.status))
      throw Errors.invalidTransition('Only requested or booked appointments can be rescheduled.');
    if (row.patientId) await this.patients.loadActive(db, row.patientId);
    const s = await this.scheduling.branchSettings(db, tenantId, row.branchId);
    const next = await this.place(db, tenantId, s, {
      branchId: row.branchId,
      doctorId: input.doctorId ?? row.doctorMembershipId,
      startsAt: new Date(input.startsAt),
      overbookReason: input.overbook?.reason,
      patientId: row.patientId,
      source: row.source,
      status: row.status as 'booked' | 'requested',
      visitTypeId: row.visitTypeId,
      notes: row.notes,
      requester:
        row.source === 'online'
          ? {
              name: row.requesterName!,
              sex: row.requesterSex ?? 'other',
              birthYear: row.requesterBirthYear ?? 1900,
              mobile: row.requesterMobile,
              email: row.requesterEmail!,
            }
          : undefined,
      rescheduledFromId: row.id,
      excludeAppointmentId: row.id,
    });
    const old = await this.transition(
      db,
      row,
      version,
      ['requested', 'booked'],
      { status: 'rescheduled', rescheduledToId: next.id },
      'Only requested or booked appointments can be rescheduled.',
    );
    await this.notifier.cancelReminders(db, old.id);
    await this.record(db, tenantId, old, 'rescheduled', {
      to: next.id,
      toNumber: next.number,
      startsAt: { from: old.startsAt.toISOString(), to: next.startsAt.toISOString() },
      ...(next.doctorMembershipId !== old.doctorMembershipId
        ? { doctorId: { from: old.doctorMembershipId, to: next.doctorMembershipId } }
        : {}),
    });
    await this.record(db, tenantId, next, 'booked', {
      number: next.number,
      rescheduledFrom: old.id,
      startsAt: next.startsAt.toISOString(),
    });
    await this.notifier.notify(db, tenantId, next, s, 'rescheduled');
    return this.one(db, next);
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: { notes?: string | null; visitTypeId?: string | null },
  ) {
    const row = await this.loadFor(db, id, 'appointment:book');
    if (input.visitTypeId) {
      const vt = (await this.source.visitTypes(db, [input.visitTypeId])).get(input.visitTypeId);
      if (!vt?.isActive)
        throw Errors.validation([
          { field: 'visitTypeId', code: 'not_found', message: 'Visit type not found or inactive.' },
        ]);
    }
    const after = await this.transition(
      db,
      row,
      version,
      ['requested', 'booked', 'checked_in', 'no_show'],
      input,
      'This appointment can no longer be changed.',
    );
    await this.record(db, tenantId, after, 'updated', diffChanges(row, after, ['notes', 'visitTypeId']));
    return this.one(db, after);
  }

  /** R8-1: online requests are linked to a registered patient (registered with the duplicate check first). */
  async linkPatient(db: Db, tenantId: string, id: string, version: number, patientId: string) {
    const row = await this.loadFor(db, id, 'appointment:book');
    if (row.source !== 'online')
      throw Errors.invalidTransition('Only online bookings are linked to a patient.');
    await this.patients.loadActive(db, patientId);
    if (row.patientId === patientId) return this.one(db, row);
    const after = await this.transition(
      db,
      row,
      version,
      ['requested', 'booked', 'no_show'],
      { patientId },
      'This appointment can no longer be changed.',
    );
    await this.record(db, tenantId, after, 'patient_linked', {
      patientId: { from: row.patientId, to: patientId },
    });
    return this.one(db, after);
  }

  async markNoShow(db: Db, tenantId: string, id: string, version: number) {
    const row = await this.loadFor(db, id, 'appointment:book');
    if (row.startsAt > new Date()) throw Errors.invalidTransition('The appointment has not started yet.');
    const after = await this.transition(
      db,
      row,
      version,
      ['booked'],
      { status: 'no_show', noShowAt: new Date() },
      'Only booked appointments can be marked as no-show.',
    );
    await this.record(db, tenantId, after, 'no_show');
    return this.one(db, after);
  }

  /** AP-07: staff may undo a no-show on the appointment day. */
  async undoNoShow(db: Db, tenantId: string, id: string, version: number) {
    const row = await this.loadFor(db, id, 'appointment:book');
    const s = await this.scheduling.branchSettings(db, tenantId, row.branchId);
    if (row.status === 'no_show' && localDate(row.startsAt, s.timeZone) !== this.scheduling.today(s))
      throw Errors.invalidTransition('A no-show can only be undone on the appointment day.');
    const after = await this.transition(
      db,
      row,
      version,
      ['no_show'],
      { status: 'booked', noShowAt: null },
      'This appointment is not marked as no-show.',
    );
    await this.record(db, tenantId, after, 'no_show_undone');
    return this.one(db, after);
  }

  /** AP-06: check-in on the appointment day; issues the token through the queue. */
  async checkIn(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    issueToken: (row: AppointmentRow, s: BranchSettings) => Promise<unknown>,
  ) {
    const row = await this.loadFor(db, id, 'appointment:book');
    if (!row.patientId)
      throw Errors.invalidTransition('Link this online booking to a registered patient before check-in.');
    await this.patients.loadActive(db, row.patientId);
    const s = await this.scheduling.branchSettings(db, tenantId, row.branchId);
    if (localDate(row.startsAt, s.timeZone) !== this.scheduling.today(s))
      throw Errors.invalidTransition('Patients can be checked in on the appointment day only.');
    const after = await this.transition(
      db,
      row,
      version,
      ['booked'],
      { status: 'checked_in', checkedInAt: new Date() },
      'Only booked appointments can be checked in.',
    );
    await issueToken(after, s);
    await this.notifier.cancelReminders(db, after.id);
    await this.record(db, tenantId, after, 'checked_in');
    return this.one(db, after);
  }

  /** The visit finished: the checked-in appointment is fulfilled (Phase 09). System action. */
  async fulfil(db: Db, tenantId: string, id: string): Promise<void> {
    const [after] = await db
      .update(appointments)
      .set({ status: 'fulfilled', version: sql`${appointments.version} + 1`, updatedAt: new Date() })
      .where(and(eq(appointments.id, id), eq(appointments.status, 'checked_in')))
      .returning();
    if (after) await this.record(db, tenantId, after, 'fulfilled');
  }

  /**
   * AP-07 job: booked appointments whose session ended more than the grace period ago become no-shows.
   * Runs inside the tenant's transaction.
   */
  async markNoShows(db: Db, tenantId: string, now = new Date()): Promise<number> {
    const candidates = await db
      .select()
      .from(appointments)
      .where(and(eq(appointments.status, 'booked'), lte(appointments.endsAt, now)))
      .orderBy(asc(appointments.startsAt))
      .limit(500);
    let marked = 0;
    const settings = new Map<string, BranchSettings>();
    for (const a of candidates) {
      let s = settings.get(a.branchId);
      if (!s) settings.set(a.branchId, (s = await this.scheduling.branchSettings(db, tenantId, a.branchId)));
      const date = localDate(a.startsAt, s.timeZone);
      const sessions = await this.source.sessions(db, a.doctorMembershipId, a.branchId, date);
      const session = sessions
        .map((x) => ({
          start: zonedInstant(date, x.startsAt, s.timeZone),
          end: zonedInstant(date, x.endsAt, s.timeZone),
        }))
        .find((x) => a.startsAt >= x.start && a.startsAt < x.end);
      const end = session?.end ?? a.endsAt;
      if (end.getTime() + s.noShowGraceMinutes * 60000 > now.getTime()) continue;
      const [after] = await db
        .update(appointments)
        .set({ status: 'no_show', noShowAt: now, version: sql`${appointments.version} + 1`, updatedAt: now })
        .where(and(eq(appointments.id, a.id), eq(appointments.status, 'booked')))
        .returning();
      if (after) {
        marked += 1;
        await this.record(db, tenantId, after, 'no_show', { automatic: true });
      }
    }
    return marked;
  }
}
