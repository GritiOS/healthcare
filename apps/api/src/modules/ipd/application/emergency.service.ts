import { Injectable } from '@nestjs/common';
import {
  registerPatientSchema,
  type AmendMlcInput,
  type CreateTriageCategoryInput,
  type DisposeInput,
  type EmergencyBoard,
  type EmergencyCase,
  type EmergencyDetail,
  type EmergencyListQuery,
  type MarkMlcInput,
  type RegisterEmergencyInput,
  type TriageCategory,
  type TriageInput,
  type UpdateTriageCategoryInput,
} from '@hms/contracts';
import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { CashDay } from '../../billing';
import { EncountersService } from '../../opd';
import { PatientsService } from '../../patients';
import {
  beds,
  emergencyCases,
  EmergencyCaseRow,
  emergencyEvents,
  EmergencyEventKind,
  EmergencyStatus,
  triageCategories,
  TriageCategoryRow,
  wards,
} from '../infrastructure/schema';
import { AdmissionsService } from './admissions.service';
import { actorId, iso, IpdSource } from './ipd-source';
import { WardsService } from './wards.service';

const OPEN: EmergencyStatus[] = ['waiting', 'triaged', 'under_treatment', 'awaiting_disposition'];
const isOpen = (c: EmergencyCaseRow) => OPEN.includes(c.status);
const ARRIVAL: Record<string, string> = {
  walk_in: 'Walk-in',
  ambulance: 'Ambulance',
  police: 'Brought by police',
  referred: 'Referred',
  other: 'Other',
};
const DISPOSITION: Record<string, string> = {
  admitted: 'Admitted',
  referred: 'Referred out',
  discharged: 'Discharged',
  death: 'Death',
  lama: 'Left against medical advice',
};
const STATUS: Record<string, string> = {
  waiting: 'Waiting',
  triaged: 'Triaged',
  under_treatment: 'Under treatment',
  awaiting_disposition: 'Awaiting disposition',
};
const MLC_FIELDS = ['mlcNumber', 'policeStation', 'policeIntimatedAt', 'policeOfficer', 'note'] as const;

/**
 * Emergency department (R14-40 to R14-44): registration of known and unknown patients, the hospital's own triage
 * scale, the board of bays, dispositions into IPD, and medico-legal cases. ER-01: nothing here is refused for
 * billing, plan limits or the subscription state.
 */
@Injectable()
export class EmergencyService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly encounters: EncountersService,
    private readonly patients: PatientsService,
    private readonly cashDay: CashDay,
    private readonly source: IpdSource,
    private readonly wardsService: WardsService,
    private readonly admissions: AdmissionsService,
  ) {}

  // ------------------------------------------------------------------------------------------------ triage categories
  private category(r: TriageCategoryRow): TriageCategory {
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      colour: r.colour,
      sortOrder: r.sortOrder,
      targetMinutes: r.targetMinutes,
      isActive: r.isActive,
      version: r.version,
    };
  }

  async categories(db: Db) {
    const rows = await db
      .select()
      .from(triageCategories)
      .orderBy(asc(triageCategories.sortOrder), asc(triageCategories.code));
    return { data: rows.map((r) => this.category(r)) };
  }

  async createCategory(db: Db, tenantId: string, input: CreateTriageCategoryInput) {
    this.access.assertOrganization('triage:configure');
    try {
      const [row] = await db
        .insert(triageCategories)
        .values({ id: newId(), tenantId, ...input, createdBy: actorId(), updatedBy: actorId() })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'triage_category.created',
        resourceType: 'triage_category',
        resourceId: row!.id,
        changes: input,
      });
      return this.category(row!);
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('A triage category with this code exists.', { code: 'duplicate' });
      throw e;
    }
  }

  async updateCategory(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: UpdateTriageCategoryInput,
  ) {
    this.access.assertOrganization('triage:configure');
    const [row] = await db.select().from(triageCategories).where(eq(triageCategories.id, id));
    if (!row) throw Errors.notFound('Triage category');
    if (row.version !== version) throw Errors.versionMismatch();
    const [after] = await db
      .update(triageCategories)
      .set({ ...input, version: version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(triageCategories.id, id), eq(triageCategories.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'triage_category.updated',
      resourceType: 'triage_category',
      resourceId: id,
      changes: input,
    });
    return this.category(after);
  }

  // ------------------------------------------------------------------------------------------------ access
  private async branchChain(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
    return chain;
  }

  private async canSeeMlc(db: Db, branchId: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    return !!chain && this.access.covers('mlc:access', chain);
  }

  async load(db: Db, id: string, permission: string, lock = false): Promise<EmergencyCaseRow> {
    const q = db.select().from(emergencyCases).where(eq(emergencyCases.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Emergency case');
    const chain = await this.access.chain(db, 'branch', row.branchId);
    if (!chain || !this.access.covers('emergency:view', chain)) throw Errors.notFound('Emergency case');
    this.access.assert(permission, chain, 'Emergency case');
    return row;
  }

  private async open(db: Db, id: string, version: number, permission: string) {
    const row = await this.load(db, id, permission, true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (!isOpen(row)) throw Errors.invalidTransition('This emergency case is closed.');
    return row;
  }

  private async event(
    db: Db,
    tenantId: string,
    c: EmergencyCaseRow,
    kind: EmergencyEventKind,
    details: Record<string, unknown> = {},
    reason: string | null = null,
  ) {
    await db.insert(emergencyEvents).values({
      id: newId(),
      tenantId,
      caseId: c.id,
      kind,
      details,
      reason,
      recordedBy: actorId(),
    });
  }

  private async save(db: Db, c: EmergencyCaseRow, set: Partial<EmergencyCaseRow>) {
    const [after] = await db
      .update(emergencyCases)
      .set({ ...set, version: c.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(emergencyCases.id, c.id), eq(emergencyCases.version, c.version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    return after;
  }

  // ------------------------------------------------------------------------------------------------ describing
  async describe(db: Db, rows: EmergencyCaseRow[]): Promise<EmergencyCase[]> {
    if (!rows.length) return [];
    const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const [encs, pats, cats, bays] = await Promise.all([
      this.source.encounters(
        db,
        rows.map((r) => r.encounterId),
      ),
      this.source.patients(
        db,
        rows.map((r) => r.patientId),
      ),
      (async () => {
        const ids = uniq(rows.map((r) => r.triageCategoryId));
        return ids.length ? db.select().from(triageCategories).where(inArray(triageCategories.id, ids)) : [];
      })(),
      (async () => {
        const ids = uniq(rows.map((r) => r.bayId));
        return ids.length
          ? db
              .select({ id: beds.id, code: beds.code, ward: wards.name })
              .from(beds)
              .innerJoin(wards, eq(wards.id, beds.wardId))
              .where(inArray(beds.id, ids))
          : [];
      })(),
    ]);
    const admissionIds = uniq(rows.map((r) => r.admissionId));
    const admRows = admissionIds.length
      ? await db.execute<{ id: string; number: string }>(
          sql`SELECT id, number FROM app.admissions WHERE id IN (${sql.join(
            admissionIds.map((i) => sql`${i}::uuid`),
            sql`, `,
          )})`,
        )
      : { rows: [] };
    const names = await this.source.members(db, [
      ...[...encs.values()].map((e) => e.doctorId),
      ...rows.map((r) => r.disposedBy),
      ...rows.map((r) => r.mlcMarkedBy),
    ]);
    const mlcBranches = new Map<string, boolean>();
    for (const b of uniq(rows.filter((r) => r.isMlc).map((r) => r.branchId)))
      mlcBranches.set(b, await this.canSeeMlc(db, b));
    const catOf = new Map(cats.map((c) => [c.id, c]));
    const bayOf = new Map(bays.map((b) => [b.id, b]));
    const admOf = new Map(admRows.rows.map((a) => [a.id, a.number]));
    const now = Date.now();
    const person = (id: string | null) => (id ? { id, name: names.get(id) ?? '' } : null);
    return rows.map((r) => {
      const e = encs.get(r.encounterId);
      const p = pats.get(r.patientId);
      const cat = r.triageCategoryId ? catOf.get(r.triageCategoryId) : undefined;
      const end = r.disposedAt?.getTime() ?? (r.status === 'cancelled' ? r.updatedAt.getTime() : now);
      const minutes = Math.max(0, Math.floor((end - r.arrivedAt.getTime()) / 60_000));
      const bay = r.bayId ? bayOf.get(r.bayId) : undefined;
      return {
        id: r.id,
        number: e?.number ?? '',
        encounterId: r.encounterId,
        branchId: r.branchId,
        patient: {
          id: r.patientId,
          name: p?.name ?? '',
          uhid: p?.uhid ?? '',
          sex: p?.sex ?? 'unknown',
          isUnknown: p?.isUnknown ?? false,
          birthDate: p?.birthDate ?? null,
        },
        arrivalMode: r.arrivalMode,
        broughtBy: r.broughtBy,
        complaint: r.complaint,
        arrivedAt: r.arrivedAt.toISOString(),
        status: r.status,
        triage:
          cat && r.triagedAt
            ? {
                category: {
                  id: cat.id,
                  code: cat.code,
                  name: cat.name,
                  colour: cat.colour,
                  sortOrder: cat.sortOrder,
                  targetMinutes: cat.targetMinutes,
                },
                at: r.triagedAt.toISOString(),
              }
            : null,
        minutesSinceArrival: minutes,
        overTarget: !!cat && ['waiting', 'triaged'].includes(r.status) && minutes > cat.targetMinutes,
        bay: bay ? { id: bay.id, code: bay.code, ward: bay.ward } : null,
        doctor: person(e?.doctorId ?? null),
        isMlc: r.isMlc,
        mlc:
          r.isMlc && mlcBranches.get(r.branchId) && r.mlcMarkedAt
            ? {
                mlcNumber: r.mlcNumber,
                policeStation: r.policeStation,
                policeIntimatedAt: iso(r.policeIntimatedAt),
                policeOfficer: r.policeOfficer,
                note: r.mlcNote,
                markedAt: r.mlcMarkedAt.toISOString(),
                markedBy: person(r.mlcMarkedBy),
              }
            : null,
        disposition:
          r.disposition && r.disposedAt
            ? {
                kind: r.disposition,
                at: r.disposedAt.toISOString(),
                by: person(r.disposedBy),
                note: r.dispositionNote,
                referredTo: r.referredTo,
                deathAt: iso(r.deathAt),
                admission: r.admissionId
                  ? { id: r.admissionId, number: admOf.get(r.admissionId) ?? '' }
                  : null,
              }
            : null,
        cancelReason: r.cancelReason,
        version: r.version,
      };
    });
  }

  async one(db: Db, row: EmergencyCaseRow) {
    return (await this.describe(db, [row]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ lists
  async list(db: Db, q: EmergencyListQuery) {
    await this.branchChain(db, q.branchId, 'emergency:view');
    const rows = await db
      .select()
      .from(emergencyCases)
      .where(
        and(
          eq(emergencyCases.branchId, q.branchId),
          q.status === 'open'
            ? inArray(emergencyCases.status, OPEN)
            : q.status === 'all'
              ? undefined
              : eq(emergencyCases.status, q.status),
          q.patientId ? eq(emergencyCases.patientId, q.patientId) : undefined,
          q.encounterId ? eq(emergencyCases.encounterId, q.encounterId) : undefined,
          q.from ? gte(emergencyCases.arrivedAt, sql`${q.from}::date`) : undefined,
          q.to ? lt(emergencyCases.arrivedAt, sql`${q.to}::date + 1`) : undefined,
        ),
      )
      .orderBy(desc(emergencyCases.arrivedAt))
      .limit(500);
    return { data: await this.describe(db, rows) };
  }

  /** R14-42: open cases by triage order (untriaged first), then arrival; bays of the emergency wards. */
  async board(db: Db, branchId: string): Promise<EmergencyBoard> {
    await this.branchChain(db, branchId, 'emergency:view');
    const rows = await db
      .select()
      .from(emergencyCases)
      .where(and(eq(emergencyCases.branchId, branchId), inArray(emergencyCases.status, OPEN)))
      .orderBy(asc(emergencyCases.arrivedAt));
    const cases = (await this.describe(db, rows)).sort((a, b) => {
      const ka = a.triage ? a.triage.category.sortOrder : -1;
      const kb = b.triage ? b.triage.category.sortOrder : -1;
      return ka - kb || a.arrivedAt.localeCompare(b.arrivedAt);
    });
    const counts = Object.fromEntries(OPEN.map((s) => [s, 0])) as EmergencyBoard['counts'];
    for (const c of cases) counts[c.status as keyof typeof counts] += 1;
    const bayRows = await db
      .select({
        id: beds.id,
        code: beds.code,
        ward: wards.name,
        status: beds.status,
        caseId: beds.currentCaseId,
      })
      .from(beds)
      .innerJoin(wards, eq(wards.id, beds.wardId))
      .where(
        and(
          eq(beds.branchId, branchId),
          eq(wards.kind, 'emergency'),
          eq(wards.isActive, true),
          eq(beds.isActive, true),
        ),
      )
      .orderBy(asc(wards.code), asc(beds.code));
    return { counts, cases, bays: bayRows };
  }

  /** Detail with history; viewing an MLC case's details is audited (R14-44). */
  async detail(db: Db, tenantId: string, id: string): Promise<EmergencyDetail> {
    const row = await this.load(db, id, 'emergency:view');
    const seeMlc = await this.canSeeMlc(db, row.branchId);
    const events = await db
      .select()
      .from(emergencyEvents)
      .where(eq(emergencyEvents.caseId, id))
      .orderBy(asc(emergencyEvents.recordedAt));
    const names = await this.source.members(
      db,
      events.map((e) => e.recordedBy),
    );
    if (row.isMlc && seeMlc)
      await this.audit.record(db, {
        tenantId,
        action: 'emergency.mlc_viewed',
        resourceType: 'emergency_case',
        resourceId: id,
        branchId: row.branchId,
      });
    return {
      case: await this.one(db, row),
      events: events.map((e) => ({
        id: e.id,
        kind: e.kind,
        summary: this.summary(e.kind, e.details, seeMlc),
        reason: e.kind === 'mlc_amended' && !seeMlc ? null : e.reason,
        at: e.recordedAt.toISOString(),
        by: e.recordedBy ? { id: e.recordedBy, name: names.get(e.recordedBy) ?? '' } : null,
      })),
    };
  }

  private summary(kind: EmergencyEventKind, d: Record<string, unknown>, seeMlc: boolean): string {
    const s = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
    switch (kind) {
      case 'registered':
        return `Registered (${ARRIVAL[s('arrivalMode')] ?? s('arrivalMode')}): ${s('complaint')}`;
      case 'triaged':
        return `Triaged ${s('category')}${s('note') ? ` – ${s('note')}` : ''}`;
      case 'bay':
        return s('bay') ? `Bay ${s('bay')}` : 'Left the bay';
      case 'doctor':
        return `Doctor ${s('doctor')}`;
      case 'status':
        return STATUS[s('status')] ?? s('status');
      case 'mlc_marked':
        return seeMlc && s('policeStation')
          ? `Marked medico-legal (${s('policeStation')})`
          : 'Marked medico-legal';
      case 'mlc_amended':
        return seeMlc
          ? `Medico-legal details amended: ${Object.keys((d.changes as object) ?? {}).join(', ')}`
          : 'Medico-legal details amended';
      case 'disposed':
        return `${DISPOSITION[s('disposition')] ?? s('disposition')}${s('detail') ? `: ${s('detail')}` : ''}`;
      case 'cancelled':
        return 'Cancelled (registered in error)';
    }
  }

  // ------------------------------------------------------------------------------------------------ registration
  private unknownName(u: NonNullable<RegisterEmergencyInput['unknown']>) {
    const who = u.sex === 'unknown' ? 'person' : u.sex;
    const age = u.approximateAge !== undefined ? ` ~${u.approximateAge} y` : '';
    const note = u.description ? ` (${u.description})` : '';
    return `Unknown ${who}${age}${note}`.slice(0, 200);
  }

  /** R14-40, ER-01: known or unknown patient; never refused for billing, plan limits or subscription state. */
  async register(db: Db, tenantId: string, input: RegisterEmergencyInput): Promise<EmergencyCase> {
    await this.branchChain(db, input.branchId, 'emergency:register');
    const branch = await this.source.branch(db, input.branchId);
    if (!branch?.isActive)
      throw Errors.validation([{ field: 'branchId', code: 'inactive', message: 'The branch is inactive.' }]);
    const arrivedAt = input.arrivedAt ? new Date(input.arrivedAt) : new Date();
    if (arrivedAt.getTime() > Date.now() + 5 * 60_000)
      throw Errors.validation([
        { field: 'arrivedAt', code: 'future', message: 'The time of arrival cannot be in the future.' },
      ]);
    let patientId: string;
    if (input.patientId) {
      const p = (await this.source.patients(db, [input.patientId])).get(input.patientId);
      if (!p || p.status !== 'active')
        throw Errors.validation([{ field: 'patientId', code: 'not_found', message: 'Patient not found.' }]);
      patientId = p.id;
      const [open] = await db
        .select({ id: emergencyCases.id })
        .from(emergencyCases)
        .where(
          and(
            eq(emergencyCases.hospitalId, branch.hospitalId),
            eq(emergencyCases.patientId, patientId),
            inArray(emergencyCases.status, OPEN),
          ),
        );
      if (open)
        throw Errors.conflict('This patient is already in the emergency department.', {
          code: 'emergency_open',
          caseId: open.id,
        });
    } else {
      const u = input.unknown!;
      const patient = await this.patients.register(
        db,
        tenantId,
        registerPatientSchema.parse({
          branchId: input.branchId,
          name: this.unknownName(u),
          sex: u.sex,
          ...(u.approximateAge !== undefined ? { ageYears: u.approximateAge } : {}),
          isUnknown: true,
        }),
        'emergency:register',
      );
      patientId = patient.id;
    }
    let category: TriageCategoryRow | undefined;
    if (input.triageCategoryId) category = await this.activeCategory(db, input.triageCategoryId);
    const encounter = await this.encounters.openEmergency(db, tenantId, {
      branchId: input.branchId,
      patientId,
      arrivedAt,
      serviceDate: await this.cashDay.dateOf(db, tenantId, input.branchId, arrivedAt),
      reason: input.complaint,
    });
    const [row] = await db
      .insert(emergencyCases)
      .values({
        id: newId(),
        tenantId,
        hospitalId: branch.hospitalId,
        branchId: input.branchId,
        encounterId: encounter.id,
        patientId,
        arrivalMode: input.arrivalMode,
        broughtBy: input.broughtBy ?? null,
        complaint: input.complaint,
        arrivedAt,
        status: category ? 'triaged' : 'waiting',
        triageCategoryId: category?.id ?? null,
        triagedAt: category ? new Date() : null,
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    await this.event(db, tenantId, row!, 'registered', {
      arrivalMode: input.arrivalMode,
      complaint: input.complaint,
      unknown: !input.patientId,
    });
    if (category) await this.event(db, tenantId, row!, 'triaged', { category: category.name });
    await this.audit.record(db, {
      tenantId,
      action: 'emergency.registered',
      resourceType: 'emergency_case',
      resourceId: row!.id,
      branchId: input.branchId,
      changes: { encounter: encounter.number, unknown: !input.patientId },
    });
    return this.one(db, row!);
  }

  private async activeCategory(db: Db, id: string) {
    const [c] = await db.select().from(triageCategories).where(eq(triageCategories.id, id));
    if (!c?.isActive)
      throw Errors.validation([
        { field: 'categoryId', code: 'not_found', message: 'Triage category not found or inactive.' },
      ]);
    return c;
  }

  // ------------------------------------------------------------------------------------------------ board actions
  /** R14-41: triage and re-triage; every triage is kept in the history. */
  async triage(db: Db, tenantId: string, id: string, version: number, input: TriageInput) {
    const c = await this.open(db, id, version, 'triage:record');
    const cat = await this.activeCategory(db, input.categoryId);
    const after = await this.save(db, c, {
      triageCategoryId: cat.id,
      triagedAt: new Date(),
      status: c.status === 'waiting' ? 'triaged' : c.status,
    });
    await this.event(db, tenantId, after, 'triaged', {
      category: cat.name,
      from: c.triageCategoryId,
      ...(input.note ? { note: input.note } : {}),
    });
    return this.one(db, after);
  }

  /** R14-42: a bay of the branch's emergency wards; the bay left goes to cleaning. */
  async assignBay(db: Db, tenantId: string, id: string, version: number, bayId: string | null) {
    const c = await this.open(db, id, version, 'emergency:register');
    if (bayId === c.bayId) return this.one(db, c);
    let bay: typeof beds.$inferSelect | undefined;
    if (bayId) {
      [bay] = await db.select().from(beds).where(eq(beds.id, bayId)).for('update');
      const [ward] = bay ? await db.select().from(wards).where(eq(wards.id, bay.wardId)) : [];
      if (!bay || !ward || bay.branchId !== c.branchId || ward.kind !== 'emergency')
        throw Errors.validation([
          {
            field: 'bayId',
            code: 'not_found',
            message: 'Bay not found in an emergency ward of this branch.',
          },
        ]);
      if (!bay.isActive || !ward.isActive || bay.status !== 'available')
        throw Errors.conflict(`Bay ${bay.code} is ${bay.isActive ? bay.status : 'inactive'}.`, {
          code: 'bed_not_available',
        });
    }
    await this.leaveBay(db, c);
    const after = await this.save(db, c, { bayId });
    if (bay) await this.wardsService.setBay(db, bay, c.id);
    await this.event(db, tenantId, after, 'bay', { bay: bay?.code ?? null });
    return this.one(db, after);
  }

  private async leaveBay(db: Db, c: EmergencyCaseRow) {
    if (!c.bayId) return;
    const [old] = await db.select().from(beds).where(eq(beds.id, c.bayId)).for('update');
    if (old?.currentCaseId === c.id) await this.wardsService.setBay(db, old, null);
  }

  /** The doctor taking the case; a waiting or triaged patient is then under treatment. */
  async assignDoctor(db: Db, tenantId: string, id: string, version: number, doctorId: string) {
    const c = await this.open(db, id, version, 'emergency:register');
    await this.encounters.assignEmergencyDoctor(db, tenantId, c.encounterId, doctorId);
    const after = await this.save(db, c, {
      status: ['waiting', 'triaged'].includes(c.status) ? 'under_treatment' : c.status,
    });
    const names = await this.source.members(db, [doctorId]);
    await this.event(db, tenantId, after, 'doctor', { doctor: names.get(doctorId) ?? '', doctorId });
    return this.one(db, after);
  }

  async setStatus(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    status: 'under_treatment' | 'awaiting_disposition',
  ) {
    const c = await this.open(db, id, version, 'triage:record');
    if (c.status === status) return this.one(db, c);
    const after = await this.save(db, c, { status });
    await this.event(db, tenantId, after, 'status', { status, from: c.status });
    return this.one(db, after);
  }

  // ------------------------------------------------------------------------------------------------ MLC (R14-44)
  async markMlc(db: Db, tenantId: string, id: string, version: number, input: MarkMlcInput) {
    const c = await this.load(db, id, 'mlc:record', true);
    if (c.version !== version) throw Errors.versionMismatch();
    if (c.status === 'cancelled') throw Errors.invalidTransition('This emergency case was cancelled.');
    if (c.isMlc)
      throw Errors.invalidTransition('This case is already medico-legal. Amend its details instead.');
    const after = await this.save(db, c, {
      isMlc: true,
      mlcNumber: input.mlcNumber ?? null,
      policeStation: input.policeStation ?? null,
      policeIntimatedAt: input.policeIntimatedAt ? new Date(input.policeIntimatedAt) : null,
      policeOfficer: input.policeOfficer ?? null,
      mlcNote: input.note ?? null,
      mlcMarkedAt: new Date(),
      mlcMarkedBy: actorId(),
    });
    await this.event(db, tenantId, after, 'mlc_marked', { policeStation: input.policeStation ?? null });
    await this.audit.record(db, {
      tenantId,
      action: 'emergency.mlc_marked',
      resourceType: 'emergency_case',
      resourceId: id,
      branchId: c.branchId,
    });
    return this.one(db, after);
  }

  /** Amendments state a reason; the history keeps what changed (values are in the audit trail). */
  async amendMlc(db: Db, tenantId: string, id: string, version: number, input: AmendMlcInput) {
    const c = await this.load(db, id, 'mlc:record', true);
    if (c.version !== version) throw Errors.versionMismatch();
    if (!c.isMlc) throw Errors.invalidTransition('This case is not medico-legal.');
    const current: Record<(typeof MLC_FIELDS)[number], string | null> = {
      mlcNumber: c.mlcNumber,
      policeStation: c.policeStation,
      policeIntimatedAt: iso(c.policeIntimatedAt),
      policeOfficer: c.policeOfficer,
      note: c.mlcNote,
    };
    const changes: Record<string, { from: string | null; to: string | null }> = {};
    for (const k of MLC_FIELDS) {
      if (!(k in input)) continue;
      const to = (input[k] as string | null | undefined) ?? null;
      const norm = k === 'policeIntimatedAt' && to ? new Date(to).toISOString() : to;
      if (norm !== current[k]) changes[k] = { from: current[k], to: norm };
    }
    if (!Object.keys(changes).length) throw Errors.invalidTransition('Nothing changed.');
    const pick = (k: (typeof MLC_FIELDS)[number]) => (k in changes ? changes[k]!.to : current[k]);
    const after = await this.save(db, c, {
      mlcNumber: pick('mlcNumber'),
      policeStation: pick('policeStation'),
      policeIntimatedAt: pick('policeIntimatedAt') ? new Date(pick('policeIntimatedAt')!) : null,
      policeOfficer: pick('policeOfficer'),
      mlcNote: pick('note'),
    });
    await this.event(
      db,
      tenantId,
      after,
      'mlc_amended',
      { changes: Object.fromEntries(Object.keys(changes).map((k) => [k, true])) },
      input.reason,
    );
    await this.audit.record(db, {
      tenantId,
      action: 'emergency.mlc_amended',
      resourceType: 'emergency_case',
      resourceId: id,
      branchId: c.branchId,
      changes,
      reason: input.reason,
    });
    return this.one(db, after);
  }

  // ------------------------------------------------------------------------------------------------ disposition (R14-43)
  async dispose(db: Db, tenantId: string, id: string, version: number, input: DisposeInput) {
    const c = await this.open(db, id, version, 'emergency:dispose');
    const now = new Date();
    let admissionId: string | null = null;
    let detail = '';
    if (input.disposition === 'admitted') {
      const admission = await this.admissions.admit(
        db,
        tenantId,
        {
          branchId: c.branchId,
          patientId: c.patientId,
          doctorId: input.doctorId,
          departmentId: input.departmentId,
          bedId: input.bedId,
          consentObtained: input.consentObtained,
          attendant: input.attendant,
          reason: c.complaint.slice(0, 500),
        },
        { encounterId: c.encounterId },
      );
      admissionId = admission.id;
      detail = admission.number;
    }
    let deathAt: Date | null = null;
    if (input.disposition === 'death') {
      deathAt = new Date(input.deathAt);
      if (deathAt.getTime() > now.getTime() + 5 * 60_000 || deathAt < c.arrivedAt)
        throw Errors.validation([
          {
            field: 'deathAt',
            code: 'range',
            message: 'The time of death must be after arrival and not later than now.',
          },
        ]);
    }
    if (input.disposition === 'referred') detail = input.referredTo;
    await this.leaveBay(db, c);
    const after = await this.save(db, c, {
      status: 'disposed',
      bayId: null,
      disposition: input.disposition,
      disposedAt: now,
      disposedBy: actorId(),
      dispositionNote: input.note ?? null,
      referredTo: input.disposition === 'referred' ? input.referredTo : null,
      deathAt,
      lamaAcknowledged: input.disposition === 'lama' ? true : null,
      admissionId,
    });
    await this.encounters.finishEmergency(db, tenantId, c.encounterId, now);
    await this.event(db, tenantId, after, 'disposed', { disposition: input.disposition, detail });
    await this.audit.record(db, {
      tenantId,
      action: 'emergency.disposed',
      resourceType: 'emergency_case',
      resourceId: id,
      branchId: c.branchId,
      changes: { disposition: input.disposition, admissionId },
    });
    return this.one(db, after);
  }

  /** A case registered in error, before any care was signed or ordered. */
  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const c = await this.open(db, id, version, 'emergency:dispose');
    const care = await this.source.careRecorded(db, c.encounterId);
    if (care.signed || care.orders)
      throw Errors.invalidTransition('Care was recorded on this case. Record its disposition instead.');
    await this.leaveBay(db, c);
    const after = await this.save(db, c, { status: 'cancelled', bayId: null, cancelReason: reason });
    await this.encounters.cancelEmergency(db, tenantId, c.encounterId, reason);
    await this.event(db, tenantId, after, 'cancelled', {}, reason);
    await this.audit.record(db, {
      tenantId,
      action: 'emergency.cancelled',
      resourceType: 'emergency_case',
      resourceId: id,
      branchId: c.branchId,
      reason,
    });
    return this.one(db, after);
  }
}
