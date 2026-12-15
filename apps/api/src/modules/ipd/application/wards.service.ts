import { Injectable } from '@nestjs/common';
import type {
  Bed,
  BedBoard,
  BedCategory,
  BedStatus,
  CreateBedCategoryInput,
  CreateBedInput,
  CreateWardInput,
  UpdateBedCategoryInput,
  UpdateBedInput,
  UpdateWardInput,
  Ward,
} from '@hms/contracts';
import { BED_STATUSES } from '@hms/contracts';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { EntitlementService } from '../../../platform/entitlements';
import { Errors } from '../../../platform/http';
import { BED_ACTIONS, BedAction } from '../domain/rules';
import {
  admissions,
  bedCategories,
  BedCategoryRow,
  BedRow,
  beds,
  emergencyCases,
  WardRow,
  wards,
} from '../infrastructure/schema';
import { BedHousekeeping } from './bed-housekeeping';
import { actorId, IpdSource } from './ipd-source';

/** Bed categories, wards, beds and the bed board (R14-1 to R14-3). */
@Injectable()
export class WardsService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly source: IpdSource,
    private readonly housekeeping: BedHousekeeping,
  ) {}

  // ------------------------------------------------------------------------------------------------ access
  async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
  }

  /** A ward, checked at its department when it has one (department-scoped staff such as nurses). */
  async assertWard(db: Db, ward: WardRow, permission: string) {
    const chain = ward.departmentId
      ? await this.access.chain(db, 'department', ward.departmentId)
      : await this.access.chain(db, 'branch', ward.branchId);
    if (!chain) throw Errors.notFound('Ward');
    this.access.assert(permission, chain, 'Ward');
  }

  async canWard(db: Db, ward: WardRow, permission: string): Promise<boolean> {
    const chain = ward.departmentId
      ? await this.access.chain(db, 'department', ward.departmentId)
      : await this.access.chain(db, 'branch', ward.branchId);
    return !!chain && this.access.covers(permission, chain);
  }

  private duplicate(e: unknown, message: string): never {
    if (isPgError(e, PG.UNIQUE_VIOLATION)) throw Errors.conflict(message, { code: 'duplicate' });
    throw e;
  }

  // ------------------------------------------------------------------------------------------------ categories
  private async describeCategories(db: Db, rows: BedCategoryRow[]): Promise<BedCategory[]> {
    const services = await this.source.services(
      db,
      rows.map((r) => r.serviceId),
    );
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      service: { id: r.serviceId, ...(services.get(r.serviceId) ?? { code: '', name: '' }) },
      isActive: r.isActive,
      version: r.version,
    }));
  }

  async categories(db: Db) {
    const rows = await db.select().from(bedCategories).orderBy(asc(bedCategories.name));
    return { data: await this.describeCategories(db, rows) };
  }

  private async assertBedService(db: Db, serviceId: string) {
    const s = await this.source.service(db, serviceId);
    if (!s?.isActive || s.kind !== 'bed')
      throw Errors.validation([
        { field: 'serviceId', code: 'not_bed', message: 'Choose an active service of kind "bed".' },
      ]);
  }

  async createCategory(db: Db, tenantId: string, input: CreateBedCategoryInput): Promise<BedCategory> {
    this.access.assertOrganization('master:edit');
    await this.assertBedService(db, input.serviceId);
    try {
      const [row] = await db
        .insert(bedCategories)
        .values({ id: newId(), tenantId, ...input, createdBy: actorId(), updatedBy: actorId() })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'bed_category.created',
        resourceType: 'bed_category',
        resourceId: row!.id,
        changes: { code: input.code, name: input.name, serviceId: input.serviceId },
      });
      return (await this.describeCategories(db, [row!]))[0]!;
    } catch (e) {
      this.duplicate(e, 'A bed category with this code exists.');
    }
  }

  async updateCategory(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateBedCategoryInput,
  ): Promise<BedCategory> {
    this.access.assertOrganization('master:edit');
    const [row] = await db.select().from(bedCategories).where(eq(bedCategories.id, id));
    if (!row) throw Errors.notFound('Bed category');
    if (row.version !== version) throw Errors.versionMismatch();
    if (input.serviceId) await this.assertBedService(db, input.serviceId);
    const [after] = await db
      .update(bedCategories)
      .set({ ...input, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(bedCategories.id, id), eq(bedCategories.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'bed_category.updated',
      resourceType: 'bed_category',
      resourceId: id,
      changes: input,
    });
    return (await this.describeCategories(db, [after]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ wards
  private async describeWards(db: Db, rows: WardRow[]): Promise<Ward[]> {
    const ids = rows.map((r) => r.id);
    const [depts, counts] = await Promise.all([
      this.source.departmentNames(
        db,
        rows.map((r) => r.departmentId),
      ),
      ids.length
        ? db
            .select({ wardId: beds.wardId, n: count() })
            .from(beds)
            .where(and(inArray(beds.wardId, ids), eq(beds.isActive, true)))
            .groupBy(beds.wardId)
        : Promise.resolve([]),
    ]);
    const n = new Map(counts.map((c) => [c.wardId, Number(c.n)]));
    return rows.map((r) => ({
      id: r.id,
      hospitalId: r.hospitalId,
      branchId: r.branchId,
      department: r.departmentId ? { id: r.departmentId, name: depts.get(r.departmentId) ?? '' } : null,
      kind: r.kind,
      code: r.code,
      name: r.name,
      isActive: r.isActive,
      beds: n.get(r.id) ?? 0,
      version: r.version,
    }));
  }

  async loadWard(db: Db, id: string, permission: string): Promise<WardRow> {
    const [row] = await db.select().from(wards).where(eq(wards.id, id));
    if (!row) throw Errors.notFound('Ward');
    await this.assertWard(db, row, permission);
    return row;
  }

  async wardList(db: Db, branchId: string) {
    await this.assertBranch(db, branchId, 'ipd:view');
    const rows = await db.select().from(wards).where(eq(wards.branchId, branchId)).orderBy(asc(wards.code));
    return { data: await this.describeWards(db, rows) };
  }

  private async assertDepartment(db: Db, branchId: string, departmentId: string) {
    const d = await this.source.department(db, departmentId);
    if (!d?.isActive || d.branchId !== branchId)
      throw Errors.validation([
        { field: 'departmentId', code: 'not_found', message: 'Department not found at this branch.' },
      ]);
  }

  async createWard(db: Db, tenantId: string, input: CreateWardInput): Promise<Ward> {
    await this.assertBranch(db, input.branchId, 'ward:manage');
    const branch = await this.source.branch(db, input.branchId);
    if (!branch?.isActive)
      throw Errors.validation([{ field: 'branchId', code: 'inactive', message: 'The branch is inactive.' }]);
    if (input.departmentId) await this.assertDepartment(db, input.branchId, input.departmentId);
    try {
      const [row] = await db
        .insert(wards)
        .values({
          id: newId(),
          tenantId,
          hospitalId: branch.hospitalId,
          branchId: input.branchId,
          departmentId: input.departmentId ?? null,
          kind: input.kind,
          code: input.code,
          name: input.name,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'ward.created',
        resourceType: 'ward',
        resourceId: row!.id,
        branchId: input.branchId,
        changes: {
          code: input.code,
          name: input.name,
          kind: input.kind,
          departmentId: input.departmentId ?? null,
        },
      });
      return (await this.describeWards(db, [row!]))[0]!;
    } catch (e) {
      this.duplicate(e, 'A ward with this code exists at the branch.');
    }
  }

  async updateWard(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateWardInput,
  ): Promise<Ward> {
    const [row] = await db.select().from(wards).where(eq(wards.id, id));
    if (!row) throw Errors.notFound('Ward');
    await this.assertBranch(db, row.branchId, 'ward:manage');
    if (row.version !== version) throw Errors.versionMismatch();
    if (input.departmentId) await this.assertDepartment(db, row.branchId, input.departmentId);
    if (input.isActive === false) {
      const [busy] = await db
        .select({ n: count() })
        .from(beds)
        .where(and(eq(beds.wardId, id), inArray(beds.status, ['reserved', 'occupied'])));
      if (Number(busy?.n ?? 0) > 0)
        throw Errors.invalidTransition('Patients are in this ward. Move them before closing it.');
    }
    const [after] = await db
      .update(wards)
      .set({ ...input, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(wards.id, id), eq(wards.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'ward.updated',
      resourceType: 'ward',
      resourceId: id,
      branchId: row.branchId,
      changes: input,
    });
    return (await this.describeWards(db, [after]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ beds
  async describeBeds(db: Db, rows: BedRow[]): Promise<Bed[]> {
    if (!rows.length) return [];
    const uniqIds = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const [wardRows, cats, adms] = await Promise.all([
      db
        .select()
        .from(wards)
        .where(inArray(wards.id, uniqIds(rows.map((r) => r.wardId)))),
      db
        .select({ id: bedCategories.id, name: bedCategories.name })
        .from(bedCategories)
        .where(inArray(bedCategories.id, uniqIds(rows.map((r) => r.categoryId)))),
      (async () => {
        const ids = uniqIds(rows.map((r) => r.currentAdmissionId));
        return ids.length ? db.select().from(admissions).where(inArray(admissions.id, ids)) : [];
      })(),
    ]);
    const caseIds = uniqIds(rows.map((r) => r.currentCaseId));
    const cases = caseIds.length
      ? await db
          .select({ id: emergencyCases.id, encounterId: emergencyCases.encounterId })
          .from(emergencyCases)
          .where(inArray(emergencyCases.id, caseIds))
      : [];
    const encounters = await this.source.encounters(db, [
      ...adms.map((a) => a.encounterId),
      ...cases.map((c) => c.encounterId),
    ]);
    const caseOf = new Map(cases.map((c) => [c.id, c]));
    const [patients, doctors] = await Promise.all([
      this.source.patients(
        db,
        adms.map((a) => a.patientId),
      ),
      this.source.members(
        db,
        [...encounters.values()].map((e) => e.doctorId),
      ),
    ]);
    const wardOf = new Map(wardRows.map((w) => [w.id, w]));
    const catName = new Map(cats.map((c) => [c.id, c.name]));
    const admOf = new Map(adms.map((a) => [a.id, a]));
    return rows.map((r) => {
      const w = wardOf.get(r.wardId);
      const a = r.currentAdmissionId ? admOf.get(r.currentAdmissionId) : undefined;
      const e = a ? encounters.get(a.encounterId) : undefined;
      const p = a ? patients.get(a.patientId) : undefined;
      return {
        id: r.id,
        ward: { id: r.wardId, code: w?.code ?? '', name: w?.name ?? '' },
        code: r.code,
        room: r.room,
        category: { id: r.categoryId, name: catName.get(r.categoryId) ?? '' },
        status: r.status,
        blockReason: r.blockReason,
        isActive: r.isActive,
        statusChangedAt: r.statusChangedAt.toISOString(),
        admission: a
          ? {
              id: a.id,
              number: a.number,
              patient: { id: a.patientId, name: p?.name ?? '', uhid: p?.uhid ?? '' },
              doctor: { id: e?.doctorId ?? '', name: doctors.get(e?.doctorId ?? '') ?? '' },
              admittedAt: a.admittedAt.toISOString(),
            }
          : null,
        emergencyCase: (() => {
          const c = r.currentCaseId ? caseOf.get(r.currentCaseId) : undefined;
          return c ? { id: c.id, number: encounters.get(c.encounterId)?.number ?? '' } : null;
        })(),
        version: r.version,
      };
    });
  }

  /** Active beds of the organization (gauge for `limit.beds`, R14-2). */
  async activeBeds(db: Db): Promise<number> {
    const [r] = await db.select({ n: count() }).from(beds).where(eq(beds.isActive, true));
    return Number(r?.n ?? 0);
  }

  async loadBed(
    db: Db,
    id: string,
    permission: string,
    lock = false,
  ): Promise<{ bed: BedRow; ward: WardRow }> {
    const q = db.select().from(beds).where(eq(beds.id, id));
    const [bed] = lock ? await q.for('update') : await q;
    if (!bed) throw Errors.notFound('Bed');
    const [ward] = await db.select().from(wards).where(eq(wards.id, bed.wardId));
    await this.assertWard(db, ward!, permission);
    return { bed, ward: ward! };
  }

  async bedList(
    db: Db,
    q: { branchId: string; wardId?: string; status?: BedStatus; categoryId?: string },
  ): Promise<{ data: Bed[] }> {
    await this.assertBranch(db, q.branchId, 'ipd:view');
    const rows = await db
      .select({ bed: beds })
      .from(beds)
      .innerJoin(wards, eq(wards.id, beds.wardId))
      .where(
        and(
          eq(beds.branchId, q.branchId),
          q.wardId ? eq(beds.wardId, q.wardId) : undefined,
          q.status ? eq(beds.status, q.status) : undefined,
          q.categoryId ? eq(beds.categoryId, q.categoryId) : undefined,
        ),
      )
      .orderBy(asc(wards.code), asc(beds.code));
    return {
      data: await this.describeBeds(
        db,
        rows.map((r) => r.bed),
      ),
    };
  }

  async board(db: Db, branchId: string): Promise<BedBoard> {
    await this.assertBranch(db, branchId, 'ipd:view');
    const wardRows = await db
      .select()
      .from(wards)
      // The emergency department's bays have their own board (R14-42).
      .where(and(eq(wards.branchId, branchId), eq(wards.isActive, true), eq(wards.kind, 'inpatient')))
      .orderBy(asc(wards.code));
    const visible: WardRow[] = [];
    for (const w of wardRows) if (await this.canWard(db, w, 'ipd:view')) visible.push(w);
    const bedRows = visible.length
      ? await db
          .select()
          .from(beds)
          .where(
            and(
              inArray(
                beds.wardId,
                visible.map((w) => w.id),
              ),
              eq(beds.isActive, true),
            ),
          )
          .orderBy(asc(beds.code))
      : [];
    const described = await this.describeBeds(db, bedRows);
    const depts = await this.source.departmentNames(
      db,
      visible.map((w) => w.departmentId),
    );
    const counts = Object.fromEntries(BED_STATUSES.map((s) => [s, 0])) as Record<BedStatus, number>;
    for (const b of described) counts[b.status] += 1;
    return {
      branchId,
      counts,
      wards: visible.map((w) => ({
        id: w.id,
        code: w.code,
        name: w.name,
        department: w.departmentId ? { id: w.departmentId, name: depts.get(w.departmentId) ?? '' } : null,
        beds: described.filter((b) => b.ward.id === w.id),
      })),
    };
  }

  async createBed(db: Db, tenantId: string, input: CreateBedInput): Promise<Bed> {
    const [ward] = await db.select().from(wards).where(eq(wards.id, input.wardId));
    if (!ward) throw Errors.validation([{ field: 'wardId', code: 'not_found', message: 'Ward not found.' }]);
    await this.assertBranch(db, ward.branchId, 'ward:manage');
    if (!ward.isActive) throw Errors.invalidTransition('This ward is closed.');
    await this.assertCategory(db, input.categoryId);
    await this.entitlements.assertCanAdd(db, tenantId, 'beds', await this.activeBeds(db));
    try {
      const [row] = await db
        .insert(beds)
        .values({
          id: newId(),
          tenantId,
          hospitalId: ward.hospitalId,
          branchId: ward.branchId,
          wardId: ward.id,
          code: input.code,
          room: input.room ?? null,
          categoryId: input.categoryId,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'bed.created',
        resourceType: 'bed',
        resourceId: row!.id,
        branchId: ward.branchId,
        changes: { ward: ward.code, code: input.code, categoryId: input.categoryId },
      });
      return (await this.describeBeds(db, [row!]))[0]!;
    } catch (e) {
      this.duplicate(e, 'A bed with this code exists in the ward.');
    }
  }

  private async assertCategory(db: Db, id: string) {
    const [c] = await db.select().from(bedCategories).where(eq(bedCategories.id, id));
    if (!c?.isActive)
      throw Errors.validation([
        { field: 'categoryId', code: 'not_found', message: 'Bed category not found or inactive.' },
      ]);
  }

  async updateBed(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateBedInput,
  ): Promise<Bed> {
    const { bed } = await this.loadBed(db, id, 'ipd:view', true);
    await this.assertBranch(db, bed.branchId, 'ward:manage');
    if (bed.version !== version) throw Errors.versionMismatch();
    if (input.categoryId) await this.assertCategory(db, input.categoryId);
    if (input.isActive === false && !['available', 'blocked'].includes(bed.status))
      throw Errors.invalidTransition('Only a free or blocked bed can be deactivated.');
    if (input.isActive === true && !bed.isActive)
      await this.entitlements.assertCanAdd(db, tenantId, 'beds', await this.activeBeds(db));
    const [after] = await db
      .update(beds)
      .set({ ...input, version: bed.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(beds.id, id), eq(beds.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'bed.updated',
      resourceType: 'bed',
      resourceId: id,
      branchId: bed.branchId,
      changes: input,
    });
    return (await this.describeBeds(db, [after]))[0]!;
  }

  /** R14-3: block (with a reason), unblock, and mark a bed clean after a patient leaves. */
  async act(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    action: BedAction,
    reason?: string,
  ): Promise<Bed> {
    const { bed } = await this.loadBed(db, id, 'bed:housekeeping', true);
    if (bed.version !== version) throw Errors.versionMismatch();
    const rule = BED_ACTIONS[action];
    if (!rule.from.includes(bed.status)) throw Errors.invalidTransition(rule.message);
    const status: BedStatus = action === 'block' ? 'blocked' : 'available';
    const [after] = await db
      .update(beds)
      .set({
        status,
        blockReason: action === 'block' ? reason! : null,
        statusChangedAt: new Date(),
        version: sql`${beds.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(beds.id, id), eq(beds.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: `bed.${action === 'clean' ? 'cleaned' : action === 'block' ? 'blocked' : 'unblocked'}`,
      resourceType: 'bed',
      resourceId: id,
      branchId: bed.branchId,
      reason,
    });
    if (action === 'clean') await this.housekeeping.cleaned(db, after);
    return (await this.describeBeds(db, [after]))[0]!;
  }

  /**
   * Moves a bed between system states for admissions (R14-3): assigned beds are reserved until the ward receives
   * the patient (occupied); a bed left goes to cleaning. The bed row is locked by the caller.
   */
  async setOccupancy(
    db: Db,
    bed: BedRow,
    status: 'reserved' | 'occupied' | 'cleaning',
    admissionId: string | null,
  ) {
    const [after] = await db
      .update(beds)
      .set({
        status,
        currentAdmissionId: status === 'cleaning' ? null : admissionId,
        statusChangedAt: new Date(),
        version: sql`${beds.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(beds.id, bed.id))
      .returning();
    if (status === 'cleaning') await this.housekeeping.cleaning(db, after!);
    return after!;
  }

  /** R14-42: an emergency case takes a bay (occupied); a bay left goes to cleaning. Locked by the caller. */
  async setBay(db: Db, bed: BedRow, caseId: string | null) {
    const [after] = await db
      .update(beds)
      .set({
        status: caseId ? 'occupied' : 'cleaning',
        currentCaseId: caseId,
        statusChangedAt: new Date(),
        version: sql`${beds.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(eq(beds.id, bed.id))
      .returning();
    if (!caseId) await this.housekeeping.cleaning(db, after!);
    return after!;
  }
}
