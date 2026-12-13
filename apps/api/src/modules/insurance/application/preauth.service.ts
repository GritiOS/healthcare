import { Injectable } from '@nestjs/common';
import {
  OPEN_ENCOUNTER_STATUSES,
  type CreatePreauthInput,
  type DecidePreauthInput,
  type EnhancePreauthInput,
  type InsuranceEvent,
  type InsuranceStepInput,
  type PreauthStatus,
  type Preauthorization,
  type PreauthSummary,
  type UpdatePreauthInput,
  type VisitCoverage,
  type VisitInsurance,
} from '@hms/contracts';
import { and, asc, desc, eq, inArray, SQL } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { CashDay } from '../../billing';
import { EncountersService } from '../../opd';
import {
  insuranceDocuments,
  PayerRow,
  payers,
  PreauthEventKind,
  preauthEvents,
  preauthorizations,
  PreauthRow,
} from '../infrastructure/schema';
import {
  actorId,
  InsuranceCoverage,
  InsuranceEncounter,
  InsuranceSource,
  iso,
  uniq,
} from './insurance-source';

const OPEN_VISIT: readonly string[] = OPEN_ENCOUNTER_STATUSES;
const rupees = (minor: number) => (minor / 100).toFixed(2);

export type PayerRef = { id: string; code: string; name: string; kind: PayerRow['kind'] };

/** Shared look-ups of the insurance module: branch access, visits, coverages, payers, events and documents. */
@Injectable()
export class InsuranceContext {
  constructor(
    private readonly access: AccessService,
    readonly source: InsuranceSource,
    private readonly cashDay: CashDay,
  ) {}

  async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain)
      throw Errors.validation([{ field: 'branchId', code: 'not_found', message: 'Branch not found.' }]);
    this.access.assert(permission, chain, 'Branch');
  }

  async can(db: Db, branchId: string, permission: string): Promise<boolean> {
    const chain = await this.access.chain(db, 'branch', branchId);
    return !!chain && this.access.covers(permission, chain);
  }

  async visit(db: Db, id: string, permission: string, field = 'encounterId'): Promise<InsuranceEncounter> {
    const e = await this.source.encounter(db, id);
    if (!e) throw Errors.validation([{ field, code: 'not_found', message: 'Visit not found.' }]);
    await this.assertBranch(db, e.branchId, permission);
    return e;
  }

  isOpen(e: { status: string }) {
    return OPEN_VISIT.includes(e.status);
  }

  /**
   * A coverage the visit can be billed to (R15-4): the patient's, active and valid today. With `needPayer`, it must be
   * linked to an active payer (pre-authorizations and claims, R15-3).
   */
  async coverage(
    db: Db,
    tenantId: string,
    e: InsuranceEncounter,
    coverageId: string,
    needPayer: boolean,
  ): Promise<{ coverage: InsuranceCoverage; payer: PayerRow | null }> {
    const coverage = (await this.source.coverages(db, [coverageId])).get(coverageId);
    const today = await this.cashDay.dateOf(db, tenantId, e.branchId);
    const problem = !coverage
      ? 'Coverage not found.'
      : coverage.patientId !== e.patientId
        ? 'This coverage belongs to another patient.'
        : !coverage.isActive ||
            (coverage.validFrom && coverage.validFrom > today) ||
            (coverage.validTo && coverage.validTo < today)
          ? 'This coverage is not active today.'
          : needPayer && !coverage.payerId
            ? 'Link this coverage to a payer first (patient record, coverage).'
            : null;
    if (problem) throw Errors.validation([{ field: 'coverageId', code: 'coverage', message: problem }]);
    let payer: PayerRow | null = null;
    if (coverage!.payerId) {
      payer = (await db.select().from(payers).where(eq(payers.id, coverage!.payerId)))[0] ?? null;
      if (needPayer && (!payer || !payer.isActive))
        throw Errors.validation([
          { field: 'coverageId', code: 'payer_inactive', message: 'The payer of this coverage is inactive.' },
        ]);
    }
    return { coverage: coverage!, payer: payer ?? null };
  }

  async payerRefs(db: Db, ids: string[]) {
    const rows = ids.length ? await db.select().from(payers).where(inArray(payers.id, ids)) : [];
    const byId = new Map(rows.map((p) => [p.id, p]));
    const tpaIds = uniq(rows.map((p) => p.tpaId));
    const tpas = tpaIds.length ? await db.select().from(payers).where(inArray(payers.id, tpaIds)) : [];
    const tpaName = new Map(tpas.map((t) => [t.id, t.name]));
    const out = new Map<string, { payer: PayerRef; tpa: { id: string; name: string } | null }>();
    for (const id of ids) {
      const p = byId.get(id);
      if (!p) continue;
      out.set(id, {
        payer: { id: p.id, code: p.code, name: p.name, kind: p.kind },
        tpa: p.tpaId ? { id: p.tpaId, name: tpaName.get(p.tpaId) ?? '' } : null,
      });
    }
    return out;
  }

  async events(
    db: Db,
    rows: {
      id: string;
      kind: string;
      status: string;
      amountMinor: number | null;
      payerReference: string | null;
      note: string | null;
      recordedAt: Date;
      recordedBy: string | null;
    }[],
  ): Promise<InsuranceEvent[]> {
    const users = await this.source.userNames(db, uniq(rows.map((r) => r.recordedBy)));
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      status: r.status,
      amountMinor: r.amountMinor,
      payerReference: r.payerReference,
      note: r.note,
      recordedAt: r.recordedAt.toISOString(),
      recordedBy: r.recordedBy ? { id: r.recordedBy, name: users.get(r.recordedBy) ?? '' } : null,
    }));
  }

  async documents(db: Db, where: SQL) {
    const rows = await db
      .select()
      .from(insuranceDocuments)
      .where(where)
      .orderBy(asc(insuranceDocuments.addedAt));
    const docs = await this.source.documents(
      db,
      rows.map((r) => r.documentId),
    );
    return rows.map((r) => ({
      id: r.id,
      documentId: r.documentId,
      title: docs.get(r.documentId)?.title ?? '',
      category: docs.get(r.documentId)?.category ?? '',
      addedAt: r.addedAt.toISOString(),
    }));
  }

  /** Links a patient document (IN-04) to a pre-authorization or a claim, once. */
  async linkDocument(
    db: Db,
    tenantId: string,
    patientId: string,
    target: { preauthId: string } | { claimId: string },
    documentId: string,
  ) {
    const doc = await this.source.document(db, documentId);
    if (!doc || doc.patient_id !== patientId || doc.status !== 'active')
      throw Errors.validation([
        { field: 'documentId', code: 'not_found', message: 'No active document of this patient.' },
      ]);
    const existing = await db
      .select({ id: insuranceDocuments.id })
      .from(insuranceDocuments)
      .where(
        and(
          eq(insuranceDocuments.documentId, documentId),
          'preauthId' in target
            ? eq(insuranceDocuments.preauthId, target.preauthId)
            : eq(insuranceDocuments.claimId, target.claimId),
        ),
      );
    if (existing.length) throw Errors.conflict('This document is already attached.', { code: 'duplicate' });
    await db.insert(insuranceDocuments).values({
      id: newId(),
      tenantId,
      patientId,
      preauthId: 'preauthId' in target ? target.preauthId : null,
      claimId: 'claimId' in target ? target.claimId : null,
      documentId,
      addedBy: actorId(),
    });
  }
}

/**
 * Pre-authorizations (R15-5) and the payer of a visit (R15-4). Events are insert-only; rejected and cancelled
 * pre-authorizations are final (IN-01). Enhancements are further requests on the same pre-authorization.
 */
@Injectable()
export class PreauthService {
  constructor(
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly encounters: EncountersService,
    private readonly ctx: InsuranceContext,
  ) {}

  private async summaries(db: Db, rows: PreauthRow[]): Promise<PreauthSummary[]> {
    const [visits, patients, coverages, payerRefs] = await Promise.all([
      this.ctx.source.encounters(db, uniq(rows.map((r) => r.encounterId))),
      this.ctx.source.patients(db, uniq(rows.map((r) => r.patientId))),
      this.ctx.source.coverages(db, uniq(rows.map((r) => r.coverageId))),
      this.ctx.payerRefs(db, uniq(rows.map((r) => r.payerId))),
    ]);
    return rows.map((r) => {
      const c = coverages.get(r.coverageId);
      const p = payerRefs.get(r.payerId);
      return {
        id: r.id,
        number: r.number,
        branchId: r.branchId,
        encounter: visits.get(r.encounterId) ?? { id: r.encounterId, number: '', type: '', status: '' },
        patient: patients.get(r.patientId) ?? { id: r.patientId, name: '', uhid: '' },
        coverage: {
          id: r.coverageId,
          planName: c?.planName ?? null,
          policyNumber: c?.policyNumber ?? null,
          memberId: c?.memberId ?? null,
        },
        payer: p?.payer ?? { id: r.payerId, code: '', name: '', kind: 'insurer' },
        tpa: p?.tpa ?? null,
        status: r.status,
        requestedMinor: r.requestedMinor,
        approvedMinor: r.approvedMinor,
        enhancements: r.enhancements,
        diagnosis: r.diagnosis,
        treatment: r.treatment,
        expectedDays: r.expectedDays,
        payerReference: r.payerReference,
        submittedAt: iso(r.submittedAt),
        decidedAt: iso(r.decidedAt),
        cancelReason: r.cancelReason,
        createdAt: r.createdAt.toISOString(),
        version: r.version,
      };
    });
  }

  private async detail(db: Db, row: PreauthRow): Promise<Preauthorization> {
    const [summary] = await this.summaries(db, [row]);
    const [events, documents] = await Promise.all([
      db
        .select()
        .from(preauthEvents)
        .where(eq(preauthEvents.preauthId, row.id))
        .orderBy(asc(preauthEvents.recordedAt)),
      this.ctx.documents(db, eq(insuranceDocuments.preauthId, row.id)),
    ]);
    return { ...summary!, events: await this.ctx.events(db, events), documents };
  }

  async list(
    db: Db,
    q: { branchId: string; status?: PreauthStatus; payerId?: string; encounterId?: string },
  ) {
    await this.ctx.assertBranch(db, q.branchId, 'insurance:view');
    const where: SQL[] = [eq(preauthorizations.branchId, q.branchId)];
    if (q.status) where.push(eq(preauthorizations.status, q.status));
    if (q.payerId) where.push(eq(preauthorizations.payerId, q.payerId));
    if (q.encounterId) where.push(eq(preauthorizations.encounterId, q.encounterId));
    const rows = await db
      .select()
      .from(preauthorizations)
      .where(and(...where))
      .orderBy(desc(preauthorizations.createdAt))
      .limit(500);
    return { data: await this.summaries(db, rows) };
  }

  private async load(db: Db, id: string, permission: string, lock = false): Promise<PreauthRow> {
    const q = db.select().from(preauthorizations).where(eq(preauthorizations.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Pre-authorization');
    await this.ctx.assertBranch(db, row.branchId, permission);
    return row;
  }

  async get(db: Db, id: string) {
    return this.detail(db, await this.load(db, id, 'insurance:view'));
  }

  private async event(
    db: Db,
    tenantId: string,
    row: PreauthRow,
    kind: PreauthEventKind,
    extra: { amountMinor?: number | null; payerReference?: string | null; note?: string | null } = {},
  ) {
    await db.insert(preauthEvents).values({
      id: newId(),
      tenantId,
      preauthId: row.id,
      kind,
      status: row.status,
      amountMinor: extra.amountMinor ?? null,
      payerReference: extra.payerReference ?? null,
      note: extra.note || null,
      recordedBy: actorId(),
    });
    await this.audit.record(db, {
      tenantId,
      action: `preauthorization.${kind}`,
      resourceType: 'preauthorization',
      resourceId: row.id,
      branchId: row.branchId,
      changes: {
        number: row.number,
        status: row.status,
        ...(extra.amountMinor != null ? { amountMinor: extra.amountMinor } : {}),
      },
    });
  }

  private async save(db: Db, row: PreauthRow, version: number, patch: Partial<PreauthRow>) {
    if (row.version !== version) throw Errors.versionMismatch();
    const [after] = await db
      .update(preauthorizations)
      .set({ ...patch, version: version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(preauthorizations.id, row.id), eq(preauthorizations.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    return after;
  }

  async create(db: Db, tenantId: string, input: CreatePreauthInput): Promise<Preauthorization> {
    const e = await this.ctx.visit(db, input.encounterId, 'preauth:manage');
    if (!this.ctx.isOpen(e)) throw Errors.invalidTransition('This visit is closed.');
    const { payer } = await this.ctx.coverage(db, tenantId, e, input.coverageId, true);
    const { number } = await this.numbers.issue(db, tenantId, 'preauth', e.branchId);
    const [row] = await db
      .insert(preauthorizations)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: e.hospitalId,
        branchId: e.branchId,
        encounterId: e.id,
        patientId: e.patientId,
        coverageId: input.coverageId,
        payerId: payer!.id,
        requestedMinor: input.requestedMinor,
        diagnosis: input.diagnosis,
        treatment: input.treatment,
        expectedDays: input.expectedDays,
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    await this.event(db, tenantId, row!, 'created', { amountMinor: input.requestedMinor });
    return this.detail(db, row!);
  }

  async update(db: Db, tenantId: string, id: string, version: number, input: UpdatePreauthInput) {
    const row = await this.load(db, id, 'preauth:manage', true);
    if (row.status !== 'draft') throw Errors.invalidTransition('Only a draft can be changed.');
    const after = await this.save(db, row, version, input);
    await this.event(db, tenantId, after, 'updated', { amountMinor: input.requestedMinor ?? null });
    return this.detail(db, after);
  }

  /** Sends the draft, or the answer to the payer's query (R15-5). */
  async submit(db: Db, tenantId: string, id: string, version: number, input: InsuranceStepInput) {
    const row = await this.load(db, id, 'preauth:manage', true);
    if (row.status !== 'draft' && row.status !== 'query')
      throw Errors.invalidTransition('Only a draft or a query can be submitted.');
    const answered = row.status === 'query';
    const after = await this.save(db, row, version, {
      status: 'submitted',
      submittedAt: row.submittedAt ?? new Date(),
      payerReference: input.payerReference ?? row.payerReference,
    });
    await this.event(db, tenantId, after, answered ? 'query_answered' : 'submitted', input);
    return this.detail(db, after);
  }

  async query(db: Db, tenantId: string, id: string, version: number, note: string) {
    const row = await this.load(db, id, 'preauth:manage', true);
    if (row.status !== 'submitted')
      throw Errors.invalidTransition('Only a submitted request can be queried.');
    const after = await this.save(db, row, version, { status: 'query' });
    await this.event(db, tenantId, after, 'query', { note });
    return this.detail(db, after);
  }

  /**
   * The payer's decision on the open request: the amount approved now, added to the approved total. Nothing approved
   * on the first request rejects it (final); an enhancement approved for nothing leaves the earlier approval.
   */
  async decide(db: Db, tenantId: string, id: string, version: number, input: DecidePreauthInput) {
    const row = await this.load(db, id, 'preauth:manage', true);
    if (row.status !== 'submitted')
      throw Errors.invalidTransition('Only a submitted request can be decided.');
    const open = row.requestedMinor - row.approvedMinor;
    if (input.approvedMinor > open)
      throw Errors.validation([
        {
          field: 'approvedMinor',
          code: 'over_request',
          message: `The open request is ${rupees(open)}. Record an enhancement for more.`,
        },
      ]);
    const approved = row.approvedMinor + input.approvedMinor;
    const status: PreauthStatus =
      approved === 0 ? 'rejected' : approved >= row.requestedMinor ? 'approved' : 'partially_approved';
    const after = await this.save(db, row, version, {
      status,
      approvedMinor: approved,
      decidedAt: new Date(),
      payerReference: input.payerReference ?? row.payerReference,
    });
    await this.event(db, tenantId, after, 'decided', {
      amountMinor: input.approvedMinor,
      payerReference: input.payerReference,
      note: input.note,
    });
    return this.detail(db, after);
  }

  /** A further request on an approved pre-authorization while the visit is open (R15-5). */
  async enhance(db: Db, tenantId: string, id: string, version: number, input: EnhancePreauthInput) {
    const row = await this.load(db, id, 'preauth:manage', true);
    if (row.status !== 'approved' && row.status !== 'partially_approved')
      throw Errors.invalidTransition('Only an approved pre-authorization can be enhanced.');
    const e = await this.ctx.source.encounter(db, row.encounterId);
    if (!e || !this.ctx.isOpen(e)) throw Errors.invalidTransition('This visit is closed.');
    const after = await this.save(db, row, version, {
      status: 'submitted',
      requestedMinor: row.requestedMinor + input.amountMinor,
      enhancements: row.enhancements + 1,
    });
    await this.event(db, tenantId, after, 'enhancement', {
      amountMinor: input.amountMinor,
      note: input.note,
    });
    return this.detail(db, after);
  }

  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const row = await this.load(db, id, 'preauth:manage', true);
    if (!['draft', 'submitted', 'query'].includes(row.status) || row.approvedMinor > 0)
      throw Errors.invalidTransition('Only a request without an approval can be cancelled.');
    const after = await this.save(db, row, version, { status: 'cancelled', cancelReason: reason });
    await this.event(db, tenantId, after, 'cancelled', { note: reason });
    return this.detail(db, after);
  }

  async attach(db: Db, tenantId: string, id: string, documentId: string) {
    const row = await this.load(db, id, 'preauth:manage');
    if (row.status === 'cancelled') throw Errors.invalidTransition('This pre-authorization is cancelled.');
    await this.ctx.linkDocument(db, tenantId, row.patientId, { preauthId: row.id }, documentId);
    return this.detail(db, row);
  }

  // ------------------------------------------------------------------------------------------------ visit (R15-4)
  private visitCoverage(
    c: InsuranceCoverage,
    refs: Map<string, { payer: PayerRef; tpa: { id: string; name: string } | null }>,
  ): VisitCoverage {
    return {
      id: c.id,
      planName: c.planName,
      policyNumber: c.policyNumber,
      memberId: c.memberId,
      payerName: c.payerName,
      payer: c.payerId ? (refs.get(c.payerId)?.payer ?? null) : null,
      validFrom: c.validFrom,
      validTo: c.validTo,
    };
  }

  /** The payer, coverages, cap, pre-authorizations and claims of a visit. */
  async visitInsurance(
    db: Db,
    id: string,
    claims: (db: Db, encounterId: string) => Promise<VisitInsurance['claims']>,
    cap: (
      db: Db,
      encounterId: string,
      coverageId: string,
    ) => Promise<Omit<NonNullable<VisitInsurance['cap']>, 'coverageId'> | null>,
  ): Promise<VisitInsurance> {
    const e = await this.ctx.visit(db, id, 'insurance:view', 'id');
    const active = await this.ctx.source.patientCoverages(db, e.patientId);
    const current =
      e.payerCoverageId &&
      ((await this.ctx.source.coverages(db, [e.payerCoverageId])).get(e.payerCoverageId) ?? null);
    const all = [...active, ...(current && !active.some((c) => c.id === current.id) ? [current] : [])];
    const refs = await this.ctx.payerRefs(db, uniq(all.map((c) => c.payerId)));
    const rows = await db
      .select()
      .from(preauthorizations)
      .where(eq(preauthorizations.encounterId, e.id))
      .orderBy(asc(preauthorizations.createdAt));
    const capped = e.payerCoverageId ? await cap(db, e.id, e.payerCoverageId) : null;
    return {
      encounterId: e.id,
      encounterStatus: e.status,
      payer: current ? this.visitCoverage(current, refs) : null,
      coverages: active.map((c) => this.visitCoverage(c, refs)),
      cap: capped ? { coverageId: e.payerCoverageId!, ...capped } : null,
      preauthorizations: await this.summaries(db, rows),
      claims: await claims(db, e.id),
      version: e.version,
    };
  }

  /** Sets, changes or clears the coverage a visit is billed to, with a reason, while it is open (R15-4). */
  async setVisitPayer(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    coverageId: string | null,
    reason: string,
  ) {
    const e = await this.ctx.visit(db, id, 'preauth:manage', 'id');
    if (coverageId) await this.ctx.coverage(db, tenantId, e, coverageId, false);
    const row = await this.encounters.load(db, id, 'preauth:manage');
    await this.encounters.setPayer(db, tenantId, row, version, coverageId, reason);
  }
}
