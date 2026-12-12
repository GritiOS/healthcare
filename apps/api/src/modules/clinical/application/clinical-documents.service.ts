import { Injectable } from '@nestjs/common';
import {
  AmendClinicalDocumentInput,
  bmiOf,
  ClinicalDocument,
  ClinicalSettings,
  ConsultationNoteContent,
  consultationNoteContentSchema,
  CreateClinicalDocumentInput,
  hasConsultationContent,
  RecordVitalsInput,
  templateNoteContentSchema,
  VitalRanges,
  vitalFlags,
  vitalsContentSchema,
} from '@hms/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { SettingsService } from '../../../platform/settings';
import { PatientsService } from '../../patients';
import { checkTemplateAnswers, contentHash, FieldProblem } from '../domain/rules';
import { ClinicalDocumentRow, clinicalAddenda, clinicalDocuments } from '../infrastructure/schema';
import { ClinicalSource, VisitInfo } from './clinical-source';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const me = () => {
  const id = actorId();
  if (!id) throw Errors.permissionDenied();
  return id;
};
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const OPEN_VISIT = ['arrived', 'in_progress', 'on_hold'];
const CURRENT = ['draft', 'final', 'entered_in_error'] as const;

function parse<T>(schema: z.ZodType<T>, value: unknown, prefix: string): T {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  throw Errors.validation(
    r.error.issues.map((i) => ({
      field: [prefix, ...i.path.map(String)].join('.'),
      code: 'invalid',
      message: i.message,
    })),
  );
}

/**
 * Clinical documents (Phase 10): vitals, consultation notes and template notes with draft → signed → amended
 * versions, addenda and entered-in-error (CD-01…CD-08, R10-1…R10-11).
 */
@Injectable()
export class ClinicalDocumentsService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
    private readonly patients: PatientsService,
    private readonly source: ClinicalSource,
  ) {}

  // ------------------------------------------------------------------------------------------------ access
  /** The visit, checked against the permission at its department (or branch). Out of scope reads as not found. */
  private async visit(db: Db, encounterId: string, permission: string): Promise<VisitInfo> {
    const v = await this.source.visit(db, encounterId);
    if (!v) throw Errors.notFound('Visit');
    const chain = v.departmentId
      ? await this.access.chain(db, 'department', v.departmentId)
      : await this.access.chain(db, 'branch', v.branchId);
    if (!chain) throw Errors.notFound('Visit');
    this.access.assert(permission, chain, 'Visit');
    return v;
  }

  private async row(db: Db, id: string): Promise<ClinicalDocumentRow> {
    const [row] = await db.select().from(clinicalDocuments).where(eq(clinicalDocuments.id, id));
    if (!row) throw Errors.notFound('Clinical document');
    return row;
  }

  private async load(db: Db, id: string, permission: string) {
    const row = await this.row(db, id);
    const visit = await this.visit(db, row.encounterId, permission);
    return { row, visit };
  }

  private assertAuthor(row: ClinicalDocumentRow) {
    if (row.authorMembershipId !== actorId())
      throw Errors.invalidTransition('Only the author can change this document (R10-6).');
  }

  private assertOpen(visit: VisitInfo) {
    if (!OPEN_VISIT.includes(visit.status))
      throw Errors.invalidTransition(
        'New documents can be added only while the visit is open. Amend or add an addendum to a signed document.',
      );
  }

  async clinicalSettings(db: Db, tenantId: string, branchId: string): Promise<ClinicalSettings> {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain)
      throw Errors.validation([{ field: 'branchId', code: 'not_found', message: 'Branch not found.' }]);
    const scope = { scopeType: 'branch' as const, scopeId: branchId };
    const [temperatureUnit, vitalRanges] = await Promise.all([
      this.settings.value<'C' | 'F'>(db, tenantId, 'clinical.temperatureUnit', scope),
      this.settings.value<VitalRanges>(db, tenantId, 'clinical.vitalRanges', scope),
    ]);
    return { temperatureUnit, vitalRanges };
  }

  // ------------------------------------------------------------------------------------------------ reading
  async describe(db: Db, tenantId: string, rows: ClinicalDocumentRow[]): Promise<ClinicalDocument[]> {
    if (!rows.length) return [];
    const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const addenda = await db
      .select()
      .from(clinicalAddenda)
      .where(
        inArray(
          clinicalAddenda.clinicalDocumentId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(clinicalAddenda.createdAt));
    const [visits, templates, names] = await Promise.all([
      this.source.visits(db, uniq(rows.map((r) => r.encounterId))),
      this.source.templateVersions(db, uniq(rows.map((r) => r.templateVersionId))),
      this.source.names(
        db,
        uniq([...rows.map((r) => r.authorMembershipId), ...addenda.map((a) => a.authorMembershipId)]),
      ),
    ]);
    const ranges = new Map<string, VitalRanges>();
    for (const b of uniq(rows.filter((r) => r.kind === 'vitals').map((r) => r.branchId)))
      ranges.set(
        b,
        await this.settings.value<VitalRanges>(db, tenantId, 'clinical.vitalRanges', {
          scopeType: 'branch',
          scopeId: b,
        }),
      );
    const mine = actorId();
    return rows.map((r) => {
      const visit = visits.get(r.encounterId);
      const t = r.templateVersionId ? templates.get(r.templateVersionId) : undefined;
      const vitals = r.kind === 'vitals' ? (r.content as Record<string, number>) : null;
      return {
        id: r.id,
        documentId: r.documentId,
        versionNo: r.versionNo,
        kind: r.kind,
        title: r.title,
        encounterId: r.encounterId,
        encounterNumber: visit?.number ?? '',
        serviceDate: visit?.serviceDate ?? '',
        patientId: r.patientId,
        branchId: r.branchId,
        template: t
          ? { id: t.templateId, versionId: t.id, name: t.name, number: t.number, definition: t.definition }
          : null,
        content: r.content,
        bmi: vitals ? bmiOf(vitals) : null,
        flags: vitals ? vitalFlags(vitals, ranges.get(r.branchId) ?? {}) : {},
        recordedAt: r.recordedAt.toISOString(),
        author: { id: r.authorMembershipId, name: names.get(r.authorMembershipId) ?? '' },
        status: r.status,
        amendReason: r.amendReason,
        signedAt: iso(r.signedAt),
        contentSha256: r.contentSha256,
        supersededAt: iso(r.supersededAt),
        discardReason: r.discardReason,
        errorReason: r.errorReason,
        errorAt: iso(r.errorAt),
        addenda: addenda
          .filter((a) => a.clinicalDocumentId === r.id)
          .map((a) => ({
            id: a.id,
            text: a.text,
            author: { id: a.authorMembershipId, name: names.get(a.authorMembershipId) ?? '' },
            createdAt: a.createdAt.toISOString(),
          })),
        isMine: r.authorMembershipId === mine,
        version: r.version,
      };
    });
  }

  private async one(db: Db, tenantId: string, row: ClinicalDocumentRow) {
    return (await this.describe(db, tenantId, [row]))[0]!;
  }

  /** Current documents of a visit, drafts included (R10-11). Viewing is logged (CD-08). */
  async forVisit(db: Db, tenantId: string, encounterId: string, includeClosed = false) {
    const v = await this.visit(db, encounterId, 'clinical_document:view');
    const rows = await db
      .select()
      .from(clinicalDocuments)
      .where(
        and(
          eq(clinicalDocuments.encounterId, encounterId),
          includeClosed ? undefined : inArray(clinicalDocuments.status, [...CURRENT]),
        ),
      )
      .orderBy(asc(clinicalDocuments.recordedAt), asc(clinicalDocuments.versionNo));
    await this.audit.record(db, {
      tenantId,
      action: 'clinical_document.listed',
      resourceType: 'encounter',
      resourceId: encounterId,
      branchId: v.branchId,
    });
    return { data: await this.describe(db, tenantId, rows) };
  }

  /** One document with every version (CD-03). */
  async get(db: Db, tenantId: string, id: string) {
    const { row, visit } = await this.load(db, id, 'clinical_document:view');
    const versions = await db
      .select()
      .from(clinicalDocuments)
      .where(eq(clinicalDocuments.documentId, row.documentId))
      .orderBy(asc(clinicalDocuments.versionNo));
    await this.audit.record(db, {
      tenantId,
      action: 'clinical_document.viewed',
      resourceType: 'clinical_document',
      resourceId: row.id,
      branchId: visit.branchId,
    });
    const described = await this.describe(db, tenantId, versions);
    return { document: described.find((d) => d.id === row.id)!, versions: described };
  }

  /** The patient chart: signed documents across visits the caller may read (R10-11, CD-08). */
  async forPatient(db: Db, tenantId: string, patientId: string, q: { kind?: string; limit: number }) {
    const patient = await this.patients.load(db, patientId);
    const filter = await this.access.listFilter(db, 'clinical_document:view');
    if (!filter.all && !filter.branchIds.size && !filter.hospitalIds.size && !filter.departmentIds.size)
      throw Errors.permissionDenied();
    const list = (ids: Set<string>) =>
      sql.join(
        [...ids, '00000000-0000-0000-0000-000000000000'].map((x) => sql`${x}::uuid`),
        sql`, `,
      );
    const rows = await db
      .select()
      .from(clinicalDocuments)
      .where(
        and(
          eq(clinicalDocuments.patientId, patient.id),
          eq(clinicalDocuments.status, 'final'),
          q.kind ? eq(clinicalDocuments.kind, q.kind as ClinicalDocumentRow['kind']) : undefined,
          filter.all
            ? undefined
            : sql`(${clinicalDocuments.branchId} IN (${list(filter.branchIds)})
                   OR ${clinicalDocuments.hospitalId} IN (${list(filter.hospitalIds)})
                   OR ${clinicalDocuments.encounterId} IN (SELECT id FROM app.encounters
                        WHERE department_id IN (${list(filter.departmentIds)})))`,
        ),
      )
      .orderBy(desc(clinicalDocuments.recordedAt))
      .limit(q.limit);
    await this.audit.record(db, {
      tenantId,
      action: 'patient.chart_viewed',
      resourceType: 'patient',
      resourceId: patient.id,
    });
    return { data: await this.describe(db, tenantId, rows) };
  }

  // ------------------------------------------------------------------------------------------------ content
  private async checkContent(
    db: Db,
    kind: ClinicalDocumentRow['kind'],
    templateVersionId: string | null,
    content: unknown,
    complete: boolean,
  ): Promise<Record<string, unknown>> {
    if (kind === 'vitals') return parse(vitalsContentSchema, content, 'content');
    if (kind === 'consultation_note') {
      const c = parse(consultationNoteContentSchema, content, 'content');
      if (complete && !hasConsultationContent(c as ConsultationNoteContent))
        throw Errors.validation([
          {
            field: 'content',
            code: 'empty',
            message: 'Write at least one complaint or section before signing.',
          },
        ]);
      return c;
    }
    const c = parse(templateNoteContentSchema, content, 'content');
    const t = (await this.source.templateVersions(db, [templateVersionId!])).get(templateVersionId!);
    const problems: FieldProblem[] = t ? checkTemplateAnswers(t.definition, c.values, complete) : [];
    if (problems.length) throw Errors.validation(problems);
    return c;
  }

  private signature(content: Record<string, unknown>) {
    return { signedAt: new Date(), signedBy: actorId(), contentSha256: contentHash(content) };
  }

  private record(
    db: Db,
    tenantId: string,
    row: ClinicalDocumentRow,
    action: string,
    changes?: Record<string, unknown>,
    reason?: string,
  ) {
    return this.audit.record(db, {
      tenantId,
      action: `clinical_document.${action}`,
      resourceType: 'clinical_document',
      resourceId: row.id,
      branchId: row.branchId,
      changes: { kind: row.kind, versionNo: row.versionNo, encounterId: row.encounterId, ...changes },
      reason,
    });
  }

  // ------------------------------------------------------------------------------------------------ writing
  /** Vitals are saved signed (R10-4). Recorded from arrival by anyone with `vitals:record` (R10-6, R10-7). */
  async recordVitals(db: Db, tenantId: string, encounterId: string, input: RecordVitalsInput) {
    const v = await this.visit(db, encounterId, 'vitals:record');
    this.assertOpen(v);
    const recordedAt = input.recordedAt ? new Date(input.recordedAt) : new Date();
    if (recordedAt.getTime() > Date.now() + 5 * 60_000)
      throw Errors.validation([
        { field: 'recordedAt', code: 'future', message: 'The time cannot be in the future.' },
      ]);
    const content = await this.checkContent(db, 'vitals', null, input.values, true);
    const id = newId();
    const [row] = await db
      .insert(clinicalDocuments)
      .values({
        id,
        tenantId,
        documentId: id,
        kind: 'vitals',
        hospitalId: v.hospitalId,
        branchId: v.branchId,
        encounterId: v.id,
        patientId: v.patientId,
        title: 'Vitals',
        content,
        recordedAt,
        authorMembershipId: me(),
        status: 'final',
        ...this.signature(content),
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    await this.record(db, tenantId, row!, 'signed');
    return this.one(db, tenantId, row!);
  }

  /** Consultation notes and template notes start as drafts, written by the visit's doctor (R10-6). */
  async create(db: Db, tenantId: string, encounterId: string, input: CreateClinicalDocumentInput) {
    const v = await this.visit(db, encounterId, 'clinical_document:write');
    this.assertOpen(v);
    if (v.doctorId !== actorId()) throw Errors.invalidTransition('Only the visit’s doctor writes its notes.');
    let title = 'Consultation note';
    let templateVersionId: string | null = null;
    if (input.kind === 'consultation_note') {
      const [existing] = await db
        .select({ id: clinicalDocuments.id })
        .from(clinicalDocuments)
        .where(
          and(
            eq(clinicalDocuments.encounterId, v.id),
            eq(clinicalDocuments.kind, 'consultation_note'),
            inArray(clinicalDocuments.status, ['draft', 'final']),
          ),
        );
      if (existing)
        throw Errors.conflict('This visit already has a consultation note.', {
          code: 'note_exists',
          documentId: existing.id,
        });
    } else {
      const t = (await this.source.templateVersions(db, [input.templateVersionId])).get(
        input.templateVersionId,
      );
      if (!t || t.status !== 'published')
        throw Errors.validation([
          {
            field: 'templateVersionId',
            code: 'not_published',
            message: 'Choose a published template version.',
          },
        ]);
      title = t.name;
      templateVersionId = t.id;
    }
    const content = await this.checkContent(db, input.kind, templateVersionId, input.content, false);
    const id = newId();
    const [row] = await db
      .insert(clinicalDocuments)
      .values({
        id,
        tenantId,
        documentId: id,
        kind: input.kind,
        hospitalId: v.hospitalId,
        branchId: v.branchId,
        encounterId: v.id,
        patientId: v.patientId,
        templateVersionId,
        title,
        content,
        authorMembershipId: me(),
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    await this.record(db, tenantId, row!, 'created');
    return this.one(db, tenantId, row!);
  }

  private async draft(db: Db, id: string, version: number) {
    const { row, visit } = await this.load(db, id, 'clinical_document:view');
    if (row.status !== 'draft') throw Errors.invalidTransition('Only drafts can be changed.');
    this.assertAuthor(row);
    if (row.version !== version) throw Errors.versionMismatch();
    if (visit.status === 'entered_in_error' || visit.status === 'cancelled')
      throw Errors.invalidTransition('The visit has ended.');
    return { row, visit };
  }

  private async write(db: Db, row: ClinicalDocumentRow, set: Partial<ClinicalDocumentRow>) {
    const [after] = await db
      .update(clinicalDocuments)
      .set({ ...set, updatedAt: new Date(), updatedBy: actorId(), version: row.version + 1 })
      .where(and(eq(clinicalDocuments.id, row.id), eq(clinicalDocuments.version, row.version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    return after;
  }

  /** CD-01: draft edits by the author with `If-Match`. */
  async update(db: Db, tenantId: string, id: string, version: number, content: unknown) {
    const { row } = await this.draft(db, id, version);
    const checked = await this.checkContent(db, row.kind, row.templateVersionId, content, false);
    const after = await this.write(db, row, { content: checked });
    return this.one(db, tenantId, after);
  }

  /** CD-02 / R10-5: the author signs; the signature stores the time and a hash of the content. */
  async sign(db: Db, tenantId: string, id: string, version: number) {
    const { row } = await this.draft(db, id, version);
    const content = await this.checkContent(db, row.kind, row.templateVersionId, row.content, true);
    const after = await this.write(db, row, { status: 'final', content, ...this.signature(content) });
    await this.record(db, tenantId, after, 'signed', { sha256: after.contentSha256 });
    return this.one(db, tenantId, after);
  }

  async discard(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const { row } = await this.draft(db, id, version);
    const after = await this.write(db, row, { status: 'discarded', discardReason: reason });
    await this.record(db, tenantId, after, 'discarded', undefined, reason);
    return this.one(db, tenantId, after);
  }

  /** CD-03: the next version, signed at once, with a reason; the previous version is kept as superseded. */
  async amend(db: Db, tenantId: string, id: string, version: number, input: AmendClinicalDocumentInput) {
    const { row, visit } = await this.load(db, id, 'clinical_document:view');
    if (row.status !== 'final')
      throw Errors.invalidTransition('Only the current signed version can be amended.');
    this.assertAuthor(row);
    this.access.assert(
      row.kind === 'vitals' ? 'vitals:record' : 'clinical_document:write',
      (await this.access.chain(db, 'branch', row.branchId))!,
      'Visit',
    );
    if (row.version !== version) throw Errors.versionMismatch();
    if (visit.status === 'entered_in_error')
      throw Errors.invalidTransition('The visit was entered in error.');
    const content = await this.checkContent(db, row.kind, row.templateVersionId, input.content, true);
    if (contentHash(content) === row.contentSha256)
      throw Errors.validation([{ field: 'content', code: 'unchanged', message: 'Nothing was changed.' }]);
    const now = new Date();
    await this.write(db, row, { status: 'superseded', supersededAt: now });
    const [next] = await db
      .insert(clinicalDocuments)
      .values({
        id: newId(),
        tenantId,
        documentId: row.documentId,
        versionNo: row.versionNo + 1,
        previousId: row.id,
        kind: row.kind,
        hospitalId: row.hospitalId,
        branchId: row.branchId,
        encounterId: row.encounterId,
        patientId: row.patientId,
        templateVersionId: row.templateVersionId,
        title: row.title,
        content,
        recordedAt: row.recordedAt,
        authorMembershipId: me(),
        status: 'final',
        amendReason: input.reason,
        ...this.signature(content),
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    await this.record(db, tenantId, next!, 'amended', { previousId: row.id }, input.reason);
    return this.one(db, tenantId, next!);
  }

  /** Additional information on a signed version, by any clinician who writes notes at the branch (R10-6). */
  async addendum(db: Db, tenantId: string, id: string, text: string) {
    const { row, visit } = await this.load(db, id, 'clinical_document:write');
    if (row.status !== 'final') throw Errors.invalidTransition('Addenda go on the current signed version.');
    if (visit.status === 'entered_in_error')
      throw Errors.invalidTransition('The visit was entered in error.');
    await db.insert(clinicalAddenda).values({
      id: newId(),
      tenantId,
      clinicalDocumentId: row.id,
      text,
      authorMembershipId: me(),
      createdBy: actorId(),
    });
    await this.record(db, tenantId, row, 'addendum_added');
    return this.one(db, tenantId, row);
  }

  /** R10-9: a second person with `clinical_document:void` marks a signed document entered in error. */
  async enteredInError(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const { row } = await this.load(db, id, 'clinical_document:void');
    if (row.status !== 'final')
      throw Errors.invalidTransition('Only signed documents can be marked entered in error.');
    if (row.authorMembershipId === me())
      throw Errors.conflict('Another authorized person must mark your own record entered in error.', {
        code: 'own_record',
      });
    if (row.version !== version) throw Errors.versionMismatch();
    const after = await this.write(db, row, {
      status: 'entered_in_error',
      errorReason: reason,
      errorAt: new Date(),
      errorBy: actorId(),
    });
    await this.record(db, tenantId, after, 'entered_in_error', undefined, reason);
    return this.one(db, tenantId, after);
  }

  // ------------------------------------------------------------------------------------------------ visit hooks
  /** Drafts still open on a visit (R10-8). */
  async openDrafts(db: Db, encounterId: string): Promise<number> {
    const r = await db
      .select({ id: clinicalDocuments.id })
      .from(clinicalDocuments)
      .where(and(eq(clinicalDocuments.encounterId, encounterId), eq(clinicalDocuments.status, 'draft')));
    return r.length;
  }

  /** R10-10: a cancelled visit discards its drafts; a visit entered in error takes every document with it. */
  async onVisitEnded(
    db: Db,
    tenantId: string,
    encounterId: string,
    how: 'cancelled' | 'entered_in_error',
    reason: string,
  ) {
    const rows = await db
      .select()
      .from(clinicalDocuments)
      .where(
        and(
          eq(clinicalDocuments.encounterId, encounterId),
          inArray(clinicalDocuments.status, how === 'cancelled' ? ['draft'] : ['draft', 'final']),
        ),
      );
    const text = `Visit ${how.replace(/_/g, ' ')}: ${reason}`.slice(0, 500);
    for (const row of rows) {
      const after =
        row.status === 'draft'
          ? await this.write(db, row, { status: 'discarded', discardReason: text })
          : await this.write(db, row, {
              status: 'entered_in_error',
              errorReason: text,
              errorAt: new Date(),
              errorBy: actorId(),
            });
      await this.record(
        db,
        tenantId,
        after,
        after.status === 'discarded' ? 'discarded' : 'entered_in_error',
        undefined,
        text,
      );
    }
  }
}
