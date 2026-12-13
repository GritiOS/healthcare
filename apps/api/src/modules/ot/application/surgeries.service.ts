import { Injectable } from '@nestjs/common';
import type {
  CompleteSurgeryInput,
  CreateSurgeryInput,
  OtRegister,
  ScheduleSurgeryInput,
  SurgeryDetail,
  SurgerySummary,
  SurgeryTimesInput,
  UpdateSurgeryInput,
} from '@hms/contracts';
import { OPEN_ENCOUNTER_STATUSES, SURGERY_TIMES } from '@hms/contracts';
import { and, asc, desc, eq, inArray, SQL, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { SettingsService } from '../../../platform/settings';
import { ChargesService } from '../../billing';
import {
  SurgeryChargeRole,
  surgeryChecklist,
  surgeryCharges,
  SurgeryEventKind,
  surgeryEvents,
  SurgeryRow,
  surgeries,
  theatres,
} from '../infrastructure/schema';
import { OtSetupService } from './ot-setup.service';
import { actorId, iso, OtEncounter, OtSource, uniq } from './ot-source';
import { OtSupplyView } from './ot-supply-view';

const BOOKABLE = ['requested', 'scheduled'] as const;
type Field = { field: string; code: string; message: string };

/** Column of each intra-operative time (R15-24). */
const TIME_COLUMNS = {
  inTheatreAt: 'inTheatreAt',
  anaesthesiaStartAt: 'anaesthesiaStartAt',
  incisionAt: 'incisionAt',
  closureAt: 'closureAt',
  outOfTheatreAt: 'outOfTheatreAt',
} as const;
const TIME_LABELS: Record<(typeof SURGERY_TIMES)[number], string> = {
  inTheatreAt: 'In theatre',
  anaesthesiaStartAt: 'Anaesthesia start',
  incisionAt: 'Incision',
  closureAt: 'Closure',
  outOfTheatreAt: 'Out of theatre',
};

/**
 * Surgeries (R15-21 … R15-24, R15-26, R15-27): request on a visit, booking to a theatre without overlaps of theatre,
 * surgeon or anaesthetist (OT-02), the checklist and consent gate (OT-01), intra-operative times, completion with OT
 * and package charges, the OT list and register.
 */
@Injectable()
export class SurgeriesService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly settings: SettingsService,
    private readonly charges: ChargesService,
    private readonly setup: OtSetupService,
    private readonly source: OtSource,
    private readonly supplyView: OtSupplyView,
  ) {}

  // ------------------------------------------------------------------------------------------------ access
  /** A visit's chain: its department when it has one (department-scoped clinicians), else its branch. */
  private async encounterChain(db: Db, e: Pick<OtEncounter, 'departmentId' | 'branchId'>) {
    return e.departmentId
      ? this.access.chain(db, 'department', e.departmentId)
      : this.access.chain(db, 'branch', e.branchId);
  }

  async load(db: Db, id: string, permission: string, lock = false): Promise<SurgeryRow> {
    const q = db.select().from(surgeries).where(eq(surgeries.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Surgery');
    const e = await this.source.encounter(db, row.encounterId);
    const chain = e ? await this.encounterChain(db, e) : null;
    if (!chain) throw Errors.notFound('Surgery');
    this.access.assert(permission, chain, 'Surgery');
    return row;
  }

  /** Loads for a change: locked, at the expected version and in one of the statuses. */
  private async forChange(
    db: Db,
    id: string,
    permission: string,
    version: number | null,
    statuses: readonly string[],
    what: string,
  ): Promise<SurgeryRow> {
    const row = await this.load(db, id, permission, true);
    if (version !== null && row.version !== version) throw Errors.versionMismatch();
    if (!statuses.includes(row.status))
      throw Errors.invalidTransition(`A ${row.status.replace('_', ' ')} surgery cannot ${what}.`);
    return row;
  }

  private async event(
    db: Db,
    tenantId: string,
    s: SurgeryRow,
    kind: SurgeryEventKind,
    details: Record<string, unknown> = {},
    reason: string | null = null,
  ) {
    await db.insert(surgeryEvents).values({
      id: newId(),
      tenantId,
      surgeryId: s.id,
      kind,
      details,
      reason,
      recordedBy: actorId(),
    });
    await this.audit.record(db, {
      tenantId,
      action: `surgery.${kind}`,
      resourceType: 'surgery',
      resourceId: s.id,
      branchId: s.branchId,
      reason: reason ?? undefined,
      changes: { number: s.number, ...details },
    });
  }

  private async save(db: Db, row: SurgeryRow, patch: Partial<SurgeryRow>): Promise<SurgeryRow> {
    const [after] = await db
      .update(surgeries)
      .set({ ...patch, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(surgeries.id, row.id), eq(surgeries.version, row.version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    return after;
  }

  // ------------------------------------------------------------------------------------------------ describe
  private async theatresOf(db: Db, ids: (string | null)[]) {
    const list = uniq(ids);
    return list.length ? db.select().from(theatres).where(inArray(theatres.id, list)) : [];
  }

  async describe(db: Db, rows: SurgeryRow[]): Promise<SurgerySummary[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [encounters, patients, members, services, theatreRows, anaesthesia, items, done] =
      await Promise.all([
        this.source.encounters(
          db,
          rows.map((r) => r.encounterId),
        ),
        this.source.patients(
          db,
          rows.map((r) => r.patientId),
        ),
        this.source.members(
          db,
          rows.flatMap((r) => [r.surgeonId, r.assistantId, r.anaesthetistId, r.consentBy]),
        ),
        this.source.services(
          db,
          rows.flatMap((r) => [r.procedureServiceId, r.packageServiceId]),
        ),
        this.theatresOf(
          db,
          rows.map((r) => r.theatreId),
        ),
        this.setup.anaesthesiaTypes(db),
        this.setup.checklistItems(db),
        db.select().from(surgeryChecklist).where(inArray(surgeryChecklist.surgeryId, ids)),
      ]);
    const theatreBy = new Map(theatreRows.map((t) => [t.id, t]));
    const anaesthesiaBy = new Map(anaesthesia.data.map((a) => [a.id, a]));
    const active = items.filter((i) => i.isActive);
    const person = (id: string | null) => (id ? { id, name: members.get(id)?.name ?? '' } : null);
    const coded = (id: string | null) => {
      if (!id) return null;
      const s = services.get(id);
      return { id, code: s?.code ?? '', name: s?.name ?? '' };
    };
    return rows.map((r) => {
      const e = encounters.get(r.encounterId);
      const p = patients.get(r.patientId);
      const t = r.theatreId ? theatreBy.get(r.theatreId) : null;
      const a = r.anaesthesiaTypeId ? anaesthesiaBy.get(r.anaesthesiaTypeId) : null;
      const mine = new Set(done.filter((d) => d.surgeryId === r.id).map((d) => d.itemId));
      return {
        id: r.id,
        number: r.number,
        branchId: r.branchId,
        encounter: {
          id: r.encounterId,
          number: e?.number ?? '',
          type: e?.type ?? '',
          status: e?.status ?? '',
        },
        patient: { id: r.patientId, name: p?.name ?? '', uhid: p?.uhid ?? '' },
        procedureName: r.procedureName,
        procedureService: coded(r.procedureServiceId),
        side: r.side,
        urgency: r.urgency,
        plannedMinutes: r.plannedMinutes,
        surgeon: person(r.surgeonId)!,
        assistant: person(r.assistantId),
        anaesthetist: person(r.anaesthetistId),
        anaesthesiaType: r.anaesthesiaTypeId ? { id: r.anaesthesiaTypeId, name: a?.name ?? '' } : null,
        package: coded(r.packageServiceId),
        notes: r.notes,
        status: r.status,
        theatre: t ? { id: t.id, code: t.code, name: t.name } : null,
        scheduledStart: iso(r.scheduledStart),
        scheduledEnd: iso(r.scheduledEnd),
        consent:
          r.consentAt && r.consentBy
            ? { at: r.consentAt.toISOString(), by: person(r.consentBy)!, documentId: r.consentDocumentId }
            : null,
        times: {
          inTheatreAt: iso(r.inTheatreAt),
          anaesthesiaStartAt: iso(r.anaesthesiaStartAt),
          incisionAt: iso(r.incisionAt),
          closureAt: iso(r.closureAt),
          outOfTheatreAt: iso(r.outOfTheatreAt),
        },
        checklist: {
          done: active.filter((i) => mine.has(i.id)).length,
          total: active.length,
          mandatoryOpen: active.filter((i) => i.isMandatory && !mine.has(i.id)).length,
        },
        startedAt: iso(r.startedAt),
        completedAt: iso(r.completedAt),
        cancelReason: r.cancelReason,
        createdAt: r.createdAt.toISOString(),
        version: r.version,
      };
    });
  }

  async detail(db: Db, id: string): Promise<SurgeryDetail> {
    const row = await this.load(db, id, 'ot:view');
    return this.detailOf(db, row);
  }

  async detailOf(db: Db, row: SurgeryRow): Promise<SurgeryDetail> {
    const [summary] = await this.describe(db, [row]);
    const [items, done, documents, links, events, supplies] = await Promise.all([
      this.setup.checklistItems(db),
      db.select().from(surgeryChecklist).where(eq(surgeryChecklist.surgeryId, row.id)),
      this.source.documents(db, [row.id]),
      db.select().from(surgeryCharges).where(eq(surgeryCharges.surgeryId, row.id)),
      db
        .select()
        .from(surgeryEvents)
        .where(eq(surgeryEvents.surgeryId, row.id))
        .orderBy(asc(surgeryEvents.recordedAt), asc(surgeryEvents.id)),
      this.supplyView.forSurgery(db, row.id),
    ]);
    const [names, chargeInfo] = await Promise.all([
      this.source.members(db, [
        ...done.map((d) => d.doneBy),
        ...documents.map((d) => d.authorId),
        ...events.map((e) => e.recordedBy),
      ]),
      this.source.charges(
        db,
        links.map((l) => l.chargeId),
      ),
    ]);
    const person = (id: string) => ({ id, name: names.get(id)?.name ?? '' });
    const doneBy = new Map(done.map((d) => [d.itemId, d]));
    // Active items, plus inactive ones already done for this surgery.
    const shown = items.filter((i) => i.isActive || doneBy.has(i.id));
    return {
      surgery: summary!,
      checklist: shown.map((i) => {
        const d = doneBy.get(i.id);
        return {
          item: {
            id: i.id,
            label: d?.label ?? i.label,
            isMandatory: d?.isMandatory ?? i.isMandatory,
            isActive: i.isActive,
          },
          done: d ? { at: d.doneAt.toISOString(), by: person(d.doneBy), note: d.note } : null,
        };
      }),
      documents: documents.map((d) => ({
        id: d.id,
        documentId: d.documentId,
        kind: d.kind,
        status: d.status,
        versionNo: d.versionNo,
        author: person(d.authorId),
        recordedAt: d.recordedAt,
        version: d.version,
      })),
      supplies,
      charges: links.map((l) => {
        const c = chargeInfo.get(l.chargeId);
        return {
          chargeId: l.chargeId,
          role: l.role,
          inPackage: l.inPackage,
          description: c?.description ?? '',
          quantity: c?.quantity ?? 0,
          amountMinor: c?.amountMinor ?? 0,
          status: c?.status ?? '',
        };
      }),
      events: events.map((e) => ({
        id: e.id,
        kind: e.kind,
        details: e.details,
        reason: e.reason,
        recordedAt: e.recordedAt.toISOString(),
        recordedBy: e.recordedBy ? person(e.recordedBy) : null,
      })),
    };
  }

  // ------------------------------------------------------------------------------------------------ list
  private timeZone(db: Db, tenantId: string, branchId: string) {
    return this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: 'branch',
      scopeId: branchId,
    });
  }

  async list(
    db: Db,
    tenantId: string,
    q: {
      branchId: string;
      date?: string;
      theatreId?: string;
      status?: SurgeryRow['status'];
      encounterId?: string;
      patientId?: string;
    },
  ) {
    await this.setup.assertBranch(db, q.branchId, 'ot:view');
    const where: SQL[] = [eq(surgeries.branchId, q.branchId)];
    if (q.date) {
      const tz = await this.timeZone(db, tenantId, q.branchId);
      where.push(sql`(${surgeries.scheduledStart} AT TIME ZONE ${tz})::date = ${q.date}::date`);
    }
    if (q.theatreId) where.push(eq(surgeries.theatreId, q.theatreId));
    if (q.status) where.push(eq(surgeries.status, q.status));
    if (q.encounterId) where.push(eq(surgeries.encounterId, q.encounterId));
    if (q.patientId) where.push(eq(surgeries.patientId, q.patientId));
    const rows = await db
      .select()
      .from(surgeries)
      .where(and(...where))
      .orderBy(sql`${surgeries.scheduledStart} ASC NULLS LAST`, desc(surgeries.createdAt))
      .limit(500);
    return { data: await this.describe(db, rows) };
  }

  // ------------------------------------------------------------------------------------------------ request
  /** Checks the team, procedure, package and anaesthesia type of a request (R15-21). */
  private async validate(
    db: Db,
    v: {
      procedureServiceId: string | null;
      surgeonId: string;
      assistantId: string | null;
      anaesthetistId: string | null;
      anaesthesiaTypeId: string | null;
      packageServiceId: string | null;
    },
    changed: (field: string) => boolean,
  ) {
    const errors: Field[] = [];
    const members = await this.source.members(db, [v.surgeonId, v.assistantId, v.anaesthetistId]);
    const doctor = (field: string, id: string | null) => {
      if (!id || !changed(field)) return;
      const m = members.get(id);
      if (!m?.active || !m.isPrescriber)
        errors.push({ field, code: 'not_found', message: 'Choose an active doctor of the hospital.' });
    };
    doctor('surgeonId', v.surgeonId);
    doctor('anaesthetistId', v.anaesthetistId);
    if (v.assistantId && changed('assistantId')) {
      if (!members.get(v.assistantId)?.active)
        errors.push({ field: 'assistantId', code: 'not_found', message: 'Choose an active staff member.' });
      else if (v.assistantId === v.surgeonId)
        errors.push({
          field: 'assistantId',
          code: 'same',
          message: 'The assistant must differ from the surgeon.',
        });
    }
    if (v.anaesthetistId && v.anaesthetistId === v.surgeonId && changed('anaesthetistId'))
      errors.push({
        field: 'anaesthetistId',
        code: 'same',
        message: 'The anaesthetist must differ from the surgeon.',
      });
    const services = await this.source.services(db, [v.procedureServiceId, v.packageServiceId]);
    if (v.procedureServiceId && changed('procedureServiceId')) {
      const s = services.get(v.procedureServiceId);
      if (!s?.isActive || s.kind !== 'procedure')
        errors.push({
          field: 'procedureServiceId',
          code: 'not_found',
          message: 'Choose an active service of kind "procedure".',
        });
    }
    if (v.packageServiceId && changed('packageServiceId')) {
      const s = services.get(v.packageServiceId);
      if (!s?.isActive || s.kind !== 'package')
        errors.push({
          field: 'packageServiceId',
          code: 'not_found',
          message: 'Choose an active service of kind "package".',
        });
    }
    if (v.anaesthesiaTypeId && changed('anaesthesiaTypeId')) {
      const a = await this.setup.anaesthesiaType(db, v.anaesthesiaTypeId);
      if (!a?.isActive)
        errors.push({
          field: 'anaesthesiaTypeId',
          code: 'not_found',
          message: 'Anaesthesia type not found.',
        });
    }
    if (errors.length) throw Errors.validation(errors);
    return services;
  }

  async create(db: Db, tenantId: string, input: CreateSurgeryInput): Promise<SurgeryDetail> {
    const e = await this.source.encounter(db, input.encounterId);
    const chain = e ? await this.encounterChain(db, e) : null;
    if (!e || !chain) throw Errors.notFound('Visit');
    this.access.assert('surgery:request', chain, 'Visit');
    if (!(OPEN_ENCOUNTER_STATUSES as readonly string[]).includes(e.status))
      throw Errors.invalidTransition('Surgery is requested on an open visit.');
    const v = {
      procedureServiceId: input.procedureServiceId ?? null,
      surgeonId: input.surgeonId,
      assistantId: input.assistantId ?? null,
      anaesthetistId: input.anaesthetistId ?? null,
      anaesthesiaTypeId: input.anaesthesiaTypeId ?? null,
      packageServiceId: input.packageServiceId ?? null,
    };
    const services = await this.validate(db, v, () => true);
    const { number } = await this.numbers.issue(db, tenantId, 'surgery', e.branchId);
    const actor = actorId();
    const [row] = await db
      .insert(surgeries)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: e.hospitalId,
        branchId: e.branchId,
        encounterId: e.id,
        patientId: e.patientId,
        ...v,
        procedureName: input.procedureName ?? services.get(v.procedureServiceId!)!.name,
        side: input.side,
        urgency: input.urgency,
        plannedMinutes: input.plannedMinutes,
        notes: input.notes || null,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.event(db, tenantId, row!, 'requested', {
      encounter: e.number,
      procedure: row!.procedureName,
      urgency: row!.urgency,
    });
    return this.detailOf(db, row!);
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateSurgeryInput,
  ): Promise<SurgeryDetail> {
    const row = await this.forChange(db, id, 'surgery:request', version, BOOKABLE, 'be changed');
    const merged = {
      procedureServiceId:
        input.procedureServiceId === undefined ? row.procedureServiceId : input.procedureServiceId,
      surgeonId: input.surgeonId ?? row.surgeonId,
      assistantId: input.assistantId === undefined ? row.assistantId : input.assistantId,
      anaesthetistId: input.anaesthetistId === undefined ? row.anaesthetistId : input.anaesthetistId,
      anaesthesiaTypeId:
        input.anaesthesiaTypeId === undefined ? row.anaesthesiaTypeId : input.anaesthesiaTypeId,
      packageServiceId: input.packageServiceId === undefined ? row.packageServiceId : input.packageServiceId,
    };
    const services = await this.validate(db, merged, (f) => f in input || f === 'assistantId');
    const procedureName =
      input.procedureName ??
      (input.procedureServiceId ? services.get(input.procedureServiceId)!.name : row.procedureName);
    const plannedMinutes = input.plannedMinutes ?? row.plannedMinutes;
    const patch: Partial<SurgeryRow> = {
      ...merged,
      procedureName,
      side: input.side ?? row.side,
      urgency: input.urgency ?? row.urgency,
      plannedMinutes,
      notes: input.notes === undefined ? row.notes : input.notes || null,
    };
    // A booked surgery keeps its slot only if the new team and length still fit (OT-02).
    if (row.status === 'scheduled') {
      const end = new Date(row.scheduledStart!.getTime() + plannedMinutes * 60_000);
      await this.assertFree(db, { ...row, ...patch }, row.theatreId!, row.scheduledStart!, end);
      patch.scheduledEnd = end;
    }
    const after = await this.save(db, row, patch);
    await this.event(db, tenantId, after, 'updated', { fields: Object.keys(input) });
    return this.detailOf(db, after);
  }

  // ------------------------------------------------------------------------------------------------ booking
  /**
   * Refuses overlapping bookings of the theatre, surgeon or anaesthetist (OT-02) and doctors on leave. Advisory locks
   * on each resource, taken in a fixed order, serialize competing bookings.
   */
  private async assertFree(
    db: Db,
    s: Pick<SurgeryRow, 'id' | 'branchId' | 'surgeonId' | 'anaesthetistId'>,
    theatreId: string,
    from: Date,
    to: Date,
  ) {
    const keys = [`ot:theatre:${theatreId}`, `ot:doctor:${s.surgeonId}`];
    if (s.anaesthetistId) keys.push(`ot:doctor:${s.anaesthetistId}`);
    for (const k of [...new Set(keys)].sort())
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${k}, 15))`);
    const doctors = uniq([s.surgeonId, s.anaesthetistId]);
    const doctorList = sql.join(
      doctors.map((d) => sql`${d}::uuid`),
      sql`, `,
    );
    const clash = await db.execute<{
      number: string;
      theatre_id: string;
      surgeon_id: string;
      anaesthetist_id: string | null;
    }>(
      sql`SELECT number, theatre_id, surgeon_id, anaesthetist_id FROM app.surgeries
           WHERE id <> ${s.id}::uuid AND status IN ('scheduled', 'in_progress')
             AND scheduled_start < ${to.toISOString()}::timestamptz
             AND scheduled_end > ${from.toISOString()}::timestamptz
             AND (theatre_id = ${theatreId}::uuid OR surgeon_id IN (${doctorList})
                  OR anaesthetist_id IN (${doctorList}))
           ORDER BY scheduled_start LIMIT 1`,
    );
    const c = clash.rows[0];
    if (c) {
      const who =
        c.theatre_id === theatreId
          ? 'The theatre'
          : c.surgeon_id === s.surgeonId || c.anaesthetist_id === s.surgeonId
            ? 'The surgeon'
            : 'The anaesthetist';
      throw Errors.conflict(`${who} is booked at that time (${c.number}).`, { code: 'slot_taken' });
    }
    for (const [field, id] of [
      ['surgeonId', s.surgeonId],
      ['anaesthetistId', s.anaesthetistId],
    ] as const)
      if (id && (await this.source.onLeave(db, id, s.branchId, from, to)))
        throw Errors.conflict(
          `The ${field === 'surgeonId' ? 'surgeon' : 'anaesthetist'} is on leave at that time.`,
          { code: 'on_leave' },
        );
  }

  async schedule(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: ScheduleSurgeryInput,
  ): Promise<SurgeryDetail> {
    const row = await this.forChange(db, id, 'ot:schedule', version, BOOKABLE, 'be booked');
    const moving = row.status === 'scheduled';
    if (moving && !input.reason)
      throw Errors.validation([
        { field: 'reason', code: 'required', message: 'Give a reason for moving a booked surgery.' },
      ]);
    const theatre = await this.setup.theatre(db, input.theatreId);
    if (!theatre?.isActive || theatre.branchId !== row.branchId)
      throw Errors.validation([
        { field: 'theatreId', code: 'not_found', message: 'Choose an active theatre of this branch.' },
      ]);
    const from = new Date(input.start);
    const to = new Date(from.getTime() + row.plannedMinutes * 60_000);
    await this.assertFree(db, row, theatre.id, from, to);
    const after = await this.save(db, row, {
      status: 'scheduled',
      theatreId: theatre.id,
      scheduledStart: from,
      scheduledEnd: to,
    });
    await this.event(
      db,
      tenantId,
      after,
      moving ? 'rescheduled' : 'scheduled',
      {
        theatre: theatre.code,
        start: from.toISOString(),
        ...(moving ? { from: { theatreId: row.theatreId, start: iso(row.scheduledStart) } } : {}),
      },
      moving ? input.reason! : null,
    );
    return this.detailOf(db, after);
  }

  async cancel(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    reason: string,
  ): Promise<SurgeryDetail> {
    const row = await this.forChange(db, id, 'ot:schedule', version, BOOKABLE, 'be cancelled');
    const kept = await db.execute<{ n: number }>(
      sql`SELECT COALESCE(SUM(l.quantity), 0)::int
                 - COALESCE((SELECT SUM(r.quantity) FROM app.ot_supply_returns r WHERE r.surgery_id = ${row.id}::uuid), 0)::int AS n
            FROM app.ot_supply_lines l JOIN app.ot_supplies s ON s.id = l.supply_id
           WHERE s.surgery_id = ${row.id}::uuid`,
    );
    if (Number(kept.rows[0]?.n ?? 0) > 0)
      throw Errors.invalidTransition('Return the consumables issued for this surgery before cancelling it.');
    const after = await this.save(db, row, { status: 'cancelled', cancelReason: reason });
    await this.event(db, tenantId, after, 'cancelled', {}, reason);
    return this.detailOf(db, after);
  }

  // ------------------------------------------------------------------------------------------------ checklist and consent (R15-23, OT-01)
  async check(
    db: Db,
    tenantId: string,
    id: string,
    input: { itemId: string; note?: string },
  ): Promise<SurgeryDetail> {
    const row = await this.forChange(db, id, 'ot:record', null, BOOKABLE, 'have its checklist changed');
    const item = (await this.setup.checklistItems(db)).find((i) => i.id === input.itemId);
    if (!item?.isActive)
      throw Errors.validation([{ field: 'itemId', code: 'not_found', message: 'Checklist item not found.' }]);
    try {
      await db.insert(surgeryChecklist).values({
        id: newId(),
        tenantId,
        surgeryId: row.id,
        itemId: item.id,
        label: item.label,
        isMandatory: item.isMandatory,
        note: input.note || null,
        doneBy: actorId()!,
      });
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('This item is already done.', { code: 'duplicate' });
      throw e;
    }
    const after = await this.save(db, row, {});
    await this.event(db, tenantId, after, 'checklist', { item: item.label });
    return this.detailOf(db, after);
  }

  async consent(
    db: Db,
    tenantId: string,
    id: string,
    input: { documentId?: string | null; note?: string },
  ): Promise<SurgeryDetail> {
    const row = await this.forChange(db, id, 'ot:record', null, BOOKABLE, 'have consent recorded');
    if (row.consentAt) throw Errors.conflict('Consent is already recorded.', { code: 'duplicate' });
    if (input.documentId) {
      const d = await this.source.patientDocument(db, input.documentId);
      if (!d || d.patientId !== row.patientId)
        throw Errors.validation([
          { field: 'documentId', code: 'not_found', message: "Choose a document of this patient's file." },
        ]);
    }
    const after = await this.save(db, row, {
      consentAt: new Date(),
      consentBy: actorId(),
      consentDocumentId: input.documentId ?? null,
    });
    await this.event(db, tenantId, after, 'consent', {
      documentId: input.documentId ?? null,
      ...(input.note ? { note: input.note } : {}),
    });
    return this.detailOf(db, after);
  }

  /** What still blocks the start (OT-01): consent and open mandatory checklist items. */
  private async gate(db: Db, row: SurgeryRow): Promise<string[]> {
    const [items, done] = await Promise.all([
      this.setup.checklistItems(db),
      db.select().from(surgeryChecklist).where(eq(surgeryChecklist.surgeryId, row.id)),
    ]);
    const have = new Set(done.map((d) => d.itemId));
    const open = items.filter((i) => i.isActive && i.isMandatory && !have.has(i.id)).map((i) => i.label);
    return [...(row.consentAt ? [] : ['consent']), ...open];
  }

  async start(db: Db, tenantId: string, id: string, version: number): Promise<SurgeryDetail> {
    const row = await this.forChange(db, id, 'ot:record', version, ['scheduled'], 'be started');
    const missing = await this.gate(db, row);
    if (missing.length)
      throw Errors.invalidTransition(
        `The surgery cannot start before consent and every mandatory checklist item are done. Open: ${missing.join(', ')}.`,
      );
    const now = new Date();
    const after = await this.save(db, row, {
      status: 'in_progress',
      startedAt: now,
      startedBy: actorId(),
      inTheatreAt: row.inTheatreAt ?? now,
    });
    await this.event(db, tenantId, after, 'started', {});
    return this.detailOf(db, after);
  }

  // ------------------------------------------------------------------------------------------------ times (R15-24)
  async times(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: SurgeryTimesInput,
  ): Promise<SurgeryDetail> {
    const row = await this.forChange(db, id, 'ot:record', version, ['in_progress'], 'have its times changed');
    const patch: Partial<SurgeryRow> = {};
    for (const k of SURGERY_TIMES)
      if (input[k] !== undefined) patch[TIME_COLUMNS[k]] = input[k] ? new Date(input[k]) : null;
    const merged = { ...row, ...patch };
    const errors: Field[] = [];
    const limit = Date.now() + 5 * 60_000;
    let last: { k: string; t: number } | null = null;
    for (const k of SURGERY_TIMES) {
      const v = merged[TIME_COLUMNS[k]];
      if (!v) continue;
      if (k in input && v.getTime() > limit)
        errors.push({ field: k, code: 'future', message: `${TIME_LABELS[k]} cannot be in the future.` });
      if (last && v.getTime() < last.t)
        errors.push({
          field: k,
          code: 'order',
          message: `${TIME_LABELS[k]} cannot be before ${TIME_LABELS[last.k as keyof typeof TIME_LABELS].toLowerCase()}.`,
        });
      last = { k, t: v.getTime() };
    }
    if (errors.length) throw Errors.validation(errors);
    const after = await this.save(db, row, patch);
    await this.event(
      db,
      tenantId,
      after,
      'times',
      Object.fromEntries(Object.entries(input).map(([k, v]) => [k, v ?? null])),
    );
    return this.detailOf(db, after);
  }

  // ------------------------------------------------------------------------------------------------ completion (R15-26)
  async complete(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: CompleteSurgeryInput,
  ): Promise<SurgeryDetail> {
    const row = await this.forChange(db, id, 'ot:record', version, ['in_progress'], 'be completed');
    const blocks: string[] = [];
    if (!row.outOfTheatreAt) blocks.push('record the out-of-theatre time');
    const docs = await this.source.documents(db, [row.id]);
    if (!docs.some((d) => d.kind === 'operation_note' && d.status === 'final'))
      blocks.push('sign the operation note');
    if (blocks.length)
      throw Errors.invalidTransition(`Before completing the surgery, ${blocks.join(' and ')}.`);
    const doctors = await this.source.members(
      db,
      input.charges.map((c) => c.doctorId ?? null),
    );
    const errors: Field[] = [];
    input.charges.forEach((c, i) => {
      if (c.doctorId && !doctors.get(c.doctorId))
        errors.push({ field: `charges.${i}.doctorId`, code: 'not_found', message: 'Doctor not found.' });
    });
    if (errors.length) throw Errors.validation(errors);
    const e = (await this.source.encounter(db, row.encounterId))!;
    const ctx = {
      encounterId: row.encounterId,
      hospitalId: row.hospitalId,
      branchId: row.branchId,
      patientId: row.patientId,
    };
    const posted: { chargeId: string; role: SurgeryChargeRole; inPackage: boolean }[] = [];
    const post = async (
      serviceId: string,
      quantity: number,
      role: SurgeryChargeRole,
      doctorId: string | null,
      includedIn?: string,
    ) => {
      const c = await this.charges.post(db, tenantId, ctx, {
        serviceId,
        quantity,
        origin: 'ot',
        doctorId,
        includedIn,
      });
      if (c) posted.push({ chargeId: c.id, role, inPackage: !!includedIn });
    };
    // The package is charged once at its tariff; services it includes are posted at zero up to the included
    // quantity, the excess at tariff. Consumables are charged on issue, outside the package.
    let rules = new Map<string, number | null>();
    let packageName: string | undefined;
    if (row.packageServiceId) {
      const pkg = (await this.source.services(db, [row.packageServiceId])).get(row.packageServiceId);
      packageName = pkg?.name;
      rules = await this.setup.packageRules(db, row.packageServiceId);
      await post(row.packageServiceId, 1, 'package', row.surgeonId);
    }
    const used = new Map<string, number>();
    for (const c of input.charges) {
      const doctorId = c.doctorId ?? null;
      if (!rules.has(c.serviceId)) {
        await post(c.serviceId, c.quantity, c.role, doctorId);
        continue;
      }
      const cap = rules.get(c.serviceId);
      const before = used.get(c.serviceId) ?? 0;
      const inside =
        cap === null || cap === undefined ? c.quantity : Math.max(0, Math.min(c.quantity, cap - before));
      used.set(c.serviceId, before + c.quantity);
      if (inside > 0) await post(c.serviceId, inside, c.role, doctorId, packageName ?? 'package');
      if (c.quantity - inside > 0) await post(c.serviceId, c.quantity - inside, c.role, doctorId);
    }
    for (const p of posted)
      await db.insert(surgeryCharges).values({ id: newId(), tenantId, surgeryId: row.id, ...p });
    const after = await this.save(db, row, {
      status: 'completed',
      completedAt: new Date(),
      completedBy: actorId(),
    });
    await this.event(db, tenantId, after, 'completed', { encounter: e.number, charges: posted.length });
    return this.detailOf(db, after);
  }

  // ------------------------------------------------------------------------------------------------ register (R15-27)
  async register(
    db: Db,
    tenantId: string,
    q: { branchId: string; from: string; to: string },
  ): Promise<OtRegister> {
    await this.setup.assertBranch(db, q.branchId, 'ot:view');
    if (q.to < q.from)
      throw Errors.validation([
        { field: 'to', code: 'range', message: 'The end date is before the start date.' },
      ]);
    if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > 366)
      throw Errors.validation([{ field: 'to', code: 'range', message: 'Choose at most one year.' }]);
    const tz = await this.timeZone(db, tenantId, q.branchId);
    const local = sql`(COALESCE(${surgeries.inTheatreAt}, ${surgeries.scheduledStart}) AT TIME ZONE ${tz})::date`;
    const rows = await db
      .select({ s: surgeries, day: sql<string>`${local}::text` })
      .from(surgeries)
      .where(
        and(
          eq(surgeries.branchId, q.branchId),
          inArray(surgeries.status, ['scheduled', 'in_progress', 'completed', 'cancelled']),
          sql`${local} BETWEEN ${q.from}::date AND ${q.to}::date`,
        ),
      )
      .orderBy(sql`COALESCE(${surgeries.inTheatreAt}, ${surgeries.scheduledStart})`);
    const described = await this.describe(
      db,
      rows.map((r) => r.s),
    );
    return {
      branchId: q.branchId,
      from: q.from,
      to: q.to,
      rows: described.map((d, i) => {
        const s = rows[i]!.s;
        const minutes =
          s.inTheatreAt && s.outOfTheatreAt
            ? Math.round((s.outOfTheatreAt.getTime() - s.inTheatreAt.getTime()) / 60_000)
            : null;
        return {
          id: d.id,
          number: d.number,
          date: rows[i]!.day,
          patient: d.patient.name,
          uhid: d.patient.uhid,
          procedure: d.procedureName,
          side: d.side,
          urgency: d.urgency,
          theatre: d.theatre?.name ?? '',
          surgeon: d.surgeon.name,
          anaesthetist: d.anaesthetist?.name ?? '',
          anaesthesia: d.anaesthesiaType?.name ?? '',
          inTheatreAt: d.times.inTheatreAt,
          outOfTheatreAt: d.times.outOfTheatreAt,
          minutes,
          status: d.status,
        };
      }),
    };
  }

  toCsv(r: OtRegister): string {
    const cell = (v: string | number | null) => {
      if (v === null || v === undefined) return '';
      if (typeof v === 'number') return String(v);
      const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const head = [
      'Number',
      'Date',
      'Patient',
      'UHID',
      'Procedure',
      'Side',
      'Urgency',
      'Theatre',
      'Surgeon',
      'Anaesthetist',
      'Anaesthesia',
      'In theatre',
      'Out of theatre',
      'Minutes',
      'Status',
    ];
    const lines = [head.map(cell).join(',')];
    for (const x of r.rows)
      lines.push(
        [
          x.number,
          x.date,
          x.patient,
          x.uhid,
          x.procedure,
          x.side,
          x.urgency,
          x.theatre,
          x.surgeon,
          x.anaesthetist,
          x.anaesthesia,
          x.inTheatreAt,
          x.outOfTheatreAt,
          x.minutes,
          x.status,
        ]
          .map(cell)
          .join(','),
      );
    return `${lines.join('\r\n')}\r\n`;
  }
}
