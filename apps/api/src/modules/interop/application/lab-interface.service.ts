import { Injectable } from '@nestjs/common';
import type { Hl7Result as Hl7Outcome, LabAnalyzer, LabAnalyzerInput } from '@hms/contracts';
import { and, desc, eq, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { updateLabAnalyzerSchema } from '@hms/contracts';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { AppError, Errors } from '../../../platform/http';
import { ResultsService } from '../../diagnostics';
import { ack, Hl7Error, ormMessages, parseOru, type WorklistOrder } from '../domain/hl7';
import { type AnalyzerRow, labAnalyzerMessages, labAnalyzers } from '../infrastructure/schema';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
/** OBX result statuses that are not results: cannot obtain, deleted, wrong, not asked. */
const NOT_RESULTS = new Set(['X', 'D', 'W', 'N']);
type Parameter = { code: string; name: string; type: 'numeric' | 'text' | 'choice'; choices?: string[] };

/**
 * R16-42 laboratory machines: analyzers with code maps, HL7 v2 results matched to the sample by its barcode and to
 * the order's parameters by the map, entered as results awaiting verification (IO-02: never verified here), and
 * ORM^O01 work lists of the samples waiting at the analyzer's branch.
 */
@Injectable()
export class LabInterfaceService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly results: ResultsService,
  ) {}

  private async branchChain(db: Db, branchId: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    return chain;
  }

  private async load(db: Db, id: string, permission: string): Promise<AnalyzerRow> {
    const [row] = await db.select().from(labAnalyzers).where(eq(labAnalyzers.id, id));
    if (!row) throw Errors.notFound('Analyzer');
    this.access.assert(permission, await this.branchChain(db, row.branchId), 'Analyzer');
    return row;
  }

  private async describe(db: Db, rows: AnalyzerRow[]): Promise<LabAnalyzer[]> {
    if (!rows.length) return [];
    const branches = await db.execute<{ id: string; name: string }>(
      sql`SELECT id::text, name FROM app.branches WHERE id = ANY(${`{${rows.map((r) => r.branchId).join(',')}}`}::uuid[])`,
    );
    const last = await db
      .select({ id: labAnalyzerMessages.analyzerId, at: max(labAnalyzerMessages.receivedAt) })
      .from(labAnalyzerMessages)
      .groupBy(labAnalyzerMessages.analyzerId);
    const name = new Map(branches.rows.map((b) => [b.id, b.name]));
    const at = new Map(last.map((l) => [l.id, l.at]));
    return rows.map((r) => ({
      id: r.id,
      branch: { id: r.branchId, name: name.get(r.branchId) ?? '' },
      code: r.code,
      name: r.name,
      codeMap: r.codeMap,
      isActive: r.isActive,
      lastMessageAt: at.get(r.id)?.toISOString() ?? null,
      version: r.version,
    }));
  }

  async list(db: Db) {
    const rows = await db.select().from(labAnalyzers).orderBy(labAnalyzers.code);
    const visible: AnalyzerRow[] = [];
    for (const r of rows)
      if (this.access.covers('lab:process', await this.branchChain(db, r.branchId))) visible.push(r);
    return { data: await this.describe(db, visible) };
  }

  async create(db: Db, tenantId: string, input: LabAnalyzerInput) {
    this.access.assert('investigation_definition:edit', await this.branchChain(db, input.branchId), 'Branch');
    const actor = actorId();
    try {
      const [row] = await db
        .insert(labAnalyzers)
        .values({
          id: newId(),
          tenantId,
          branchId: input.branchId,
          code: input.code,
          name: input.name,
          codeMap: input.codeMap,
          isActive: input.isActive,
          createdBy: actor,
          updatedBy: actor,
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'lab_analyzer.created',
        resourceType: 'lab_analyzer',
        resourceId: row!.id,
        branchId: input.branchId,
        changes: { code: input.code, codes: Object.keys(input.codeMap).length },
      });
      return (await this.describe(db, [row!]))[0]!;
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION)) throw Errors.conflict('An analyzer with this code exists.');
      throw e;
    }
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: z.infer<typeof updateLabAnalyzerSchema>,
  ) {
    const row = await this.load(db, id, 'investigation_definition:edit');
    if (row.version !== version) throw Errors.versionMismatch();
    const [after] = await db
      .update(labAnalyzers)
      .set({ ...input, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(labAnalyzers.id, id), eq(labAnalyzers.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'lab_analyzer.updated',
      resourceType: 'lab_analyzer',
      resourceId: id,
      branchId: row.branchId,
      changes: { fields: Object.keys(input) },
    });
    return (await this.describe(db, [after]))[0]!;
  }

  async messages(db: Db, id: string) {
    await this.load(db, id, 'lab:process');
    const rows = await db
      .select()
      .from(labAnalyzerMessages)
      .where(eq(labAnalyzerMessages.analyzerId, id))
      .orderBy(desc(labAnalyzerMessages.receivedAt))
      .limit(100);
    return {
      data: rows.map((m) => ({
        id: m.id,
        messageControlId: m.messageControlId,
        specimenNumber: m.specimenNumber,
        outcome: m.outcome,
        summary: m.summary,
        receivedAt: m.receivedAt.toISOString(),
      })),
    };
  }

  /** The analyzer of a code, for middleware posting with an API key. */
  async byCode(db: Db, code: string): Promise<AnalyzerRow> {
    const [row] = await db.select().from(labAnalyzers).where(eq(labAnalyzers.code, code));
    if (!row) throw Errors.notFound('Analyzer');
    return row;
  }

  private async parameters(db: Db, serviceId: string): Promise<Parameter[]> {
    const r = await db.execute<{ definition: { parameters?: Parameter[] } }>(
      sql`SELECT definition FROM app.investigation_definitions
           WHERE service_id = ${serviceId}::uuid AND kind = 'lab' AND status = 'published'`,
    );
    return r.rows[0]?.definition.parameters ?? [];
  }

  /** Receives one ORU^R01 message for an analyzer and enters what matches. */
  async receive(db: Db, tenantId: string, analyzerId: string, message: string): Promise<Hl7Outcome> {
    const analyzer = await this.load(db, analyzerId, 'lab:process');
    if (!analyzer.isActive) throw Errors.invalidTransition('This analyzer is switched off.');
    const [branch] = (
      await db.execute<{ name: string }>(
        sql`SELECT name FROM app.branches WHERE id = ${analyzer.branchId}::uuid`,
      )
    ).rows;
    const facility = branch?.name ?? 'HMS';
    const now = new Date();
    let m: ReturnType<typeof parseOru>;
    try {
      m = parseOru(message);
    } catch (e) {
      if (e instanceof Hl7Error)
        throw new AppError('validation-failed', e.message, undefined, {
          ack: ack({ code: 'AR', controlId: '', text: e.message, facility, at: now, id: newId() }),
        });
      throw e;
    }
    const to = { application: m.sendingApplication, facility: m.sendingFacility };
    const reply = (
      outcome: Hl7Outcome['outcome'],
      specimen: string | null,
      entered: Hl7Outcome['entered'],
      skipped: Hl7Outcome['skipped'],
    ) => {
      const code = outcome === 'unmatched' ? 'AE' : 'AA';
      const text =
        outcome === 'duplicate'
          ? 'Already received.'
          : outcome === 'unmatched'
            ? (skipped[0]?.reason ?? 'Nothing matched.')
            : `${entered.reduce((n, e) => n + e.values, 0)} results entered for verification.`;
      return {
        outcome,
        messageControlId: m.controlId,
        specimenNumber: specimen,
        entered,
        skipped,
        ack: ack({ code, controlId: m.controlId, text, to, facility, at: now, id: newId() }),
      };
    };
    const log = async (
      outcome: Hl7Outcome['outcome'],
      specimen: string | null,
      values: number,
      skipped: Hl7Outcome['skipped'],
    ) => {
      await db.insert(labAnalyzerMessages).values({
        id: newId(),
        tenantId,
        analyzerId,
        messageControlId: m.controlId.slice(0, 50),
        specimenNumber: specimen,
        outcome,
        summary: { entered: values, skipped },
        receivedBy: actorId(),
      });
      await this.audit.record(db, {
        tenantId,
        action: 'lab_interface.message_received',
        resourceType: 'lab_analyzer',
        resourceId: analyzerId,
        branchId: analyzer.branchId,
        changes: { controlId: m.controlId, outcome, values },
      });
    };

    // A message is taken once (by control id); a repeat is acknowledged without entering anything again.
    const [seen] = await db
      .select({ id: labAnalyzerMessages.id, specimen: labAnalyzerMessages.specimenNumber })
      .from(labAnalyzerMessages)
      .where(
        and(
          eq(labAnalyzerMessages.analyzerId, analyzerId),
          eq(labAnalyzerMessages.messageControlId, m.controlId.slice(0, 50)),
          sql`${labAnalyzerMessages.outcome} <> 'duplicate'`,
        ),
      );
    if (seen) {
      await log('duplicate', seen.specimen, 0, []);
      return reply('duplicate', seen.specimen, [], []);
    }

    const specimens = await db.execute<{ id: string; number: string }>(
      sql`SELECT id::text, number FROM app.lab_specimens
           WHERE branch_id = ${analyzer.branchId}::uuid AND status <> 'rejected'
             AND number = ANY(${`{${m.specimenNumbers.map((n) => `"${n.replace(/"/g, '')}"`).join(',')}}`}::text[])`,
    );
    const specimen = m.specimenNumbers.map((n) => specimens.rows.find((s) => s.number === n)).find(Boolean);
    if (!specimen) {
      const skipped = [
        {
          code: '*',
          reason: m.specimenNumbers.length
            ? `No sample ${m.specimenNumbers[0]} at this branch.`
            : 'The message names no sample.',
        },
      ];
      await log('unmatched', m.specimenNumbers[0] ?? null, 0, skipped);
      return reply('unmatched', m.specimenNumbers[0] ?? null, [], skipped);
    }

    const orders = (
      await db.execute<{ id: string; number: string; service_id: string }>(
        sql`SELECT o.id::text, o.number, o.service_id::text FROM app.service_orders o
             WHERE o.service_kind = 'lab' AND o.status IN ('received', 'in_progress')
               AND (o.specimen_id = ${specimen.id}::uuid OR EXISTS (
                     SELECT 1 FROM app.lab_specimen_orders so WHERE so.order_id = o.id AND so.specimen_id = ${specimen.id}::uuid))
               AND NOT EXISTS (SELECT 1 FROM app.investigation_results r
                                WHERE r.order_id = o.id AND r.status IN ('draft', 'entered'))
             ORDER BY o.ordered_at, o.number`,
      )
    ).rows;
    const params = new Map<string, Parameter[]>();
    for (const o of orders) params.set(o.id, await this.parameters(db, o.service_id));

    const skipped: Hl7Outcome['skipped'] = [];
    const values = new Map<string, { code: string; value: number | string }[]>();
    for (const obx of m.observations) {
      if (obx.status && NOT_RESULTS.has(obx.status)) {
        skipped.push({ code: obx.code, reason: `Not a result (status ${obx.status}).` });
        continue;
      }
      if (!obx.value) {
        skipped.push({ code: obx.code, reason: 'No value.' });
        continue;
      }
      const target = analyzer.codeMap[obx.code];
      if (!target) {
        skipped.push({ code: obx.code, reason: 'No mapping for this analyzer code.' });
        continue;
      }
      const order = orders.find((o) => params.get(o.id)!.some((p) => p.code === target));
      if (!order) {
        skipped.push({ code: obx.code, reason: `No open order on this sample has ${target}.` });
        continue;
      }
      const p = params.get(order.id)!.find((x) => x.code === target)!;
      let value: number | string | null;
      if (p.type === 'numeric') {
        value = /^[-+]?\d+(\.\d+)?$/.test(obx.value) ? Number(obx.value) : null;
        if (value === null) {
          skipped.push({ code: obx.code, reason: `${p.name} needs a number; got "${obx.value}".` });
          continue;
        }
      } else if (p.type === 'choice') {
        value = p.choices?.find((c) => c.toLowerCase() === obx.value.toLowerCase()) ?? null;
        if (value === null) {
          skipped.push({ code: obx.code, reason: `"${obx.value}" is not a choice of ${p.name}.` });
          continue;
        }
      } else value = obx.value.slice(0, 500);
      const list = values.get(order.id) ?? [];
      if (list.some((v) => v.code === target)) {
        skipped.push({ code: obx.code, reason: `${target} given twice; the first is kept.` });
        continue;
      }
      list.push({ code: target, value });
      values.set(order.id, list);
    }

    const entered: Hl7Outcome['entered'] = [];
    for (const o of orders) {
      const list = values.get(o.id);
      if (!list?.length) continue;
      try {
        const draft = await this.results.create(db, tenantId, 'lab', o.id, { kind: 'lab', values: list });
        // IO-02: never verified here. A staff upload hands the result over for verification; middleware posting
        // with an API key leaves a draft that the laboratory hands over (an entry needs a member of staff).
        const byStaff = RequestContextStore.get()?.actor?.type === 'user';
        const r = byStaff ? await this.results.submit(db, tenantId, draft.id, draft.version) : draft;
        entered.push({
          orderId: o.id,
          orderNumber: o.number,
          resultId: r.id,
          status: byStaff ? 'entered' : 'draft',
          values: list.length,
        });
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        for (const v of list) skipped.push({ code: v.code, reason: `${o.number}: ${e.message}` });
      }
    }
    const outcome = entered.length ? (skipped.length ? 'partial' : 'entered') : 'unmatched';
    if (!entered.length && !skipped.length)
      skipped.push({ code: '*', reason: 'The message has no results.' });
    await log(
      outcome,
      specimen.number,
      entered.reduce((n, e) => n + e.values, 0),
      skipped,
    );
    return reply(outcome, specimen.number, entered, skipped);
  }

  /** ORM^O01 messages for the samples received at the analyzer's branch that wait for its tests. */
  async worklist(db: Db, id: string): Promise<string> {
    const analyzer = await this.load(db, id, 'lab:process');
    const rows = await db.execute<{
      specimen: string;
      collected_at: Date;
      order_number: string;
      service_id: string;
      uhid: string;
      name: string;
      birth_date: string | null;
      sex: string;
    }>(
      sql`SELECT s.number AS specimen, s.collected_at, o.number AS order_number, o.service_id::text,
                 p.uhid, p.name, p.birth_date::text, p.sex
            FROM app.lab_specimens s
            JOIN app.service_orders o ON o.service_kind = 'lab' AND o.status = 'received' AND (o.specimen_id = s.id
                 OR EXISTS (SELECT 1 FROM app.lab_specimen_orders so WHERE so.order_id = o.id AND so.specimen_id = s.id))
            JOIN app.patients p ON p.id = s.patient_id
           WHERE s.branch_id = ${analyzer.branchId}::uuid AND s.status = 'received'
           ORDER BY s.received_at, s.number, o.number LIMIT 500`,
    );
    const reverse = new Map<string, { code: string; name: string }[]>();
    for (const [code, target] of Object.entries(analyzer.codeMap))
      reverse.set(target, [...(reverse.get(target) ?? []), { code, name: target }]);
    const orders: WorklistOrder[] = [];
    for (const r of rows.rows) {
      const tests = (await this.parameters(db, r.service_id)).flatMap((p) =>
        (reverse.get(p.code) ?? []).map((t) => ({ code: t.code, name: p.name })),
      );
      if (!tests.length) continue;
      orders.push({
        specimenNumber: r.specimen,
        orderNumber: r.order_number,
        collectedAt: new Date(r.collected_at),
        patient: { uhid: r.uhid, name: r.name, birthDate: r.birth_date, sex: r.sex },
        tests,
      });
    }
    const [branch] = (
      await db.execute<{ name: string }>(
        sql`SELECT name FROM app.branches WHERE id = ${analyzer.branchId}::uuid`,
      )
    ).rows;
    return ormMessages({
      facility: branch?.name ?? 'HMS',
      analyzer: analyzer.code,
      orders,
      at: new Date(),
      id: (i) => `${Date.now().toString(36).toUpperCase()}${i}`,
    }).join('\r');
  }
}
