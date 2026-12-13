import { Injectable } from '@nestjs/common';
import type {
  Administration,
  ChangeMedicationOrderInput,
  CreateMedicationFrequencyInput,
  CreateMedicationOrdersInput,
  Mar,
  MarQuery,
  MedicationFrequency,
  MedicationOrder,
  MedicationOrderInput,
  RecordAdministrationInput,
  UpdateMedicationFrequencyInput,
} from '@hms/contracts';
import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { InventorySource } from '../../inventory';
import { doseTimes, lateBy, localDayRange, openDoseState, orderEnd } from '../domain/nursing-rules';
import { localParts } from '../domain/rules';
import {
  AdmissionRow,
  medicationAdministrations,
  MedicationAdministrationRow,
  medicationFrequencies,
  MedicationFrequencyRow,
  medicationOrders,
  MedicationOrderRow,
  wardSupplyLines,
  wardSupplyReturns,
} from '../infrastructure/schema';
import { AdmissionAccess } from './admission-access';
import { actorId, iso, IpdSource } from './ipd-source';

const DAY = 86_400_000;
const ref = (id: string | null, names: Map<string, string>) =>
  id ? { id, name: names.get(id) ?? '' } : null;

/** An unrecorded scheduled dose (R14-21, R14-24). */
export interface OpenDose {
  order: MedicationOrderRow;
  scheduledAt: Date;
}

/** Frequency master, medication orders, the dose schedule and the MAR (R14-20, R14-21, NU-01 to NU-03). */
@Injectable()
export class MedicationService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly admissions: AdmissionAccess,
    private readonly inventory: InventorySource,
    private readonly source: IpdSource,
  ) {}

  // ------------------------------------------------------------------------------------------------ frequencies
  private frequency(r: MedicationFrequencyRow): MedicationFrequency {
    return { id: r.id, code: r.code, name: r.name, times: r.times, isActive: r.isActive, version: r.version };
  }

  async frequencies(db: Db) {
    const rows = await db.select().from(medicationFrequencies).orderBy(asc(medicationFrequencies.code));
    return { data: rows.map((r) => this.frequency(r)) };
  }

  async createFrequency(db: Db, tenantId: string, input: CreateMedicationFrequencyInput) {
    this.access.assertOrganization('master:edit');
    try {
      const [row] = await db
        .insert(medicationFrequencies)
        .values({ id: newId(), tenantId, ...input, createdBy: actorId(), updatedBy: actorId() })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'medication_frequency.created',
        resourceType: 'medication_frequency',
        resourceId: row!.id,
        changes: { code: input.code, times: input.times },
      });
      return this.frequency(row!);
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION)) throw Errors.conflict('A frequency with this code exists.');
      throw e;
    }
  }

  async updateFrequency(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateMedicationFrequencyInput,
  ) {
    this.access.assertOrganization('master:edit');
    const [row] = await db.select().from(medicationFrequencies).where(eq(medicationFrequencies.id, id));
    if (!row) throw Errors.notFound('Frequency');
    if (row.version !== version) throw Errors.versionMismatch();
    // Due doses are computed from the frequency's times, so changing the times of a frequency in use would rewrite
    // the schedule of existing orders, recorded doses included. Such a frequency is retired and a new one made.
    const changesTimes = input.times && input.times.join(',') !== row.times.join(',');
    if (changesTimes) {
      const [used] = await db
        .select({ id: medicationOrders.id })
        .from(medicationOrders)
        .where(eq(medicationOrders.frequencyId, id))
        .limit(1);
      if (used)
        throw Errors.conflict(
          'This frequency is used by medication orders: its times cannot change. Deactivate it and add a new one.',
        );
    }
    const [after] = await db
      .update(medicationFrequencies)
      .set({ ...input, version: version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(medicationFrequencies.id, id), eq(medicationFrequencies.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'medication_frequency.updated',
      resourceType: 'medication_frequency',
      resourceId: id,
      changes: input,
    });
    return this.frequency(after);
  }

  // ------------------------------------------------------------------------------------------------ orders (R14-20)
  private async frequencyMap(db: Db, ids: (string | null)[]) {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map<string, MedicationFrequencyRow>();
    const rows = await db.select().from(medicationFrequencies).where(inArray(medicationFrequencies.id, list));
    return new Map(rows.map((r) => [r.id, r]));
  }

  static status(o: MedicationOrderRow, now = new Date()): MedicationOrder['status'] {
    if (o.stoppedAt) return 'stopped';
    return o.endAt && o.endAt <= now ? 'completed' : 'active';
  }

  /** Units supplied per order, net of returns (R14-22). */
  async supplied(db: Db, orderIds: string[]): Promise<Map<string, number>> {
    if (!orderIds.length) return new Map();
    const r = await db.execute<{ order_id: string; n: string }>(
      sql`SELECT l.order_id, (sum(l.quantity) - coalesce(sum(rt.q), 0))::text AS n
            FROM ${wardSupplyLines} l
            LEFT JOIN (SELECT supply_line_id, sum(quantity) AS q FROM ${wardSupplyReturns} GROUP BY supply_line_id) rt
              ON rt.supply_line_id = l.id
           WHERE l.order_id = ANY(${`{${orderIds.join(',')}}`}::uuid[])
           GROUP BY l.order_id`,
    );
    return new Map(r.rows.map((x) => [x.order_id, Number(x.n)]));
  }

  async describe(db: Db, rows: MedicationOrderRow[]): Promise<MedicationOrder[]> {
    const [freqs, names, supplied] = await Promise.all([
      this.frequencyMap(
        db,
        rows.map((r) => r.frequencyId),
      ),
      this.source.members(
        db,
        rows.flatMap((r) => [r.orderedBy, r.stoppedBy]),
      ),
      this.supplied(
        db,
        rows.map((r) => r.id),
      ),
    ]);
    const now = new Date();
    return rows.map((r) => {
      const f = r.frequencyId ? freqs.get(r.frequencyId) : undefined;
      return {
        id: r.id,
        admissionId: r.admissionId,
        medicineId: r.medicineId,
        medicineName: r.medicineName,
        dose: r.dose,
        route: r.route,
        frequency: f ? { id: f.id, code: f.code, name: f.name, times: f.times } : null,
        prn: r.prn,
        prnIndication: r.prnIndication,
        startAt: r.startAt.toISOString(),
        endAt: iso(r.endAt),
        instructions: r.instructions,
        replacesOrderId: r.replacesOrderId,
        orderedBy: ref(r.orderedBy, names)!,
        orderedAt: r.createdAt.toISOString(),
        status: MedicationService.status(r, now),
        stoppedAt: iso(r.stoppedAt),
        stoppedBy: ref(r.stoppedBy, names),
        stopReason: r.stopReason,
        suppliedQuantity: supplied.get(r.id) ?? 0,
      };
    });
  }

  ordersOf(db: Db, admissionIds: string[]): Promise<MedicationOrderRow[]> {
    if (!admissionIds.length) return Promise.resolve([]);
    return db
      .select()
      .from(medicationOrders)
      .where(inArray(medicationOrders.admissionId, admissionIds))
      .orderBy(asc(medicationOrders.createdAt));
  }

  async list(db: Db, admissionId: string) {
    await this.admissions.load(db, admissionId, 'ipd:view');
    return { data: await this.describe(db, await this.ordersOf(db, [admissionId])) };
  }

  private async values(
    db: Db,
    tenantId: string,
    a: AdmissionRow,
    input: MedicationOrderInput,
    path: string,
    now: Date,
  ): Promise<typeof medicationOrders.$inferInsert> {
    const fail = (field: string, code: string, message: string) =>
      Errors.validation([{ field: `${path}${field}`, code, message }]);
    let name = input.medicineName ?? '';
    if (input.medicineId) {
      const m = (await this.inventory.medicines(db, [input.medicineId])).get(input.medicineId);
      if (!m?.isActive) throw fail('medicineId', 'not_found', 'Medicine not found or inactive.');
      name = [m.name, m.strength].filter(Boolean).join(' ');
    }
    if (input.frequencyId) {
      const [f] = await db
        .select()
        .from(medicationFrequencies)
        .where(eq(medicationFrequencies.id, input.frequencyId));
      if (!f?.isActive) throw fail('frequencyId', 'not_found', 'Frequency not found or inactive.');
    }
    const startAt = input.startAt ? new Date(input.startAt) : now;
    if (startAt < a.admittedAt)
      throw fail('startAt', 'before_admission', 'The order starts before the admission.');
    const endAt = input.endAt
      ? new Date(input.endAt)
      : input.durationDays
        ? new Date(startAt.getTime() + input.durationDays * DAY)
        : null;
    if (endAt && endAt <= startAt) throw fail('endAt', 'before_start', 'The order must end after it starts.');
    return {
      id: newId(),
      tenantId,
      hospitalId: a.hospitalId,
      branchId: a.branchId,
      admissionId: a.id,
      encounterId: a.encounterId,
      patientId: a.patientId,
      medicineId: input.medicineId ?? null,
      medicineName: name.slice(0, 200),
      dose: input.dose,
      route: input.route,
      frequencyId: input.prn ? (input.frequencyId ?? null) : input.frequencyId!,
      prn: input.prn,
      prnIndication: input.prn ? input.prnIndication! : null,
      startAt,
      endAt,
      instructions: input.instructions || null,
      orderedBy: actorId()!,
    };
  }

  private async insert(
    db: Db,
    tenantId: string,
    a: AdmissionRow,
    values: (typeof medicationOrders.$inferInsert)[],
  ) {
    const rows = await db.insert(medicationOrders).values(values).returning();
    for (const r of rows)
      await this.audit.record(db, {
        tenantId,
        action: 'medication_order.created',
        resourceType: 'medication_order',
        resourceId: r.id,
        branchId: a.branchId,
        changes: {
          admission: a.number,
          medicine: r.medicineName,
          dose: r.dose,
          route: r.route,
          prn: r.prn,
          replaces: r.replacesOrderId,
        },
      });
    return rows;
  }

  /** An order set: every order is checked before any is written. */
  async create(db: Db, tenantId: string, admissionId: string, input: CreateMedicationOrdersInput) {
    const a = await this.admissions.open(db, admissionId, 'medication_order:write');
    const now = new Date();
    const values = [];
    for (const [i, o] of input.orders.entries())
      values.push(await this.values(db, tenantId, a, o, `orders.${i}.`, now));
    return { data: await this.describe(db, await this.insert(db, tenantId, a, values)) };
  }

  private async loadOrder(db: Db, id: string, permission: string) {
    const [o] = await db.select().from(medicationOrders).where(eq(medicationOrders.id, id)).for('update');
    if (!o) throw Errors.notFound('Medication order');
    const a = await this.admissions.open(db, o.admissionId, permission);
    return { o, a };
  }

  private async stopRow(
    db: Db,
    tenantId: string,
    a: AdmissionRow,
    o: MedicationOrderRow,
    reason: string,
    at: Date,
  ) {
    const [after] = await db
      .update(medicationOrders)
      .set({ stoppedAt: at, stoppedBy: actorId(), stopReason: reason })
      .where(and(eq(medicationOrders.id, o.id), isNull(medicationOrders.stoppedAt)))
      .returning();
    if (!after) throw Errors.invalidTransition('This order is already stopped.');
    await this.audit.record(db, {
      tenantId,
      action: 'medication_order.stopped',
      resourceType: 'medication_order',
      resourceId: o.id,
      branchId: a.branchId,
      reason,
      changes: { admission: a.number, medicine: o.medicineName },
    });
    return after;
  }

  async stop(db: Db, tenantId: string, id: string, reason: string) {
    const { o, a } = await this.loadOrder(db, id, 'medication_order:write');
    if (MedicationService.status(o) !== 'active')
      throw Errors.invalidTransition('This order is no longer active.');
    return (await this.describe(db, [await this.stopRow(db, tenantId, a, o, reason, new Date())]))[0]!;
  }

  /** NU-03: a change stops the order and starts a new one that replaces it. */
  async change(db: Db, tenantId: string, id: string, input: ChangeMedicationOrderInput) {
    const { o, a } = await this.loadOrder(db, id, 'medication_order:write');
    if (MedicationService.status(o) !== 'active')
      throw Errors.invalidTransition('This order is no longer active.');
    const now = new Date();
    const { reason, ...order } = input;
    const values = await this.values(db, tenantId, a, order, '', now);
    const stopped = await this.stopRow(db, tenantId, a, o, reason, now);
    const [created] = await this.insert(db, tenantId, a, [{ ...values, replacesOrderId: o.id }]);
    const [before, after] = await this.describe(db, [stopped, created!]);
    return { stopped: before!, order: after! };
  }

  /** Stops the admission's active orders when the patient leaves (R14-10). System action. */
  async stopAll(db: Db, tenantId: string, a: AdmissionRow, reason: string, at: Date): Promise<number> {
    const rows = await db
      .select()
      .from(medicationOrders)
      .where(and(eq(medicationOrders.admissionId, a.id), isNull(medicationOrders.stoppedAt)));
    let n = 0;
    for (const o of rows)
      if (!o.endAt || o.endAt > at) {
        await this.stopRow(db, tenantId, a, o, reason, at);
        n += 1;
      }
    return n;
  }

  // ------------------------------------------------------------------------------------------------ MAR (R14-21)
  async describeAdministrations(db: Db, rows: MedicationAdministrationRow[]): Promise<Administration[]> {
    const [names, batches] = await Promise.all([
      this.source.members(
        db,
        rows.flatMap((r) => [r.recordedBy, r.errorBy]),
      ),
      this.batchNumbers(
        db,
        rows.map((r) => r.batchId),
      ),
    ]);
    return rows.map((r) => ({
      id: r.id,
      orderId: r.orderId,
      scheduledAt: iso(r.scheduledAt),
      outcome: r.outcome,
      actualAt: r.actualAt.toISOString(),
      recordedAt: r.recordedAt.toISOString(),
      dose: r.dose,
      batch: r.batchId ? { id: r.batchId, batchNumber: batches.get(r.batchId) ?? '' } : null,
      reason: r.reason,
      lateMinutes: r.lateMinutes,
      recordedBy: ref(r.recordedBy, names)!,
      errorAt: iso(r.errorAt),
      errorBy: ref(r.errorBy, names),
      errorReason: r.errorReason,
    }));
  }

  private async batchNumbers(db: Db, ids: (string | null)[]): Promise<Map<string, string>> {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map();
    const r = await db.execute<{ id: string; batch_no: string }>(
      sql`SELECT id, batch_no FROM app.stock_batches WHERE id = ANY(${`{${list.join(',')}}`}::uuid[])`,
    );
    return new Map(r.rows.map((b) => [b.id, b.batch_no]));
  }

  /** Scheduled doses in [from, to) without a current record, for the given orders. */
  async openDoses(
    db: Db,
    orders: MedicationOrderRow[],
    from: Date,
    to: Date,
    timeZone: string,
  ): Promise<OpenDose[]> {
    const scheduled = orders.filter((o) => !o.prn && o.frequencyId);
    if (!scheduled.length) return [];
    const [freqs, recorded] = await Promise.all([
      this.frequencyMap(
        db,
        scheduled.map((o) => o.frequencyId),
      ),
      db
        .select({ orderId: medicationAdministrations.orderId, at: medicationAdministrations.scheduledAt })
        .from(medicationAdministrations)
        .where(
          and(
            inArray(
              medicationAdministrations.orderId,
              scheduled.map((o) => o.id),
            ),
            isNull(medicationAdministrations.errorAt),
            gte(medicationAdministrations.scheduledAt, from),
            lt(medicationAdministrations.scheduledAt, to),
          ),
        ),
    ]);
    const done = new Set(recorded.map((r) => `${r.orderId}|${r.at?.getTime()}`));
    return scheduled.flatMap((o) =>
      doseTimes({ ...o, times: freqs.get(o.frequencyId!)?.times ?? [] }, from, to, timeZone)
        .filter((at) => !done.has(`${o.id}|${at.getTime()}`))
        .map((at) => ({ order: o, scheduledAt: at })),
    );
  }

  /** Doses due up to now and not recorded (clearance *nursing*, R14-25). */
  async unrecorded(db: Db, tenantId: string, a: AdmissionRow, now = new Date()): Promise<number> {
    const tz = await this.admissions.timeZone(db, tenantId, a.branchId);
    return (
      await this.openDoses(db, await this.ordersOf(db, [a.id]), a.admittedAt, new Date(now.getTime() + 1), tz)
    ).length;
  }

  async mar(db: Db, tenantId: string, admissionId: string, q: MarQuery): Promise<Mar> {
    const a = await this.admissions.load(db, admissionId, 'ipd:view');
    const [tz, late] = await Promise.all([
      this.admissions.timeZone(db, tenantId, a.branchId),
      this.admissions.lateEntryMinutes(db, tenantId, a.branchId),
    ]);
    const now = new Date();
    const { from, to } = localDayRange(q.date ?? localParts(now, tz).date, q.days, tz);
    const orders = (await this.ordersOf(db, [a.id])).filter((o) => {
      const end = orderEnd(o);
      return o.startAt < to && (!end || end > from);
    });
    const [described, freqs, records] = await Promise.all([
      this.describe(db, orders),
      this.frequencyMap(
        db,
        orders.map((o) => o.frequencyId),
      ),
      orders.length
        ? db
            .select()
            .from(medicationAdministrations)
            .where(
              and(
                inArray(
                  medicationAdministrations.orderId,
                  orders.map((o) => o.id),
                ),
                or(
                  and(
                    gte(medicationAdministrations.scheduledAt, from),
                    lt(medicationAdministrations.scheduledAt, to),
                  ),
                  and(
                    isNull(medicationAdministrations.scheduledAt),
                    gte(medicationAdministrations.actualAt, from),
                    lt(medicationAdministrations.actualAt, to),
                  ),
                ),
              ),
            )
            .orderBy(asc(medicationAdministrations.recordedAt))
        : Promise.resolve([] as MedicationAdministrationRow[]),
    ]);
    const all = await this.describeAdministrations(db, records);
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      orders: orders.map((o, i) => {
        const mine = records.filter((r) => r.orderId === o.id);
        const current = new Map(
          mine.filter((r) => r.scheduledAt && !r.errorAt).map((r) => [r.scheduledAt!.getTime(), r]),
        );
        const doses = o.prn
          ? []
          : doseTimes({ ...o, times: freqs.get(o.frequencyId!)?.times ?? [] }, from, to, tz).map((at) => {
              const rec = current.get(at.getTime());
              return {
                scheduledAt: at.toISOString(),
                state: rec ? rec.outcome : openDoseState(at, now, late),
                administrationId: rec?.id ?? null,
              };
            });
        return {
          order: described[i]!,
          doses,
          administrations: all.filter((x) => x.orderId === o.id),
        };
      }),
    };
  }

  async record(db: Db, tenantId: string, admissionId: string, input: RecordAdministrationInput) {
    const a = await this.admissions.open(db, admissionId, 'mar:record');
    const [o] = await db.select().from(medicationOrders).where(eq(medicationOrders.id, input.orderId));
    if (!o || o.admissionId !== a.id)
      throw Errors.validation([
        { field: 'orderId', code: 'not_found', message: 'Order not found on this admission.' },
      ]);
    const now = new Date();
    const actualAt = input.actualAt ? new Date(input.actualAt) : now;
    this.admissions.assertActualAt(a, actualAt, now);
    const tz = await this.admissions.timeZone(db, tenantId, a.branchId);
    let scheduledAt: Date | null = null;
    if (input.scheduledAt) {
      if (o.prn)
        throw Errors.validation([
          { field: 'scheduledAt', code: 'prn', message: 'An as-needed order has no scheduled doses.' },
        ]);
      scheduledAt = new Date(input.scheduledAt);
      const [f] = await db
        .select()
        .from(medicationFrequencies)
        .where(eq(medicationFrequencies.id, o.frequencyId!));
      const on = doseTimes(
        { ...o, times: f?.times ?? [] },
        scheduledAt,
        new Date(scheduledAt.getTime() + 1),
        tz,
      );
      if (!on.length)
        throw Errors.validation([
          {
            field: 'scheduledAt',
            code: 'not_scheduled',
            message: 'This order has no dose scheduled at this time.',
          },
        ]);
    } else {
      if (!o.prn)
        throw Errors.validation([
          { field: 'scheduledAt', code: 'required', message: 'Choose the scheduled dose this records.' },
        ]);
      if (input.outcome !== 'given')
        throw Errors.validation([
          { field: 'outcome', code: 'prn', message: 'Record an as-needed dose only when it is given.' },
        ]);
      const end = orderEnd(o);
      if (actualAt < o.startAt || (end && actualAt >= end))
        throw Errors.invalidTransition('The order was not active at this time.');
    }
    if (input.batchId) {
      const [line] = await db
        .select({ id: wardSupplyLines.id })
        .from(wardSupplyLines)
        .where(and(eq(wardSupplyLines.orderId, o.id), eq(wardSupplyLines.batchId, input.batchId)))
        .limit(1);
      if (!line)
        throw Errors.validation([
          { field: 'batchId', code: 'not_supplied', message: 'This batch was not supplied for the order.' },
        ]);
    }
    const late = await this.admissions.lateEntryMinutes(db, tenantId, a.branchId);
    try {
      const [row] = await db
        .insert(medicationAdministrations)
        .values({
          id: newId(),
          tenantId,
          admissionId: a.id,
          orderId: o.id,
          scheduledAt,
          outcome: input.outcome,
          actualAt,
          recordedAt: now,
          dose: input.outcome === 'given' ? input.dose! : null,
          batchId: input.batchId ?? null,
          reason: input.reason ?? null,
          lateMinutes: lateBy(actualAt, now, late),
          recordedBy: actorId()!,
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'mar.recorded',
        resourceType: 'medication_administration',
        resourceId: row!.id,
        branchId: a.branchId,
        changes: {
          admission: a.number,
          medicine: o.medicineName,
          outcome: input.outcome,
          scheduledAt: input.scheduledAt ?? null,
          late: row!.lateMinutes,
        },
      });
      return (await this.describeAdministrations(db, [row!]))[0]!;
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict(
          'This dose is already recorded. Mark the record entered in error to correct it.',
        );
      throw e;
    }
  }

  async markError(db: Db, tenantId: string, id: string, reason: string) {
    const [r] = await db.select().from(medicationAdministrations).where(eq(medicationAdministrations.id, id));
    if (!r) throw Errors.notFound('Administration record');
    const a = await this.admissions.load(db, r.admissionId, 'mar:record');
    const [after] = await db
      .update(medicationAdministrations)
      .set({ errorAt: new Date(), errorBy: actorId(), errorReason: reason })
      .where(and(eq(medicationAdministrations.id, id), isNull(medicationAdministrations.errorAt)))
      .returning();
    if (!after) throw Errors.invalidTransition('This record is already marked entered in error.');
    await this.audit.record(db, {
      tenantId,
      action: 'mar.entered_in_error',
      resourceType: 'medication_administration',
      resourceId: id,
      branchId: a.branchId,
      reason,
      changes: { admission: a.number },
    });
    return (await this.describeAdministrations(db, [after]))[0]!;
  }
}
