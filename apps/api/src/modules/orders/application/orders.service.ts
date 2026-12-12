import { Injectable } from '@nestjs/common';
import type { CreateOrdersInput, OrderKind, ServiceOrder } from '@hms/contracts';
import { ORDER_KINDS } from '@hms/contracts';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { ChargesService } from '../../billing';
import { PatientsService } from '../../patients';
import { ServiceOrderRow, serviceOrders } from '../infrastructure/schema';
import { OrdersSource, OrderVisit } from './orders-source';

type FieldProblem = { field: string; code: string; message: string };
const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
/** Orders can be placed while the visit is open and after it is completed (desk orders "as advised", R11-8). */
const ORDERABLE_VISIT = ['arrived', 'in_progress', 'on_hold', 'completed'];

/**
 * Investigation and procedure orders (R11-6 to R11-8): numbered, charged at the tariff through the Charge service,
 * and cancelled with a reason while the charge is not billed. Processing (sample collection, results) is Phase 12.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly numbers: DocumentNumberService,
    private readonly charges: ChargesService,
    private readonly patients: PatientsService,
    private readonly source: OrdersSource,
  ) {}

  private async visit(db: Db, encounterId: string, permission: string): Promise<OrderVisit> {
    const v = await this.source.visit(db, encounterId);
    if (!v) throw Errors.notFound('Visit');
    const chain = v.departmentId
      ? await this.access.chain(db, 'department', v.departmentId)
      : await this.access.chain(db, 'branch', v.branchId);
    if (!chain) throw Errors.notFound('Visit');
    this.access.assert(permission, chain, 'Visit');
    return v;
  }

  async describe(db: Db, rows: ServiceOrderRow[]): Promise<ServiceOrder[]> {
    if (!rows.length) return [];
    const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const [numbers, names, charges] = await Promise.all([
      this.source.encounterNumbers(db, uniq(rows.map((r) => r.encounterId))),
      this.source.names(db, uniq([...rows.map((r) => r.advisedBy), ...rows.map((r) => r.orderedBy)])),
      this.charges.states(db, uniq(rows.map((r) => r.chargeId))),
    ]);
    return rows.map((r) => {
      const c = r.chargeId ? charges.get(r.chargeId) : undefined;
      return {
        id: r.id,
        number: r.number,
        encounterId: r.encounterId,
        encounterNumber: numbers.get(r.encounterId) ?? '',
        patientId: r.patientId,
        branchId: r.branchId,
        service: { id: r.serviceId, code: r.serviceCode, name: r.serviceName, kind: r.serviceKind },
        priority: r.priority,
        clinicalNote: r.clinicalNote,
        advisedBy: { id: r.advisedBy, name: names.get(r.advisedBy) ?? '' },
        orderedBy: { id: r.orderedBy, name: names.get(r.orderedBy) ?? '' },
        orderedAt: r.orderedAt.toISOString(),
        charge: c && r.chargeId ? { id: r.chargeId, ...c } : null,
        status: r.status,
        cancelReason: r.cancelReason,
        cancelledAt: r.cancelledAt?.toISOString() ?? null,
        version: r.version,
      };
    });
  }

  async forVisit(db: Db, encounterId: string) {
    await this.visit(db, encounterId, 'order:view');
    const rows = await db
      .select()
      .from(serviceOrders)
      .where(eq(serviceOrders.encounterId, encounterId))
      .orderBy(asc(serviceOrders.orderedAt), asc(serviceOrders.number));
    return { data: await this.describe(db, rows) };
  }

  async forPatient(db: Db, patientId: string, limit: number) {
    const patient = await this.patients.load(db, patientId);
    const filter = await this.access.listFilter(db, 'order:view');
    if (!filter.all && !filter.branchIds.size && !filter.hospitalIds.size && !filter.departmentIds.size)
      throw Errors.permissionDenied();
    const list = (ids: Set<string>) =>
      sql.join(
        [...ids, '00000000-0000-0000-0000-000000000000'].map((x) => sql`${x}::uuid`),
        sql`, `,
      );
    const rows = await db
      .select()
      .from(serviceOrders)
      .where(
        and(
          eq(serviceOrders.patientId, patient.id),
          filter.all
            ? undefined
            : sql`(${serviceOrders.branchId} IN (${list(filter.branchIds)})
                   OR ${serviceOrders.hospitalId} IN (${list(filter.hospitalIds)})
                   OR ${serviceOrders.encounterId} IN (SELECT id FROM app.encounters
                        WHERE department_id IN (${list(filter.departmentIds)})))`,
        ),
      )
      .orderBy(desc(serviceOrders.orderedAt))
      .limit(limit);
    return { data: await this.describe(db, rows) };
  }

  /** R11-6 / R11-7: one order per service, numbered and charged at the tariff ("not priced" without one). */
  async create(db: Db, tenantId: string, encounterId: string, input: CreateOrdersInput) {
    const v = await this.visit(db, encounterId, 'order:create');
    if (!ORDERABLE_VISIT.includes(v.status))
      throw Errors.invalidTransition('Orders can be placed only on an open or completed visit.');
    const services = await this.source.services(
      db,
      input.items.map((i) => i.serviceId),
    );
    const problems: FieldProblem[] = [];
    input.items.forEach((item, i) => {
      const s = services.get(item.serviceId);
      if (!s?.isActive)
        problems.push({
          field: `items.${i}.serviceId`,
          code: 'not_found',
          message: 'Service not found or inactive.',
        });
      else if (!(ORDER_KINDS as readonly string[]).includes(s.kind))
        problems.push({
          field: `items.${i}.serviceId`,
          code: 'not_orderable',
          message: 'Only lab, radiology and procedure services can be ordered.',
        });
    });
    if (problems.length) throw Errors.validation(problems);
    const actor = actorId()!;
    const created: ServiceOrderRow[] = [];
    for (const item of input.items) {
      const s = services.get(item.serviceId)!;
      const charge = await this.charges.post(
        db,
        tenantId,
        { encounterId: v.id, hospitalId: v.hospitalId, branchId: v.branchId, patientId: v.patientId },
        { serviceId: s.id, quantity: 1, origin: 'order' },
      );
      const { number } = await this.numbers.issue(
        db,
        tenantId,
        s.kind === 'lab' ? 'lab_order' : 'service_order',
        v.branchId,
      );
      const [row] = await db
        .insert(serviceOrders)
        .values({
          id: newId(),
          tenantId,
          number,
          hospitalId: v.hospitalId,
          branchId: v.branchId,
          encounterId: v.id,
          patientId: v.patientId,
          serviceId: s.id,
          serviceCode: s.code,
          serviceName: s.name,
          serviceKind: s.kind as OrderKind,
          priority: item.priority,
          clinicalNote: item.clinicalNote ?? null,
          advisedBy: v.doctorId,
          orderedBy: actor,
          chargeId: charge?.id ?? null,
          createdBy: actor,
          updatedBy: actor,
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'service_order.created',
        resourceType: 'service_order',
        resourceId: row!.id,
        branchId: v.branchId,
        changes: {
          number,
          encounterId: v.id,
          service: s.code,
          priority: item.priority,
          priced: !!charge,
        },
      });
      created.push(row!);
    }
    return { data: await this.describe(db, created) };
  }

  /** R11-7: cancelling cancels the unbilled charge; an order whose charge is billed cannot be cancelled. */
  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const [row] = await db.select().from(serviceOrders).where(eq(serviceOrders.id, id));
    if (!row) throw Errors.notFound('Order');
    await this.visit(db, row.encounterId, 'order:create');
    if (row.status !== 'ordered') throw Errors.invalidTransition('This order is already cancelled.');
    if (row.version !== version) throw Errors.versionMismatch();
    if (
      row.chargeId &&
      !(await this.charges.cancelForOrder(db, tenantId, row.chargeId, `Order cancelled: ${reason}`))
    )
      throw Errors.conflict('This order is on a bill. Cancel the bill first.', { code: 'order_billed' });
    const after = await this.close(db, row, reason);
    await this.audit.record(db, {
      tenantId,
      action: 'service_order.cancelled',
      resourceType: 'service_order',
      resourceId: row.id,
      branchId: row.branchId,
      reason,
      changes: { number: row.number },
    });
    return (await this.describe(db, [after]))[0]!;
  }

  private async close(db: Db, row: ServiceOrderRow, reason: string) {
    const [after] = await db
      .update(serviceOrders)
      .set({
        status: 'cancelled',
        cancelReason: reason,
        cancelledAt: new Date(),
        cancelledBy: actorId(),
        updatedAt: new Date(),
        updatedBy: actorId(),
        version: row.version + 1,
      })
      .where(and(eq(serviceOrders.id, row.id), eq(serviceOrders.version, row.version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    return after;
  }

  /**
   * A cancelled visit or one entered in error cancels its orders (the visit's charges are cancelled by the visit).
   * System action: the visit's own permission check has already run.
   */
  async onVisitEnded(db: Db, tenantId: string, encounterId: string, reason: string) {
    const rows = await db
      .select()
      .from(serviceOrders)
      .where(and(eq(serviceOrders.encounterId, encounterId), inArray(serviceOrders.status, ['ordered'])));
    for (const row of rows) {
      await this.close(db, row, reason.slice(0, 500));
      await this.audit.record(db, {
        tenantId,
        action: 'service_order.cancelled',
        resourceType: 'service_order',
        resourceId: row.id,
        branchId: row.branchId,
        reason,
        changes: { number: row.number, automatic: true },
      });
    }
  }
}
