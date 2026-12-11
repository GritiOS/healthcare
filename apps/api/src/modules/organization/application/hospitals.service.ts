import { Injectable } from '@nestjs/common';
import type { CreateHospitalInput, Hospital, UpdateHospitalInput } from '@hms/contracts';
import { and, asc, count, eq, gt, inArray, sql } from 'drizzle-orm';
import { AuditService, diffChanges } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { OutboxService } from '../../../platform/events';
import { Cursor, Errors, page } from '../../../platform/http';
import { StructureRules } from '../domain/structure-rules';
import { addressToColumns, toHospital } from '../infrastructure/mappers';
import { branches, hospitals } from '../infrastructure/schema';
import { lockTenantStructure } from './structure-lock';

const AUDITED: (keyof Hospital)[] = [
  'name',
  'legalEntityName',
  'gstin',
  'registrationNumber',
  'contactEmail',
  'contactPhone',
  'address',
  'isActive',
];

@Injectable()
export class HospitalsService {
  constructor(
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly entitlements: EntitlementService,
    private readonly access: AccessService,
  ) {}

  async list(db: Db, q: { isActive?: boolean; cursor?: string; limit: number }) {
    const filter = await this.access.listFilter(db, 'hospital:view');
    if (!filter.all && filter.hospitalIds.size === 0) return page([], q.limit);
    const after = Cursor.decode(q.cursor);
    const rows = await db
      .select()
      .from(hospitals)
      .where(
        and(
          filter.all ? undefined : inArray(hospitals.id, [...filter.hospitalIds]),
          q.isActive === undefined ? undefined : eq(hospitals.isActive, q.isActive),
          after ? gt(hospitals.id, after) : undefined,
        ),
      )
      .orderBy(asc(hospitals.id))
      .limit(q.limit + 1);
    return page(rows.map(toHospital), q.limit);
  }

  async get(db: Db, id: string, permission = 'hospital:view'): Promise<Hospital> {
    const [row] = await db.select().from(hospitals).where(eq(hospitals.id, id));
    if (!row) throw Errors.notFound('Hospital');
    this.access.assert(permission, { organizationId: row.tenantId, hospitalId: row.id }, 'Hospital');
    return toHospital(row);
  }

  async create(db: Db, tenantId: string, input: CreateHospitalInput): Promise<Hospital> {
    this.access.assertOrganization('hospital:create');
    return this.insert(db, tenantId, input);
  }

  /** Inserts without an access check; `isDefault` is used only by tenant provisioning. */
  async insert(
    db: Db,
    tenantId: string,
    input: CreateHospitalInput,
    opts: { isDefault?: boolean } = {},
  ): Promise<Hospital> {
    await lockTenantStructure(db, tenantId);
    await this.entitlements.assertCanAdd(db, tenantId, 'hospitals', await this.activeCount(db));
    const actorId = RequestContextStore.get()?.actor?.id ?? null;
    const [row] = await db
      .insert(hospitals)
      .values({
        id: newId(),
        tenantId,
        code: input.code,
        name: input.name,
        legalEntityName: input.legalEntityName ?? null,
        gstin: input.gstin ?? null,
        registrationNumber: input.registrationNumber ?? null,
        contactEmail: input.contactEmail ?? null,
        contactPhone: input.contactPhone ?? null,
        ...addressToColumns(input.address),
        isDefault: opts.isDefault ?? false,
        createdBy: actorId,
        updatedBy: actorId,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) throw Errors.conflict(`Hospital code ${input.code} is already in use.`, { field: 'code' });
    const hospital = toHospital(row);
    await this.audit.record(db, {
      tenantId,
      action: 'hospital.created',
      resourceType: 'hospital',
      resourceId: hospital.id,
    });
    await this.outbox.add(db, {
      tenantId,
      type: 'hospital.created',
      aggregateType: 'hospital',
      aggregateId: hospital.id,
      payload: { hospitalId: hospital.id, code: hospital.code },
    });
    return hospital;
  }

  async update(db: Db, tenantId: string, id: string, input: UpdateHospitalInput, expectedVersion: number) {
    const before = await this.get(db, id, 'hospital:edit');
    return this.write(db, tenantId, before, expectedVersion, 'hospital.updated', {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.legalEntityName !== undefined && { legalEntityName: input.legalEntityName }),
      ...(input.gstin !== undefined && { gstin: input.gstin }),
      ...(input.registrationNumber !== undefined && { registrationNumber: input.registrationNumber }),
      ...(input.contactEmail !== undefined && { contactEmail: input.contactEmail }),
      ...(input.contactPhone !== undefined && { contactPhone: input.contactPhone }),
      ...(input.address !== undefined && addressToColumns(input.address)),
    });
  }

  async setActive(
    db: Db,
    tenantId: string,
    id: string,
    active: boolean,
    expectedVersion: number,
    reason?: string,
  ) {
    const before = await this.get(db, id, 'hospital:edit');
    await lockTenantStructure(db, tenantId);
    if (before.isActive === active) {
      throw Errors.invalidTransition(`Hospital is already ${active ? 'active' : 'inactive'}.`);
    }
    if (active) {
      await this.entitlements.assertCanAdd(db, tenantId, 'hospitals', await this.activeCount(db));
    } else {
      const [{ n }] = (await db
        .select({ n: count() })
        .from(branches)
        .where(and(eq(branches.hospitalId, id), eq(branches.isActive, true)))) as [{ n: number }];
      StructureRules.assertCanDeactivateHospital(await this.activeCount(db), n);
    }
    return this.write(
      db,
      tenantId,
      before,
      expectedVersion,
      active ? 'hospital.activated' : 'hospital.deactivated',
      { isActive: active },
      reason,
    );
  }

  /** Whether a hospital exists in the tenant and is active (used by branches). */
  async findActiveState(db: Db, id: string): Promise<boolean | undefined> {
    const [row] = await db
      .select({ isActive: hospitals.isActive })
      .from(hospitals)
      .where(eq(hospitals.id, id));
    return row?.isActive;
  }

  private async activeCount(db: Db): Promise<number> {
    const [{ n }] = (await db.select({ n: count() }).from(hospitals).where(eq(hospitals.isActive, true))) as [
      { n: number },
    ];
    return n;
  }

  private async write(
    db: Db,
    tenantId: string,
    before: Hospital,
    expectedVersion: number,
    action: string,
    values: Partial<typeof hospitals.$inferInsert>,
    reason?: string,
  ): Promise<Hospital> {
    const [row] = await db
      .update(hospitals)
      .set({
        ...values,
        version: sql`${hospitals.version} + 1`,
        updatedAt: new Date(),
        updatedBy: RequestContextStore.get()?.actor?.id ?? null,
      })
      .where(and(eq(hospitals.id, before.id), eq(hospitals.version, expectedVersion)))
      .returning();
    if (!row) throw Errors.versionMismatch();
    const after = toHospital(row);
    await this.audit.record(db, {
      tenantId,
      action,
      resourceType: 'hospital',
      resourceId: after.id,
      reason,
      changes: diffChanges(before, after, AUDITED),
    });
    await this.outbox.add(db, {
      tenantId,
      type: action,
      aggregateType: 'hospital',
      aggregateId: after.id,
      payload: { hospitalId: after.id, isActive: after.isActive },
    });
    return after;
  }
}
