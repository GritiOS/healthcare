import { Injectable } from '@nestjs/common';
import type {
  CompleteVisitInput,
  CreateDirectVisitInput,
  ReferVisitInput,
  Visit,
  VisitListQuery,
} from '@hms/contracts';
import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { SettingsService } from '../../../platform/settings';
import {
  AppointmentsService,
  QueueService,
  ScheduleSource,
  SchedulingService,
  VisitOpenRequest,
} from '../../appointments';
import { BillsService, ChargeContext, ChargesService } from '../../billing';
import { ClinicalDocumentsService } from '../../clinical';
import { OrdersService } from '../../orders';
import { followUpUntil, isOpenStatus, TRANSITIONS, VisitAction, visitCategory } from '../domain/rules';
import { EncounterRow, encounters } from '../infrastructure/schema';
import { OpdSource } from './opd-source';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const OPEN = ['arrived', 'in_progress', 'on_hold'] as const;
const INPATIENT =
  'This is an admission or an emergency visit. Use the inpatient chart or the emergency board.';
/** Admissions and emergency visits are run from their own screens, not the OPD lists and actions. */
const CARE_TYPES: string[] = ['ipd', 'emergency'];
/** OPD lists leave admissions out (they are on the IPD screens, R14-13). */
const notInpatient = sql`${encounters.type} NOT IN ('ipd', 'emergency')`;

interface NewVisit {
  branchId: string;
  doctorId: string;
  patientId: string;
  serviceDate: string;
  appointmentId: string | null;
  queueEntryId: string | null;
  visitTypeId: string | null;
  reason: string | null;
  source: EncounterRow['source'];
  referredFromId?: string;
  referralNote?: string;
}

/** OPD visits: the Encounter core for outpatients (Phase 09, OP-01…OP-06, R9-1…R9-4, R9-9). */
@Injectable()
export class EncountersService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly numbers: DocumentNumberService,
    private readonly settings: SettingsService,
    private readonly scheduling: SchedulingService,
    private readonly schedule: ScheduleSource,
    private readonly queue: QueueService,
    private readonly appointments: AppointmentsService,
    private readonly charges: ChargesService,
    private readonly bills: BillsService,
    private readonly source: OpdSource,
    private readonly clinical: ClinicalDocumentsService,
    private readonly orders: OrdersService,
    private readonly entitlements: EntitlementService,
  ) {}

  // ----------------------------------------------------------------------------------------------- helpers
  async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain)
      throw Errors.validation([{ field: 'branchId', code: 'not_found', message: 'Branch not found.' }]);
    this.access.assert(permission, chain, 'Branch');
  }

  private setting<T>(db: Db, tenantId: string, key: string, branchId: string) {
    return this.settings.value<T>(db, tenantId, key, { scopeType: 'branch', scopeId: branchId });
  }

  async today(db: Db, tenantId: string, branchId: string): Promise<string> {
    return this.scheduling.today(await this.scheduling.branchSettings(db, tenantId, branchId));
  }

  async load(db: Db, id: string, permission: string): Promise<EncounterRow> {
    const [row] = await db.select().from(encounters).where(eq(encounters.id, id));
    if (!row) throw Errors.notFound('Visit');
    await this.assertBranch(db, row.branchId, permission);
    return row;
  }

  context(row: EncounterRow): ChargeContext {
    return {
      encounterId: row.id,
      hospitalId: row.hospitalId,
      branchId: row.branchId,
      patientId: row.patientId,
    };
  }

  private async assertDoctor(db: Db, doctorId: string, field = 'doctorId') {
    const doctor = await this.schedule.doctor(db, doctorId);
    if (!doctor || !doctor.isPrescriber || doctor.status !== 'active')
      throw Errors.validation([{ field, code: 'not_found', message: 'Doctor not found or inactive.' }]);
    return doctor;
  }

  /** OP-01: at most one open visit per patient, doctor and day. */
  private async assertNoOpenVisit(db: Db, patientId: string, doctorId: string, serviceDate: string) {
    const [open] = await db
      .select({ number: encounters.number })
      .from(encounters)
      .where(
        and(
          eq(encounters.patientId, patientId),
          eq(encounters.doctorMembershipId, doctorId),
          eq(encounters.serviceDate, serviceDate),
          inArray(encounters.status, [...OPEN]),
        ),
      );
    if (open)
      throw Errors.conflict(
        `This patient already has an open visit (${open.number}) with the doctor today.`,
        {
          code: 'open_visit_exists',
        },
      );
  }

  /** R9-4: the finished visit within whose follow-up window this visit falls, if any. */
  private async freeFollowUpOf(
    db: Db,
    tenantId: string,
    v: {
      branchId: string;
      patientId: string;
      doctorId: string;
      departmentId: string | null;
      serviceDate: string;
    },
  ): Promise<string | null> {
    const scope = await this.setting<'doctor' | 'department'>(
      db,
      tenantId,
      'opd.freeFollowUpScope',
      v.branchId,
    );
    if (scope === 'department' && !v.departmentId) return null;
    const r = await db.execute<{ id: string; service_date: string; follow_up_days: number }>(
      sql`SELECT e.id, e.service_date::text, vt.follow_up_days FROM app.encounters e
            JOIN app.visit_types vt ON vt.id = e.visit_type_id
           WHERE e.patient_id = ${v.patientId} AND e.status = 'finished' AND e.free_follow_up_of_id IS NULL
             AND vt.follow_up_days IS NOT NULL AND e.service_date < ${v.serviceDate}::date
             AND ${scope === 'department' ? sql`e.department_id = ${v.departmentId}` : sql`e.doctor_membership_id = ${v.doctorId}`}
           ORDER BY e.service_date DESC LIMIT 5`,
    );
    const hit = r.rows.find((x) => followUpUntil(x.service_date, x.follow_up_days) >= v.serviceDate);
    return hit?.id ?? null;
  }

  /** Creates the visit and posts its consultation fee (R9-3, R9-4). The caller has checked permissions. */
  private async create(db: Db, tenantId: string, v: NewVisit): Promise<EncounterRow> {
    const branch = await this.source.branch(db, v.branchId);
    if (!branch?.isActive)
      throw Errors.validation([{ field: 'branchId', code: 'inactive', message: 'The branch is inactive.' }]);
    await this.assertNoOpenVisit(db, v.patientId, v.doctorId, v.serviceDate);
    const visitType = v.visitTypeId ? await this.source.visitType(db, v.visitTypeId) : null;
    if (v.visitTypeId && !visitType?.isActive)
      throw Errors.validation([
        { field: 'visitTypeId', code: 'not_found', message: 'Visit type not found or inactive.' },
      ]);
    const departmentId = await this.source.doctorDepartment(db, v.doctorId);
    const freeOf = await this.freeFollowUpOf(db, tenantId, { ...v, departmentId });
    const { number } = await this.numbers.issue(db, tenantId, 'visit', v.branchId);
    const actor = actorId();
    const [row] = await db
      .insert(encounters)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: branch.hospitalId,
        branchId: v.branchId,
        branchType: branch.type,
        departmentId,
        doctorMembershipId: v.doctorId,
        patientId: v.patientId,
        appointmentId: v.appointmentId,
        queueEntryId: v.queueEntryId,
        visitTypeId: visitType?.id ?? null,
        serviceDate: v.serviceDate,
        source: v.source,
        category: visitCategory(!!freeOf, visitType?.category ?? null),
        freeFollowUpOfId: freeOf,
        referredFromId: v.referredFromId ?? null,
        referralNote: v.referralNote ?? null,
        reason: v.reason,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    const e = row!;
    let charge: string | null = null;
    if (!freeOf && visitType?.serviceId) {
      const c = await this.charges.post(db, tenantId, this.context(e), {
        serviceId: visitType.serviceId,
        quantity: 1,
        origin: 'consultation',
        doctorId: e.doctorMembershipId,
      });
      charge = c?.id ?? null;
    }
    await this.audit.record(db, {
      tenantId,
      action: 'encounter.created',
      resourceType: 'encounter',
      resourceId: e.id,
      branchId: e.branchId,
      changes: {
        number,
        doctorId: e.doctorMembershipId,
        source: e.source,
        category: e.category,
        ...(freeOf ? { freeFollowUpOf: freeOf } : {}),
        ...(e.referredFromId ? { referredFrom: e.referredFromId } : {}),
        consultationCharge: charge,
      },
    });
    return e;
  }

  /** VisitPort.open: check-in and walk-in open the visit for the new token (scope 2). */
  async openForToken(db: Db, tenantId: string, r: VisitOpenRequest): Promise<string> {
    const e = await this.create(db, tenantId, {
      branchId: r.queue.branchId,
      doctorId: r.queue.doctorMembershipId,
      patientId: r.queue.patientId,
      serviceDate: r.queue.serviceDate,
      appointmentId: r.appointment?.id ?? null,
      queueEntryId: r.queue.id,
      visitTypeId: r.visitTypeId,
      reason: r.reason,
      source: r.appointment ? 'appointment' : 'walk_in',
    });
    return e.id;
  }

  async isOpen(db: Db, id: string): Promise<boolean> {
    const [row] = await db
      .select({ status: encounters.status })
      .from(encounters)
      .where(eq(encounters.id, id));
    return !!row && isOpenStatus(row.status);
  }

  // ----------------------------------------------------------------------------------------------- reading
  async describe(db: Db, rows: EncounterRow[]): Promise<Visit[]> {
    if (!rows.length) return [];
    const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const linkedIds = uniq([...rows.map((r) => r.freeFollowUpOfId), ...rows.map((r) => r.referredFromId)]);
    const [linked, children] = await Promise.all([
      linkedIds.length ? db.select().from(encounters).where(inArray(encounters.id, linkedIds)) : [],
      db
        .select()
        .from(encounters)
        .where(
          inArray(
            encounters.referredFromId,
            rows.map((r) => r.id),
          ),
        )
        .orderBy(asc(encounters.arrivedAt)),
    ]);
    const all = [...rows, ...linked, ...children];
    const [branches, departments, doctors, patients, visitTypes, appointments, tokens, billing, payers] =
      await Promise.all([
        this.schedule.branchNames(db, uniq(rows.map((r) => r.branchId))),
        this.source.departmentNames(db, uniq(rows.map((r) => r.departmentId))),
        this.schedule.doctors(db, uniq(all.map((r) => r.doctorMembershipId))),
        this.source.patients(db, uniq(rows.map((r) => r.patientId))),
        this.source.visitTypes(db, uniq(rows.map((r) => r.visitTypeId))),
        this.source.appointmentNumbers(db, uniq(rows.map((r) => r.appointmentId))),
        this.source.tokens(db, uniq(rows.map((r) => r.queueEntryId))),
        this.bills.statuses(
          db,
          rows.map((r) => r.id),
        ),
        this.source.coverageNames(db, uniq(rows.map((r) => r.payerCoverageId))),
      ]);
    const byId = new Map(all.map((r) => [r.id, r]));
    const me = actorId();
    const doctorRef = (id: string) => ({ id, name: doctors.get(id)?.name ?? '' });
    const maybeDoctor = (id: string | null) => (id ? doctorRef(id) : null);
    return rows.map((r) => {
      const p = patients.get(r.patientId);
      const q = r.queueEntryId ? tokens.get(r.queueEntryId) : undefined;
      const from = r.referredFromId ? byId.get(r.referredFromId) : undefined;
      const followOf = r.freeFollowUpOfId ? byId.get(r.freeFollowUpOfId) : undefined;
      return {
        id: r.id,
        number: r.number,
        type: r.type,
        branchId: r.branchId,
        branchName: branches.get(r.branchId) ?? '',
        department: r.departmentId
          ? { id: r.departmentId, name: departments.get(r.departmentId) ?? '' }
          : null,
        doctor: maybeDoctor(r.doctorMembershipId),
        referringDoctor: r.referringDoctor,
        patient: {
          id: r.patientId,
          name: p?.name ?? '',
          uhid: p?.uhid ?? '',
          sex: p?.sex ?? 'unknown',
          birthDate: p?.birthDate ?? null,
          birthDateEstimated: p?.birthDateEstimated ?? false,
          allergyStatus: p?.allergyStatus ?? 'unknown',
        },
        appointmentId: r.appointmentId,
        appointmentNumber: r.appointmentId ? (appointments.get(r.appointmentId) ?? null) : null,
        token: q?.token ?? null,
        queueStatus: q?.status ?? null,
        visitType: r.visitTypeId
          ? { id: r.visitTypeId, name: visitTypes.get(r.visitTypeId)?.name ?? '' }
          : null,
        serviceDate: r.serviceDate,
        source: r.source,
        category: r.category,
        freeFollowUpOf: followOf ? { id: followOf.id, number: followOf.number } : null,
        referredFrom: from
          ? { id: from.id, number: from.number, doctor: doctorRef(from.doctorMembershipId ?? '') }
          : null,
        referrals: children
          .filter((c) => c.referredFromId === r.id)
          .map((c) => ({
            id: c.id,
            number: c.number,
            doctor: doctorRef(c.doctorMembershipId ?? ''),
            status: c.status,
          })),
        referralNote: r.referralNote,
        reason: r.reason,
        payer: r.payerCoverageId
          ? { coverageId: r.payerCoverageId, name: payers.get(r.payerCoverageId) ?? '' }
          : null,
        status: r.status,
        arrivedAt: r.arrivedAt.toISOString(),
        startedAt: iso(r.startedAt),
        finishedAt: iso(r.finishedAt),
        holdReason: r.holdReason,
        followUp: r.followUp,
        followUpDate: r.followUpDate,
        followUpAdvice: r.followUpAdvice,
        endReason: r.endReason,
        endedAt: iso(r.endedAt),
        billingStatus: billing.get(r.id) ?? 'none',
        isMine: !!me && me === r.doctorMembershipId,
        version: r.version,
      };
    });
  }

  async one(db: Db, row: EncounterRow): Promise<Visit> {
    return (await this.describe(db, [row]))[0]!;
  }

  async get(db: Db, tenantId: string, id: string): Promise<Visit> {
    const row = await this.load(db, id, 'encounter:view');
    // Opening a visit shows patient data (PT-11 access log).
    await this.audit.record(db, {
      tenantId,
      action: 'encounter.viewed',
      resourceType: 'encounter',
      resourceId: id,
      branchId: row.branchId,
    });
    return this.one(db, row);
  }

  async list(db: Db, tenantId: string, q: VisitListQuery) {
    if (q.branchId) await this.assertBranch(db, q.branchId, 'encounter:view');
    const date =
      q.branchId && !q.patientId ? (q.date ?? (await this.today(db, tenantId, q.branchId))) : q.date;
    const filter = await this.access.listFilter(db, 'encounter:view');
    const list = (ids: Set<string>) =>
      sql.join(
        [...ids, '00000000-0000-0000-0000-000000000000'].map((x) => sql`${x}::uuid`),
        sql`, `,
      );
    const rows = await db
      .select()
      .from(encounters)
      .where(
        and(
          q.branchId ? eq(encounters.branchId, q.branchId) : undefined,
          date ? eq(encounters.serviceDate, date) : undefined,
          q.doctorId ? eq(encounters.doctorMembershipId, q.doctorId) : undefined,
          q.patientId ? eq(encounters.patientId, q.patientId) : undefined,
          q.status ? eq(encounters.status, q.status) : undefined,
          q.patientId ? undefined : notInpatient,
          filter.all
            ? undefined
            : sql`(${encounters.branchId} IN (${list(filter.branchIds)}) OR ${encounters.hospitalId} IN (${list(filter.hospitalIds)}))`,
        ),
      )
      .orderBy(q.patientId ? desc(encounters.arrivedAt) : asc(encounters.arrivedAt))
      .limit(q.limit);
    return { date: date ?? null, data: await this.describe(db, rows) };
  }

  /** The signed-in doctor's visits for a day (scope 5). */
  async worklist(db: Db, tenantId: string, q: { branchId: string; date?: string }) {
    await this.assertBranch(db, q.branchId, 'encounter:view');
    const me = actorId();
    if (!me) throw Errors.permissionDenied();
    const date = q.date ?? (await this.today(db, tenantId, q.branchId));
    const rows = await db
      .select()
      .from(encounters)
      .where(
        and(
          eq(encounters.branchId, q.branchId),
          eq(encounters.serviceDate, date),
          eq(encounters.doctorMembershipId, me),
          notInpatient,
        ),
      )
      .orderBy(asc(encounters.arrivedAt));
    return { date, data: await this.describe(db, rows) };
  }

  /** Visits still open from earlier days (R9-9). */
  async openFromEarlierDays(db: Db, tenantId: string, branchId: string) {
    await this.assertBranch(db, branchId, 'encounter:view');
    const today = await this.today(db, tenantId, branchId);
    const rows = await db
      .select()
      .from(encounters)
      .where(
        and(
          eq(encounters.branchId, branchId),
          lt(encounters.serviceDate, today),
          inArray(encounters.status, [...OPEN]),
          notInpatient,
        ),
      )
      .orderBy(asc(encounters.serviceDate), asc(encounters.arrivedAt))
      .limit(200);
    return { date: null, data: await this.describe(db, rows) };
  }

  // ------------------------------------------------------------------------------------------- transitions
  private async transition(
    db: Db,
    row: EncounterRow,
    version: number,
    action: VisitAction,
    set: Partial<EncounterRow>,
  ): Promise<EncounterRow> {
    if (row.version !== version) throw Errors.versionMismatch();
    const rule = TRANSITIONS[action];
    if (!rule.from.includes(row.status)) throw Errors.invalidTransition(rule.message);
    const [after] = await db
      .update(encounters)
      .set({
        ...set,
        status: rule.to,
        version: sql`${encounters.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(encounters.id, row.id), eq(encounters.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    return after;
  }

  private record(
    db: Db,
    tenantId: string,
    e: EncounterRow,
    action: string,
    changes?: Record<string, unknown>,
    reason?: string,
  ) {
    return this.audit.record(db, {
      tenantId,
      action: `encounter.${action}`,
      resourceType: 'encounter',
      resourceId: e.id,
      branchId: e.branchId,
      changes,
      reason,
    });
  }

  /** OP-02: only the assigned doctor, holding `consultation:conduct` at the branch. */
  private async loadForDoctor(db: Db, id: string): Promise<EncounterRow> {
    const row = await this.load(db, id, 'consultation:conduct');
    if (CARE_TYPES.includes(row.type)) throw Errors.invalidTransition(INPATIENT);
    if (row.doctorMembershipId !== actorId())
      throw Errors.invalidTransition(
        'Only the visit’s doctor can do this. Ask the front desk to reassign the visit.',
      );
    return row;
  }

  async updateReason(db: Db, tenantId: string, id: string, version: number, reason: string | null) {
    const row = await this.load(db, id, 'encounter:view');
    const chain = await this.access.chain(db, 'branch', row.branchId);
    if (
      !this.access.covers('encounter:manage', chain!) &&
      !this.access.covers('consultation:conduct', chain!)
    )
      throw Errors.permissionDenied();
    if (!isOpenStatus(row.status)) throw Errors.invalidTransition('This visit is closed.');
    if (row.version !== version) throw Errors.versionMismatch();
    const [after] = await db
      .update(encounters)
      .set({ reason, version: sql`${encounters.version} + 1`, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(encounters.id, id), eq(encounters.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.record(db, tenantId, after, 'updated', { reason: { from: row.reason, to: reason } });
    return this.one(db, after);
  }

  /**
   * Sets, changes or clears the coverage the visit is billed to (R15-4), while the visit is open. The insurance module
   * checks the coverage and the permission; charges posted from now on are priced by the payer's price list.
   */
  async setPayer(
    db: Db,
    tenantId: string,
    row: EncounterRow,
    version: number,
    coverageId: string | null,
    reason: string,
  ): Promise<EncounterRow> {
    if (!isOpenStatus(row.status)) throw Errors.invalidTransition('This visit is closed.');
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.payerCoverageId === coverageId)
      throw Errors.invalidTransition(
        coverageId ? 'The visit is already billed to this coverage.' : 'The visit has no payer.',
      );
    const [after] = await db
      .update(encounters)
      .set({
        payerCoverageId: coverageId,
        version: sql`${encounters.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(encounters.id, row.id), eq(encounters.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.record(
      db,
      tenantId,
      after,
      'payer_changed',
      { payerCoverageId: { from: row.payerCoverageId, to: coverageId } },
      reason,
    );
    return after;
  }

  async start(db: Db, tenantId: string, id: string, version: number): Promise<Visit> {
    const row = await this.loadForDoctor(db, id);
    if (row.serviceDate !== (await this.today(db, tenantId, row.branchId)))
      throw Errors.invalidTransition('Only today’s visits can be started.');
    // OP-10: pay before consult.
    if (await this.setting<boolean>(db, tenantId, 'opd.payBeforeConsult', row.branchId)) {
      const billing = await this.bills.forEncounter(db, row.id);
      if (billing.unbilledMinor > 0 || billing.balanceMinor > 0)
        throw Errors.conflict(
          'This branch collects the fee before the consultation. Send the patient to billing.',
          {
            code: 'payment_required',
          },
        );
    }
    const after = await this.transition(db, row, version, 'start', { startedAt: new Date() });
    if (after.queueEntryId) await this.queue.follow(db, tenantId, after.queueEntryId, 'called');
    await this.record(db, tenantId, after, 'started');
    return this.one(db, after);
  }

  async hold(db: Db, tenantId: string, id: string, version: number, reason: string): Promise<Visit> {
    const row = await this.loadForDoctor(db, id);
    const after = await this.transition(db, row, version, 'hold', { holdReason: reason });
    await this.record(db, tenantId, after, 'on_hold', undefined, reason);
    return this.one(db, after);
  }

  async resume(db: Db, tenantId: string, id: string, version: number): Promise<Visit> {
    const row = await this.loadForDoctor(db, id);
    const after = await this.transition(db, row, version, 'resume', { holdReason: null });
    await this.record(db, tenantId, after, 'resumed');
    return this.one(db, after);
  }

  /** OP-03: completing records the follow-up decision; the queue and appointment follow (scope 4). */
  async complete(db: Db, tenantId: string, id: string, version: number, input: CompleteVisitInput) {
    const row = await this.loadForDoctor(db, id);
    const today = await this.today(db, tenantId, row.branchId);
    const f = input.followUp;
    if (f.kind === 'date' && f.date <= today)
      throw Errors.validation([
        { field: 'followUp.date', code: 'past', message: 'The follow-up date must be after today.' },
      ]);
    // R10-8: unsigned notes stay drafts only with a reason.
    const drafts = await this.clinical.openDrafts(db, row.id);
    if (drafts > 0 && !input.draftsReason)
      throw Errors.conflict(
        `${drafts === 1 ? 'A clinical note is' : `${drafts} clinical notes are`} not signed. Sign ${
          drafts === 1 ? 'it' : 'them'
        } or give a reason to leave ${drafts === 1 ? 'it' : 'them'} as draft.`,
        { code: 'drafts_open', drafts },
      );
    const after = await this.transition(db, row, version, 'complete', {
      finishedAt: new Date(),
      finishedBy: actorId(),
      holdReason: null,
      followUp: f.kind,
      followUpDate: f.kind === 'date' ? f.date : null,
      followUpAdvice: f.kind === 'date' ? (f.advice ?? null) : null,
    });
    if (after.queueEntryId) await this.queue.follow(db, tenantId, after.queueEntryId, 'completed');
    if (after.appointmentId) await this.appointments.fulfil(db, tenantId, after.appointmentId);
    await this.record(
      db,
      tenantId,
      after,
      'finished',
      {
        followUp: f.kind === 'date' ? f.date : 'none',
        ...(drafts > 0 ? { draftsLeft: drafts } : {}),
      },
      drafts > 0 ? input.draftsReason : undefined,
    );
    return this.one(db, after);
  }

  /** OP-04: left before the consultation, or created by mistake. Unbilled charges are cancelled. */
  async end(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    action: 'cancel' | 'entered_in_error',
    reason: string,
  ): Promise<Visit> {
    const row = await this.load(db, id, 'encounter:manage');
    if (CARE_TYPES.includes(row.type)) throw Errors.invalidTransition(INPATIENT);
    if (await this.bills.hasValidBills(db, row.id))
      throw Errors.invalidTransition('This visit has a bill. Cancel the bill first.');
    const after = await this.transition(db, row, version, action, {
      endReason: reason,
      endedAt: new Date(),
      endedBy: actorId(),
    });
    await this.charges.cancelUnbilled(db, tenantId, row.id, `Visit ${after.status.replace(/_/g, ' ')}`);
    await this.clinical.onVisitEnded(
      db,
      tenantId,
      row.id,
      action === 'cancel' ? 'cancelled' : 'entered_in_error',
      reason,
    );
    await this.orders.onVisitEnded(
      db,
      tenantId,
      row.id,
      `Visit ${after.status.replace(/_/g, ' ')}: ${reason}`,
    );
    if (after.queueEntryId) await this.queue.follow(db, tenantId, after.queueEntryId, 'left');
    await this.record(
      db,
      tenantId,
      after,
      action === 'cancel' ? 'cancelled' : 'entered_in_error',
      undefined,
      reason,
    );
    return this.one(db, after);
  }

  /**
   * R13-8: a direct visit for tests or procedures: no staff doctor, no token, an optional referring doctor (free
   * text). Orders, lab, radiology and billing treat it like any visit.
   */
  async createDirect(db: Db, tenantId: string, input: CreateDirectVisitInput): Promise<Visit> {
    await this.assertBranch(db, input.branchId, 'encounter:manage');
    await this.entitlements.assertFeature(db, tenantId, 'billing.advanced');
    const branch = await this.source.branch(db, input.branchId);
    if (!branch?.isActive)
      throw Errors.validation([{ field: 'branchId', code: 'inactive', message: 'The branch is inactive.' }]);
    if (!(await this.source.patients(db, [input.patientId])).size)
      throw Errors.validation([{ field: 'patientId', code: 'not_found', message: 'Patient not found.' }]);
    if (input.departmentId && !(await this.source.departmentNames(db, [input.departmentId])).size)
      throw Errors.validation([
        { field: 'departmentId', code: 'not_found', message: 'Department not found.' },
      ]);
    const { number } = await this.numbers.issue(db, tenantId, 'visit', input.branchId);
    const actor = actorId();
    const [row] = await db
      .insert(encounters)
      .values({
        id: newId(),
        tenantId,
        number,
        type: 'direct',
        hospitalId: branch.hospitalId,
        branchId: input.branchId,
        branchType: branch.type,
        departmentId: input.departmentId ?? null,
        doctorMembershipId: null,
        referringDoctor: input.referringDoctor ?? null,
        patientId: input.patientId,
        appointmentId: null,
        queueEntryId: null,
        visitTypeId: null,
        serviceDate: await this.today(db, tenantId, input.branchId),
        source: 'direct',
        category: 'new',
        reason: input.reason ?? null,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.record(db, tenantId, row!, 'created', {
      number,
      type: 'direct',
      ...(input.referringDoctor ? { referringDoctor: true } : {}),
    });
    return this.one(db, row!);
  }

  /** R13-8: the desk closes a direct visit once its tests are ordered (no consultation, no follow-up). */
  async closeDirect(db: Db, tenantId: string, id: string, version: number): Promise<Visit> {
    const row = await this.load(db, id, 'encounter:manage');
    if (row.type !== 'direct') throw Errors.invalidTransition('Only direct visits are closed at the desk.');
    const after = await this.transition(db, row, version, 'close_direct', {
      finishedAt: new Date(),
      finishedBy: actorId(),
      followUp: 'none',
    });
    await this.record(db, tenantId, after, 'finished', { direct: true });
    return this.one(db, after);
  }

  /** OP-05: another doctor before the consultation starts; a new token in the new doctor's queue. */
  async reassign(db: Db, tenantId: string, id: string, version: number, doctorId: string): Promise<Visit> {
    const row = await this.load(db, id, 'encounter:manage');
    if (row.type === 'direct') throw Errors.invalidTransition('Direct visits have no doctor to reassign.');
    if (CARE_TYPES.includes(row.type)) throw Errors.invalidTransition(INPATIENT);
    if (row.status !== 'arrived')
      throw Errors.invalidTransition('Only visits not yet started can be reassigned.');
    if (row.version !== version) throw Errors.versionMismatch();
    if (doctorId === row.doctorMembershipId)
      throw Errors.validation([
        { field: 'doctorId', code: 'same_doctor', message: 'Choose a different doctor.' },
      ]);
    await this.assertDoctor(db, doctorId);
    if (row.serviceDate !== (await this.today(db, tenantId, row.branchId)))
      throw Errors.invalidTransition('Only today’s visits can be reassigned.');
    await this.assertNoOpenVisit(db, row.patientId, doctorId, row.serviceDate);
    if (row.queueEntryId) await this.queue.follow(db, tenantId, row.queueEntryId, 'transferred');
    const token = await this.queue.issue(db, tenantId, {
      branchId: row.branchId,
      doctorId,
      serviceDate: row.serviceDate,
      patientId: row.patientId,
      appointmentId: null,
      source: 'transfer',
      encounterId: row.id,
    });
    const [after] = await db
      .update(encounters)
      .set({
        doctorMembershipId: doctorId,
        departmentId: await this.source.doctorDepartment(db, doctorId),
        queueEntryId: token.id,
        version: sql`${encounters.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(encounters.id, id), eq(encounters.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.record(db, tenantId, after, 'reassigned', {
      doctorId: { from: row.doctorMembershipId, to: doctorId },
      token: token.tokenNumber,
    });
    return this.one(db, after);
  }

  /** D-07, OP-06: a linked visit with another doctor, with its own token. */
  async refer(db: Db, tenantId: string, id: string, input: ReferVisitInput): Promise<Visit> {
    const row = await this.loadForDoctor(db, id);
    if (!['in_progress', 'on_hold', 'finished'].includes(row.status))
      throw Errors.invalidTransition('Start the consultation before referring.');
    const today = await this.today(db, tenantId, row.branchId);
    if (row.serviceDate !== today)
      throw Errors.invalidTransition('Same-day referrals can be made only on the day of the visit.');
    if (input.doctorId === row.doctorMembershipId)
      throw Errors.validation([
        { field: 'doctorId', code: 'same_doctor', message: 'Choose a different doctor.' },
      ]);
    await this.assertDoctor(db, input.doctorId);
    const e = await this.create(db, tenantId, {
      branchId: row.branchId,
      doctorId: input.doctorId,
      patientId: row.patientId,
      serviceDate: today,
      appointmentId: null,
      queueEntryId: null,
      visitTypeId: input.visitTypeId ?? null,
      reason: row.reason,
      source: 'referral',
      referredFromId: row.id,
      referralNote: input.note,
    });
    const token = await this.queue.issue(db, tenantId, {
      branchId: e.branchId,
      doctorId: e.doctorMembershipId!,
      serviceDate: today,
      patientId: e.patientId,
      appointmentId: null,
      source: 'referral',
      encounterId: e.id,
    });
    const [linked] = await db
      .update(encounters)
      .set({ queueEntryId: token.id })
      .where(eq(encounters.id, e.id))
      .returning();
    await this.record(db, tenantId, row, 'referred', { to: e.id, doctorId: input.doctorId });
    return this.one(db, linked!);
  }

  // ------------------------------------------------------------------------------------------- inpatients (R14-5)
  /**
   * Opens the `ipd` encounter of an admission, in progress from the time of admission. The IPD module has checked
   * permissions, the doctor and the department.
   */
  async openInpatient(
    db: Db,
    tenantId: string,
    v: {
      branchId: string;
      patientId: string;
      doctorId: string;
      departmentId: string;
      admittedAt: Date;
      serviceDate: string;
      reason: string | null;
    },
  ): Promise<EncounterRow> {
    const branch = await this.source.branch(db, v.branchId);
    if (!branch?.isActive)
      throw Errors.validation([{ field: 'branchId', code: 'inactive', message: 'The branch is inactive.' }]);
    await this.assertDoctor(db, v.doctorId);
    const { number } = await this.numbers.issue(db, tenantId, 'visit', v.branchId);
    const actor = actorId();
    const [row] = await db
      .insert(encounters)
      .values({
        id: newId(),
        tenantId,
        number,
        type: 'ipd',
        hospitalId: branch.hospitalId,
        branchId: v.branchId,
        branchType: branch.type,
        departmentId: v.departmentId,
        doctorMembershipId: v.doctorId,
        patientId: v.patientId,
        appointmentId: null,
        queueEntryId: null,
        visitTypeId: null,
        serviceDate: v.serviceDate,
        source: 'admission',
        category: 'new',
        reason: v.reason,
        status: 'in_progress',
        arrivedAt: v.admittedAt,
        startedAt: v.admittedAt,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.record(db, tenantId, row!, 'created', { number, type: 'ipd' });
    return row!;
  }

  /** R14-6: treating doctor or department transfer on an admission's encounter. */
  async changeInpatientCare(
    db: Db,
    tenantId: string,
    id: string,
    change: { doctorId?: string; departmentId?: string },
  ): Promise<EncounterRow> {
    const [row] = await db.select().from(encounters).where(eq(encounters.id, id)).for('update');
    if (!row || row.type !== 'ipd') throw Errors.notFound('Visit');
    if (row.status !== 'in_progress') throw Errors.invalidTransition('The admission is closed.');
    if (change.doctorId) await this.assertDoctor(db, change.doctorId);
    const [after] = await db
      .update(encounters)
      .set({
        ...(change.doctorId ? { doctorMembershipId: change.doctorId } : {}),
        ...(change.departmentId ? { departmentId: change.departmentId } : {}),
        version: sql`${encounters.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(encounters.id, id))
      .returning();
    await this.record(db, tenantId, after!, 'updated', {
      ...(change.doctorId ? { doctorId: { from: row.doctorMembershipId, to: change.doctorId } } : {}),
      ...(change.departmentId ? { departmentId: { from: row.departmentId, to: change.departmentId } } : {}),
    });
    return after!;
  }

  /** R14-12: the discharge finishes the admission's encounter (no OPD follow-up). */
  async finishInpatient(db: Db, tenantId: string, id: string, at: Date): Promise<EncounterRow> {
    const [after] = await db
      .update(encounters)
      .set({
        status: 'finished',
        finishedAt: at,
        finishedBy: actorId(),
        followUp: 'none',
        version: sql`${encounters.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(encounters.id, id), eq(encounters.type, 'ipd'), eq(encounters.status, 'in_progress')))
      .returning();
    if (!after) throw Errors.invalidTransition('The admission is already closed.');
    await this.record(db, tenantId, after, 'finished', { inpatient: true });
    return after;
  }

  /** R14-12: a cancelled admission cancels its encounter, unbilled charges, drafts and open orders. */
  async cancelInpatient(db: Db, tenantId: string, id: string, reason: string): Promise<EncounterRow> {
    const [after] = await db
      .update(encounters)
      .set({
        status: 'cancelled',
        endReason: reason,
        endedAt: new Date(),
        endedBy: actorId(),
        version: sql`${encounters.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(encounters.id, id), eq(encounters.type, 'ipd'), eq(encounters.status, 'in_progress')))
      .returning();
    if (!after) throw Errors.invalidTransition('The admission is already closed.');
    await this.charges.cancelUnbilled(db, tenantId, id, 'Admission cancelled');
    await this.clinical.onVisitEnded(db, tenantId, id, 'cancelled', reason);
    await this.orders.onVisitEnded(db, tenantId, id, `Admission cancelled: ${reason}`);
    await this.record(db, tenantId, after, 'cancelled', { inpatient: true }, reason);
    return after;
  }

  // ------------------------------------------------------------------------------------------- emergency (R14-40)
  /**
   * Opens the `emergency` encounter of an emergency case, in progress from arrival. Never refused for limits or
   * subscription state (ER-01): the emergency module has checked `emergency:register` at the branch.
   */
  async openEmergency(
    db: Db,
    tenantId: string,
    v: { branchId: string; patientId: string; arrivedAt: Date; serviceDate: string; reason: string },
  ): Promise<EncounterRow> {
    const branch = await this.source.branch(db, v.branchId);
    if (!branch?.isActive)
      throw Errors.validation([{ field: 'branchId', code: 'inactive', message: 'The branch is inactive.' }]);
    const { number } = await this.numbers.issue(db, tenantId, 'visit', v.branchId);
    const actor = actorId();
    const [row] = await db
      .insert(encounters)
      .values({
        id: newId(),
        tenantId,
        number,
        type: 'emergency',
        hospitalId: branch.hospitalId,
        branchId: v.branchId,
        branchType: branch.type,
        departmentId: null,
        doctorMembershipId: null,
        patientId: v.patientId,
        appointmentId: null,
        queueEntryId: null,
        visitTypeId: null,
        serviceDate: v.serviceDate,
        source: 'emergency',
        category: 'new',
        reason: v.reason.slice(0, 500),
        status: 'in_progress',
        arrivedAt: v.arrivedAt,
        startedAt: v.arrivedAt,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.record(db, tenantId, row!, 'created', { number, type: 'emergency' });
    return row!;
  }

  /** R14-42: the doctor taking an emergency visit (any doctor; ER doctors rotate). */
  async assignEmergencyDoctor(db: Db, tenantId: string, id: string, doctorId: string): Promise<EncounterRow> {
    const [row] = await db.select().from(encounters).where(eq(encounters.id, id)).for('update');
    if (!row || row.type !== 'emergency') throw Errors.notFound('Visit');
    if (row.status !== 'in_progress') throw Errors.invalidTransition('The emergency visit is closed.');
    await this.assertDoctor(db, doctorId);
    const [after] = await db
      .update(encounters)
      .set({
        doctorMembershipId: doctorId,
        version: sql`${encounters.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(encounters.id, id))
      .returning();
    await this.record(db, tenantId, after!, 'updated', {
      doctorId: { from: row.doctorMembershipId, to: doctorId },
    });
    return after!;
  }

  /** R14-43: the disposition finishes the emergency visit; charges stay on it and are billed as usual. */
  async finishEmergency(db: Db, tenantId: string, id: string, at: Date): Promise<EncounterRow> {
    const [after] = await db
      .update(encounters)
      .set({
        status: 'finished',
        finishedAt: at,
        finishedBy: actorId(),
        followUp: 'none',
        version: sql`${encounters.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(
        and(eq(encounters.id, id), eq(encounters.type, 'emergency'), eq(encounters.status, 'in_progress')),
      )
      .returning();
    if (!after) throw Errors.invalidTransition('The emergency visit is already closed.');
    await this.record(db, tenantId, after, 'finished', { emergency: true });
    return after;
  }

  /** An emergency case registered in error: the visit is marked entered in error with its drafts and orders. */
  async cancelEmergency(db: Db, tenantId: string, id: string, reason: string): Promise<EncounterRow> {
    const [after] = await db
      .update(encounters)
      .set({
        status: 'entered_in_error',
        endReason: reason,
        endedAt: new Date(),
        endedBy: actorId(),
        version: sql`${encounters.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(
        and(eq(encounters.id, id), eq(encounters.type, 'emergency'), eq(encounters.status, 'in_progress')),
      )
      .returning();
    if (!after) throw Errors.invalidTransition('The emergency visit is already closed.');
    await this.charges.cancelUnbilled(db, tenantId, id, 'Emergency visit entered in error');
    await this.clinical.onVisitEnded(db, tenantId, id, 'entered_in_error', reason);
    await this.orders.onVisitEnded(db, tenantId, id, `Emergency visit entered in error: ${reason}`);
    await this.record(db, tenantId, after, 'entered_in_error', { emergency: true }, reason);
    return after;
  }

  /**
   * R9-9 job: visits never seen on an earlier day are cancelled ("not seen") where the branch setting allows it.
   * Visits with bills stay on the open list. Runs inside the tenant's transaction.
   */
  async closeUnseen(db: Db, tenantId: string): Promise<number> {
    const candidates = await db
      .select()
      .from(encounters)
      .where(and(eq(encounters.status, 'arrived'), notInpatient))
      .orderBy(asc(encounters.serviceDate))
      .limit(500);
    const todayOf = new Map<string, string>();
    const enabled = new Map<string, boolean>();
    let closed = 0;
    for (const e of candidates) {
      if (!todayOf.has(e.branchId)) {
        todayOf.set(e.branchId, await this.today(db, tenantId, e.branchId));
        enabled.set(
          e.branchId,
          await this.setting<boolean>(db, tenantId, 'opd.closeUnseenVisits', e.branchId),
        );
      }
      if (!enabled.get(e.branchId) || e.serviceDate >= todayOf.get(e.branchId)!) continue;
      if (await this.bills.hasValidBills(db, e.id)) continue;
      const [after] = await db
        .update(encounters)
        .set({
          status: 'cancelled',
          endReason: 'Not seen (closed at day end)',
          endedAt: new Date(),
          version: sql`${encounters.version} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(encounters.id, e.id), eq(encounters.status, 'arrived')))
        .returning();
      if (!after) continue;
      await this.charges.cancelUnbilled(db, tenantId, e.id, 'Visit not seen');
      await this.clinical.onVisitEnded(db, tenantId, e.id, 'cancelled', 'not seen');
      await this.orders.onVisitEnded(db, tenantId, e.id, 'Visit not seen');
      if (after.queueEntryId) await this.queue.follow(db, tenantId, after.queueEntryId, 'left');
      await this.record(db, tenantId, after, 'cancelled', { automatic: true }, 'Not seen');
      closed += 1;
    }
    return closed;
  }
}
