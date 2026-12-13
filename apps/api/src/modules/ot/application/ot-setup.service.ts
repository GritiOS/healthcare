import { Injectable } from '@nestjs/common';
import type {
  AnaesthesiaType,
  CreateAnaesthesiaTypeInput,
  CreateOtChecklistItemInput,
  CreateTheatreInput,
  OtChecklistItem,
  ServicePackage,
  SetPackageItemsInput,
  Theatre,
  UpdateAnaesthesiaTypeInput,
  UpdateOtChecklistItemInput,
  UpdateTheatreInput,
} from '@hms/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import {
  anaesthesiaTypes,
  AnaesthesiaTypeRow,
  OtChecklistItemRow,
  otChecklistItems,
  packageItems,
  TheatreRow,
  theatres,
} from '../infrastructure/schema';
import { actorId, OtSource } from './ot-source';

/** Theatres, anaesthesia types, the pre-operative checklist and package rules (R15-20, R15-23, R15-26). */
@Injectable()
export class OtSetupService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly source: OtSource,
  ) {}

  async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
  }

  private duplicate(e: unknown, message: string): never {
    if (isPgError(e, PG.UNIQUE_VIOLATION)) throw Errors.conflict(message, { code: 'duplicate' });
    throw e;
  }

  /** A billable service of the hospital, optionally of a kind; field names the input for the error. */
  async assertService(db: Db, serviceId: string, field: string, kind?: string) {
    const s = (await this.source.services(db, [serviceId])).get(serviceId);
    if (!s?.isActive || (kind && s.kind !== kind))
      throw Errors.validation([
        {
          field,
          code: 'not_found',
          message: kind ? `Choose an active service of kind "${kind}".` : 'Choose an active service.',
        },
      ]);
    return s;
  }

  private async coded(db: Db, ids: (string | null)[]) {
    const services = await this.source.services(db, ids);
    return (id: string | null) => {
      if (!id) return null;
      const s = services.get(id);
      return { id, code: s?.code ?? '', name: s?.name ?? '' };
    };
  }

  // ------------------------------------------------------------------------------------------------ theatres
  async describeTheatres(db: Db, rows: TheatreRow[]): Promise<Theatre[]> {
    const service = await this.coded(
      db,
      rows.map((r) => r.serviceId),
    );
    return rows.map((r) => ({
      id: r.id,
      branchId: r.branchId,
      code: r.code,
      name: r.name,
      service: service(r.serviceId),
      isActive: r.isActive,
      version: r.version,
    }));
  }

  async theatres(db: Db, branchId: string) {
    await this.assertBranch(db, branchId, 'ot:view');
    const rows = await db
      .select()
      .from(theatres)
      .where(eq(theatres.branchId, branchId))
      .orderBy(asc(theatres.code));
    return { data: await this.describeTheatres(db, rows) };
  }

  async theatre(db: Db, id: string): Promise<TheatreRow | null> {
    const [row] = await db.select().from(theatres).where(eq(theatres.id, id));
    return row ?? null;
  }

  async createTheatre(db: Db, tenantId: string, input: CreateTheatreInput): Promise<Theatre> {
    await this.assertBranch(db, input.branchId, 'ot:configure');
    if (input.serviceId) await this.assertService(db, input.serviceId, 'serviceId');
    try {
      const [row] = await db
        .insert(theatres)
        .values({
          id: newId(),
          tenantId,
          branchId: input.branchId,
          code: input.code,
          name: input.name,
          serviceId: input.serviceId ?? null,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'theatre.created',
        resourceType: 'theatre',
        resourceId: row!.id,
        branchId: input.branchId,
        changes: { code: input.code, name: input.name, serviceId: input.serviceId ?? null },
      });
      return (await this.describeTheatres(db, [row!]))[0]!;
    } catch (e) {
      this.duplicate(e, 'A theatre with this code exists at this branch.');
    }
  }

  async updateTheatre(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateTheatreInput,
  ): Promise<Theatre> {
    const row = await this.theatre(db, id);
    if (!row) throw Errors.notFound('Theatre');
    await this.assertBranch(db, row.branchId, 'ot:configure');
    if (row.version !== version) throw Errors.versionMismatch();
    if (input.serviceId) await this.assertService(db, input.serviceId, 'serviceId');
    const [after] = await db
      .update(theatres)
      .set({ ...input, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(theatres.id, id), eq(theatres.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'theatre.updated',
      resourceType: 'theatre',
      resourceId: id,
      branchId: row.branchId,
      changes: input,
    });
    return (await this.describeTheatres(db, [after]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ anaesthesia types
  async describeAnaesthesia(db: Db, rows: AnaesthesiaTypeRow[]): Promise<AnaesthesiaType[]> {
    const service = await this.coded(
      db,
      rows.map((r) => r.serviceId),
    );
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      service: service(r.serviceId),
      isActive: r.isActive,
      version: r.version,
    }));
  }

  async anaesthesiaTypes(db: Db) {
    const rows = await db.select().from(anaesthesiaTypes).orderBy(asc(anaesthesiaTypes.name));
    return { data: await this.describeAnaesthesia(db, rows) };
  }

  async anaesthesiaType(db: Db, id: string): Promise<AnaesthesiaTypeRow | null> {
    const [row] = await db.select().from(anaesthesiaTypes).where(eq(anaesthesiaTypes.id, id));
    return row ?? null;
  }

  async createAnaesthesiaType(
    db: Db,
    tenantId: string,
    input: CreateAnaesthesiaTypeInput,
  ): Promise<AnaesthesiaType> {
    this.access.assertOrganization('ot:configure');
    if (input.serviceId) await this.assertService(db, input.serviceId, 'serviceId');
    try {
      const [row] = await db
        .insert(anaesthesiaTypes)
        .values({
          id: newId(),
          tenantId,
          code: input.code,
          name: input.name,
          serviceId: input.serviceId ?? null,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'anaesthesia_type.created',
        resourceType: 'anaesthesia_type',
        resourceId: row!.id,
        changes: { code: input.code, name: input.name },
      });
      return (await this.describeAnaesthesia(db, [row!]))[0]!;
    } catch (e) {
      this.duplicate(e, 'An anaesthesia type with this code exists.');
    }
  }

  async updateAnaesthesiaType(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateAnaesthesiaTypeInput,
  ): Promise<AnaesthesiaType> {
    this.access.assertOrganization('ot:configure');
    const row = await this.anaesthesiaType(db, id);
    if (!row) throw Errors.notFound('Anaesthesia type');
    if (row.version !== version) throw Errors.versionMismatch();
    if (input.serviceId) await this.assertService(db, input.serviceId, 'serviceId');
    const [after] = await db
      .update(anaesthesiaTypes)
      .set({ ...input, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(anaesthesiaTypes.id, id), eq(anaesthesiaTypes.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'anaesthesia_type.updated',
      resourceType: 'anaesthesia_type',
      resourceId: id,
      changes: input,
    });
    return (await this.describeAnaesthesia(db, [after]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ checklist
  private static item(r: OtChecklistItemRow): OtChecklistItem {
    return {
      id: r.id,
      label: r.label,
      sortOrder: r.sortOrder,
      isMandatory: r.isMandatory,
      isActive: r.isActive,
      version: r.version,
    };
  }

  async checklistItems(db: Db): Promise<OtChecklistItemRow[]> {
    return db
      .select()
      .from(otChecklistItems)
      .orderBy(asc(otChecklistItems.sortOrder), asc(otChecklistItems.label));
  }

  async checklist(db: Db) {
    return { data: (await this.checklistItems(db)).map(OtSetupService.item) };
  }

  async createChecklistItem(
    db: Db,
    tenantId: string,
    input: CreateOtChecklistItemInput,
  ): Promise<OtChecklistItem> {
    this.access.assertOrganization('ot:configure');
    const [row] = await db
      .insert(otChecklistItems)
      .values({ id: newId(), tenantId, ...input, createdBy: actorId(), updatedBy: actorId() })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'ot_checklist_item.created',
      resourceType: 'ot_checklist_item',
      resourceId: row!.id,
      changes: input,
    });
    return OtSetupService.item(row!);
  }

  async updateChecklistItem(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateOtChecklistItemInput,
  ): Promise<OtChecklistItem> {
    this.access.assertOrganization('ot:configure');
    const [row] = await db.select().from(otChecklistItems).where(eq(otChecklistItems.id, id));
    if (!row) throw Errors.notFound('Checklist item');
    if (row.version !== version) throw Errors.versionMismatch();
    const [after] = await db
      .update(otChecklistItems)
      .set({ ...input, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(otChecklistItems.id, id), eq(otChecklistItems.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'ot_checklist_item.updated',
      resourceType: 'ot_checklist_item',
      resourceId: id,
      changes: input,
    });
    return OtSetupService.item(after);
  }

  // ------------------------------------------------------------------------------------------------ packages
  /** Active included services of a package: service id → included quantity (null = any). */
  async packageRules(db: Db, packageServiceId: string): Promise<Map<string, number | null>> {
    const rows = await db
      .select()
      .from(packageItems)
      .where(and(eq(packageItems.packageServiceId, packageServiceId), eq(packageItems.isActive, true)));
    return new Map(rows.map((r) => [r.serviceId, r.quantity]));
  }

  async package(db: Db, packageServiceId: string): Promise<ServicePackage> {
    const pkg = await this.assertService(db, packageServiceId, 'id', 'package');
    const rules = await this.packageRules(db, packageServiceId);
    const service = await this.coded(db, [...rules.keys()]);
    return {
      package: { id: pkg.id, code: pkg.code, name: pkg.name },
      items: [...rules.entries()]
        .map(([id, quantity]) => ({ service: service(id)!, quantity }))
        .sort((a, b) => a.service.name.localeCompare(b.service.name)),
    };
  }

  /** Replaces the included services: listed ones are upserted and active, the others deactivated (never deleted). */
  async setPackage(
    db: Db,
    tenantId: string,
    packageServiceId: string,
    input: SetPackageItemsInput,
  ): Promise<ServicePackage> {
    this.access.assertOrganization('master:edit');
    await this.assertService(db, packageServiceId, 'id', 'package');
    const services = await this.source.services(
      db,
      input.items.map((i) => i.serviceId),
    );
    const errors = input.items.flatMap((i, n) => {
      const s = services.get(i.serviceId);
      if (!s?.isActive)
        return [
          { field: `items.${n}.serviceId`, code: 'not_found', message: 'Service not found or inactive.' },
        ];
      if (s.kind === 'package' || s.id === packageServiceId)
        return [
          { field: `items.${n}.serviceId`, code: 'package', message: 'A package cannot include a package.' },
        ];
      return [];
    });
    if (errors.length) throw Errors.validation(errors);
    await db
      .update(packageItems)
      .set({ isActive: false, updatedAt: new Date(), updatedBy: actorId() })
      .where(eq(packageItems.packageServiceId, packageServiceId));
    for (const i of input.items)
      await db
        .insert(packageItems)
        .values({
          id: newId(),
          tenantId,
          packageServiceId,
          serviceId: i.serviceId,
          quantity: i.quantity,
          updatedBy: actorId(),
        })
        .onConflictDoUpdate({
          target: [packageItems.tenantId, packageItems.packageServiceId, packageItems.serviceId],
          set: { quantity: i.quantity, isActive: true, updatedAt: new Date(), updatedBy: actorId() },
        });
    await this.audit.record(db, {
      tenantId,
      action: 'package.updated',
      resourceType: 'service',
      resourceId: packageServiceId,
      changes: { items: input.items },
    });
    return this.package(db, packageServiceId);
  }
}
