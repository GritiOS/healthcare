import { Injectable } from '@nestjs/common';
import type { Charge } from '@hms/contracts';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { TariffsService } from '../../masters';
import { inclusiveSplit, lineTax } from '../domain/rules';
import { ChargeRow, charges } from '../infrastructure/schema';
import { BillingSource } from './billing-source';

const actorId = () => RequestContextStore.get()?.actor?.id ?? null;

/** What a charge is posted against: an encounter and its branch and patient (ADJ-05). */
export interface ChargeContext {
  encounterId: string;
  hospitalId: string;
  branchId: string;
  patientId: string;
}

/**
 * Charge service: the one place that prices services for a patient (tariff resolution, R9-3, OP-07). OPD posts
 * consultation charges here; later phases post orders, medicines and beds.
 */
@Injectable()
export class ChargesService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly tariffs: TariffsService,
    private readonly source: BillingSource,
  ) {}

  async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
  }

  /**
   * Posts a charge priced by tariff. Returns null for an automatic consultation or order charge without a tariff
   * (an order is then "not priced", R11-7); a manual charge without a tariff is refused.
   */
  async post(
    db: Db,
    tenantId: string,
    ctx: ChargeContext,
    input: {
      serviceId: string;
      quantity: number;
      origin: 'consultation' | 'manual' | 'order' | 'bed' | 'ot' | 'ambulance';
      /** Doctor credited with the service for revenue share (R13-11). */
      doctorId?: string | null;
      /** Line text instead of the service name (bed days carry the date, R14-7). */
      description?: string;
      /** Name of the package that covers this service (R15-26): posted at zero, with or without a tariff. */
      includedIn?: string;
    },
  ): Promise<ChargeRow | null> {
    const service = await this.source.service(db, input.serviceId);
    if (!service?.isActive) {
      if (input.origin === 'consultation') return null;
      throw Errors.validation([
        { field: 'serviceId', code: 'not_found', message: 'Service not found or inactive.' },
      ]);
    }
    const patient = await this.source.patient(db, ctx.patientId);
    const tariff = await this.tariffs.resolve(db, tenantId, {
      serviceId: service.id,
      branchId: ctx.branchId,
      patientCategoryId:
        (await this.source.pricingCategory(db, ctx.encounterId, patient?.categoryId ?? null)) ?? undefined,
    });
    if (!tariff && !input.includedIn) {
      if (input.origin === 'consultation' || input.origin === 'order') return null;
      throw Errors.validation([
        {
          field: 'serviceId',
          code: 'no_tariff',
          message: 'This service has no price for this branch. Set a tariff in Masters first.',
        },
      ]);
    }
    if (input.doctorId && input.origin === 'manual' && !(await this.source.isMember(db, input.doctorId)))
      throw Errors.validation([{ field: 'doctorId', code: 'not_found', message: 'Doctor not found.' }]);
    const unit = input.includedIn ? 0 : tariff!.amountMinor;
    const amount = unit * input.quantity;
    const actor = actorId();
    const [row] = await db
      .insert(charges)
      .values({
        id: newId(),
        tenantId,
        hospitalId: ctx.hospitalId,
        branchId: ctx.branchId,
        patientId: ctx.patientId,
        encounterId: ctx.encounterId,
        serviceId: service.id,
        description: (
          (input.description ?? service.name) + (input.includedIn ? ` (in package ${input.includedIn})` : '')
        ).slice(0, 200),
        quantity: input.quantity,
        unitPriceMinor: unit,
        taxRateBp: service.taxRateBp,
        taxCode: service.taxCode,
        sacHsn: service.sacHsn,
        amountMinor: amount,
        taxMinor: lineTax(amount, service.taxRateBp),
        tariffId: tariff?.id ?? null,
        origin: input.origin,
        doctorMembershipId: input.doctorId ?? null,
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'charge.posted',
      resourceType: 'charge',
      resourceId: row!.id,
      branchId: ctx.branchId,
      changes: {
        encounterId: ctx.encounterId,
        service: service.code,
        quantity: input.quantity,
        amountMinor: amount,
        origin: input.origin,
      },
    });
    return row!;
  }

  /**
   * Posts a medicine supplied to a ward (R14-22): priced at MRP with the tax included, so the amount is the taxable
   * value worked back from MRP × quantity. System action: the supply's own permission check has already run.
   */
  async postMedicine(
    db: Db,
    tenantId: string,
    ctx: ChargeContext,
    input: {
      medicineId: string;
      description: string;
      quantity: number;
      mrpMinor: number;
      taxRateBp: number;
      sacHsn: string | null;
    },
  ): Promise<ChargeRow> {
    const gross = input.mrpMinor * input.quantity;
    const { taxable, tax } = inclusiveSplit(gross, input.taxRateBp);
    const actor = actorId();
    const [row] = await db
      .insert(charges)
      .values({
        id: newId(),
        tenantId,
        hospitalId: ctx.hospitalId,
        branchId: ctx.branchId,
        patientId: ctx.patientId,
        encounterId: ctx.encounterId,
        serviceId: null,
        medicineId: input.medicineId,
        description: input.description,
        quantity: input.quantity,
        unitPriceMinor: input.mrpMinor,
        taxRateBp: input.taxRateBp,
        taxCode: input.taxRateBp > 0 ? 'GST' : null,
        sacHsn: input.sacHsn,
        amountMinor: taxable,
        taxMinor: tax,
        origin: 'medicine',
        createdBy: actor,
        updatedBy: actor,
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'charge.posted',
      resourceType: 'charge',
      resourceId: row!.id,
      branchId: ctx.branchId,
      changes: {
        encounterId: ctx.encounterId,
        medicineId: input.medicineId,
        quantity: input.quantity,
        amountMinor: taxable,
        origin: 'medicine',
      },
    });
    return row!;
  }

  /**
   * Cancels a charge as part of another document's own action (a ward return, R14-22). Returns false when the
   * charge is no longer unbilled.
   */
  async cancelSystem(db: Db, tenantId: string, id: string, reason: string): Promise<boolean> {
    const [after] = await db
      .update(charges)
      .set({
        status: 'cancelled',
        cancelReason: reason,
        cancelledAt: new Date(),
        cancelledBy: actorId(),
        version: sql`${charges.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(charges.id, id), eq(charges.status, 'unbilled')))
      .returning();
    if (!after) return false;
    await this.audit.record(db, {
      tenantId,
      action: 'charge.cancelled',
      resourceType: 'charge',
      resourceId: id,
      branchId: after.branchId,
      reason,
      changes: { encounterId: after.encounterId, amountMinor: after.amountMinor, automatic: true },
    });
    return true;
  }

  async cancel(db: Db, tenantId: string, id: string, reason: string): Promise<Charge> {
    const [row] = await db.select().from(charges).where(eq(charges.id, id));
    if (!row) throw Errors.notFound('Charge');
    await this.assertBranch(db, row.branchId, 'charge:create');
    if (row.status !== 'unbilled')
      throw Errors.invalidTransition(
        row.status === 'billed'
          ? 'This charge is on a bill. Cancel the bill first.'
          : 'This charge is already cancelled.',
      );
    const [after] = await db
      .update(charges)
      .set({
        status: 'cancelled',
        cancelReason: reason,
        cancelledAt: new Date(),
        cancelledBy: actorId(),
        version: sql`${charges.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(charges.id, id), eq(charges.status, 'unbilled')))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'charge.cancelled',
      resourceType: 'charge',
      resourceId: id,
      branchId: row.branchId,
      reason,
      changes: { encounterId: row.encounterId, amountMinor: row.amountMinor },
    });
    return (await this.describe(db, [after]))[0]!;
  }

  /**
   * Cancels the charge of a cancelled order (R11-7). System action: the order's own permission check has already
   * run. Returns false when the charge is already on a bill.
   */
  async cancelForOrder(db: Db, tenantId: string, id: string, reason: string): Promise<boolean> {
    const [row] = await db.select().from(charges).where(eq(charges.id, id));
    if (!row || row.status === 'cancelled') return true;
    if (row.status !== 'unbilled') return false;
    const [after] = await db
      .update(charges)
      .set({
        status: 'cancelled',
        cancelReason: reason,
        cancelledAt: new Date(),
        cancelledBy: actorId(),
        version: sql`${charges.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(charges.id, id), eq(charges.status, 'unbilled')))
      .returning();
    if (!after) return false;
    await this.audit.record(db, {
      tenantId,
      action: 'charge.cancelled',
      resourceType: 'charge',
      resourceId: id,
      branchId: row.branchId,
      reason,
      changes: { encounterId: row.encounterId, amountMinor: row.amountMinor, order: true },
    });
    return true;
  }

  /** Current state of charges, for the order list. */
  async states(db: Db, ids: string[]): Promise<Map<string, { amountMinor: number; status: string }>> {
    if (!ids.length) return new Map();
    const rows = await db
      .select({ id: charges.id, amountMinor: charges.amountMinor, status: charges.status })
      .from(charges)
      .where(inArray(charges.id, ids));
    return new Map(rows.map((r) => [r.id, { amountMinor: r.amountMinor, status: r.status }]));
  }

  /**
   * Cancels the visit's unbilled charges when the visit ends without care (OP-04). System action: the visit's
   * own permission check has already run.
   */
  async cancelUnbilled(db: Db, tenantId: string, encounterId: string, reason: string): Promise<number> {
    const rows = await db
      .update(charges)
      .set({
        status: 'cancelled',
        cancelReason: reason,
        cancelledAt: new Date(),
        cancelledBy: actorId(),
        version: sql`${charges.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(charges.encounterId, encounterId), eq(charges.status, 'unbilled')))
      .returning();
    for (const r of rows)
      await this.audit.record(db, {
        tenantId,
        action: 'charge.cancelled',
        resourceType: 'charge',
        resourceId: r.id,
        branchId: r.branchId,
        reason,
        changes: { encounterId, amountMinor: r.amountMinor, automatic: true },
      });
    return rows.length;
  }

  forEncounters(db: Db, encounterIds: string[]): Promise<ChargeRow[]> {
    if (!encounterIds.length) return Promise.resolve([]);
    return db
      .select()
      .from(charges)
      .where(inArray(charges.encounterId, encounterIds))
      .orderBy(asc(charges.createdAt));
  }

  async describe(db: Db, rows: ChargeRow[]): Promise<Charge[]> {
    const [codes, doctors] = await Promise.all([
      this.source.serviceCodes(db, [...new Set(rows.flatMap((r) => (r.serviceId ? [r.serviceId] : [])))]),
      this.source.members(
        db,
        rows.map((r) => r.doctorMembershipId),
      ),
    ]);
    return rows.map((r) => ({
      id: r.id,
      encounterId: r.encounterId,
      service: r.serviceId ? { id: r.serviceId, code: codes.get(r.serviceId) ?? '' } : null,
      medicineId: r.medicineId,
      description: r.description,
      quantity: r.quantity,
      unitPriceMinor: r.unitPriceMinor,
      amountMinor: r.amountMinor,
      taxRateBp: r.taxRateBp,
      taxMinor: r.taxMinor,
      origin: r.origin,
      doctor: r.doctorMembershipId
        ? { id: r.doctorMembershipId, name: doctors.get(r.doctorMembershipId) ?? '' }
        : null,
      status: r.status,
      billId: r.billId,
      cancelReason: r.cancelReason,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}
