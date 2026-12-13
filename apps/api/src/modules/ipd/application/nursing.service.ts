import { Injectable } from '@nestjs/common';
import type {
  CreateHandoverInput,
  CreateNursingNoteInput,
  Handover,
  IntakeOutputEntry,
  NursingNote,
  NursingTask,
  RecordIntakeOutputInput,
  StationBoard,
} from '@hms/contracts';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { lateBy } from '../domain/nursing-rules';
import { localParts } from '../domain/rules';
import {
  AdmissionRow,
  admissions,
  beds,
  bedStays,
  intakeOutputEntries,
  IntakeOutputRow,
  nursingNotes,
  NursingNoteRow,
  wardHandovers,
  WardHandoverRow,
} from '../infrastructure/schema';
import { AdmissionAccess, OPEN_STATUSES } from './admission-access';
import { actorId, iso, IpdSource } from './ipd-source';
import { MedicationService } from './medication.service';

const ref = (id: string | null, names: Map<string, string>) =>
  id ? { id, name: names.get(id) ?? '' } : null;
const HOUR = 3_600_000;

/** Nursing charting (R14-23), the station board (R14-24) and clearance *nursing* (R14-25). */
@Injectable()
export class NursingService {
  constructor(
    private readonly audit: AuditService,
    private readonly admissions: AdmissionAccess,
    private readonly medication: MedicationService,
    private readonly source: IpdSource,
  ) {}

  private async entry(db: Db, tenantId: string, a: AdmissionRow, actual?: string) {
    const now = new Date();
    const actualAt = actual ? new Date(actual) : now;
    this.admissions.assertActualAt(a, actualAt, now);
    const late = await this.admissions.lateEntryMinutes(db, tenantId, a.branchId);
    return { actualAt, recordedAt: now, lateMinutes: lateBy(actualAt, now, late), recordedBy: actorId()! };
  }

  // ------------------------------------------------------------------------------------------------ intake and output
  private async describeIo(db: Db, rows: IntakeOutputRow[]): Promise<IntakeOutputEntry[]> {
    const names = await this.source.members(
      db,
      rows.flatMap((r) => [r.recordedBy, r.errorBy]),
    );
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      route: r.route,
      volumeMl: r.volumeMl,
      note: r.note,
      actualAt: r.actualAt.toISOString(),
      recordedAt: r.recordedAt.toISOString(),
      lateMinutes: r.lateMinutes,
      recordedBy: ref(r.recordedBy, names)!,
      errorAt: iso(r.errorAt),
      errorBy: ref(r.errorBy, names),
      errorReason: r.errorReason,
    }));
  }

  async intakeOutput(db: Db, tenantId: string, admissionId: string) {
    const a = await this.admissions.load(db, admissionId, 'ipd:view');
    const rows = await db
      .select()
      .from(intakeOutputEntries)
      .where(eq(intakeOutputEntries.admissionId, a.id))
      .orderBy(desc(intakeOutputEntries.actualAt));
    const tz = await this.admissions.timeZone(db, tenantId, a.branchId);
    const days = new Map<string, { intakeMl: number; outputMl: number }>();
    for (const r of rows) {
      if (r.errorAt) continue;
      const d = localParts(r.actualAt, tz).date;
      const b = days.get(d) ?? { intakeMl: 0, outputMl: 0 };
      if (r.kind === 'intake') b.intakeMl += r.volumeMl;
      else b.outputMl += r.volumeMl;
      days.set(d, b);
    }
    return {
      data: await this.describeIo(db, rows),
      balances: [...days.entries()]
        .sort(([x], [y]) => y.localeCompare(x))
        .map(([date, b]) => ({ date, ...b, balanceMl: b.intakeMl - b.outputMl })),
    };
  }

  async recordIntakeOutput(db: Db, tenantId: string, admissionId: string, input: RecordIntakeOutputInput) {
    const a = await this.admissions.open(db, admissionId, 'nursing:chart');
    const [row] = await db
      .insert(intakeOutputEntries)
      .values({
        id: newId(),
        tenantId,
        admissionId: a.id,
        kind: input.kind,
        route: input.route,
        volumeMl: input.volumeMl,
        note: input.note || null,
        ...(await this.entry(db, tenantId, a, input.actualAt)),
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'intake_output.recorded',
      resourceType: 'intake_output',
      resourceId: row!.id,
      branchId: a.branchId,
      changes: { admission: a.number, kind: input.kind, route: input.route, volumeMl: input.volumeMl },
    });
    return (await this.describeIo(db, [row!]))[0]!;
  }

  async intakeOutputError(db: Db, tenantId: string, id: string, reason: string) {
    const [r] = await db.select().from(intakeOutputEntries).where(eq(intakeOutputEntries.id, id));
    if (!r) throw Errors.notFound('Intake/output entry');
    const a = await this.admissions.load(db, r.admissionId, 'nursing:chart');
    const [after] = await db
      .update(intakeOutputEntries)
      .set({ errorAt: new Date(), errorBy: actorId(), errorReason: reason })
      .where(and(eq(intakeOutputEntries.id, id), isNull(intakeOutputEntries.errorAt)))
      .returning();
    if (!after) throw Errors.invalidTransition('This entry is already marked entered in error.');
    await this.audit.record(db, {
      tenantId,
      action: 'intake_output.entered_in_error',
      resourceType: 'intake_output',
      resourceId: id,
      branchId: a.branchId,
      reason,
    });
    return (await this.describeIo(db, [after]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ nursing notes
  private async describeNotes(db: Db, rows: NursingNoteRow[]): Promise<NursingNote[]> {
    const names = await this.source.members(
      db,
      rows.flatMap((r) => [r.recordedBy, r.errorBy]),
    );
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      text: r.text,
      actualAt: r.actualAt.toISOString(),
      recordedAt: r.recordedAt.toISOString(),
      lateMinutes: r.lateMinutes,
      recordedBy: ref(r.recordedBy, names)!,
      errorAt: iso(r.errorAt),
      errorBy: ref(r.errorBy, names),
      errorReason: r.errorReason,
    }));
  }

  async notes(db: Db, admissionId: string) {
    const a = await this.admissions.load(db, admissionId, 'ipd:view');
    const rows = await db
      .select()
      .from(nursingNotes)
      .where(eq(nursingNotes.admissionId, a.id))
      .orderBy(desc(nursingNotes.actualAt));
    return { data: await this.describeNotes(db, rows) };
  }

  async createNote(db: Db, tenantId: string, admissionId: string, input: CreateNursingNoteInput) {
    const a = await this.admissions.open(db, admissionId, 'nursing:chart');
    const [row] = await db
      .insert(nursingNotes)
      .values({
        id: newId(),
        tenantId,
        admissionId: a.id,
        kind: input.kind,
        text: input.text,
        ...(await this.entry(db, tenantId, a, input.actualAt)),
      })
      .returning();
    // The audit log keeps the kind only: note text is clinical content (PHI).
    await this.audit.record(db, {
      tenantId,
      action: 'nursing_note.recorded',
      resourceType: 'nursing_note',
      resourceId: row!.id,
      branchId: a.branchId,
      changes: { admission: a.number, kind: input.kind },
    });
    return (await this.describeNotes(db, [row!]))[0]!;
  }

  async noteError(db: Db, tenantId: string, id: string, reason: string) {
    const [r] = await db.select().from(nursingNotes).where(eq(nursingNotes.id, id));
    if (!r) throw Errors.notFound('Nursing note');
    const a = await this.admissions.load(db, r.admissionId, 'nursing:chart');
    const [after] = await db
      .update(nursingNotes)
      .set({ errorAt: new Date(), errorBy: actorId(), errorReason: reason })
      .where(and(eq(nursingNotes.id, id), isNull(nursingNotes.errorAt)))
      .returning();
    if (!after) throw Errors.invalidTransition('This note is already marked entered in error.');
    await this.audit.record(db, {
      tenantId,
      action: 'nursing_note.entered_in_error',
      resourceType: 'nursing_note',
      resourceId: id,
      branchId: a.branchId,
      reason,
    });
    return (await this.describeNotes(db, [after]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ handovers
  private async describeHandovers(db: Db, rows: WardHandoverRow[]): Promise<Handover[]> {
    const names = await this.source.members(
      db,
      rows.map((r) => r.writtenBy),
    );
    return rows.map((r) => ({
      id: r.id,
      wardId: r.wardId,
      shiftDate: r.shiftDate,
      shift: r.shift,
      note: r.note,
      writtenAt: r.writtenAt.toISOString(),
      writtenBy: ref(r.writtenBy, names)!,
    }));
  }

  async handovers(db: Db, wardId: string, q: { from?: string; to?: string }) {
    await this.admissions.ward(db, wardId, 'ipd:view');
    const conds = [eq(wardHandovers.wardId, wardId)];
    if (q.from) conds.push(gte(wardHandovers.shiftDate, q.from));
    if (q.to) conds.push(lte(wardHandovers.shiftDate, q.to));
    const rows = await db
      .select()
      .from(wardHandovers)
      .where(and(...conds))
      .orderBy(desc(wardHandovers.writtenAt))
      .limit(200);
    return { data: await this.describeHandovers(db, rows) };
  }

  async createHandover(db: Db, tenantId: string, wardId: string, input: CreateHandoverInput) {
    const w = await this.admissions.ward(db, wardId, 'nursing:chart');
    if (!w.isActive) throw Errors.invalidTransition('This ward is closed.');
    const [row] = await db
      .insert(wardHandovers)
      .values({
        id: newId(),
        tenantId,
        branchId: w.branchId,
        wardId: w.id,
        shiftDate: input.shiftDate,
        shift: input.shift,
        note: input.note,
        writtenBy: actorId()!,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'ward_handover.written',
      resourceType: 'ward_handover',
      resourceId: row!.id,
      branchId: w.branchId,
      changes: { ward: w.code, shiftDate: input.shiftDate, shift: input.shift },
    });
    return (await this.describeHandovers(db, [row!]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ station board (R14-24)
  /** Lab orders on the encounters whose specimen is still to be collected (ordered, or rejected and re-collected). */
  private async pendingCollections(db: Db, encounterIds: string[]) {
    if (!encounterIds.length) return [];
    const r = await db.execute<{ id: string; encounter_id: string; service_name: string; ordered_at: Date }>(
      sql`SELECT id, encounter_id, service_name, ordered_at FROM app.service_orders
           WHERE encounter_id = ANY(${`{${encounterIds.join(',')}}`}::uuid[])
             AND service_kind = 'lab' AND status IN ('ordered', 'rejected')
           ORDER BY ordered_at`,
    );
    return r.rows.map((x) => ({ ...x, ordered_at: new Date(x.ordered_at) }));
  }

  async station(db: Db, tenantId: string, wardId: string, hoursAhead: number): Promise<StationBoard> {
    const w = await this.admissions.ward(db, wardId, 'ipd:view');
    const now = new Date();
    const [tz, late] = await Promise.all([
      this.admissions.timeZone(db, tenantId, w.branchId),
      this.admissions.lateEntryMinutes(db, tenantId, w.branchId),
    ]);
    const bedRows = await db
      .select({ id: beds.id, code: beds.code, admissionId: beds.currentAdmissionId })
      .from(beds)
      .where(and(eq(beds.wardId, w.id), sql`${beds.currentAdmissionId} IS NOT NULL`))
      .orderBy(asc(beds.code));
    const ids = bedRows.map((b) => b.admissionId!);
    const open = ids.length
      ? await db
          .select()
          .from(admissions)
          .where(and(inArray(admissions.id, ids), inArray(admissions.status, [...OPEN_STATUSES])))
      : [];
    const orders = await this.medication.ordersOf(
      db,
      open.map((a) => a.id),
    );
    // Overdue doses of the last day and those due within the window ahead.
    const doses = await this.medication.openDoses(
      db,
      orders,
      new Date(now.getTime() - 24 * HOUR),
      new Date(now.getTime() + hoursAhead * HOUR + 1),
      tz,
    );
    const [patients, collections, today] = await Promise.all([
      this.source.patients(
        db,
        open.map((a) => a.patientId),
      ),
      this.pendingCollections(
        db,
        open.map((a) => a.encounterId),
      ),
      db
        .select()
        .from(wardHandovers)
        .where(and(eq(wardHandovers.wardId, w.id), eq(wardHandovers.shiftDate, localParts(now, tz).date)))
        .orderBy(asc(wardHandovers.writtenAt)),
    ]);
    const byAdmission = new Map(open.map((a) => [a.id, a]));
    return {
      ward: { id: w.id, code: w.code, name: w.name },
      generatedAt: now.toISOString(),
      patients: bedRows
        .filter((b) => byAdmission.has(b.admissionId!))
        .map((b) => {
          const a = byAdmission.get(b.admissionId!)!;
          const p = patients.get(a.patientId);
          const tasks: NursingTask[] = [
            ...doses
              .filter((d) => d.order.admissionId === a.id)
              .map((d) => ({
                kind: 'dose' as const,
                label: `${d.order.medicineName} ${d.order.dose} ${d.order.route}`,
                at: d.scheduledAt.toISOString(),
                overdue: now.getTime() - d.scheduledAt.getTime() > late * 60_000,
                refId: d.order.id,
              })),
            ...collections
              .filter((c) => c.encounter_id === a.encounterId)
              .map((c) => ({
                kind: 'collection' as const,
                label: `Collect specimen: ${c.service_name}`,
                at: c.ordered_at.toISOString(),
                overdue: false,
                refId: c.id,
              })),
          ].sort((x, y) => x.at.localeCompare(y.at));
          return {
            admission: { id: a.id, number: a.number },
            patient: { id: a.patientId, name: p?.name ?? '', uhid: p?.uhid ?? '' },
            bed: { id: b.id, code: b.code },
            tasks,
          };
        }),
      handoversToday: await this.describeHandovers(db, today),
    };
  }

  // ------------------------------------------------------------------------------------------------ clearance (R14-25)
  /** Clearance *nursing*: no due dose left unrecorded, and a handover written for the ward since the admission. */
  async clearance(db: Db, tenantId: string, a: AdmissionRow): Promise<{ met: boolean; detail: string }> {
    const [missing, [stay]] = await Promise.all([
      this.medication.unrecorded(db, tenantId, a),
      db
        .select({ wardId: bedStays.wardId })
        .from(bedStays)
        .where(eq(bedStays.admissionId, a.id))
        .orderBy(desc(bedStays.fromAt))
        .limit(1),
    ]);
    let handover = true;
    if (stay) {
      const [h] = await db
        .select({ id: wardHandovers.id })
        .from(wardHandovers)
        .where(and(eq(wardHandovers.wardId, stay.wardId), gte(wardHandovers.writtenAt, a.admittedAt)))
        .limit(1);
      handover = !!h;
    }
    const problems = [
      missing ? `${missing} due dose${missing === 1 ? ' is' : 's are'} not recorded on the MAR.` : '',
      handover ? '' : 'No shift handover has been written for the ward since admission.',
    ].filter(Boolean);
    return problems.length
      ? { met: false, detail: problems.join(' ') }
      : { met: true, detail: 'Doses recorded and handover written.' };
  }
}
