import { Injectable } from '@nestjs/common';
import type { Charge } from '@hms/contracts';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { TariffsService } from '../../masters';
import { lineTax } from '../domain/rules';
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
   * Posts a charge priced by tariff. Returns null for an automatic consultation charge without a tariff; a manual
   * charge without a tariff is refused.
   */
  async post(
    db: Db,
    tenantId: string,
    ctx: ChargeContext,
    input: { serviceId: string; quantity: number; origin: 'consultation' | 'manual' },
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
      patientCategoryId: patient?.categoryId ?? undefined,
    });
    if (!tariff) {
      if (input.origin === 'consultation') return null;
      throw Errors.validation([
        {
          field: 'serviceId',
          code: 'no_tariff',
          message: 'This service has no price for this branch. Set a tariff in Masters first.',
        },
      ]);
    }
    const amount = tariff.amountMinor * input.quantity;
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
        description: service.name,
        quantity: input.quantity,
        unitPriceMinor: tariff.amountMinor,
        taxRateBp: service.taxRateBp,
        taxCode: service.taxCode,
        sacHsn: service.sacHsn,
        amountMinor: amount,
        taxMinor: lineTax(amount, service.taxRateBp),
        tariffId: tariff.id,
        origin: input.origin,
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
    const codes = await this.source.serviceCodes(db, [...new Set(rows.map((r) => r.serviceId))]);
    return rows.map((r) => ({
      id: r.id,
      encounterId: r.encounterId,
      service: { id: r.serviceId, code: codes.get(r.serviceId) ?? '' },
      description: r.description,
      quantity: r.quantity,
      unitPriceMinor: r.unitPriceMinor,
      amountMinor: r.amountMinor,
      taxRateBp: r.taxRateBp,
      taxMinor: r.taxMinor,
      origin: r.origin,
      status: r.status,
      billId: r.billId,
      cancelReason: r.cancelReason,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}
