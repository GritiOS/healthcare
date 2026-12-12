import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import {
  deltaCheck,
  type InvestigationDefinitionBody,
  type InvestigationKind,
  type InvestigationResult,
  isCriticalFlag,
  labFlag,
  type LabResultValue,
  pickRange,
  rangeText,
  type ResultContent,
  type ResultForm,
  type ResultInput,
} from '@hms/contracts';
import { and, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { ENV, Env } from '../../../platform/config';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { NotificationRow, NotificationService, NotificationTemplates } from '../../../platform/notifications';
import { SettingsService } from '../../../platform/settings';
import { OrdersService, ServiceOrderRow } from '../../orders';
import { investigationResults, ResultRow, resultAcknowledgements } from '../infrastructure/schema';
import { DefinitionsService } from './definitions.service';
import { ageDays, ageText, DiagnosticsSource, PatientInfo } from './diagnostics-source';
import { ProcessingService } from './processing.service';

type FieldProblem = { field: string; code: string; message: string };
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const CRITICAL_TEMPLATE = 'result.critical';
const RELEASED = ['final', 'superseded'] as const;

/** Permissions of the department that works on a result (R12-5, RD-02). */
const WORK = {
  lab: { enter: 'lab:process', release: 'lab_result:verify' },
  radiology: { enter: 'radiology_report:write', release: 'radiology_report:write' },
} as const;
/** Department staff see every version; others see released versions with `result:view` (RS-01). */
const DEPARTMENT = {
  lab: ['lab:process', 'lab_result:verify'],
  radiology: ['radiology_report:write', 'radiology:perform'],
} as const;

/** Canonical JSON for the content hash: keys sorted at every level. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

/**
 * Results (R12-5 to R12-8): one version in work and one released version per order. Lab results are entered,
 * submitted and verified; radiology reports are written and finalized by the radiologist. A released version never
 * changes (LB-04): a correction is a new version with a reason that replaces it when verified.
 */
@Injectable()
export class ResultsService implements OnModuleInit {
  constructor(
    private readonly orders: OrdersService,
    private readonly processing: ProcessingService,
    private readonly definitions: DefinitionsService,
    private readonly source: DiagnosticsSource,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplates,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.templates.register(CRITICAL_TEMPLATE, (db, n) => this.renderCritical(db, n));
  }

  // ------------------------------------------------------------------------------------------------ reading
  async describe(db: Db, rows: ResultRow[]): Promise<InvestigationResult[]> {
    if (!rows.length) return [];
    const [acks, orderRows, defs] = await Promise.all([
      db
        .select()
        .from(resultAcknowledgements)
        .where(
          inArray(
            resultAcknowledgements.resultId,
            rows.map((r) => r.id),
          ),
        ),
      Promise.all([...new Set(rows.map((r) => r.orderId))].map((id) => this.orders.load(db, id))),
      Promise.all(
        [...new Set(rows.map((r) => r.definitionVersionId).filter((x): x is string => !!x))].map((id) =>
          this.definitions.byId(db, id),
        ),
      ),
    ]);
    const names = await this.source.names(db, [
      ...new Set(
        [...rows.flatMap((r) => [r.enteredBy, r.verifiedBy]), ...acks.map((a) => a.acknowledgedBy)].filter(
          (x): x is string => !!x,
        ),
      ),
    ]);
    const ref = (id: string | null) => (id ? { id, name: names.get(id) ?? '' } : null);
    return rows.map((r) => {
      const o = orderRows.find((x) => x.id === r.orderId)!;
      const a = acks.find((x) => x.resultId === r.id);
      return {
        id: r.id,
        orderId: r.orderId,
        orderNumber: o.number,
        serviceName: o.serviceName,
        encounterId: r.encounterId,
        patientId: r.patientId,
        kind: r.kind,
        versionNumber: r.versionNumber,
        status: r.status,
        content: r.content,
        hasAbnormal: r.hasAbnormal,
        hasCritical: r.hasCritical,
        correctionReason: r.correctionReason,
        definitionNumber: defs.find((d) => d?.id === r.definitionVersionId)?.number ?? null,
        enteredBy: ref(r.enteredBy),
        enteredAt: r.enteredAt?.toISOString() ?? null,
        verifiedBy: ref(r.verifiedBy),
        verifiedAt: r.verifiedAt?.toISOString() ?? null,
        contentHash: r.contentHash,
        acknowledgement: a
          ? { by: ref(a.acknowledgedBy)!, at: a.acknowledgedAt.toISOString(), note: a.note }
          : null,
        version: r.version,
      };
    });
  }

  /** Whether the caller works in the order's department (sees drafts) at the visit. */
  private async isDepartment(db: Db, row: ServiceOrderRow) {
    const kind = row.serviceKind as InvestigationKind;
    for (const p of DEPARTMENT[kind]) {
      try {
        await this.orders.visit(db, row.encounterId, p);
        return true;
      } catch {
        // not held here
      }
    }
    return false;
  }

  private async load(db: Db, id: string) {
    const [row] = await db.select().from(investigationResults).where(eq(investigationResults.id, id));
    if (!row) throw Errors.notFound('Result');
    return row;
  }

  /** Released versions of an order, or every version for the department. */
  private async versionsOf(db: Db, order: ServiceOrderRow, all: boolean) {
    return db
      .select()
      .from(investigationResults)
      .where(
        and(
          eq(investigationResults.orderId, order.id),
          all ? undefined : inArray(investigationResults.status, [...RELEASED]),
        ),
      )
      .orderBy(desc(investigationResults.versionNumber));
  }

  /** Previous released numeric values of the patient per parameter, before this order (R12-6). */
  private async previousValues(db: Db, patientId: string, orderId: string) {
    const r = await db.execute<{ code: string; value: number; at: Date }>(
      sql`SELECT DISTINCT ON (v->>'code') v->>'code' AS code, (v->>'value')::numeric::float8 AS value, r.verified_at AS at
            FROM app.investigation_results r, jsonb_array_elements(r.content->'values') v
           WHERE r.patient_id = ${patientId}::uuid AND r.kind = 'lab' AND r.status = 'final'
             AND r.order_id <> ${orderId}::uuid AND jsonb_typeof(v->'value') = 'number'
           ORDER BY v->>'code', r.verified_at DESC`,
    );
    return Object.fromEntries(
      r.rows.map((x) => [x.code, { value: Number(x.value), at: new Date(x.at).toISOString() }]),
    ) as Record<string, { value: number; at: string }>;
  }

  /** The definition a result uses: the one stored on the version in work, else the published one (R12-2). */
  private async definitionFor(db: Db, order: ServiceOrderRow, working?: ResultRow) {
    if (working?.definitionVersionId) {
      const d = await this.definitions.byId(db, working.definitionVersionId);
      if (d) return { id: d.id, number: d.number, definition: d.definition };
    }
    const service = (await this.source.services(db, [order.serviceId])).get(order.serviceId)!;
    return this.definitions.current(db, service);
  }

  private async specimenDate(db: Db, order: ServiceOrderRow): Promise<Date> {
    if (!order.specimenId) return order.orderedAt;
    const r = await db.execute<{ collected_at: Date }>(
      sql`SELECT collected_at FROM app.lab_specimens WHERE id = ${order.specimenId}::uuid`,
    );
    return r.rows[0] ? new Date(r.rows[0].collected_at) : order.orderedAt;
  }

  /** The entry form: definition, patient, previous values and the versions the caller may see. */
  async form(db: Db, orderId: string): Promise<ResultForm> {
    const order = await this.orders.load(db, orderId);
    if (order.serviceKind === 'procedure') throw Errors.notFound('Order');
    await this.orders.visit(db, order.encounterId, 'order:view');
    const department = await this.isDepartment(db, order);
    if (!department) await this.orders.visit(db, order.encounterId, 'result:view');
    const versions = await this.versionsOf(db, order, department);
    const working = versions.find((v) => v.status === 'draft' || v.status === 'entered');
    const [def, patient, previous, [described], when] = await Promise.all([
      this.definitionFor(db, order, working),
      this.source.patient(db, order.patientId),
      order.serviceKind === 'lab' ? this.previousValues(db, order.patientId, order.id) : Promise.resolve({}),
      this.orders.describe(db, [order]),
      this.specimenDate(db, order),
    ]);
    const p = patient!;
    return {
      order: described!,
      patient: {
        id: p.id,
        uhid: p.uhid,
        name: p.name,
        sex: p.sex,
        ageText: ageText(p.birthDate, p.birthDateEstimated),
      },
      definition: def.definition,
      definitionNumber: def.number,
      ageDays: ageDays(p.birthDate, when),
      previous,
      versions: await this.describe(db, versions),
    };
  }

  /** Released results of an order (all versions, newest first). */
  async forOrder(db: Db, tenantId: string, orderId: string) {
    const order = await this.orders.load(db, orderId);
    const visit = await this.orders.visit(db, order.encounterId, 'result:view');
    const rows = await this.versionsOf(db, order, false);
    await this.audit.record(db, {
      tenantId,
      action: 'result.viewed',
      resourceType: 'service_order',
      resourceId: orderId,
      branchId: visit.branchId,
    });
    return { data: await this.describe(db, rows) };
  }

  /** Current released results of a visit (RS-01). */
  async forVisit(db: Db, tenantId: string, encounterId: string) {
    const visit = await this.orders.visit(db, encounterId, 'result:view');
    const rows = await db
      .select()
      .from(investigationResults)
      .where(and(eq(investigationResults.encounterId, encounterId), eq(investigationResults.status, 'final')))
      .orderBy(investigationResults.verifiedAt);
    await this.audit.record(db, {
      tenantId,
      action: 'result.listed',
      resourceType: 'encounter',
      resourceId: encounterId,
      branchId: visit.branchId,
    });
    return { data: await this.describe(db, rows) };
  }

  /** Current released results of a patient across visits the caller may read. */
  async forPatient(
    db: Db,
    tenantId: string,
    patientId: string,
    q: { kind?: InvestigationKind; limit: number },
  ) {
    const filter = await this.access.listFilter(db, 'result:view');
    if (!filter.all && !filter.branchIds.size && !filter.hospitalIds.size && !filter.departmentIds.size)
      throw Errors.permissionDenied();
    const list = (ids: Set<string>) =>
      sql.join(
        [...ids, '00000000-0000-0000-0000-000000000000'].map((x) => sql`${x}::uuid`),
        sql`, `,
      );
    const rows = await db
      .select()
      .from(investigationResults)
      .where(
        and(
          eq(investigationResults.patientId, patientId),
          eq(investigationResults.status, 'final'),
          q.kind ? eq(investigationResults.kind, q.kind) : undefined,
          filter.all
            ? undefined
            : sql`(${investigationResults.branchId} IN (${list(filter.branchIds)})
                   OR ${investigationResults.hospitalId} IN (${list(filter.hospitalIds)})
                   OR ${investigationResults.encounterId} IN (SELECT id FROM app.encounters
                        WHERE department_id IN (${list(filter.departmentIds)})))`,
        ),
      )
      .orderBy(desc(investigationResults.verifiedAt))
      .limit(q.limit);
    await this.audit.record(db, {
      tenantId,
      action: 'result.listed',
      resourceType: 'patient',
      resourceId: patientId,
    });
    return { data: await this.describe(db, rows) };
  }

  /** Critical results of my orders not yet acknowledged (R12-7). */
  async criticalForMe(db: Db) {
    const me = actorId();
    if (!me) return { data: [] };
    const rows = await db
      .select({ r: investigationResults })
      .from(investigationResults)
      .leftJoin(resultAcknowledgements, eq(resultAcknowledgements.resultId, investigationResults.id))
      .where(
        and(
          eq(investigationResults.status, 'final'),
          eq(investigationResults.hasCritical, true),
          isNull(resultAcknowledgements.id),
          sql`${investigationResults.orderId} IN (SELECT id FROM app.service_orders WHERE advised_by = ${me}::uuid)`,
        ),
      )
      .orderBy(desc(investigationResults.verifiedAt))
      .limit(100);
    return {
      data: await this.describe(
        db,
        rows.map((x) => x.r),
      ),
    };
  }

  // ------------------------------------------------------------------------------------------------ content
  /** Checks the input against the definition and computes the stored content with flags (LB-02, R12-6). */
  private compute(
    def: InvestigationDefinitionBody,
    input: ResultInput,
    patient: PatientInfo,
    age: number | null,
    previous: Record<string, { value: number; at: string }>,
  ): { content: ResultContent; hasAbnormal: boolean; hasCritical: boolean } {
    const problems: FieldProblem[] = [];
    if (def.kind !== input.kind)
      throw Errors.validation([
        { field: 'content.kind', code: 'kind_mismatch', message: `Enter a ${def.kind} result.` },
      ]);
    if (def.kind === 'radiology' && input.kind === 'radiology') {
      const keys = new Set(def.sections.map((s) => s.key));
      input.sections.forEach((s, i) => {
        if (!keys.has(s.key))
          problems.push({ field: `content.sections.${i}.key`, code: 'unknown', message: 'Unknown section.' });
      });
      if (problems.length) throw Errors.validation(problems);
      return {
        content: {
          kind: 'radiology',
          sections: def.sections.map((s) => ({
            key: s.key,
            label: s.label,
            text: input.sections.find((x) => x.key === s.key)?.text ?? '',
          })),
          impression: input.impression,
          imageLink: input.imageLink ?? null,
        },
        hasAbnormal: false,
        hasCritical: false,
      };
    }
    if (def.kind !== 'lab' || input.kind !== 'lab') throw new Error('unreachable');
    const byCode = new Map(def.parameters.map((p) => [p.code, p]));
    input.values.forEach((v, i) => {
      const p = byCode.get(v.code);
      const field = `content.values.${i}.value`;
      if (!p)
        return problems.push({
          field: `content.values.${i}.code`,
          code: 'unknown',
          message: 'Unknown parameter.',
        });
      if (v.value === null || v.value === '') return;
      if (p.type === 'numeric') {
        if (typeof v.value !== 'number')
          return problems.push({ field, code: 'not_number', message: `${p.name}: enter a number.` });
        if (p.decimals !== undefined && Math.round(v.value * 10 ** p.decimals) !== v.value * 10 ** p.decimals)
          problems.push({ field, code: 'decimals', message: `${p.name}: at most ${p.decimals} decimals.` });
      } else if (typeof v.value !== 'string') {
        problems.push({ field, code: 'not_text', message: `${p.name}: enter text.` });
      } else if (p.type === 'choice' && !p.choices!.includes(v.value)) {
        problems.push({
          field,
          code: 'not_a_choice',
          message: `${p.name}: choose one of the listed values.`,
        });
      }
    });
    if (problems.length) throw Errors.validation(problems);
    const values: LabResultValue[] = def.parameters.map((p) => {
      const v = input.values.find((x) => x.code === p.code);
      const value = v?.value === '' ? null : (v?.value ?? null);
      const range = pickRange(p.ranges, patient.sex, age);
      const flag = labFlag(p, value, range);
      const prev = previous[p.code];
      const change = deltaCheck(p, value, prev?.value ?? null);
      return {
        code: p.code,
        name: p.name,
        type: p.type,
        unit: p.unit ?? null,
        value,
        display:
          value === null
            ? ''
            : typeof value === 'number' && p.decimals !== undefined
              ? value.toFixed(p.decimals)
              : String(value),
        range: rangeText(range),
        flag,
        delta:
          change !== null && prev
            ? { previous: prev.value, previousAt: prev.at, changePercent: change }
            : null,
        comment: v?.comment ?? null,
      };
    });
    return {
      content: {
        kind: 'lab',
        sampleType: def.sampleType,
        method: def.method ?? null,
        values,
        comment: input.comment ?? null,
      },
      hasAbnormal: values.some((v) => v.flag !== null || v.delta !== null),
      hasCritical: values.some((v) => isCriticalFlag(v.flag)),
    };
  }

  private async computeFor(db: Db, order: ServiceOrderRow, input: ResultInput, working?: ResultRow) {
    const [def, patient, previous, when] = await Promise.all([
      this.definitionFor(db, order, working),
      this.source.patient(db, order.patientId),
      order.serviceKind === 'lab' ? this.previousValues(db, order.patientId, order.id) : Promise.resolve({}),
      this.specimenDate(db, order),
    ]);
    return {
      def,
      ...this.compute(def.definition, input, patient!, ageDays(patient!.birthDate, when), previous),
    };
  }

  // ------------------------------------------------------------------------------------------------ writing
  /** Starts the result of an order, or a correction of its released result (R12-8). */
  async create(
    db: Db,
    tenantId: string,
    kind: InvestigationKind,
    orderId: string,
    input: ResultInput,
    reason?: string,
  ) {
    const { row: order } = await this.processing.order(db, orderId, WORK[kind].enter, kind);
    await this.processing.assertModule(db, tenantId, kind);
    const existing = await this.versionsOf(db, order, true);
    if (existing.some((v) => v.status === 'draft' || v.status === 'entered'))
      throw Errors.conflict('A version of this result is already being entered.', { code: 'result_exists' });
    const released = existing.find((v) => v.status === 'final');
    if (released) {
      if (!reason)
        throw Errors.validation([
          { field: 'reason', code: 'required', message: 'Give the reason for the correction.' },
        ]);
    } else {
      if (reason)
        throw Errors.validation([
          { field: 'reason', code: 'not_correction', message: 'Only corrections take a reason.' },
        ]);
      const ready = kind === 'lab' ? ['received', 'in_progress'] : ['in_progress'];
      if (!ready.includes(order.status))
        throw Errors.invalidTransition(
          kind === 'lab'
            ? 'Receive the sample before entering results.'
            : 'Start the exam before writing the report.',
        );
    }
    const c = await this.computeFor(db, order, input);
    const [{ n }] = (await db
      .select({ n: max(investigationResults.versionNumber) })
      .from(investigationResults)
      .where(eq(investigationResults.orderId, orderId))) as [{ n: number | null }];
    const actor = actorId();
    const [row] = await db
      .insert(investigationResults)
      .values({
        id: newId(),
        tenantId,
        orderId,
        hospitalId: order.hospitalId,
        branchId: order.branchId,
        encounterId: order.encounterId,
        patientId: order.patientId,
        kind,
        versionNumber: (n ?? 0) + 1,
        definitionVersionId: c.def.id,
        content: c.content,
        hasAbnormal: c.hasAbnormal,
        hasCritical: c.hasCritical,
        previousId: released?.id ?? null,
        correctionReason: released ? reason! : null,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    if (!released && order.status === 'received')
      await this.orders.advance(db, order, { status: 'in_progress', startedAt: new Date() });
    await this.audit.record(db, {
      tenantId,
      action: released ? 'result.correction_started' : 'result.started',
      resourceType: 'service_order',
      resourceId: orderId,
      branchId: order.branchId,
      reason,
      changes: { number: order.number, versionNumber: row!.versionNumber },
    });
    return (await this.describe(db, [row!]))[0]!;
  }

  private async working(db: Db, id: string, kind: InvestigationKind, permission: string, version: number) {
    const row = await this.load(db, id);
    if (row.kind !== kind) throw Errors.notFound('Result');
    const { row: order } = await this.processing.order(db, row.orderId, permission, kind);
    if (row.status !== 'draft' && row.status !== 'entered')
      throw Errors.invalidTransition('A released result cannot be changed. Start a correction.');
    if (row.version !== version) throw Errors.versionMismatch();
    return { row, order };
  }

  /** Saving an entered (submitted) lab result returns it to draft (it must be submitted again). */
  async update(
    db: Db,
    tenantId: string,
    kind: InvestigationKind,
    id: string,
    version: number,
    input: ResultInput,
  ) {
    const { row, order } = await this.working(db, id, kind, WORK[kind].enter, version);
    await this.processing.assertModule(db, tenantId, kind);
    const c = await this.computeFor(db, order, input, row);
    const [after] = await db
      .update(investigationResults)
      .set({
        content: c.content,
        hasAbnormal: c.hasAbnormal,
        hasCritical: c.hasCritical,
        status: 'draft',
        enteredBy: null,
        enteredAt: null,
        version: row.version + 1,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(investigationResults.id, id), eq(investigationResults.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    if (order.status === 'resulted') await this.orders.advance(db, order, { status: 'in_progress' });
    await this.audit.record(db, {
      tenantId,
      action: 'result.saved',
      resourceType: 'service_order',
      resourceId: order.id,
      branchId: order.branchId,
      changes: { number: order.number, versionNumber: row.versionNumber },
    });
    return (await this.describe(db, [after]))[0]!;
  }

  private assertComplete(content: ResultContent) {
    if (content.kind === 'lab' && !content.values.some((v) => v.value !== null))
      throw Errors.validation([
        { field: 'content.values', code: 'empty', message: 'Enter at least one value.' },
      ]);
    if (content.kind === 'radiology' && !content.impression.trim())
      throw Errors.validation([
        { field: 'content.impression', code: 'required', message: 'Write the impression.' },
      ]);
  }

  /** Lab: the technician hands the result over for verification (order *resulted*). */
  async submit(db: Db, tenantId: string, id: string, version: number) {
    const { row, order } = await this.working(db, id, 'lab', WORK.lab.enter, version);
    if (row.status !== 'draft') throw Errors.invalidTransition('This result is already submitted.');
    this.assertComplete(row.content);
    const now = new Date();
    const [after] = await db
      .update(investigationResults)
      .set({
        status: 'entered',
        enteredBy: actorId(),
        enteredAt: now,
        version: row.version + 1,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(and(eq(investigationResults.id, id), eq(investigationResults.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    if (order.status === 'in_progress') await this.orders.advance(db, order, { status: 'resulted' });
    await this.audit.record(db, {
      tenantId,
      action: 'result.submitted',
      resourceType: 'service_order',
      resourceId: order.id,
      branchId: order.branchId,
      changes: { number: order.number, versionNumber: row.versionNumber },
    });
    return (await this.describe(db, [after]))[0]!;
  }

  /**
   * Release (LB-03, RD-02): lab results are verified by a holder of `lab_result:verify` after submission; radiology
   * reports are finalized by their radiologist. The previous released version, if any, becomes superseded.
   */
  async release(db: Db, tenantId: string, kind: InvestigationKind, id: string, version: number) {
    const { row, order } = await this.working(db, id, kind, WORK[kind].release, version);
    if (kind === 'lab' && row.status !== 'entered')
      throw Errors.invalidTransition('Submit the result before verifying it.');
    this.assertComplete(row.content);
    const actor = actorId()!;
    if (kind === 'lab' && row.enteredBy === actor) {
      const allowed = await this.settings.value<boolean>(db, tenantId, 'lab.allowSelfVerification', {
        scopeType: 'branch',
        scopeId: order.branchId,
      });
      if (!allowed)
        throw Errors.conflict('Another person must verify a result you entered.', {
          code: 'self_verification',
        });
    }
    const now = new Date();
    if (row.previousId)
      await db
        .update(investigationResults)
        .set({ status: 'superseded', supersededAt: now, updatedAt: now, updatedBy: actor })
        .where(and(eq(investigationResults.id, row.previousId), eq(investigationResults.status, 'final')));
    const hash = createHash('sha256')
      .update(canonical({ orderId: order.id, versionNumber: row.versionNumber, content: row.content }))
      .digest('hex');
    const [after] = await db
      .update(investigationResults)
      .set({
        status: 'final',
        enteredBy: row.enteredBy ?? actor,
        enteredAt: row.enteredAt ?? now,
        verifiedBy: actor,
        verifiedAt: now,
        contentHash: hash,
        version: row.version + 1,
        updatedAt: now,
        updatedBy: actor,
      })
      .where(and(eq(investigationResults.id, id), eq(investigationResults.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.orders.advance(db, order, { status: 'reported', reportedAt: order.reportedAt ?? now });
    await this.audit.record(db, {
      tenantId,
      action: row.previousId ? 'result.corrected' : 'result.released',
      resourceType: 'service_order',
      resourceId: order.id,
      branchId: order.branchId,
      changes: {
        number: order.number,
        versionNumber: row.versionNumber,
        critical: row.hasCritical,
        selfVerified: row.enteredBy === actor,
      },
    });
    if (row.hasCritical) await this.notifyCritical(db, tenantId, after, order);
    return (await this.describe(db, [after]))[0]!;
  }

  /** R12-7 / RS-02: the advising doctor gets a notice with the order number and a link only. */
  private async notifyCritical(db: Db, tenantId: string, row: ResultRow, order: ServiceOrderRow) {
    const on = await this.settings.value<boolean>(db, tenantId, 'lab.criticalNotify', {
      scopeType: 'branch',
      scopeId: order.branchId,
    });
    if (!on) return;
    const email = await this.source.staffEmail(db, order.advisedBy);
    if (!email) return;
    await this.notifications.enqueue(db, tenantId, {
      channel: 'email',
      template: CRITICAL_TEMPLATE,
      recipient: email,
      resourceType: 'investigation_result',
      resourceId: row.id,
      branchId: order.branchId,
      essential: true,
      dedupeKey: `result:${row.id}:critical`,
    });
  }

  private async renderCritical(db: Db, n: NotificationRow) {
    // Sent for a released result even if a correction has replaced it since: the value was visible.
    const [row] = await db
      .select()
      .from(investigationResults)
      .where(eq(investigationResults.id, n.resourceId));
    if (!row || !(RELEASED as readonly string[]).includes(row.status)) return null;
    const order = await this.orders.load(db, row.orderId);
    const l = await this.source.letterhead(db, row.branchId);
    return {
      subject: `Critical result released: order ${order.number}`,
      text: [
        `A result with a critical value was released for order ${order.number} (${l.hospital}, ${l.branch}).`,
        '',
        `Open it in the application: ${this.env.WEB_APP_URL}/visits/${row.encounterId}`,
        '',
        'This message contains no patient details. This is an automated message.',
      ].join('\n'),
    };
  }

  /** A clinician acknowledges a critical result (R12-7); recorded once. */
  async acknowledge(db: Db, tenantId: string, id: string, note?: string) {
    const row = await this.load(db, id);
    const visit = await this.orders.visit(db, row.encounterId, 'result:view');
    // Clinicians only: readers without the clinical record (desk, laboratory) cannot acknowledge.
    await this.orders.visit(db, row.encounterId, 'clinical_document:view').catch(() => {
      throw Errors.permissionDenied();
    });
    if (row.status !== 'final' || !row.hasCritical)
      throw Errors.invalidTransition('Only a released critical result is acknowledged.');
    const [existing] = await db
      .select()
      .from(resultAcknowledgements)
      .where(eq(resultAcknowledgements.resultId, id));
    if (existing)
      throw Errors.conflict('This result is already acknowledged.', { code: 'already_acknowledged' });
    await db.insert(resultAcknowledgements).values({
      id: newId(),
      tenantId,
      resultId: id,
      patientId: row.patientId,
      acknowledgedBy: actorId()!,
      note: note ?? null,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'result.acknowledged',
      resourceType: 'service_order',
      resourceId: row.orderId,
      branchId: visit.branchId,
      changes: { versionNumber: row.versionNumber },
    });
    return (await this.describe(db, [row]))[0]!;
  }

  /** A released version for printing or sharing, after checking `result:view`. */
  async printable(db: Db, id: string) {
    const row = await this.load(db, id);
    const visit = await this.orders.visit(db, row.encounterId, 'result:view');
    if (!(RELEASED as readonly string[]).includes(row.status))
      throw Errors.invalidTransition('Only released results can be printed or shared.');
    return { row, visit };
  }
}
