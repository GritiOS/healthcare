import { Injectable, OnModuleInit } from '@nestjs/common';
import type { InvestigationWorklistItem, OrderStatus, Specimen } from '@hms/contracts';
import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { Errors } from '../../../platform/http';
import { NotificationRow, NotificationService, NotificationTemplates } from '../../../platform/notifications';
import { DocumentNumberService } from '../../../platform/numbering';
import { PdfService } from '../../../platform/pdf';
import { SettingsService } from '../../../platform/settings';
import { OrdersService, ServiceOrderRow } from '../../orders';
import {
  investigationResults,
  labSpecimenOrders,
  labSpecimens,
  ModalityRow,
  SpecimenRow,
} from '../infrastructure/schema';
import { DefinitionsService } from './definitions.service';
import { ageText, DiagnosticsSource } from './diagnostics-source';
import { ModalitiesService } from './modalities.service';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
const SCHEDULED_TEMPLATE = 'radiology.scheduled';
const LAB_OPEN: OrderStatus[] = ['ordered', 'collected', 'received', 'rejected', 'in_progress', 'resulted'];
const RAD_OPEN: OrderStatus[] = ['ordered', 'scheduled', 'in_progress', 'resulted'];

export const dateTime = (d: Date, timeZone: string) =>
  d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });

/**
 * Laboratory and radiology steps before the result (Phase 12): specimen collection, receipt, rejection and send-out
 * (R12-4, R12-9); scheduling on modalities and starting exams (R12-11); the departmental worklists (R12-13).
 * Processing needs the laboratory or radiology module of the subscription (R12-9).
 */
@Injectable()
export class ProcessingService implements OnModuleInit {
  constructor(
    private readonly orders: OrdersService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly numbers: DocumentNumberService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplates,
    private readonly pdf: PdfService,
    private readonly source: DiagnosticsSource,
    private readonly definitions: DefinitionsService,
    private readonly modalitiesService: ModalitiesService,
  ) {}

  onModuleInit(): void {
    this.templates.register(SCHEDULED_TEMPLATE, (db, n) => this.renderScheduled(db, n));
  }

  /** The order with its visit checked for the permission; the kind must match the department. */
  async order(db: Db, id: string, permission: string, kind?: 'lab' | 'radiology') {
    const row = await this.orders.load(db, id);
    if (kind && row.serviceKind !== kind) throw Errors.notFound('Order');
    const visit = await this.orders.visit(db, row.encounterId, permission);
    return { row, visit };
  }

  async assertModule(db: Db, tenantId: string, kind: 'lab' | 'radiology') {
    await this.entitlements.assertFeature(
      db,
      tenantId,
      kind === 'lab' ? 'module.laboratory' : 'module.radiology',
    );
  }

  private timeZone(db: Db, tenantId: string, branchId: string) {
    return this.settings.value<string>(db, tenantId, 'general.timeZone', {
      scopeType: 'branch',
      scopeId: branchId,
    });
  }

  // ---------------------------------------------------------------------------------------------- specimens
  async describeSpecimens(db: Db, rows: SpecimenRow[]): Promise<Specimen[]> {
    if (!rows.length) return [];
    const links = await db
      .select({ specimenId: labSpecimenOrders.specimenId, orderId: labSpecimenOrders.orderId })
      .from(labSpecimenOrders)
      .where(
        inArray(
          labSpecimenOrders.specimenId,
          rows.map((r) => r.id),
        ),
      );
    const orderRows = links.length
      ? await db.execute<{ id: string; number: string; service_name: string }>(
          sql`SELECT id, number, service_name FROM app.service_orders
               WHERE id IN (${sql.join(
                 links.map((l) => sql`${l.orderId}::uuid`),
                 sql`, `,
               )}) ORDER BY number`,
        )
      : { rows: [] };
    const names = await this.source.names(db, [
      ...new Set(rows.flatMap((r) => [r.collectedBy, r.receivedBy].filter((x): x is string => !!x))),
    ]);
    const ref = (id: string | null) => (id ? { id, name: names.get(id) ?? '' } : null);
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      patientId: r.patientId,
      encounterId: r.encounterId,
      branchId: r.branchId,
      sampleType: r.sampleType,
      status: r.status,
      collectedAt: r.collectedAt.toISOString(),
      collectedBy: ref(r.collectedBy)!,
      receivedAt: r.receivedAt?.toISOString() ?? null,
      receivedBy: ref(r.receivedBy),
      rejectedAt: r.rejectedAt?.toISOString() ?? null,
      rejectReason: r.rejectReason,
      orders: (orderRows.rows as { id: string; number: string; service_name: string }[])
        .filter((o) => links.some((l) => l.specimenId === r.id && l.orderId === o.id))
        .map((o) => ({ id: o.id, number: o.number, serviceName: o.service_name })),
      version: r.version,
    }));
  }

  private async specimen(db: Db, id: string, permission: string) {
    const [row] = await db.select().from(labSpecimens).where(eq(labSpecimens.id, id));
    if (!row) throw Errors.notFound('Specimen');
    await this.orders.visit(db, row.encounterId, permission);
    return row;
  }

  private async specimenOrders(db: Db, specimenId: string): Promise<ServiceOrderRow[]> {
    const r = await db.execute<{ id: string }>(
      sql`SELECT id FROM app.service_orders WHERE specimen_id = ${specimenId}::uuid ORDER BY number`,
    );
    return Promise.all(r.rows.map((x) => this.orders.load(db, x.id)));
  }

  async forVisit(db: Db, encounterId: string) {
    await this.orders.visit(db, encounterId, 'order:view');
    const rows = await db
      .select()
      .from(labSpecimens)
      .where(eq(labSpecimens.encounterId, encounterId))
      .orderBy(asc(labSpecimens.collectedAt));
    return { data: await this.describeSpecimens(db, rows) };
  }

  /** R12-4: one specimen per sample type for the chosen orders of one visit. */
  async collect(db: Db, tenantId: string, orderIds: string[], collectedAt?: string) {
    const ids = [...new Set(orderIds)];
    const rows = await Promise.all(ids.map((id) => this.order(db, id, 'specimen:collect', 'lab')));
    const encounterIds = new Set(rows.map((r) => r.row.encounterId));
    if (encounterIds.size > 1)
      throw Errors.validation([
        { field: 'orderIds', code: 'mixed_visits', message: 'Collect samples for one visit at a time.' },
      ]);
    rows.forEach(({ row }, i) => {
      if (row.status !== 'ordered' && row.status !== 'rejected')
        throw Errors.validation([
          {
            field: `orderIds.${i}`,
            code: 'not_collectable',
            message: `${row.number} is not waiting for a sample.`,
          },
        ]);
    });
    await this.assertModule(db, tenantId, 'lab');
    const when = collectedAt ? new Date(collectedAt) : new Date();
    if (when.getTime() > Date.now() + 5 * 60_000)
      throw Errors.validation([
        { field: 'collectedAt', code: 'future', message: 'The collection time cannot be in the future.' },
      ]);
    const services = await this.source.services(
      db,
      rows.map((r) => r.row.serviceId),
    );
    const groups = new Map<string, { sampleType: string; orders: ServiceOrderRow[] }>();
    for (const { row } of rows) {
      const def = (await this.definitions.current(db, services.get(row.serviceId)!)).definition;
      const sampleType = def.kind === 'lab' ? def.sampleType : 'Sample';
      const key = sampleType.toLowerCase();
      const g = groups.get(key) ?? { sampleType, orders: [] };
      g.orders.push(row);
      groups.set(key, g);
    }
    const first = rows[0]!.row;
    const actor = actorId()!;
    const created: SpecimenRow[] = [];
    for (const g of groups.values()) {
      const { number } = await this.numbers.issue(db, tenantId, 'specimen', first.branchId);
      const [sp] = await db
        .insert(labSpecimens)
        .values({
          id: newId(),
          tenantId,
          number,
          hospitalId: first.hospitalId,
          branchId: first.branchId,
          encounterId: first.encounterId,
          patientId: first.patientId,
          sampleType: g.sampleType,
          collectedAt: when,
          collectedBy: actor,
          createdBy: actor,
          updatedBy: actor,
        })
        .returning();
      for (const o of g.orders) {
        await db
          .insert(labSpecimenOrders)
          .values({ id: newId(), tenantId, specimenId: sp!.id, orderId: o.id });
        await this.orders.advance(db, o, { status: 'collected', specimenId: sp!.id });
      }
      await this.audit.record(db, {
        tenantId,
        action: 'specimen.collected',
        resourceType: 'lab_specimen',
        resourceId: sp!.id,
        branchId: first.branchId,
        changes: { number, sampleType: g.sampleType, orders: g.orders.map((o) => o.number) },
      });
      created.push(sp!);
    }
    return { data: await this.describeSpecimens(db, created) };
  }

  async receive(db: Db, tenantId: string, id: string, version: number) {
    const sp = await this.specimen(db, id, 'lab:process');
    if (sp.status !== 'collected')
      throw Errors.invalidTransition('Only a collected specimen can be received.');
    if (sp.version !== version) throw Errors.versionMismatch();
    await this.assertModule(db, tenantId, 'lab');
    const now = new Date();
    const [after] = await db
      .update(labSpecimens)
      .set({
        status: 'received',
        receivedAt: now,
        receivedBy: actorId(),
        version: sp.version + 1,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(and(eq(labSpecimens.id, id), eq(labSpecimens.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    for (const o of await this.specimenOrders(db, id))
      if (o.status === 'collected') await this.orders.advance(db, o, { status: 'received' });
    await this.audit.record(db, {
      tenantId,
      action: 'specimen.received',
      resourceType: 'lab_specimen',
      resourceId: id,
      branchId: sp.branchId,
      changes: { number: sp.number },
    });
    return (await this.describeSpecimens(db, [after]))[0]!;
  }

  /** LB-01: the specimen is kept; its orders go back to collection. */
  async reject(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const sp = await this.specimen(db, id, 'lab:process');
    if (sp.status === 'rejected') throw Errors.invalidTransition('This specimen is already rejected.');
    if (sp.version !== version) throw Errors.versionMismatch();
    await this.assertModule(db, tenantId, 'lab');
    const orders = await this.specimenOrders(db, id);
    if (orders.some((o) => !['collected', 'received', 'cancelled'].includes(o.status)))
      throw Errors.conflict('Results are being entered for this specimen; it can no longer be rejected.', {
        code: 'specimen_in_process',
      });
    const now = new Date();
    const [after] = await db
      .update(labSpecimens)
      .set({
        status: 'rejected',
        rejectedAt: now,
        rejectedBy: actorId(),
        rejectReason: reason,
        version: sp.version + 1,
        updatedAt: now,
        updatedBy: actorId(),
      })
      .where(and(eq(labSpecimens.id, id), eq(labSpecimens.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    for (const o of orders)
      if (o.status !== 'cancelled')
        await this.orders.advance(db, o, { status: 'rejected', externalLab: null, sentOutAt: null });
    await this.audit.record(db, {
      tenantId,
      action: 'specimen.rejected',
      resourceType: 'lab_specimen',
      resourceId: id,
      branchId: sp.branchId,
      reason,
      changes: { number: sp.number, orders: orders.map((o) => o.number) },
    });
    return (await this.describeSpecimens(db, [after]))[0]!;
  }

  /** R12-9: a received sample sent to an external laboratory; its result is entered from their report. */
  async sendOut(db: Db, tenantId: string, id: string, version: number, externalLab: string) {
    const { row } = await this.order(db, id, 'lab:process', 'lab');
    if (row.status !== 'received') throw Errors.invalidTransition('Only a received sample can be sent out.');
    if (row.version !== version) throw Errors.versionMismatch();
    await this.assertModule(db, tenantId, 'lab');
    const after = await this.orders.advance(db, row, { externalLab, sentOutAt: new Date() });
    await this.audit.record(db, {
      tenantId,
      action: 'service_order.sent_out',
      resourceType: 'service_order',
      resourceId: id,
      branchId: row.branchId,
      changes: { number: row.number, externalLab },
    });
    return (await this.orders.describe(db, [after]))[0]!;
  }

  /** Labels (R12-4): one 50 × 25 mm page per specimen with a Code 128 barcode of the specimen number. */
  async labels(db: Db, tenantId: string, ids: string[]) {
    const rows = await Promise.all(ids.map((id) => this.specimen(db, id, 'specimen:collect')));
    const patients = await this.source.patients(db, [...new Set(rows.map((r) => r.patientId))]);
    const tz = await this.timeZone(db, tenantId, rows[0]!.branchId);
    await this.audit.record(db, {
      tenantId,
      action: 'specimen.labels_printed',
      resourceType: 'lab_specimen',
      resourceId: rows[0]!.id,
      branchId: rows[0]!.branchId,
      changes: { specimens: rows.map((r) => r.number) },
    });
    return this.pdf.render('LABEL', { title: 'Specimen labels' }, (w) => {
      rows.forEach((r, i) => {
        if (i) w.page();
        const p = patients.get(r.patientId)!;
        const age = ageText(p.birthDate, p.birthDateEstimated)?.replace(' (approx.)', '') ?? '';
        w.text(`${p.name.slice(0, 22)}  ${p.sex.charAt(0).toUpperCase()} ${age}`, { bold: true });
        w.text(`${p.uhid} · ${r.sampleType}`.slice(0, 44));
        w.barcode(r.number, { height: 24 });
        w.text(`${r.number}  ${dateTime(r.collectedAt, tz).replace(',', '')}`, { size: 5 });
      });
    });
  }

  // ---------------------------------------------------------------------------------------------- radiology
  /** R12-11 / RD-01: books the order on a modality; overlapping bookings are refused. */
  async schedule(db: Db, tenantId: string, id: string, version: number, modalityId: string, start: string) {
    const { row } = await this.order(db, id, 'radiology:schedule', 'radiology');
    if (row.status !== 'ordered' && row.status !== 'scheduled')
      throw Errors.invalidTransition('Only an ordered or scheduled exam can be scheduled.');
    if (row.version !== version) throw Errors.versionMismatch();
    await this.assertModule(db, tenantId, 'radiology');
    const modality = await this.modalitiesService.load(db, modalityId);
    if (!modality.isActive || modality.branchId !== row.branchId)
      throw Errors.validation([
        {
          field: 'modalityId',
          code: 'not_found',
          message: 'Choose an active modality of the order’s branch.',
        },
      ]);
    const service = (await this.source.services(db, [row.serviceId])).get(row.serviceId)!;
    const def = (await this.definitions.current(db, service)).definition;
    const minutes = (def.kind === 'radiology' && def.durationMinutes) || modality.slotMinutes;
    const from = new Date(start);
    const to = new Date(from.getTime() + minutes * 60_000);
    // Serializes bookings of one modality (RD-01).
    await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${modalityId}, 12))`);
    const clash = await db.execute<{ number: string }>(
      sql`SELECT number FROM app.service_orders
           WHERE modality_id = ${modalityId}::uuid AND id <> ${id}::uuid AND status IN ('scheduled', 'in_progress')
             AND scheduled_start < ${to.toISOString()}::timestamptz AND scheduled_end > ${from.toISOString()}::timestamptz
           LIMIT 1`,
    );
    if (clash.rows.length)
      throw Errors.conflict(`${modality.name} is booked at that time (${clash.rows[0]!.number}).`, {
        code: 'slot_taken',
      });
    const after = await this.orders.advance(db, row, {
      status: 'scheduled',
      modalityId,
      scheduledStart: from,
      scheduledEnd: to,
    });
    await this.audit.record(db, {
      tenantId,
      action: 'service_order.scheduled',
      resourceType: 'service_order',
      resourceId: id,
      branchId: row.branchId,
      changes: { number: row.number, modality: modality.code, start: from.toISOString(), minutes },
    });
    const patient = await this.source.patient(db, row.patientId);
    if (patient?.email && !patient.optOuts.includes('email'))
      await this.notifications.enqueue(db, tenantId, {
        channel: 'email',
        template: SCHEDULED_TEMPLATE,
        recipient: patient.email,
        resourceType: 'service_order',
        resourceId: id,
        branchId: row.branchId,
        dedupeKey: `service_order:${id}:scheduled:${from.toISOString()}`,
      });
    return (await this.orders.describe(db, [after]))[0]!;
  }

  private async renderScheduled(db: Db, n: NotificationRow) {
    const row = await this.orders.load(db, n.resourceId).catch(() => null);
    if (!row || row.status !== 'scheduled' || !row.scheduledStart || !row.modalityId) return null;
    const [modality, l, patient, tz] = await Promise.all([
      this.modalitiesService.load(db, row.modalityId),
      this.source.letterhead(db, row.branchId),
      this.source.patient(db, row.patientId),
      this.timeZone(db, n.tenantId, row.branchId),
    ]);
    const service = (await this.source.services(db, [row.serviceId])).get(row.serviceId)!;
    const def = (await this.definitions.current(db, service)).definition;
    return {
      subject: `Your appointment for ${row.serviceName} at ${l.hospital}`,
      text: [
        `Dear ${patient?.name ?? 'patient'},`,
        '',
        `Your ${row.serviceName} is booked for ${dateTime(row.scheduledStart, tz)} (${modality.name}, ${l.branch}).`,
        ...(def.kind === 'radiology' && def.preparation ? ['', 'Preparation:', def.preparation] : []),
        '',
        `${l.organization}`,
        'This is an automated message.',
      ].join('\n'),
    };
  }

  async start(db: Db, tenantId: string, id: string, version: number) {
    const { row } = await this.order(db, id, 'radiology:perform', 'radiology');
    if (row.status !== 'ordered' && row.status !== 'scheduled')
      throw Errors.invalidTransition('Only an ordered or scheduled exam can be started.');
    if (row.version !== version) throw Errors.versionMismatch();
    await this.assertModule(db, tenantId, 'radiology');
    const after = await this.orders.advance(db, row, { status: 'in_progress', startedAt: new Date() });
    await this.audit.record(db, {
      tenantId,
      action: 'service_order.started',
      resourceType: 'service_order',
      resourceId: id,
      branchId: row.branchId,
      changes: { number: row.number },
    });
    return (await this.orders.describe(db, [after]))[0]!;
  }

  /** Bookings of a modality on a day (branch time zone). */
  async modalitySchedule(db: Db, tenantId: string, modalityId: string, date: string) {
    const modality: ModalityRow = await this.modalitiesService.load(db, modalityId);
    const chain = await this.access.chain(db, 'branch', modality.branchId);
    if (!chain) throw Errors.notFound('Modality');
    this.access.assert('order:view', chain, 'Modality');
    const tz = await this.timeZone(db, tenantId, modality.branchId);
    const r = await db.execute<{
      id: string;
      number: string;
      service_name: string;
      patient_name: string;
      scheduled_start: Date;
      scheduled_end: Date;
      status: string;
    }>(sql`SELECT o.id, o.number, o.service_name, p.name AS patient_name, o.scheduled_start, o.scheduled_end, o.status
             FROM app.service_orders o JOIN app.patients p ON p.id = o.patient_id
            WHERE o.modality_id = ${modalityId}::uuid AND o.status IN ('scheduled', 'in_progress', 'resulted', 'reported')
              AND (o.scheduled_start AT TIME ZONE ${tz})::date = ${date}::date
            ORDER BY o.scheduled_start`);
    return {
      timeZone: tz,
      data: r.rows.map((x) => ({
        orderId: x.id,
        orderNumber: x.number,
        serviceName: x.service_name,
        patientName: x.patient_name,
        start: new Date(x.scheduled_start).toISOString(),
        end: new Date(x.scheduled_end).toISOString(),
        status: x.status,
      })),
    };
  }

  // ---------------------------------------------------------------------------------------------- worklist
  async worklist(
    db: Db,
    tenantId: string,
    q: {
      kind: 'lab' | 'radiology';
      branchId: string;
      status?: string;
      from?: string;
      to?: string;
      search?: string;
      limit: number;
    },
  ): Promise<{ data: InvestigationWorklistItem[] }> {
    const chain = await this.access.chain(db, 'branch', q.branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert('order:view', chain, 'Branch');
    const statuses = q.status
      ? (q.status.split(',').map((s) => s.trim()) as OrderStatus[])
      : q.kind === 'lab'
        ? LAB_OPEN
        : RAD_OPEN;
    const tz = await this.timeZone(db, tenantId, q.branchId);
    const patientIds = q.search ? await this.source.matchPatients(db, q.search) : null;
    if (patientIds && !patientIds.length) return { data: [] };
    const r = await db.execute<{ id: string }>(
      sql`SELECT id FROM app.service_orders
           WHERE branch_id = ${q.branchId}::uuid AND service_kind = ${q.kind}
             AND status IN (${sql.join(
               statuses.map((s) => sql`${s}`),
               sql`, `,
             )})
             ${q.from ? sql`AND (ordered_at AT TIME ZONE ${tz})::date >= ${q.from}::date` : sql``}
             ${q.to ? sql`AND (ordered_at AT TIME ZONE ${tz})::date <= ${q.to}::date` : sql``}
             ${
               patientIds
                 ? sql`AND patient_id IN (${sql.join(
                     patientIds.map((p) => sql`${p}::uuid`),
                     sql`, `,
                   )})`
                 : sql``
             }
           ORDER BY (priority = 'urgent') DESC, coalesce(scheduled_start, ordered_at), number
           LIMIT ${q.limit}`,
    );
    const rows = await Promise.all(r.rows.map((x) => this.orders.load(db, x.id)));
    const [described, patients, working] = await Promise.all([
      this.orders.describe(db, rows),
      this.source.patients(db, [...new Set(rows.map((x) => x.patientId))]),
      rows.length
        ? db
            .select({
              id: investigationResults.id,
              orderId: investigationResults.orderId,
              status: investigationResults.status,
              versionNumber: investigationResults.versionNumber,
            })
            .from(investigationResults)
            .where(
              and(
                inArray(
                  investigationResults.orderId,
                  rows.map((x) => x.id),
                ),
                inArray(investigationResults.status, ['draft', 'entered']),
              ),
            )
        : Promise.resolve([]),
    ]);
    const now = Date.now();
    return {
      data: described.map((o, i) => {
        const p = patients.get(o.patientId)!;
        const w = working.find((x) => x.orderId === o.id);
        return {
          ...o,
          patient: {
            id: p.id,
            uhid: p.uhid,
            name: p.name,
            sex: p.sex,
            ageText: ageText(p.birthDate, p.birthDateEstimated),
          },
          overdue: !!rows[i]!.dueAt && rows[i]!.dueAt!.getTime() < now && o.status !== 'reported',
          working: w ? { id: w.id, status: w.status, versionNumber: w.versionNumber } : null,
        };
      }),
    };
  }

  /** Specimens collected at a branch recently, newest first (for reprinting labels). */
  async recentSpecimens(db: Db, branchId: string, since: Date) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert('order:view', chain, 'Branch');
    const rows = await db
      .select()
      .from(labSpecimens)
      .where(
        and(
          eq(labSpecimens.branchId, branchId),
          gte(labSpecimens.collectedAt, since),
          lt(labSpecimens.collectedAt, new Date(Date.now() + 60_000)),
        ),
      )
      .orderBy(desc(labSpecimens.collectedAt))
      .limit(200);
    return { data: await this.describeSpecimens(db, rows) };
  }
}
