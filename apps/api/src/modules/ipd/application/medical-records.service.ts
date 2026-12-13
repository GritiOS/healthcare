import { Injectable } from '@nestjs/common';
import type {
  CheckRecordItemInput,
  ChecklistItem,
  CreateChecklistItemInput,
  CreateRecordRequestInput,
  DecideRecordRequestInput,
  Deficiency,
  DeficiencyListQuery,
  RaiseDeficiencyInput,
  RecordFile,
  RecordFileListQuery,
  RecordRequest,
  RecordRequestListQuery,
  UpdateChecklistItemInput,
} from '@hms/contracts';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import {
  AdmissionRow,
  admissions,
  recordChecklistItems,
  RecordChecklistItemRow,
  recordDeficiencies,
  RecordDeficiencyRow,
  recordFiles,
  RecordFileRow,
  recordRequests,
  RecordRequestRow,
} from '../infrastructure/schema';
import { actorId, IpdSource } from './ipd-source';

const DAY = 86_400_000;

/**
 * Medical records department (R14-45, MR-01): the completeness review of discharged files against the branch's own
 * checklist, deficiencies raised against doctors, record requests with the release-of-information log.
 */
@Injectable()
export class MedicalRecordsService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly source: IpdSource,
  ) {}

  private async branchChain(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
    return chain;
  }

  private async can(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    return !!chain && this.access.covers(permission, chain);
  }

  // ------------------------------------------------------------------------------------------------ checklist
  private item(r: RecordChecklistItemRow): ChecklistItem {
    return {
      id: r.id,
      branchId: r.branchId,
      label: r.label,
      sortOrder: r.sortOrder,
      isActive: r.isActive,
      version: r.version,
    };
  }

  private async items(db: Db, branchId: string) {
    return db
      .select()
      .from(recordChecklistItems)
      .where(eq(recordChecklistItems.branchId, branchId))
      .orderBy(asc(recordChecklistItems.sortOrder), asc(recordChecklistItems.createdAt));
  }

  async checklist(db: Db, branchId: string) {
    await this.branchChain(db, branchId, 'mrd:view');
    return { data: (await this.items(db, branchId)).map((r) => this.item(r)) };
  }

  async createItem(db: Db, tenantId: string, input: CreateChecklistItemInput) {
    await this.branchChain(db, input.branchId, 'mrd:manage');
    const [row] = await db
      .insert(recordChecklistItems)
      .values({ id: newId(), tenantId, ...input, createdBy: actorId(), updatedBy: actorId() })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'record_checklist.created',
      resourceType: 'record_checklist_item',
      resourceId: row!.id,
      branchId: input.branchId,
      changes: { label: input.label },
    });
    return this.item(row!);
  }

  async updateItem(db: Db, tenantId: string, id: string, version: number, input: UpdateChecklistItemInput) {
    const [row] = await db.select().from(recordChecklistItems).where(eq(recordChecklistItems.id, id));
    if (!row) throw Errors.notFound('Checklist item');
    await this.branchChain(db, row.branchId, 'mrd:manage');
    if (row.version !== version) throw Errors.versionMismatch();
    const [after] = await db
      .update(recordChecklistItems)
      .set({ ...input, version: version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(recordChecklistItems.id, id), eq(recordChecklistItems.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'record_checklist.updated',
      resourceType: 'record_checklist_item',
      resourceId: id,
      branchId: row.branchId,
      changes: input,
    });
    return this.item(after);
  }

  // ------------------------------------------------------------------------------------------------ deficiencies
  private async describeDeficiencies(db: Db, rows: RecordDeficiencyRow[]): Promise<Deficiency[]> {
    if (!rows.length) return [];
    const [adms, pats, names] = await Promise.all([
      db
        .select({ id: admissions.id, number: admissions.number })
        .from(admissions)
        .where(
          inArray(
            admissions.id,
            rows.map((r) => r.admissionId),
          ),
        ),
      this.source.patients(
        db,
        rows.map((r) => r.patientId),
      ),
      this.source.members(db, [
        ...rows.map((r) => r.doctorId),
        ...rows.map((r) => r.raisedBy),
        ...rows.map((r) => r.resolvedBy),
      ]),
    ]);
    const num = new Map(adms.map((a) => [a.id, a.number]));
    const now = Date.now();
    const person = (id: string | null) => (id ? { id, name: names.get(id) ?? '' } : null);
    return rows.map((r) => {
      const p = pats.get(r.patientId);
      return {
        id: r.id,
        admission: { id: r.admissionId, number: num.get(r.admissionId) ?? '' },
        patient: { id: r.patientId, name: p?.name ?? '', uhid: p?.uhid ?? '' },
        doctor: person(r.doctorId)!,
        description: r.description,
        raisedAt: r.raisedAt.toISOString(),
        raisedBy: person(r.raisedBy),
        resolvedAt: r.resolvedAt?.toISOString() ?? null,
        resolvedBy: person(r.resolvedBy),
        resolutionNote: r.resolutionNote,
        ageDays: Math.floor(((r.resolvedAt?.getTime() ?? now) - r.raisedAt.getTime()) / DAY),
      };
    });
  }

  /** Medical records see the branch's deficiencies; a doctor sees their own. */
  async deficiencies(db: Db, q: DeficiencyListQuery) {
    const mine = q.doctorId && q.doctorId === actorId();
    if (!mine) await this.branchChain(db, q.branchId, 'mrd:view');
    const rows = await db
      .select({ d: recordDeficiencies })
      .from(recordDeficiencies)
      .innerJoin(recordFiles, eq(recordFiles.id, recordDeficiencies.fileId))
      .where(
        and(
          eq(recordFiles.branchId, q.branchId),
          q.doctorId ? eq(recordDeficiencies.doctorId, q.doctorId) : undefined,
          q.state === 'open'
            ? isNull(recordDeficiencies.resolvedAt)
            : q.state === 'resolved'
              ? isNotNull(recordDeficiencies.resolvedAt)
              : undefined,
        ),
      )
      .orderBy(asc(recordDeficiencies.raisedAt))
      .limit(500);
    return {
      data: await this.describeDeficiencies(
        db,
        rows.map((r) => r.d),
      ),
    };
  }

  async raiseDeficiency(db: Db, tenantId: string, admissionId: string, input: RaiseDeficiencyInput) {
    const a = await this.discharged(db, admissionId, 'mrd:manage');
    const file = await this.ensureFile(db, tenantId, a);
    if (file.status === 'complete') throw Errors.invalidTransition('The file is complete. Reopen it first.');
    if (!(await this.source.members(db, [input.doctorId])).size)
      throw Errors.validation([{ field: 'doctorId', code: 'not_found', message: 'Doctor not found.' }]);
    const [row] = await db
      .insert(recordDeficiencies)
      .values({
        id: newId(),
        tenantId,
        fileId: file.id,
        admissionId: a.id,
        patientId: a.patientId,
        doctorId: input.doctorId,
        description: input.description,
        raisedBy: actorId()!,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'record.deficiency_raised',
      resourceType: 'admission',
      resourceId: a.id,
      branchId: a.branchId,
      changes: { deficiencyId: row!.id, doctorId: input.doctorId },
    });
    return (await this.describeDeficiencies(db, [row!]))[0]!;
  }

  /** Resolved once, by the doctor it was raised against or by medical records. */
  async resolveDeficiency(db: Db, tenantId: string, id: string, note: string) {
    const [row] = await db
      .select()
      .from(recordDeficiencies)
      .where(eq(recordDeficiencies.id, id))
      .for('update');
    if (!row) throw Errors.notFound('Deficiency');
    const [file] = await db.select().from(recordFiles).where(eq(recordFiles.id, row.fileId));
    if (row.doctorId !== actorId()) await this.branchChain(db, file!.branchId, 'mrd:manage');
    if (row.resolvedAt) throw Errors.invalidTransition('This deficiency is already resolved.');
    const [after] = await db
      .update(recordDeficiencies)
      .set({ resolvedAt: new Date(), resolvedBy: actorId(), resolutionNote: note })
      .where(eq(recordDeficiencies.id, id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'record.deficiency_resolved',
      resourceType: 'admission',
      resourceId: row.admissionId,
      branchId: file!.branchId,
      changes: { deficiencyId: id },
    });
    return (await this.describeDeficiencies(db, [after!]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ discharged files
  private async discharged(db: Db, admissionId: string, permission: string): Promise<AdmissionRow> {
    const [a] = await db.select().from(admissions).where(eq(admissions.id, admissionId));
    if (!a) throw Errors.notFound('Admission');
    if (!(await this.can(db, a.branchId, 'mrd:view')) && !(await this.can(db, a.branchId, permission)))
      throw Errors.notFound('Admission');
    await this.branchChain(db, a.branchId, permission);
    if (a.status !== 'discharged') throw Errors.invalidTransition('Only discharged files are reviewed.');
    return a;
  }

  private async fileOf(db: Db, admissionId: string, lock = false) {
    const q = db.select().from(recordFiles).where(eq(recordFiles.admissionId, admissionId));
    const [f] = lock ? await q.for('update') : await q;
    return f ?? null;
  }

  private async ensureFile(db: Db, tenantId: string, a: AdmissionRow): Promise<RecordFileRow> {
    const existing = await this.fileOf(db, a.id, true);
    if (existing) return existing;
    await db
      .insert(recordFiles)
      .values({
        id: newId(),
        tenantId,
        branchId: a.branchId,
        admissionId: a.id,
        patientId: a.patientId,
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .onConflictDoNothing();
    return (await this.fileOf(db, a.id, true))!;
  }

  /** Facts read from the inpatient visit's documents. */
  private async facts(db: Db, encounterIds: string[]) {
    if (!encounterIds.length) return new Map<string, { signed: boolean; drafts: number }>();
    const r = await db.execute<{ encounter_id: string; signed: boolean; drafts: number }>(
      sql`SELECT e.id AS encounter_id,
                 EXISTS (SELECT 1 FROM app.clinical_documents d WHERE d.encounter_id = e.id
                           AND d.kind = 'discharge_summary' AND d.status = 'final') AS signed,
                 (SELECT count(*)::int FROM app.clinical_documents d WHERE d.encounter_id = e.id
                           AND d.status = 'draft') AS drafts
            FROM app.encounters e WHERE e.id IN (${sql.join(
              encounterIds.map((i) => sql`${i}::uuid`),
              sql`, `,
            )})`,
    );
    return new Map(r.rows.map((x) => [x.encounter_id, { signed: x.signed, drafts: x.drafts }]));
  }

  private async describeFiles(db: Db, adms: AdmissionRow[], withDetail: boolean): Promise<RecordFile[]> {
    if (!adms.length) return [];
    const ids = adms.map((a) => a.id);
    const [files, defs, encs, pats, facts] = await Promise.all([
      db.select().from(recordFiles).where(inArray(recordFiles.admissionId, ids)),
      db.select().from(recordDeficiencies).where(inArray(recordDeficiencies.admissionId, ids)),
      this.source.encounters(
        db,
        adms.map((a) => a.encounterId),
      ),
      this.source.patients(
        db,
        adms.map((a) => a.patientId),
      ),
      this.facts(
        db,
        adms.map((a) => a.encounterId),
      ),
    ]);
    const fileOf = new Map(files.map((f) => [f.admissionId, f]));
    const checkedBy = files.flatMap((f) => Object.values(f.checked).map((c) => c.by));
    const names = await this.source.members(db, [
      ...[...encs.values()].map((e) => e.doctorId),
      ...files.map((f) => f.completedBy),
      ...checkedBy,
    ]);
    const itemsByBranch = new Map<string, RecordChecklistItemRow[]>();
    if (withDetail)
      for (const b of new Set(adms.map((a) => a.branchId))) itemsByBranch.set(b, await this.items(db, b));
    const described = withDetail ? await this.describeDeficiencies(db, defs) : [];
    return adms.map((a) => {
      const f = fileOf.get(a.id);
      const e = encs.get(a.encounterId);
      const p = pats.get(a.patientId);
      const fx = facts.get(a.encounterId);
      const mine = defs.filter((d) => d.admissionId === a.id);
      const doctorId = e?.doctorId ?? a.admittingDoctorId;
      return {
        admission: {
          id: a.id,
          number: a.number,
          dischargedAt: a.dischargedAt!.toISOString(),
          dischargeType: a.dischargeType,
          doctor: { id: doctorId, name: names.get(doctorId) ?? '' },
        },
        patient: { id: a.patientId, name: p?.name ?? '', uhid: p?.uhid ?? '' },
        status: f ? f.status : 'pending',
        items: (itemsByBranch.get(a.branchId) ?? [])
          .filter((i) => i.isActive || !!f?.checked[i.id])
          .map((i) => {
            const c = f?.checked[i.id];
            return {
              id: i.id,
              label: i.label,
              checked: !!c,
              checkedAt: c?.at ?? null,
              checkedBy: c?.by ? { id: c.by, name: names.get(c.by) ?? '' } : null,
            };
          }),
        facts: { dischargeSummarySigned: fx?.signed ?? false, draftDocuments: fx?.drafts ?? 0 },
        deficiencies: described.filter((d) => d.admission.id === a.id),
        openDeficiencies: mine.filter((d) => !d.resolvedAt).length,
        completedAt: f?.completedAt?.toISOString() ?? null,
        completedBy: f?.completedBy ? { id: f.completedBy, name: names.get(f.completedBy) ?? '' } : null,
        version: f?.version ?? null,
      };
    });
  }

  async files(db: Db, q: RecordFileListQuery) {
    await this.branchChain(db, q.branchId, 'mrd:view');
    const to = q.to ? new Date(`${q.to}T00:00:00Z`).getTime() + DAY : Date.now() + DAY;
    const from = q.from ? new Date(`${q.from}T00:00:00Z`).getTime() : to - 31 * DAY;
    const rows = await db
      .select({ a: admissions })
      .from(admissions)
      .leftJoin(recordFiles, eq(recordFiles.admissionId, admissions.id))
      .where(
        and(
          eq(admissions.branchId, q.branchId),
          eq(admissions.status, 'discharged'),
          gte(admissions.dischargedAt, new Date(from)),
          lt(admissions.dischargedAt, new Date(to)),
          q.status === 'pending'
            ? isNull(recordFiles.id)
            : q.status === 'all'
              ? undefined
              : eq(recordFiles.status, q.status),
        ),
      )
      .orderBy(desc(admissions.dischargedAt))
      .limit(500);
    const described = await this.describeFiles(
      db,
      rows.map((r) => r.a),
      false,
    );
    return { data: described.map(({ items: _i, deficiencies: _d, ...rest }) => rest) };
  }

  async file(db: Db, admissionId: string) {
    const a = await this.discharged(db, admissionId, 'mrd:view');
    return (await this.describeFiles(db, [a], true))[0]!;
  }

  private async workingFile(db: Db, tenantId: string, a: AdmissionRow, version: number | null) {
    const existing = await this.fileOf(db, a.id, true);
    if (existing && existing.version !== version) throw Errors.versionMismatch();
    if (!existing && version !== null) throw Errors.versionMismatch();
    return existing ?? (await this.ensureFile(db, tenantId, a));
  }

  async check(
    db: Db,
    tenantId: string,
    admissionId: string,
    version: number | null,
    input: CheckRecordItemInput,
  ) {
    const a = await this.discharged(db, admissionId, 'mrd:manage');
    const f = await this.workingFile(db, tenantId, a, version);
    if (f.status === 'complete') throw Errors.invalidTransition('The file is complete. Reopen it first.');
    const [item] = await db
      .select()
      .from(recordChecklistItems)
      .where(eq(recordChecklistItems.id, input.itemId));
    if (!item || item.branchId !== a.branchId || !item.isActive)
      throw Errors.validation([{ field: 'itemId', code: 'not_found', message: 'Checklist item not found.' }]);
    const checked = { ...f.checked };
    if (input.checked) checked[item.id] = { at: new Date().toISOString(), by: actorId() };
    else delete checked[item.id];
    await db
      .update(recordFiles)
      .set({ checked, version: f.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(eq(recordFiles.id, f.id));
    return this.file(db, admissionId);
  }

  /** Complete: every active item checked, no open deficiency, the discharge summary signed. */
  async complete(db: Db, tenantId: string, admissionId: string, version: number | null) {
    const a = await this.discharged(db, admissionId, 'mrd:manage');
    const f = await this.workingFile(db, tenantId, a, version);
    if (f.status === 'complete') throw Errors.invalidTransition('The file is already complete.');
    const current = (await this.describeFiles(db, [a], true))[0]!;
    const missing: string[] = [];
    const unchecked = current.items.filter((i) => !i.checked).map((i) => i.label);
    if (unchecked.length) missing.push(`not checked: ${unchecked.join(', ')}`);
    if (current.openDeficiencies) missing.push(`${current.openDeficiencies} open deficiencies`);
    if (!current.facts.dischargeSummarySigned) missing.push('the discharge summary is not signed');
    if (missing.length)
      throw Errors.conflict(`The file is not complete: ${missing.join('; ')}.`, { code: 'file_incomplete' });
    await db
      .update(recordFiles)
      .set({
        status: 'complete',
        completedAt: new Date(),
        completedBy: actorId(),
        version: f.version + 1,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(recordFiles.id, f.id));
    await this.audit.record(db, {
      tenantId,
      action: 'record.file_completed',
      resourceType: 'admission',
      resourceId: a.id,
      branchId: a.branchId,
    });
    return this.file(db, admissionId);
  }

  async reopen(db: Db, tenantId: string, admissionId: string, version: number, reason: string) {
    const a = await this.discharged(db, admissionId, 'mrd:manage');
    const f = await this.workingFile(db, tenantId, a, version);
    if (f.status !== 'complete') throw Errors.invalidTransition('The file is not complete.');
    await db
      .update(recordFiles)
      .set({
        status: 'incomplete',
        completedAt: null,
        completedBy: null,
        version: f.version + 1,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(recordFiles.id, f.id));
    await this.audit.record(db, {
      tenantId,
      action: 'record.file_reopened',
      resourceType: 'admission',
      resourceId: a.id,
      branchId: a.branchId,
      reason,
    });
    return this.file(db, admissionId);
  }

  // ------------------------------------------------------------------------------------------------ requests (MR-01)
  private async describeRequests(db: Db, rows: RecordRequestRow[]): Promise<RecordRequest[]> {
    const [pats, names] = await Promise.all([
      this.source.patients(
        db,
        rows.map((r) => r.patientId),
      ),
      this.source.members(db, [...rows.map((r) => r.requestedBy), ...rows.map((r) => r.decidedBy)]),
    ]);
    const person = (id: string | null) => (id ? { id, name: names.get(id) ?? '' } : null);
    return rows.map((r) => {
      const p = pats.get(r.patientId);
      return {
        id: r.id,
        branchId: r.branchId,
        patient: { id: r.patientId, name: p?.name ?? '', uhid: p?.uhid ?? '' },
        requesterName: r.requesterName,
        requesterKind: r.requesterKind,
        purpose: r.purpose,
        itemsRequested: r.itemsRequested,
        requestedAt: r.requestedAt.toISOString(),
        requestedBy: person(r.requestedBy),
        decision: r.decision,
        decidedAt: r.decidedAt?.toISOString() ?? null,
        decidedBy: person(r.decidedBy),
        itemsReleased: r.itemsReleased,
        decisionNote: r.decisionNote,
      };
    });
  }

  async requests(db: Db, q: RecordRequestListQuery) {
    if (!(await this.can(db, q.branchId, 'mrd:view')))
      await this.branchChain(db, q.branchId, 'record:release');
    const rows = await db
      .select()
      .from(recordRequests)
      .where(
        and(
          eq(recordRequests.branchId, q.branchId),
          q.patientId ? eq(recordRequests.patientId, q.patientId) : undefined,
          q.state === 'open'
            ? isNull(recordRequests.decidedAt)
            : q.state === 'all'
              ? undefined
              : eq(recordRequests.decision, q.state),
          q.from ? gte(recordRequests.requestedAt, sql`${q.from}::date`) : undefined,
          q.to ? lt(recordRequests.requestedAt, sql`${q.to}::date + 1`) : undefined,
        ),
      )
      .orderBy(desc(recordRequests.requestedAt))
      .limit(500);
    return { data: await this.describeRequests(db, rows) };
  }

  async createRequest(db: Db, tenantId: string, input: CreateRecordRequestInput) {
    await this.branchChain(db, input.branchId, 'record:release');
    const p = (await this.source.patients(db, [input.patientId])).get(input.patientId);
    if (!p)
      throw Errors.validation([{ field: 'patientId', code: 'not_found', message: 'Patient not found.' }]);
    const [row] = await db
      .insert(recordRequests)
      .values({ id: newId(), tenantId, ...input, requestedBy: actorId()! })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'record.request_logged',
      resourceType: 'patient',
      resourceId: input.patientId,
      branchId: input.branchId,
      changes: { requestId: row!.id, requesterKind: input.requesterKind },
    });
    return (await this.describeRequests(db, [row!]))[0]!;
  }

  /** Released or refused, once; the release log is the released requests (MR-01). */
  async decide(db: Db, tenantId: string, id: string, input: DecideRecordRequestInput) {
    const [row] = await db.select().from(recordRequests).where(eq(recordRequests.id, id)).for('update');
    if (!row) throw Errors.notFound('Record request');
    await this.branchChain(db, row.branchId, 'record:release');
    if (row.decidedAt) throw Errors.invalidTransition('This request is already decided.');
    const [after] = await db
      .update(recordRequests)
      .set({
        decidedAt: new Date(),
        decidedBy: actorId(),
        decision: input.decision,
        itemsReleased: input.decision === 'released' ? input.itemsReleased : null,
        decisionNote: input.note ?? null,
      })
      .where(eq(recordRequests.id, id))
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: input.decision === 'released' ? 'record.released' : 'record.refused',
      resourceType: 'patient',
      resourceId: row.patientId,
      branchId: row.branchId,
      changes: { requestId: id },
    });
    return (await this.describeRequests(db, [after!]))[0]!;
  }
}
