import { Injectable } from '@nestjs/common';
import type {
  Asset,
  AssetDetail,
  CreateAssetInput,
  Schedule,
  ScheduleInput,
  Ticket,
  TicketInput,
  UpdateAssetInput,
  UpdateScheduleInput,
  WorkRecord,
  WorkRecordInput,
} from '@hms/contracts';
import { and, asc, desc, eq, ilike, inArray, lte, or, SQL, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors, FieldError } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import type { ScopeChain } from '../../../platform/scopes';
import {
  AssetRow,
  assets,
  assetSchedules,
  assetTickets,
  assetWorkRecords,
  ScheduleRow,
  TicketRow,
  WorkRecordRow,
} from '../infrastructure/schema';
import { actorId, FacilitiesSource, iso } from './facilities-source';

/** Adds whole days to an ISO date. */
export const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export interface AssetListQuery {
  branchId: string;
  kind?: AssetRow['kind'];
  status?: AssetRow['status'];
  departmentId?: string;
  search?: string;
}

/**
 * Asset register and maintenance (R15-44, R15-45): assets with their location, purchase, warranty and AMC; preventive
 * and calibration schedules; breakdown tickets raised by any user with `asset:report`; work records. An asset is
 * `under_repair` while it has an open out-of-service ticket. A condemned asset stays in the register, unchanged.
 */
@Injectable()
export class AssetsService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly source: FacilitiesSource,
  ) {}

  // ------------------------------------------------------------------------------------------------ access
  async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
  }

  /** An asset's scope: its department (or its ward's department) when it has one, else its branch. */
  private async chain(
    db: Db,
    a: Pick<AssetRow, 'branchId' | 'departmentId' | 'wardId'>,
    cache?: Map<string, ScopeChain | null>,
  ): Promise<ScopeChain | null> {
    let departmentId = a.departmentId;
    if (!departmentId && a.wardId)
      departmentId = (await this.source.wards(db, [a.wardId])).get(a.wardId)?.departmentId ?? null;
    const key = departmentId ? `d:${departmentId}` : `b:${a.branchId}`;
    if (cache?.has(key)) return cache.get(key)!;
    const chain = departmentId
      ? await this.access.chain(db, 'department', departmentId)
      : await this.access.chain(db, 'branch', a.branchId);
    cache?.set(key, chain);
    return chain;
  }

  private async can(db: Db, a: AssetRow, permission: string, cache?: Map<string, ScopeChain | null>) {
    const chain = await this.chain(db, a, cache);
    return !!chain && this.access.covers(permission, chain);
  }

  /** The asset when the caller holds the permission at its scope; else 404 (no existence leak). */
  async load(db: Db, id: string, permission: string, lock = false): Promise<AssetRow> {
    const q = db.select().from(assets).where(eq(assets.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row || !(await this.can(db, row, permission))) throw Errors.notFound('Asset');
    return row;
  }

  /** An asset without an access check, for other services of this module (the ambulance vehicle). */
  async find(db: Db, id: string, lock = false): Promise<AssetRow | null> {
    const q = db.select().from(assets).where(eq(assets.id, id));
    const [row] = lock ? await q.for('update') : await q;
    return row ?? null;
  }

  // ------------------------------------------------------------------------------------------------ assets
  async describe(db: Db, rows: AssetRow[]): Promise<Asset[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [departments, wards, theatres, vendors, open, due] = await Promise.all([
      this.source.departments(
        db,
        rows.map((r) => r.departmentId),
      ),
      this.source.wards(
        db,
        rows.map((r) => r.wardId),
      ),
      this.source.theatres(
        db,
        rows.map((r) => r.theatreId),
      ),
      this.source.vendors(db, [...rows.map((r) => r.vendorId), ...rows.map((r) => r.amcVendorId)]),
      db
        .select({ assetId: assetTickets.assetId, n: sql<number>`count(*)::int` })
        .from(assetTickets)
        .where(and(inArray(assetTickets.assetId, ids), eq(assetTickets.status, 'open')))
        .groupBy(assetTickets.assetId),
      db
        .select({ assetId: assetSchedules.assetId, due: sql<string>`min(${assetSchedules.nextDue})::text` })
        .from(assetSchedules)
        .where(and(inArray(assetSchedules.assetId, ids), eq(assetSchedules.isActive, true)))
        .groupBy(assetSchedules.assetId),
    ]);
    const openBy = new Map(open.map((o) => [o.assetId, o.n]));
    const dueBy = new Map(due.map((o) => [o.assetId, o.due]));
    const ref = <T extends { id: string; name: string }>(m: Map<string, T>, id: string | null) => {
      const v = id ? m.get(id) : undefined;
      return v ? { id: v.id, name: v.name } : null;
    };
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      branchId: r.branchId,
      name: r.name,
      kind: r.kind,
      category: r.category,
      department: ref(departments, r.departmentId),
      ward: ref(wards, r.wardId),
      theatre: ref(theatres, r.theatreId),
      locationNote: r.locationNote,
      serialNo: r.serialNo,
      make: r.make,
      model: r.model,
      registrationNo: r.registrationNo,
      vendor: ref(vendors, r.vendorId),
      purchaseDate: r.purchaseDate,
      costMinor: r.costMinor,
      warrantyUntil: r.warrantyUntil,
      amcUntil: r.amcUntil,
      amcVendor: ref(vendors, r.amcVendorId),
      status: r.status,
      condemnedAt: iso(r.condemnedAt),
      condemnReason: r.condemnReason,
      openTickets: openBy.get(r.id) ?? 0,
      nextDue: r.status === 'condemned' ? null : (dueBy.get(r.id) ?? null),
      version: r.version,
    }));
  }

  /** Assets of a branch the caller can see with the permission (`asset:view`, or `asset:report` to raise tickets). */
  async list(db: Db, q: AssetListQuery, permission: string): Promise<{ data: Asset[] }> {
    const where: SQL[] = [eq(assets.branchId, q.branchId)];
    if (q.kind) where.push(eq(assets.kind, q.kind));
    if (q.status) where.push(eq(assets.status, q.status));
    if (q.departmentId) where.push(eq(assets.departmentId, q.departmentId));
    if (q.search) {
      const like = `%${q.search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      where.push(or(ilike(assets.name, like), ilike(assets.number, like), ilike(assets.serialNo, like))!);
    }
    const rows = await db
      .select()
      .from(assets)
      .where(and(...where))
      .orderBy(asc(assets.name))
      .limit(500);
    const cache = new Map<string, ScopeChain | null>();
    const visible: AssetRow[] = [];
    for (const r of rows) if (await this.can(db, r, permission, cache)) visible.push(r);
    return { data: await this.describe(db, visible) };
  }

  async get(db: Db, id: string): Promise<AssetDetail> {
    const row = await this.load(db, id, 'asset:view');
    const [schedules, tickets, work] = await Promise.all([
      db
        .select()
        .from(assetSchedules)
        .where(eq(assetSchedules.assetId, id))
        .orderBy(desc(assetSchedules.isActive), asc(assetSchedules.kind)),
      db.select().from(assetTickets).where(eq(assetTickets.assetId, id)).orderBy(desc(assetTickets.raisedAt)),
      db
        .select()
        .from(assetWorkRecords)
        .where(eq(assetWorkRecords.assetId, id))
        .orderBy(desc(assetWorkRecords.doneOn), desc(assetWorkRecords.recordedAt)),
    ]);
    const { today } = await this.source.today(db, row.tenantId, row.branchId);
    return {
      asset: (await this.describe(db, [row]))[0]!,
      schedules: await this.describeSchedules(db, schedules, [row], today),
      tickets: await this.describeTickets(db, tickets, [row]),
      work: await this.describeWork(db, work, tickets),
    };
  }

  /** Location, vendors and dates of an asset: places at the asset's branch, active vendors, dates in order. */
  private async validate(
    db: Db,
    branchId: string,
    v: Partial<CreateAssetInput>,
    before?: AssetRow,
  ): Promise<void> {
    const errors: FieldError[] = [];
    const place = async (
      field: string,
      id: string | null | undefined,
      fetch: (db: Db, ids: string[]) => Promise<Map<string, { branchId: string; isActive: boolean }>>,
      label: string,
    ) => {
      if (!id) return;
      const p = (await fetch(db, [id])).get(id);
      if (!p || !p.isActive || p.branchId !== branchId)
        errors.push({ field, code: 'not_found', message: `Choose an active ${label} of this branch.` });
    };
    await place('departmentId', v.departmentId, (d, i) => this.source.departments(d, i), 'department');
    await place('wardId', v.wardId, (d, i) => this.source.wards(d, i), 'ward');
    await place('theatreId', v.theatreId, (d, i) => this.source.theatres(d, i), 'theatre');
    const vendors = await this.source.vendors(db, [v.vendorId ?? null, v.amcVendorId ?? null]);
    for (const field of ['vendorId', 'amcVendorId'] as const) {
      const id = v[field];
      if (id && id !== before?.[field] && !vendors.get(id)?.isActive)
        errors.push({ field, code: 'not_found', message: 'Choose an active vendor.' });
    }
    const purchase = v.purchaseDate !== undefined ? v.purchaseDate : (before?.purchaseDate ?? null);
    for (const field of ['warrantyUntil', 'amcUntil'] as const) {
      const d = v[field] !== undefined ? v[field] : (before?.[field] ?? null);
      if (purchase && d && d < purchase && v[field] !== undefined)
        errors.push({ field, code: 'invalid', message: 'This date is before the purchase date.' });
    }
    if (errors.length) throw Errors.validation(errors);
  }

  async create(db: Db, tenantId: string, input: CreateAssetInput): Promise<Asset> {
    await this.assertBranch(db, input.branchId, 'asset:manage');
    const branch = await this.source.branch(db, input.branchId);
    if (!branch) throw Errors.notFound('Branch');
    await this.validate(db, input.branchId, input);
    const { number } = await this.numbers.issue(db, tenantId, 'asset', input.branchId);
    const [row] = await db
      .insert(assets)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: branch.hospitalId,
        ...input,
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'asset.created',
      resourceType: 'asset',
      resourceId: row!.id,
      branchId: row!.branchId,
      changes: { number, name: input.name, kind: input.kind },
    });
    return (await this.describe(db, [row!]))[0]!;
  }

  async update(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateAssetInput,
  ): Promise<Asset> {
    const row = await this.load(db, id, 'asset:view', true);
    await this.assertBranch(db, row.branchId, 'asset:manage');
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status === 'condemned') throw Errors.invalidTransition('A condemned asset cannot be changed.');
    await this.validate(db, row.branchId, input, row);
    const [after] = await db
      .update(assets)
      .set({ ...input, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(assets.id, id), eq(assets.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'asset.updated',
      resourceType: 'asset',
      resourceId: id,
      branchId: row.branchId,
      changes: input,
    });
    return (await this.describe(db, [after]))[0]!;
  }

  /** Condemns an asset (write-off): its tickets must be closed; its schedules stop. It stays in the register. */
  async condemn(db: Db, tenantId: string, id: string, version: number, reason: string): Promise<Asset> {
    const row = await this.load(db, id, 'asset:view', true);
    await this.assertBranch(db, row.branchId, 'asset:manage');
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status === 'condemned') throw Errors.invalidTransition('This asset is already condemned.');
    const [open] = await db
      .select({ id: assetTickets.id })
      .from(assetTickets)
      .where(and(eq(assetTickets.assetId, id), eq(assetTickets.status, 'open')))
      .limit(1);
    if (open) throw Errors.invalidTransition('Resolve or cancel the open breakdown tickets first.');
    const busy = await db.execute(
      sql`SELECT 1 FROM app.ambulance_trips WHERE vehicle_id = ${id}::uuid AND status IN ('scheduled', 'on_trip') LIMIT 1`,
    );
    if (busy.rows.length)
      throw Errors.invalidTransition('Complete or cancel the trips booked on this vehicle first.');
    await db
      .update(assetSchedules)
      .set({
        isActive: false,
        version: sql`${assetSchedules.version} + 1`,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(assetSchedules.assetId, id), eq(assetSchedules.isActive, true)));
    const [after] = await db
      .update(assets)
      .set({
        status: 'condemned',
        condemnedAt: new Date(),
        condemnedBy: actorId(),
        condemnReason: reason,
        version: row.version + 1,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(assets.id, id), eq(assets.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'asset.condemned',
      resourceType: 'asset',
      resourceId: id,
      branchId: row.branchId,
      reason,
    });
    return (await this.describe(db, [after]))[0]!;
  }

  /** `under_repair` while an out-of-service ticket is open, else `in_use`. */
  private async refreshStatus(db: Db, asset: AssetRow): Promise<void> {
    if (asset.status === 'condemned') return;
    const [oos] = await db
      .select({ id: assetTickets.id })
      .from(assetTickets)
      .where(
        and(
          eq(assetTickets.assetId, asset.id),
          eq(assetTickets.status, 'open'),
          eq(assetTickets.outOfService, true),
        ),
      )
      .limit(1);
    const status = oos ? 'under_repair' : 'in_use';
    if (status === asset.status) return;
    await db
      .update(assets)
      .set({ status, version: sql`${assets.version} + 1`, updatedAt: new Date(), updatedBy: actorId() })
      .where(eq(assets.id, asset.id));
  }

  // ------------------------------------------------------------------------------------------------ schedules
  async describeSchedules(
    db: Db,
    rows: ScheduleRow[],
    known: AssetRow[],
    today: string,
  ): Promise<Schedule[]> {
    const byId = new Map(known.map((a) => [a.id, a]));
    const missing = rows.map((r) => r.assetId).filter((id) => !byId.has(id));
    if (missing.length)
      for (const a of await db
        .select()
        .from(assets)
        .where(inArray(assets.id, [...new Set(missing)])))
        byId.set(a.id, a);
    return rows.map((r) => {
      const a = byId.get(r.assetId)!;
      return {
        id: r.id,
        asset: { id: a.id, number: a.number, name: a.name },
        kind: r.kind,
        everyDays: r.everyDays,
        nextDue: r.nextDue,
        lastDone: r.lastDone,
        note: r.note,
        isActive: r.isActive,
        overdue: r.isActive && r.nextDue < today,
        version: r.version,
      };
    });
  }

  async addSchedule(db: Db, tenantId: string, assetId: string, input: ScheduleInput): Promise<Schedule> {
    const asset = await this.load(db, assetId, 'asset:view', true);
    await this.assertBranch(db, asset.branchId, 'asset:manage');
    if (asset.status === 'condemned') throw Errors.invalidTransition('A condemned asset has no maintenance.');
    const { today } = await this.source.today(db, tenantId, asset.branchId);
    let row: ScheduleRow;
    try {
      [row] = (await db
        .insert(assetSchedules)
        .values({
          id: newId(),
          tenantId,
          assetId,
          kind: input.kind,
          everyDays: input.everyDays,
          nextDue: input.nextDue ?? addDays(today, input.everyDays),
          note: input.note ?? null,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning()) as [ScheduleRow];
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict(`This asset already has an active ${input.kind} schedule.`, {
          code: 'duplicate',
        });
      throw e;
    }
    await this.audit.record(db, {
      tenantId,
      action: 'asset.schedule_added',
      resourceType: 'asset',
      resourceId: assetId,
      branchId: asset.branchId,
      changes: { kind: input.kind, everyDays: input.everyDays, nextDue: row.nextDue },
    });
    return (await this.describeSchedules(db, [row], [asset], today))[0]!;
  }

  async updateSchedule(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateScheduleInput,
  ): Promise<Schedule> {
    const [row] = await db.select().from(assetSchedules).where(eq(assetSchedules.id, id)).for('update');
    if (!row) throw Errors.notFound('Schedule');
    const asset = await this.load(db, row.assetId, 'asset:view');
    await this.assertBranch(db, asset.branchId, 'asset:manage');
    if (row.version !== version) throw Errors.versionMismatch();
    if (asset.status === 'condemned') throw Errors.invalidTransition('A condemned asset has no maintenance.');
    let after: ScheduleRow | undefined;
    try {
      [after] = await db
        .update(assetSchedules)
        .set({ ...input, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
        .where(and(eq(assetSchedules.id, id), eq(assetSchedules.version, version)))
        .returning();
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict(`This asset already has an active ${row.kind} schedule.`, {
          code: 'duplicate',
        });
      throw e;
    }
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'asset.schedule_updated',
      resourceType: 'asset',
      resourceId: asset.id,
      branchId: asset.branchId,
      changes: input,
    });
    const { today } = await this.source.today(db, tenantId, asset.branchId);
    return (await this.describeSchedules(db, [after], [asset], today))[0]!;
  }

  /** Maintenance and calibration due on or before a date (30 days ahead by default), overdue first (R15-45). */
  async due(
    db: Db,
    tenantId: string,
    q: { branchId: string; until?: string },
  ): Promise<{ data: Schedule[] }> {
    await this.assertBranch(db, q.branchId, 'asset:view');
    const { today, until } = await this.source.today(db, tenantId, q.branchId, 30);
    const rows = await db
      .select({ s: assetSchedules })
      .from(assetSchedules)
      .innerJoin(assets, eq(assets.id, assetSchedules.assetId))
      .where(
        and(
          eq(assets.branchId, q.branchId),
          eq(assetSchedules.isActive, true),
          sql`${assets.status} <> 'condemned'`,
          lte(assetSchedules.nextDue, q.until ?? until),
        ),
      )
      .orderBy(asc(assetSchedules.nextDue))
      .limit(500);
    return {
      data: await this.describeSchedules(
        db,
        rows.map((r) => r.s),
        [],
        today,
      ),
    };
  }

  // ------------------------------------------------------------------------------------------------ tickets
  async describeTickets(db: Db, rows: TicketRow[], known: AssetRow[]): Promise<Ticket[]> {
    const byId = new Map(known.map((a) => [a.id, a]));
    const missing = rows.map((r) => r.assetId).filter((id) => !byId.has(id));
    if (missing.length)
      for (const a of await db
        .select()
        .from(assets)
        .where(inArray(assets.id, [...new Set(missing)])))
        byId.set(a.id, a);
    const people = await this.source.members(db, [
      ...rows.map((r) => r.raisedBy),
      ...rows.map((r) => r.closedBy),
    ]);
    const person = (id: string | null) => {
      const p = id ? people.get(id) : undefined;
      return p ? { id: p.id, name: p.name } : null;
    };
    return rows.map((r) => {
      const a = byId.get(r.assetId)!;
      return {
        id: r.id,
        number: r.number,
        asset: { id: a.id, number: a.number, name: a.name, branchId: a.branchId },
        problem: r.problem,
        outOfService: r.outOfService,
        status: r.status,
        raisedAt: r.raisedAt.toISOString(),
        raisedBy: person(r.raisedBy),
        closedAt: iso(r.closedAt),
        closedBy: person(r.closedBy),
        cancelReason: r.cancelReason,
        version: r.version,
      };
    });
  }

  /** Raises a breakdown ticket (any user with `asset:report` at the asset's scope). */
  async raiseTicket(db: Db, tenantId: string, assetId: string, input: TicketInput): Promise<Ticket> {
    const asset = await this.load(db, assetId, 'asset:report', true);
    if (asset.status === 'condemned') throw Errors.invalidTransition('This asset is condemned.');
    const by = actorId();
    if (!by) throw Errors.permissionDenied();
    const { number } = await this.numbers.issue(db, tenantId, 'asset_ticket', asset.branchId);
    const [row] = await db
      .insert(assetTickets)
      .values({
        id: newId(),
        tenantId,
        number,
        assetId,
        problem: input.problem,
        outOfService: input.outOfService,
        raisedBy: by,
        createdBy: by,
        updatedBy: by,
      })
      .returning();
    await this.refreshStatus(db, asset);
    await this.audit.record(db, {
      tenantId,
      action: 'asset.ticket_raised',
      resourceType: 'asset',
      resourceId: assetId,
      branchId: asset.branchId,
      changes: { number, outOfService: input.outOfService },
    });
    return (await this.describeTickets(db, [row!], [asset]))[0]!;
  }

  async tickets(db: Db, q: { branchId: string; status?: TicketRow['status'] }): Promise<{ data: Ticket[] }> {
    await this.assertBranch(db, q.branchId, 'asset:view');
    const where: SQL[] = [eq(assets.branchId, q.branchId)];
    if (q.status) where.push(eq(assetTickets.status, q.status));
    const rows = await db
      .select({ t: assetTickets })
      .from(assetTickets)
      .innerJoin(assets, eq(assets.id, assetTickets.assetId))
      .where(and(...where))
      .orderBy(desc(assetTickets.raisedAt))
      .limit(500);
    return {
      data: await this.describeTickets(
        db,
        rows.map((r) => r.t),
        [],
      ),
    };
  }

  async cancelTicket(db: Db, tenantId: string, id: string, version: number, reason: string): Promise<Ticket> {
    const [row] = await db.select().from(assetTickets).where(eq(assetTickets.id, id)).for('update');
    if (!row) throw Errors.notFound('Ticket');
    const asset = await this.load(db, row.assetId, 'asset:view', true);
    await this.assertBranch(db, asset.branchId, 'asset:manage');
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'open') throw Errors.invalidTransition('Only an open ticket can be cancelled.');
    const [after] = await db
      .update(assetTickets)
      .set({
        status: 'cancelled',
        closedAt: new Date(),
        closedBy: actorId(),
        cancelReason: reason,
        version: row.version + 1,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(assetTickets.id, id), eq(assetTickets.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.refreshStatus(db, asset);
    await this.audit.record(db, {
      tenantId,
      action: 'asset.ticket_cancelled',
      resourceType: 'asset',
      resourceId: asset.id,
      branchId: asset.branchId,
      reason,
      changes: { number: row.number },
    });
    return (await this.describeTickets(db, [after], [asset]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ work records
  async describeWork(db: Db, rows: WorkRecordRow[], tickets: TicketRow[]): Promise<WorkRecord[]> {
    const ticketBy = new Map(tickets.map((t) => [t.id, t]));
    const [vendors, people] = await Promise.all([
      this.source.vendors(
        db,
        rows.map((r) => r.vendorId),
      ),
      this.source.members(
        db,
        rows.map((r) => r.recordedBy),
      ),
    ]);
    return rows.map((r) => {
      const t = r.ticketId ? ticketBy.get(r.ticketId) : undefined;
      const v = r.vendorId ? vendors.get(r.vendorId) : undefined;
      const p = people.get(r.recordedBy);
      return {
        id: r.id,
        kind: r.kind,
        ticket: r.ticketId ? { id: r.ticketId, number: t?.number ?? '' } : null,
        scheduleId: r.scheduleId,
        doneOn: r.doneOn,
        action: r.action,
        parts: r.parts,
        costMinor: r.costMinor,
        vendor: v ? { id: v.id, name: v.name } : null,
        downtimeMinutes: r.downtimeMinutes,
        recordedAt: r.recordedAt.toISOString(),
        recordedBy: p ? { id: p.id, name: p.name } : null,
      };
    });
  }

  /**
   * Records work on an asset. Breakdown work resolves its open ticket (the asset returns to use when no
   * out-of-service ticket stays open); preventive and calibration work moves the matching schedule's next due date
   * to the work date plus its interval.
   */
  async recordWork(db: Db, tenantId: string, assetId: string, input: WorkRecordInput): Promise<AssetDetail> {
    const asset = await this.load(db, assetId, 'asset:view', true);
    await this.assertBranch(db, asset.branchId, 'asset:manage');
    if (asset.status === 'condemned') throw Errors.invalidTransition('This asset is condemned.');
    const by = actorId();
    if (!by) throw Errors.permissionDenied();
    const { today } = await this.source.today(db, tenantId, asset.branchId);
    const errors: FieldError[] = [];
    if (input.doneOn > today)
      errors.push({ field: 'doneOn', code: 'invalid', message: 'This date is in the future.' });
    if (asset.purchaseDate && input.doneOn < asset.purchaseDate)
      errors.push({ field: 'doneOn', code: 'invalid', message: 'This date is before the purchase date.' });
    if (input.vendorId && !(await this.source.vendors(db, [input.vendorId])).get(input.vendorId)?.isActive)
      errors.push({ field: 'vendorId', code: 'not_found', message: 'Choose an active vendor.' });
    let ticket: TicketRow | undefined;
    if (input.ticketId) {
      [ticket] = await db
        .select()
        .from(assetTickets)
        .where(eq(assetTickets.id, input.ticketId))
        .for('update');
      if (!ticket || ticket.assetId !== assetId)
        errors.push({
          field: 'ticketId',
          code: 'not_found',
          message: 'Choose an open ticket of this asset.',
        });
    }
    if (errors.length) throw Errors.validation(errors);
    if (ticket && ticket.status !== 'open') throw Errors.invalidTransition('This ticket is already closed.');
    let schedule: ScheduleRow | undefined;
    if (input.kind === 'preventive' || input.kind === 'calibration')
      [schedule] = await db
        .select()
        .from(assetSchedules)
        .where(
          and(
            eq(assetSchedules.assetId, assetId),
            eq(assetSchedules.kind, input.kind),
            eq(assetSchedules.isActive, true),
          ),
        )
        .for('update');
    await db.insert(assetWorkRecords).values({
      id: newId(),
      tenantId,
      assetId,
      kind: input.kind,
      ticketId: ticket?.id ?? null,
      scheduleId: schedule?.id ?? null,
      doneOn: input.doneOn,
      action: input.action,
      parts: input.parts ?? null,
      costMinor: input.costMinor,
      vendorId: input.vendorId ?? null,
      downtimeMinutes: input.downtimeMinutes,
      recordedBy: by,
    });
    if (ticket)
      await db
        .update(assetTickets)
        .set({
          status: 'resolved',
          closedAt: new Date(),
          closedBy: by,
          version: ticket.version + 1,
          updatedAt: new Date(),
          updatedBy: by,
        })
        .where(eq(assetTickets.id, ticket.id));
    if (schedule && (!schedule.lastDone || input.doneOn >= schedule.lastDone))
      await db
        .update(assetSchedules)
        .set({
          lastDone: input.doneOn,
          nextDue: addDays(input.doneOn, schedule.everyDays),
          version: schedule.version + 1,
          updatedAt: new Date(),
          updatedBy: by,
        })
        .where(eq(assetSchedules.id, schedule.id));
    await this.refreshStatus(db, asset);
    await this.audit.record(db, {
      tenantId,
      action: 'asset.work_recorded',
      resourceType: 'asset',
      resourceId: assetId,
      branchId: asset.branchId,
      changes: {
        kind: input.kind,
        ticket: ticket?.number ?? null,
        doneOn: input.doneOn,
        costMinor: input.costMinor,
      },
    });
    return this.get(db, assetId);
  }
}
