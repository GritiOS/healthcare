import { Injectable } from '@nestjs/common';
import type { CreateTariffInput, Tariff } from '@hms/contracts';
import { and, asc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { pickTariff } from '../domain/rules';
import { patientCategories, services, tariffs } from '../infrastructure/schema';

type TariffRow = typeof tariffs.$inferSelect;
const toTariff = (r: TariffRow): Tariff => ({
  id: r.id,
  serviceId: r.serviceId,
  scopeType: r.scopeType as Tariff['scopeType'],
  scopeId: r.scopeId,
  patientCategoryId: r.patientCategoryId,
  amountMinor: r.amountMinor,
  effectiveFrom: r.effectiveFrom.toISOString(),
  effectiveTo: r.effectiveTo?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
});

/** Allowance for clock differences when a tariff starts "now". */
const BACKDATE_TOLERANCE_MS = 5 * 60_000;

/** Service tariffs with organization → hospital → branch overrides and patient categories (MD-01…MD-03). */
@Injectable()
export class TariffsService {
  constructor(
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  async list(
    db: Db,
    q: { serviceId?: string; scopeType?: string; scopeId?: string; current: boolean; limit: number },
  ): Promise<Tariff[]> {
    const now = new Date();
    const rows = await db
      .select()
      .from(tariffs)
      .where(
        and(
          q.serviceId ? eq(tariffs.serviceId, q.serviceId) : undefined,
          q.scopeType ? eq(tariffs.scopeType, q.scopeType) : undefined,
          q.scopeId ? eq(tariffs.scopeId, q.scopeId) : undefined,
          q.current ? or(isNull(tariffs.effectiveTo), gt(tariffs.effectiveTo, now)) : undefined,
        ),
      )
      .orderBy(asc(tariffs.serviceId), asc(tariffs.scopeType), asc(tariffs.effectiveFrom))
      .limit(q.limit);
    return rows.map(toTariff);
  }

  async create(db: Db, tenantId: string, input: CreateTariffInput, field = ''): Promise<Tariff> {
    const f = (name: string) => (field ? `${field}.${name}` : name);
    const scopeId = input.scopeType === 'organization' ? tenantId : input.scopeId;
    if (!scopeId)
      throw Errors.validation([
        { field: f('scopeId'), code: 'required', message: 'Choose the hospital or branch.' },
      ]);
    const chain = await this.access.chain(db, input.scopeType, scopeId);
    if (!chain)
      throw Errors.validation([
        { field: f('scopeId'), code: 'not_found', message: 'Hospital or branch not found.' },
      ]);
    this.access.assert('tariff:edit', chain, 'Scope');
    const [service] = await db
      .select({ isActive: services.isActive })
      .from(services)
      .where(eq(services.id, input.serviceId));
    if (!service?.isActive)
      throw Errors.validation([
        { field: f('serviceId'), code: 'not_found', message: 'Service not found or inactive.' },
      ]);
    if (input.patientCategoryId) {
      const [cat] = await db
        .select({ isActive: patientCategories.isActive })
        .from(patientCategories)
        .where(eq(patientCategories.id, input.patientCategoryId));
      if (!cat?.isActive)
        throw Errors.validation([
          {
            field: f('patientCategoryId'),
            code: 'not_found',
            message: 'Patient category not found or inactive.',
          },
        ]);
    }
    const from = input.effectiveFrom ? new Date(input.effectiveFrom) : new Date();
    if (from.getTime() < Date.now() - BACKDATE_TOLERANCE_MS)
      throw Errors.validation([
        {
          field: f('effectiveFrom'),
          code: 'past',
          message: 'Tariffs cannot start in the past; past bills keep their prices.',
        },
      ]);
    const sameSeries = and(
      eq(tariffs.serviceId, input.serviceId),
      eq(tariffs.scopeType, input.scopeType),
      eq(tariffs.scopeId, scopeId),
      input.patientCategoryId
        ? eq(tariffs.patientCategoryId, input.patientCategoryId)
        : isNull(tariffs.patientCategoryId),
    );
    // Serialize changes to one series, then splice the new row in (MD-03).
    const series = await db
      .select()
      .from(tariffs)
      .where(sameSeries)
      .orderBy(asc(tariffs.effectiveFrom))
      .for('update');
    if (series.some((r) => r.effectiveFrom.getTime() === from.getTime()))
      throw Errors.conflict('A tariff already starts at this time for this service, scope and category.', {
        field: f('effectiveFrom'),
      });
    const next = series.find((r) => r.effectiveFrom > from);
    await db
      .update(tariffs)
      .set({ effectiveTo: from })
      .where(
        and(
          sameSeries,
          lte(tariffs.effectiveFrom, from),
          or(isNull(tariffs.effectiveTo), gt(tariffs.effectiveTo, from)),
        ),
      );
    const [row] = await db
      .insert(tariffs)
      .values({
        id: newId(),
        tenantId,
        serviceId: input.serviceId,
        scopeType: input.scopeType,
        scopeId,
        patientCategoryId: input.patientCategoryId ?? null,
        amountMinor: input.amountMinor,
        effectiveFrom: from,
        effectiveTo: next?.effectiveFrom ?? null,
        createdBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .returning();
    const t = toTariff(row!);
    await this.audit.record(db, {
      tenantId,
      action: 'tariff.created',
      resourceType: 'tariff',
      resourceId: t.id,
      branchId: chain.branchId,
      changes: { serviceId: input.serviceId, amountMinor: input.amountMinor, effectiveFrom: t.effectiveFrom },
    });
    return t;
  }

  /** MD-02 resolution for billing (Phase 13) and price display. */
  async resolve(
    db: Db,
    tenantId: string,
    q: { serviceId: string; branchId: string; patientCategoryId?: string; at?: string },
  ): Promise<Tariff | null> {
    const chain = await this.access.chain(db, 'branch', q.branchId);
    if (!chain) throw Errors.notFound('Branch');
    const at = q.at ? new Date(q.at) : new Date();
    const rows = await db
      .select()
      .from(tariffs)
      .where(
        and(
          eq(tariffs.serviceId, q.serviceId),
          or(
            and(eq(tariffs.scopeType, 'branch'), eq(tariffs.scopeId, q.branchId)),
            and(eq(tariffs.scopeType, 'hospital'), eq(tariffs.scopeId, chain.hospitalId!)),
            and(eq(tariffs.scopeType, 'organization'), eq(tariffs.scopeId, tenantId)),
          ),
          lte(tariffs.effectiveFrom, at),
          or(isNull(tariffs.effectiveTo), sql`${tariffs.effectiveTo} > ${at}`),
        ),
      );
    const hit = pickTariff(
      rows.map((r) => ({ ...r, scopeType: r.scopeType as Tariff['scopeType'] })),
      q.patientCategoryId ?? null,
      at,
    );
    return hit ? toTariff(hit) : null;
  }
}
