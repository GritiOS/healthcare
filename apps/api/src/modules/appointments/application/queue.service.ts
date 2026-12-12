import { Injectable } from '@nestjs/common';
import type { QueueEntry, WalkInInput } from '@hms/contracts';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { PatientsService } from '../../patients';
import { queueOrder } from '../domain/rules';
import { AppointmentRow, appointments, QueueRow, queueEntries } from '../infrastructure/schema';
import { ScheduleSource } from './schedule-source';
import { BranchSettings, SchedulingService } from './scheduling.service';
import { VisitHooks } from './visit-hooks';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const iso = (d: Date | null) => (d ? d.toISOString() : null);

type QueueAction = 'call' | 'complete' | 'left' | 'return';
const ACTIONS: Record<QueueAction, { from: QueueRow['status'][]; to: QueueRow['status']; message: string }> =
  {
    call: {
      from: ['waiting', 'called'],
      to: 'called',
      message: 'Only waiting or called patients can be called.',
    },
    complete: { from: ['called'], to: 'completed', message: 'Call the patient before completing.' },
    left: {
      from: ['waiting', 'called'],
      to: 'left',
      message: 'Only waiting or called patients can be marked as left.',
    },
    return: { from: ['left'], to: 'waiting', message: 'Only patients who left can return to the queue.' },
  };

/** Tokens and the waiting queue per branch, doctor and day (AP-06, AP-08, R8-4). */
@Injectable()
export class QueueService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly scheduling: SchedulingService,
    private readonly source: ScheduleSource,
    private readonly patients: PatientsService,
    private readonly visits: VisitHooks,
  ) {}

  private async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain)
      throw Errors.validation([{ field: 'branchId', code: 'not_found', message: 'Branch not found.' }]);
    this.access.assert(permission, chain, 'Branch');
  }

  /** Issues the next token (never reused, AP-08). */
  async issue(
    db: Db,
    tenantId: string,
    input: {
      branchId: string;
      doctorId: string;
      serviceDate: string;
      patientId: string;
      appointmentId: string | null;
      priorityReason?: string;
      source?: QueueRow['source'];
      encounterId?: string;
    },
  ): Promise<QueueRow> {
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`token:${input.branchId}:${input.doctorId}:${input.serviceDate}`}, 0))`,
    );
    const r = await db.execute<{ n: number }>(
      sql`SELECT coalesce(max(token_number), 0)::int + 1 AS n FROM app.queue_entries
           WHERE branch_id = ${input.branchId} AND doctor_membership_id = ${input.doctorId}
             AND service_date = ${input.serviceDate}::date`,
    );
    const actor = actorId();
    const [row] = await db
      .insert(queueEntries)
      .values({
        id: newId(),
        tenantId,
        branchId: input.branchId,
        doctorMembershipId: input.doctorId,
        serviceDate: input.serviceDate,
        tokenNumber: r.rows[0]!.n,
        patientId: input.patientId,
        appointmentId: input.appointmentId,
        source: input.source ?? (input.appointmentId ? 'appointment' : 'walk_in'),
        encounterId: input.encounterId ?? null,
        priority: !!input.priorityReason,
        priorityReason: input.priorityReason ?? null,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'queue.token_issued',
      resourceType: 'queue_entry',
      resourceId: row!.id,
      branchId: row!.branchId,
      changes: {
        token: row!.tokenNumber,
        patientId: row!.patientId,
        appointmentId: row!.appointmentId,
        source: row!.source,
        ...(row!.priority ? { priorityReason: row!.priorityReason } : {}),
      },
    });
    return row!;
  }

  /** Token and visit for a checked-in appointment. */
  forAppointment(db: Db, tenantId: string, priorityReason?: string, reason?: string) {
    return async (a: AppointmentRow, s: BranchSettings) => {
      const row = await this.issue(db, tenantId, {
        branchId: a.branchId,
        doctorId: a.doctorMembershipId,
        serviceDate: this.scheduling.today(s),
        patientId: a.patientId!,
        appointmentId: a.id,
        priorityReason,
      });
      return this.openVisit(db, tenantId, row, a, a.visitTypeId, reason ?? null);
    };
  }

  /** Opens the visit for a new token and links it (Phase 09). */
  private async openVisit(
    db: Db,
    tenantId: string,
    row: QueueRow,
    appointment: AppointmentRow | null,
    visitTypeId: string | null,
    reason: string | null,
  ): Promise<QueueRow> {
    const encounterId = await this.visits.open(db, tenantId, {
      queue: row,
      appointment,
      visitTypeId,
      reason,
    });
    if (!encounterId) return row;
    const [linked] = await db
      .update(queueEntries)
      .set({ encounterId })
      .where(eq(queueEntries.id, row.id))
      .returning();
    return linked!;
  }

  /**
   * Queue state that follows the visit (Phase 09 scope 4): called when the consultation starts, completed when the
   * visit finishes, left when it is cancelled, transferred when it moves to another doctor. System action: the
   * visit's own permission check has already run.
   */
  async follow(
    db: Db,
    tenantId: string,
    id: string,
    to: 'called' | 'completed' | 'left' | 'transferred',
  ): Promise<void> {
    const [row] = await db.select().from(queueEntries).where(eq(queueEntries.id, id));
    if (!row || row.status === to || row.status === 'transferred') return;
    if (to === 'called' && row.status !== 'waiting') return;
    if (to === 'left' && !['waiting', 'called'].includes(row.status)) return;
    const now = new Date();
    await db
      .update(queueEntries)
      .set({
        status: to,
        ...(to === 'called' ? { calledAt: now, callCount: sql`${queueEntries.callCount} + 1` } : {}),
        ...(to === 'completed' ? { completedAt: now } : {}),
        version: sql`${queueEntries.version} + 1`,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(eq(queueEntries.id, id));
    await this.audit.record(db, {
      tenantId,
      action: `queue.${to}`,
      resourceType: 'queue_entry',
      resourceId: id,
      branchId: row.branchId,
      changes: { token: row.tokenNumber, status: { from: row.status, to }, byVisit: true },
    });
  }

  async walkIn(db: Db, tenantId: string, input: WalkInInput): Promise<QueueEntry> {
    await this.assertBranch(db, input.branchId, 'queue:manage');
    const branch = await this.source.branch(db, input.branchId);
    if (!branch?.isActive)
      throw Errors.validation([{ field: 'branchId', code: 'inactive', message: 'The branch is inactive.' }]);
    const doctor = await this.source.doctor(db, input.doctorId);
    if (!doctor || !doctor.isPrescriber || doctor.status !== 'active')
      throw Errors.validation([
        { field: 'doctorId', code: 'not_found', message: 'Doctor not found or inactive.' },
      ]);
    await this.patients.loadActive(db, input.patientId);
    const s = await this.scheduling.branchSettings(db, tenantId, input.branchId);
    const serviceDate = this.scheduling.today(s);
    // One open token per patient and doctor per day (a patient who left can be returned to the queue).
    const [open] = await db
      .select({ token: queueEntries.tokenNumber })
      .from(queueEntries)
      .where(
        and(
          eq(queueEntries.doctorMembershipId, input.doctorId),
          eq(queueEntries.serviceDate, serviceDate),
          eq(queueEntries.patientId, input.patientId),
          or(
            inArray(queueEntries.status, ['waiting', 'called']),
            and(eq(queueEntries.status, 'left'), isNull(queueEntries.encounterId)),
          ),
        ),
      );
    if (open)
      throw Errors.conflict(`This patient already has token ${open.token} with the doctor today.`, {
        code: 'already_in_queue',
      });
    const issued = await this.issue(db, tenantId, {
      branchId: input.branchId,
      doctorId: input.doctorId,
      serviceDate,
      patientId: input.patientId,
      appointmentId: null,
      priorityReason: input.priority?.reason,
    });
    const row = await this.openVisit(
      db,
      tenantId,
      issued,
      null,
      input.visitTypeId ?? null,
      input.reason ?? null,
    );
    return (await this.describe(db, [row], s.queueOrder))[0]!;
  }

  async describe(db: Db, rows: QueueRow[], order: BranchSettings['queueOrder']): Promise<QueueEntry[]> {
    const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const [doctors, patients, appts] = await Promise.all([
      this.source.doctors(db, uniq(rows.map((r) => r.doctorMembershipId))),
      this.source.patients(db, uniq(rows.map((r) => r.patientId))),
      rows.some((r) => r.appointmentId)
        ? db
            .select({ id: appointments.id, startsAt: appointments.startsAt })
            .from(appointments)
            .where(inArray(appointments.id, uniq(rows.map((r) => r.appointmentId))))
        : Promise.resolve([]),
    ]);
    const startOf = new Map(appts.map((a) => [a.id, a.startsAt]));
    const enriched = rows.map((r) => ({
      ...r,
      appointmentStartsAt: r.appointmentId ? (startOf.get(r.appointmentId) ?? null) : null,
    }));
    // Position among waiting patients of the same doctor and day.
    const positions = new Map<string, number>();
    const groups = new Map<string, typeof enriched>();
    for (const e of enriched.filter((x) => x.status === 'waiting')) {
      const k = `${e.doctorMembershipId}:${e.serviceDate}`;
      groups.set(k, [...(groups.get(k) ?? []), e]);
    }
    for (const g of groups.values()) queueOrder(g, order).forEach((e, i) => positions.set(e.id, i + 1));
    const statusRank = { called: 0, waiting: 1, completed: 2, left: 3, transferred: 4 } as const;
    return enriched
      .sort(
        (a, b) =>
          statusRank[a.status] - statusRank[b.status] ||
          (positions.get(a.id) ?? 0) - (positions.get(b.id) ?? 0) ||
          a.tokenNumber - b.tokenNumber,
      )
      .map((r) => {
        const p = patients.get(r.patientId);
        return {
          id: r.id,
          token: r.tokenNumber,
          serviceDate: r.serviceDate,
          branchId: r.branchId,
          doctor: { id: r.doctorMembershipId, name: doctors.get(r.doctorMembershipId)?.name ?? '' },
          patient: { id: r.patientId, name: p?.name ?? '', uhid: p?.uhid ?? '' },
          appointmentId: r.appointmentId,
          appointmentStartsAt: iso(r.appointmentStartsAt),
          source: r.source,
          encounterId: r.encounterId,
          priority: r.priority,
          priorityReason: r.priorityReason,
          status: r.status,
          position: positions.get(r.id) ?? null,
          checkedInAt: r.checkedInAt.toISOString(),
          calledAt: iso(r.calledAt),
          callCount: r.callCount,
          completedAt: iso(r.completedAt),
          version: r.version,
        };
      });
  }

  async list(db: Db, tenantId: string, q: { branchId: string; date?: string; doctorId?: string }) {
    await this.assertBranch(db, q.branchId, 'appointment:view');
    return this.entries(db, tenantId, q);
  }

  /** Today's queue without a permission check: the caller (display board, OP-12) has checked its own. */
  async entries(db: Db, tenantId: string, q: { branchId: string; date?: string; doctorId?: string }) {
    const s = await this.scheduling.branchSettings(db, tenantId, q.branchId);
    const date = q.date ?? this.scheduling.today(s);
    const rows = await db
      .select()
      .from(queueEntries)
      .where(
        and(
          eq(queueEntries.branchId, q.branchId),
          eq(queueEntries.serviceDate, date),
          q.doctorId ? eq(queueEntries.doctorMembershipId, q.doctorId) : undefined,
        ),
      );
    return { date, order: s.queueOrder, data: await this.describe(db, rows, s.queueOrder) };
  }

  async act(db: Db, tenantId: string, id: string, action: QueueAction): Promise<QueueEntry> {
    const [row] = await db.select().from(queueEntries).where(eq(queueEntries.id, id));
    if (!row) throw Errors.notFound('Queue entry');
    await this.assertBranch(db, row.branchId, 'queue:manage');
    const rule = ACTIONS[action];
    if (!rule.from.includes(row.status)) throw Errors.invalidTransition(rule.message);
    if (action === 'complete' && row.encounterId)
      throw Errors.invalidTransition('Seen is recorded when the doctor completes the visit.');
    if (action === 'return' && row.encounterId && !(await this.visits.isOpen(db, row.encounterId)))
      throw Errors.invalidTransition('The visit was closed. Issue a new token instead.');
    const s = await this.scheduling.branchSettings(db, tenantId, row.branchId);
    if (row.serviceDate !== this.scheduling.today(s))
      throw Errors.invalidTransition('Only today’s queue can be changed.');
    const now = new Date();
    const [after] = await db
      .update(queueEntries)
      .set({
        status: rule.to,
        ...(action === 'call' ? { calledAt: now, callCount: sql`${queueEntries.callCount} + 1` } : {}),
        ...(action === 'complete' ? { completedAt: now } : {}),
        version: sql`${queueEntries.version} + 1`,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(and(eq(queueEntries.id, id), eq(queueEntries.status, row.status)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: `queue.${action === 'return' ? 'returned' : action === 'call' ? 'called' : action === 'left' ? 'left' : 'completed'}`,
      resourceType: 'queue_entry',
      resourceId: id,
      branchId: row.branchId,
      changes: { token: row.tokenNumber, status: { from: row.status, to: after.status } },
    });
    return (await this.describe(db, [after], s.queueOrder))[0]!;
  }
}
