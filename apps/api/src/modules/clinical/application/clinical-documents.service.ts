import { Injectable } from '@nestjs/common';
import {
  AmendClinicalDocumentInput,
  bmiOf,
  ClinicalDocument,
  ClinicalSettings,
  ConsultationNoteContent,
  consultationNoteContentSchema,
  dischargeSummaryContentSchema,
  progressNoteContentSchema,
  operationNoteContentSchema,
  anaesthesiaRecordContentSchema,
  CreateClinicalDocumentInput,
  SignClinicalDocumentInput,
  DiagnosisEntry,
  diagnosisContentSchema,
  hasConsultationContent,
  PrescriptionAlert,
  PrescriptionContent,
  prescriptionContentSchema,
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
import { DocumentNumberService } from '../../../platform/numbering';
import { SettingsService } from '../../../platform/settings';
import { PatientsService } from '../../patients';
import { diagnosisProblems, prescriptionAlerts } from '../domain/prescription';
import { checkTemplateAnswers, contentHash, FieldProblem } from '../domain/rules';
import { ClinicalDocumentRow, clinicalAddenda, clinicalDocuments } from '../infrastructure/schema';
import { ClinicalSource, VisitInfo } from './clinical-source';
import { SensitiveRecordsService } from './sensitive-records.service';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const me = () => {
  const id = actorId();
  if (!id) throw Errors.permissionDenied();
  return id;
};
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const OPEN_VISIT = ['arrived', 'in_progress', 'on_hold'];
/** Kinds with one current document per visit (CD-04, R11-1). */
const ONE_PER_VISIT = ['consultation_note', 'diagnosis', 'prescription', 'discharge_summary'];
/** Kinds written only during an inpatient stay (R14-8, R14-10). */
const INPATIENT_ONLY = ['progress_note', 'discharge_summary'];
/** Kinds written for a surgery (R15-24): one current document per surgery, by any doctor of the team. */
const SURGERY_KINDS = ['operation_note', 'anaesthesia_record'];
const TITLES: Record<string, string> = {
  consultation_note: 'Consultation note',
  diagnosis: 'Diagnosis',
  prescription: 'Prescription',
  progress_note: 'Progress note',
  discharge_summary: 'Discharge summary',
  operation_note: 'Operation note',
  anaesthesia_record: 'Anaesthesia record',
};
/** Stored diagnosis entries are turned back into input entries before they are checked again. */
const diagnosisInput = (content: unknown) => {
  const c = (content ?? {}) as { entries?: Record<string, unknown>[] };
  return {
    entries: (c.entries ?? []).map((e) =>
      'display' in e
        ? Object.fromEntries(
            Object.entries({
              code: e.code
                ? {
                    versionId: (e.code as DiagnosisEntry['code'])!.versionId,
                    code: (e.code as DiagnosisEntry['code'])!.code,
                  }
                : undefined,
              termId: e.termId ?? undefined,
              text: e.code || e.termId ? undefined : e.display,
              type: e.type,
              certainty: e.certainty,
              note: e.note ?? undefined,
            }).filter(([, v]) => v !== undefined),
          )
        : e,
    ),
  };
};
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
    private readonly numbers: DocumentNumberService,
    private readonly sensitive: SensitiveRecordsService,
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
    // R16-22: sensitive records outside the caller's treating team show who and when, not what.
    const restricted = await this.sensitive.restricted(db, rows);
    const alerts = new Map<string, PrescriptionAlert[]>();
    for (const r of rows.filter(
      (x) => x.kind === 'prescription' && x.status === 'draft' && !restricted.has(x.id),
    ))
      alerts.set(r.id, await this.alerts(db, r.patientId, r.content as PrescriptionContent));
    const mine = actorId();
    return rows.map((r) => {
      const visit = visits.get(r.encounterId);
      const t = r.templateVersionId ? templates.get(r.templateVersionId) : undefined;
      const vitals = r.kind === 'vitals' ? (r.content as Record<string, number>) : null;
      if (restricted.has(r.id))
        return {
          id: r.id,
          documentId: r.documentId,
          versionNo: r.versionNo,
          kind: r.kind,
          title: 'Restricted record',
          encounterId: r.encounterId,
          encounterNumber: visit?.number ?? '',
          serviceDate: visit?.serviceDate ?? '',
          patientId: r.patientId,
          branchId: r.branchId,
          template: null,
          content: {},
          bmi: null,
          flags: {},
          recordedAt: r.recordedAt.toISOString(),
          author: { id: r.authorMembershipId, name: names.get(r.authorMembershipId) ?? '' },
          status: r.status,
          amendReason: null,
          signedAt: iso(r.signedAt),
          contentSha256: null,
          supersededAt: iso(r.supersededAt),
          discardReason: null,
          errorReason: null,
          errorAt: iso(r.errorAt),
          addenda: [],
          documentNumber: r.documentNumber,
          alerts: [],
          isMine: false,
          restricted: true,
          version: r.version,
        };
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
        documentNumber: r.documentNumber,
        alerts: alerts.get(r.id) ?? [],
        isMine: r.authorMembershipId === mine,
        restricted: false,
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
    await this.patients.assertReadable(db, await this.patients.load(db, v.patientId));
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
    await this.patients.assertReadable(db, await this.patients.load(db, row.patientId));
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
  async forPatient(
    db: Db,
    tenantId: string,
    patientId: string,
    q: { kind?: string; limit: number },
    permission = 'clinical_document:view',
  ) {
    const patient = await this.patients.load(db, patientId);
    await this.patients.assertReadable(db, patient);
    const filter = await this.access.listFilter(db, permission);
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
    ctx: { tenantId: string; branchId: string } | null = null,
  ): Promise<Record<string, unknown>> {
    if (kind === 'vitals') return parse(vitalsContentSchema, content, 'content');
    if (kind === 'diagnosis') return this.checkDiagnosis(db, content, complete ? ctx : null);
    if (kind === 'prescription') {
      const c = parse(prescriptionContentSchema, content, 'content');
      if (complete && !c.items.length)
        throw Errors.validation([
          { field: 'content.items', code: 'empty', message: 'Add at least one medicine before signing.' },
        ]);
      const medicines = await this.source.medicines(
        db,
        c.items.map((i) => i.medicineId).filter((x): x is string => !!x),
      );
      const problems: FieldProblem[] = [];
      c.items.forEach((item, i) => {
        if (item.medicineId && !medicines.get(item.medicineId)?.isActive)
          problems.push({
            field: `content.items.${i}.medicineId`,
            code: 'not_found',
            message: 'Medicine not found or inactive.',
          });
      });
      if (problems.length) throw Errors.validation(problems);
      return c;
    }
    if (kind === 'progress_note') return parse(progressNoteContentSchema, content, 'content');
    if (kind === 'operation_note' || kind === 'anaesthesia_record') {
      const c = parse(
        kind === 'operation_note' ? operationNoteContentSchema : anaesthesiaRecordContentSchema,
        content,
        'content',
      );
      if (
        complete &&
        !Object.entries(c).some(([k, x]) => k !== 'surgeryId' && typeof x === 'string' && x.trim())
      )
        throw Errors.validation([
          { field: 'content', code: 'empty', message: 'Write at least one section before signing.' },
        ]);
      return c;
    }
    if (kind === 'discharge_summary') {
      const c = parse(dischargeSummaryContentSchema, content, 'content');
      if (complete && !Object.values(c).some((x) => typeof x === 'string' && x.trim()))
        throw Errors.validation([
          { field: 'content', code: 'empty', message: 'Write at least one section before signing.' },
        ]);
      return c;
    }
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

  /** R11-2: codes and list terms are resolved to their display text; stored entries are accepted again. */
  private async checkDiagnosis(
    db: Db,
    content: unknown,
    ctx: { tenantId: string; branchId: string } | null,
  ): Promise<Record<string, unknown>> {
    const c = parse(diagnosisContentSchema, diagnosisInput(content), 'content');
    const terms = await this.source.diagnosisTerms(
      db,
      c.entries.map((e) => e.termId).filter((x): x is string => !!x),
    );
    const problems: FieldProblem[] = [];
    const entries: DiagnosisEntry[] = [];
    for (const [i, e] of c.entries.entries()) {
      const base = { type: e.type, certainty: e.certainty, note: e.note ?? null };
      if (e.code) {
        const info = await this.source.code(db, e.code.versionId, e.code.code);
        if (!info || info.status === 'draft') {
          problems.push({
            field: `content.entries.${i}.code`,
            code: 'not_found',
            message: 'Code not found in a published code-system version.',
          });
          continue;
        }
        entries.push({
          ...base,
          code: {
            system: info.system,
            versionId: e.code.versionId,
            versionLabel: info.versionLabel,
            code: e.code.code,
            display: info.display,
          },
          termId: null,
          display: info.display,
        });
      } else if (e.termId) {
        const t = terms.get(e.termId);
        if (!t) {
          problems.push({
            field: `content.entries.${i}.termId`,
            code: 'not_found',
            message: 'Term not found.',
          });
          continue;
        }
        entries.push({ ...base, code: null, termId: t.id, display: t.display });
      } else entries.push({ ...base, code: null, termId: null, display: e.text! });
    }
    if (problems.length) throw Errors.validation(problems);
    if (ctx) {
      const codingRequired = await this.settings.value<boolean>(
        db,
        ctx.tenantId,
        'diagnosis.codingRequired',
        {
          scopeType: 'branch',
          scopeId: ctx.branchId,
        },
      );
      const found = diagnosisProblems(
        entries.map((e) => ({ type: e.type, coded: !!(e.code || e.termId) })),
        codingRequired,
      );
      if (found.length) throw Errors.validation(found);
    }
    return { entries };
  }

  /** R11-5: record matches against the patient's allergies, duplicates and controlled medicines. */
  private async alerts(
    db: Db,
    patientId: string,
    content: PrescriptionContent,
  ): Promise<PrescriptionAlert[]> {
    const items = content.items ?? [];
    if (!items.length) return [];
    const [allergy, medicines] = await Promise.all([
      this.source.allergies(db, patientId),
      this.source.medicines(
        db,
        items.map((i) => i.medicineId).filter((x): x is string => !!x),
      ),
    ]);
    return prescriptionAlerts(items, allergy.status, allergy.allergies, medicines);
  }

  /**
   * Checks before a prescription is signed (RX-01–RX-04): no controlled medicine, a registered prescriber, and a
   * reason for any allergy match, which is stored with the content.
   */
  private async prescriptionChecks(
    db: Db,
    row: ClinicalDocumentRow,
    content: PrescriptionContent,
    allergyReason: string | undefined,
  ): Promise<PrescriptionContent> {
    const alerts = await this.alerts(db, row.patientId, content);
    const controlled = alerts.filter((a) => a.kind === 'controlled');
    if (controlled.length)
      throw Errors.validation(
        controlled.map((a) => ({
          field: `content.items.${a.item}.medicineId`,
          code: 'controlled',
          message: a.message,
        })),
      );
    const p = await this.source.prescriber(db, me());
    if (!p?.isPrescriber || !p.registrationNumber)
      throw Errors.conflict(
        'Signing a prescription needs a doctor profile marked as prescriber, with a registration number.',
        { code: 'registration_missing' },
      );
    const allergy = alerts.filter((a) => a.kind === 'allergy');
    const { allergyOverride: _previous, ...rest } = content;
    if (!allergy.length) return rest;
    const reason = allergyReason ?? content.allergyOverride?.reason;
    if (!reason)
      throw Errors.conflict('The prescription matches a recorded allergy. Give a reason to sign it anyway.', {
        code: 'allergy_alert',
        alerts: allergy,
      });
    const substances = [...new Set(allergy.map((a) => content.items[a.item!]!.genericName))];
    return { ...rest, allergyOverride: { reason, substances } };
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
    // R14-8: on an admission or an emergency visit any doctor with `clinical_document:write` writes notes.
    if (
      v.type !== 'ipd' &&
      v.type !== 'emergency' &&
      !SURGERY_KINDS.includes(input.kind) &&
      v.doctorId !== actorId()
    )
      throw Errors.invalidTransition('Only the visit’s doctor writes its notes.');
    if (INPATIENT_ONLY.includes(input.kind) && v.type !== 'ipd')
      throw Errors.invalidTransition(`A ${TITLES[input.kind]!.toLowerCase()} is written on an admission.`);
    let title = TITLES[input.kind] ?? '';
    let templateVersionId: string | null = null;
    if (ONE_PER_VISIT.includes(input.kind)) {
      const [existing] = await db
        .select({ id: clinicalDocuments.id })
        .from(clinicalDocuments)
        .where(
          and(
            eq(clinicalDocuments.encounterId, v.id),
            eq(clinicalDocuments.kind, input.kind),
            inArray(clinicalDocuments.status, ['draft', 'final']),
          ),
        );
      if (existing)
        throw Errors.conflict(`This visit already has a ${title.toLowerCase()}.`, {
          code: input.kind === 'consultation_note' ? 'note_exists' : `${input.kind}_exists`,
          documentId: existing.id,
        });
    } else if (SURGERY_KINDS.includes(input.kind)) {
      const surgeryId = (input.content as { surgeryId: string }).surgeryId;
      const surgery = await this.source.surgery(db, surgeryId);
      if (!surgery || surgery.encounterId !== v.id)
        throw Errors.validation([
          { field: 'content.surgeryId', code: 'not_found', message: 'Surgery not found on this visit.' },
        ]);
      if (!['scheduled', 'in_progress', 'completed'].includes(surgery.status))
        throw Errors.invalidTransition('Notes are written for a booked, running or completed surgery.');
      const [existing] = await db
        .select({ id: clinicalDocuments.id })
        .from(clinicalDocuments)
        .where(
          and(
            eq(clinicalDocuments.kind, input.kind),
            sql`${clinicalDocuments.content} ->> 'surgeryId' = ${surgeryId}`,
            inArray(clinicalDocuments.status, ['draft', 'final']),
          ),
        );
      if (existing)
        throw Errors.conflict(`This surgery already has an ${title.toLowerCase()}.`, {
          code: `${input.kind}_exists`,
          documentId: existing.id,
        });
      title = `${title} – ${surgery.number}`;
    } else if (input.kind === 'template_note') {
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
  async sign(db: Db, tenantId: string, id: string, version: number, input: SignClinicalDocumentInput = {}) {
    const { row } = await this.draft(db, id, version);
    let content = await this.checkContent(db, row.kind, row.templateVersionId, row.content, true, {
      tenantId,
      branchId: row.branchId,
    });
    let documentNumber: string | null = null;
    if (row.kind === 'prescription') {
      content = await this.prescriptionChecks(db, row, content as PrescriptionContent, input.allergyReason);
      documentNumber = (await this.numbers.issue(db, tenantId, 'prescription', row.branchId)).number;
    }
    const after = await this.write(db, row, {
      status: 'final',
      content,
      documentNumber,
      ...this.signature(content),
    });
    await this.record(db, tenantId, after, 'signed', {
      sha256: after.contentSha256,
      ...(documentNumber ? { documentNumber } : {}),
      ...((content as PrescriptionContent).allergyOverride ? { allergyOverride: true } : {}),
    });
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
    await this.sensitive.assertReadable(db, row);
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
    let content = await this.checkContent(db, row.kind, row.templateVersionId, input.content, true, {
      tenantId,
      branchId: row.branchId,
    });
    if (row.kind === 'prescription')
      content = await this.prescriptionChecks(db, row, content as PrescriptionContent, input.allergyReason);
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
        documentNumber: row.documentNumber,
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
    // R16-22: nobody adds to or voids a restricted record they have not opened.
    await this.sensitive.assertReadable(db, row);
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
    await this.sensitive.assertReadable(db, row);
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
