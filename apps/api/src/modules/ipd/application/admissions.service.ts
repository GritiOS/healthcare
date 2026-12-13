import { Injectable } from '@nestjs/common';
import type {
  Admission,
  AdmissionDetail,
  AdmissionListQuery,
  AdmissionRequest,
  AdmitInput,
  CreateAdmissionRequestInput,
  DischargeClearance,
  InitiateDischargeInput,
  IssueBillInput,
  UpdateAdmissionInput,
} from '@hms/contracts';
import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { SettingsService } from '../../../platform/settings';
import { BillsService, CashDay } from '../../billing';
import { EncountersService } from '../../opd';
import { addDays, lengthOfStayDays } from '../domain/rules';
import {
  admissionEvents,
  AdmissionEventKind,
  AdmissionRequestRow,
  admissionRequests,
  AdmissionRow,
  admissions,
  bedCategories,
  BedRow,
  beds,
  bedStays,
  wards,
} from '../infrastructure/schema';
import { BedChargesService } from './bed-charges.service';
import { actorId, iso, IpdSource } from './ipd-source';
import { MedicationService } from './medication.service';
import { NursingService } from './nursing.service';
import { WardSupplyService } from './ward-supply.service';
import { WardsService } from './wards.service';

const OPEN = ['admitted', 'discharge_initiated'] as const;
const isOpen = (a: AdmissionRow) => (OPEN as readonly string[]).includes(a.status);
const TYPE_LABEL: Record<string, string> = {
  normal: 'Normal',
  on_request: 'On request',
  dama: 'DAMA / LAMA',
  referred: 'Referred',
  absconded: 'Absconded',
  death: 'Death',
};

/** Admission requests, admissions, transfers and discharge (R14-4 to R14-12, IP-01 to IP-04). */
@Injectable()
export class AdmissionsService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly settings: SettingsService,
    private readonly encounters: EncountersService,
    private readonly bills: BillsService,
    private readonly cashDay: CashDay,
    private readonly wardsService: WardsService,
    private readonly bedCharges: BedChargesService,
    private readonly source: IpdSource,
    private readonly medication: MedicationService,
    private readonly nursing: NursingService,
    private readonly wardSupply: WardSupplyService,
  ) {}

  // ------------------------------------------------------------------------------------------------ access
  /** Checked at the department of care (the encounter's), so department-scoped staff see their patients. */
  private async chain(db: Db, branchId: string, departmentId: string | null) {
    return departmentId
      ? this.access.chain(db, 'department', departmentId)
      : this.access.chain(db, 'branch', branchId);
  }

  private async can(db: Db, branchId: string, departmentId: string | null, permission: string) {
    const c = await this.chain(db, branchId, departmentId);
    return !!c && this.access.covers(permission, c);
  }

  async load(db: Db, id: string, permission: string, lock = false): Promise<AdmissionRow> {
    const q = db.select().from(admissions).where(eq(admissions.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Admission');
    const e = await this.source.encounter(db, row.encounterId);
    const c = await this.chain(db, row.branchId, e?.departmentId ?? null);
    if (!c) throw Errors.notFound('Admission');
    this.access.assert(permission, c, 'Admission');
    return row;
  }

  private async locked(db: Db, id: string, permission: string, version: number, open = true) {
    const row = await this.load(db, id, permission, true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (open && !isOpen(row)) throw Errors.invalidTransition('This admission is closed.');
    return row;
  }

  private async save(db: Db, row: AdmissionRow, set: Partial<AdmissionRow>): Promise<AdmissionRow> {
    const [after] = await db
      .update(admissions)
      .set({ ...set, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
      .where(and(eq(admissions.id, row.id), eq(admissions.version, row.version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    return after;
  }

  private async event(
    db: Db,
    tenantId: string,
    a: AdmissionRow,
    kind: AdmissionEventKind,
    details: Record<string, unknown> = {},
    reason?: string,
  ) {
    await db.insert(admissionEvents).values({
      id: newId(),
      tenantId,
      admissionId: a.id,
      kind,
      details,
      reason: reason ?? null,
      createdBy: actorId(),
    });
    await this.audit.record(db, {
      tenantId,
      action: `admission.${kind}`,
      resourceType: 'admission',
      resourceId: a.id,
      branchId: a.branchId,
      changes: { number: a.number, ...details },
      reason,
    });
  }

  private async assertDepartment(db: Db, branchId: string, departmentId: string) {
    const d = await this.source.department(db, departmentId);
    if (!d?.isActive || d.branchId !== branchId)
      throw Errors.validation([
        { field: 'departmentId', code: 'not_found', message: 'Department not found at this branch.' },
      ]);
  }

  // ------------------------------------------------------------------------------------------------ requests (R14-4)
  private async describeRequests(db: Db, rows: AdmissionRequestRow[]): Promise<AdmissionRequest[]> {
    if (!rows.length) return [];
    const [patients, members, depts, encs, cats, adms] = await Promise.all([
      this.source.patients(
        db,
        rows.map((r) => r.patientId),
      ),
      this.source.members(db, [...rows.map((r) => r.requestedBy), ...rows.map((r) => r.doctorMembershipId)]),
      this.source.departmentNames(
        db,
        rows.map((r) => r.departmentId),
      ),
      this.source.encounters(
        db,
        rows.map((r) => r.encounterId),
      ),
      (async () => {
        const ids = rows.map((r) => r.bedCategoryId).filter((x): x is string => !!x);
        return ids.length
          ? db
              .select({ id: bedCategories.id, name: bedCategories.name })
              .from(bedCategories)
              .where(inArray(bedCategories.id, ids))
          : [];
      })(),
      (async () => {
        const ids = rows.map((r) => r.admissionId).filter((x): x is string => !!x);
        return ids.length
          ? db
              .select({ id: admissions.id, number: admissions.number })
              .from(admissions)
              .where(inArray(admissions.id, ids))
          : [];
      })(),
    ]);
    const cat = new Map(cats.map((c) => [c.id, c.name]));
    const adm = new Map(adms.map((a) => [a.id, a.number]));
    return rows.map((r) => {
      const p = patients.get(r.patientId);
      return {
        id: r.id,
        branchId: r.branchId,
        patient: { id: r.patientId, name: p?.name ?? '', uhid: p?.uhid ?? '' },
        encounter: { id: r.encounterId, number: encs.get(r.encounterId)?.number ?? '' },
        requestedBy: { id: r.requestedBy, name: members.get(r.requestedBy) ?? '' },
        doctor: { id: r.doctorMembershipId, name: members.get(r.doctorMembershipId) ?? '' },
        department: { id: r.departmentId, name: depts.get(r.departmentId) ?? '' },
        bedCategory: r.bedCategoryId ? { id: r.bedCategoryId, name: cat.get(r.bedCategoryId) ?? '' } : null,
        expectedDate: r.expectedDate,
        reason: r.reason,
        estimateNote: r.estimateNote,
        status: r.status,
        admission: r.admissionId ? { id: r.admissionId, number: adm.get(r.admissionId) ?? '' } : null,
        cancelReason: r.cancelReason,
        createdAt: r.createdAt.toISOString(),
        version: r.version,
      };
    });
  }

  async createRequest(
    db: Db,
    tenantId: string,
    input: CreateAdmissionRequestInput,
  ): Promise<AdmissionRequest> {
    const e = await this.source.encounter(db, input.encounterId);
    if (!e) throw Errors.notFound('Visit');
    const c = await this.chain(db, e.branchId, e.departmentId);
    if (!c) throw Errors.notFound('Visit');
    this.access.assert('admission:request', c, 'Visit');
    if (e.type === 'ipd') throw Errors.invalidTransition('The patient is already admitted on this visit.');
    if (e.status === 'cancelled' || e.status === 'entered_in_error')
      throw Errors.invalidTransition('This visit was closed without care.');
    const doctorId = input.doctorId ?? e.doctorId ?? actorId();
    if (!doctorId)
      throw Errors.validation([
        { field: 'doctorId', code: 'required', message: 'Choose the treating doctor.' },
      ]);
    const departmentId = input.departmentId ?? e.departmentId;
    if (!departmentId)
      throw Errors.validation([
        { field: 'departmentId', code: 'required', message: 'Choose the department.' },
      ]);
    await this.assertDepartment(db, e.branchId, departmentId);
    if (input.bedCategoryId) {
      const [cat] = await db.select().from(bedCategories).where(eq(bedCategories.id, input.bedCategoryId));
      if (!cat?.isActive)
        throw Errors.validation([
          { field: 'bedCategoryId', code: 'not_found', message: 'Bed category not found or inactive.' },
        ]);
    }
    if (!(await this.source.members(db, [doctorId])).size)
      throw Errors.validation([{ field: 'doctorId', code: 'not_found', message: 'Doctor not found.' }]);
    try {
      const [row] = await db
        .insert(admissionRequests)
        .values({
          id: newId(),
          tenantId,
          hospitalId: e.hospitalId,
          branchId: e.branchId,
          patientId: e.patientId,
          encounterId: e.id,
          requestedBy: actorId()!,
          doctorMembershipId: doctorId,
          departmentId,
          bedCategoryId: input.bedCategoryId ?? null,
          expectedDate: input.expectedDate,
          reason: input.reason,
          estimateNote: input.estimateNote ?? null,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning();
      await this.audit.record(db, {
        tenantId,
        action: 'admission_request.created',
        resourceType: 'admission_request',
        resourceId: row!.id,
        branchId: e.branchId,
        changes: { encounterId: e.id, expectedDate: input.expectedDate },
      });
      return (await this.describeRequests(db, [row!]))[0]!;
    } catch (err) {
      if (isPgError(err, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('This visit already has a pending admission request.', {
          code: 'request_exists',
        });
      throw err;
    }
  }

  async listRequests(db: Db, q: { branchId: string; status?: AdmissionRequestRow['status'] }) {
    const c = await this.access.chain(db, 'branch', q.branchId);
    if (!c) throw Errors.notFound('Branch');
    this.access.assert('ipd:view', c, 'Branch');
    const rows = await db
      .select()
      .from(admissionRequests)
      .where(
        and(
          eq(admissionRequests.branchId, q.branchId),
          eq(admissionRequests.status, q.status ?? 'requested'),
        ),
      )
      .orderBy(asc(admissionRequests.expectedDate), asc(admissionRequests.createdAt))
      .limit(500);
    const visible: AdmissionRequestRow[] = [];
    for (const r of rows) if (await this.can(db, r.branchId, r.departmentId, 'ipd:view')) visible.push(r);
    return { data: await this.describeRequests(db, visible) };
  }

  async cancelRequest(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const [row] = await db.select().from(admissionRequests).where(eq(admissionRequests.id, id)).for('update');
    if (!row) throw Errors.notFound('Admission request');
    // The desk, or the doctor who asked for it.
    const mine =
      row.requestedBy === actorId() &&
      (await this.can(db, row.branchId, row.departmentId, 'admission:request'));
    if (!mine && !(await this.can(db, row.branchId, row.departmentId, 'admission:manage')))
      throw (await this.can(db, row.branchId, row.departmentId, 'ipd:view'))
        ? Errors.permissionDenied()
        : Errors.notFound('Admission request');
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'requested') throw Errors.invalidTransition('This request is already closed.');
    const [after] = await db
      .update(admissionRequests)
      .set({
        status: 'cancelled',
        cancelReason: reason,
        cancelledAt: new Date(),
        cancelledBy: actorId(),
        version: row.version + 1,
        updatedAt: new Date(),
        updatedBy: actorId(),
      })
      .where(and(eq(admissionRequests.id, id), eq(admissionRequests.version, version)))
      .returning();
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: 'admission_request.cancelled',
      resourceType: 'admission_request',
      resourceId: id,
      branchId: row.branchId,
      reason,
    });
    return (await this.describeRequests(db, [after]))[0]!;
  }

  // ------------------------------------------------------------------------------------------------ reading
  async describe(db: Db, rows: AdmissionRow[]): Promise<Admission[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [encs, patients, stays] = await Promise.all([
      this.source.encounters(db, [
        ...rows.map((r) => r.encounterId),
        ...rows.map((r) => r.sourceEncounterId),
      ]),
      this.source.patients(
        db,
        rows.map((r) => r.patientId),
      ),
      db
        .select({
          admissionId: bedStays.admissionId,
          fromAt: bedStays.fromAt,
          bedId: beds.id,
          bedCode: beds.code,
          wardId: wards.id,
          wardCode: wards.code,
          wardName: wards.name,
          categoryId: bedCategories.id,
          categoryName: bedCategories.name,
        })
        .from(bedStays)
        .innerJoin(beds, eq(beds.id, bedStays.bedId))
        .innerJoin(wards, eq(wards.id, bedStays.wardId))
        .innerJoin(bedCategories, eq(bedCategories.id, bedStays.categoryId))
        .where(and(inArray(bedStays.admissionId, ids), sql`${bedStays.toAt} IS NULL`)),
    ]);
    const [members, depts] = await Promise.all([
      this.source.members(db, [
        ...rows.map((r) => r.admittingDoctorId),
        ...rows.map((r) => r.dischargeInitiatedBy),
        ...rows.map((r) => r.dueAllowedBy),
        ...[...encs.values()].map((e) => e.doctorId),
      ]),
      this.source.departmentNames(
        db,
        [...encs.values()].map((e) => e.departmentId),
      ),
    ]);
    const stayOf = new Map(stays.map((s) => [s.admissionId, s]));
    const ref = (id: string | null) => ({ id: id ?? '', name: members.get(id ?? '') ?? '' });
    return rows.map((r) => {
      const e = encs.get(r.encounterId);
      const p = patients.get(r.patientId);
      const s = stayOf.get(r.id);
      const src = r.sourceEncounterId ? encs.get(r.sourceEncounterId) : undefined;
      return {
        id: r.id,
        number: r.number,
        hospitalId: r.hospitalId,
        branchId: r.branchId,
        encounter: { id: r.encounterId, number: e?.number ?? '' },
        patient: {
          id: r.patientId,
          name: p?.name ?? '',
          uhid: p?.uhid ?? '',
          sex: p?.sex ?? 'unknown',
          birthDate: p?.birthDate ?? null,
          birthDateEstimated: p?.birthDateEstimated ?? false,
        },
        doctor: ref(e?.doctorId ?? null),
        department: { id: e?.departmentId ?? '', name: depts.get(e?.departmentId ?? '') ?? '' },
        admittingDoctor: ref(r.admittingDoctorId),
        source: r.source,
        requestId: r.requestId,
        sourceEncounter: src ? { id: src.id, number: src.number } : null,
        admittedAt: r.admittedAt.toISOString(),
        expectedDischargeDate: r.expectedDischargeDate,
        attendant: r.attendantName
          ? { name: r.attendantName, relation: r.attendantRelation, phone: r.attendantPhone }
          : null,
        consentObtained: r.consentObtained,
        status: r.status,
        bed: s
          ? {
              id: s.bedId,
              code: s.bedCode,
              ward: { id: s.wardId, code: s.wardCode, name: s.wardName },
              category: { id: s.categoryId, name: s.categoryName },
              since: s.fromAt.toISOString(),
            }
          : null,
        discharge:
          r.dischargeType && r.dischargeInitiatedAt
            ? {
                type: r.dischargeType,
                initiatedAt: r.dischargeInitiatedAt.toISOString(),
                initiatedBy: ref(r.dischargeInitiatedBy),
                expectedAt: iso(r.expectedDischargeAt),
                referredTo: r.referredTo,
                damaAcknowledged: r.damaAcknowledged,
                deathAt: iso(r.deathAt),
                note: r.dischargeNote,
              }
            : null,
        dueAllowed:
          r.dueAllowedMinor && r.dueAllowedReason
            ? { amountMinor: r.dueAllowedMinor, reason: r.dueAllowedReason, by: ref(r.dueAllowedBy) }
            : null,
        dischargedAt: iso(r.dischargedAt),
        cancelReason: r.cancelReason,
        cancelledAt: iso(r.cancelledAt),
        lengthOfStayDays: lengthOfStayDays(r.admittedAt, r.dischargedAt ?? r.cancelledAt ?? new Date()),
        version: r.version,
      };
    });
  }

  async one(db: Db, row: AdmissionRow): Promise<Admission> {
    return (await this.describe(db, [row]))[0]!;
  }

  async list(db: Db, tenantId: string, q: AdmissionListQuery) {
    if (q.branchId) {
      const c = await this.access.chain(db, 'branch', q.branchId);
      if (!c) throw Errors.notFound('Branch');
      this.access.assert('ipd:view', c, 'Branch');
    }
    const tz = q.branchId ? await this.cashDay.timeZone(db, tenantId, q.branchId) : 'UTC';
    const at = (d: string) => sql`(${d}::date::timestamp AT TIME ZONE ${tz})`;
    const rows = await db
      .select()
      .from(admissions)
      .where(
        and(
          q.branchId ? eq(admissions.branchId, q.branchId) : undefined,
          q.patientId ? eq(admissions.patientId, q.patientId) : undefined,
          q.encounterId ? eq(admissions.encounterId, q.encounterId) : undefined,
          q.status === 'open'
            ? inArray(admissions.status, [...OPEN])
            : q.status
              ? eq(admissions.status, q.status)
              : undefined,
          q.from ? gte(admissions.admittedAt, at(q.from)) : undefined,
          q.to ? lt(admissions.admittedAt, at(addDays(q.to, 1))) : undefined,
        ),
      )
      .orderBy(desc(admissions.admittedAt))
      .limit(q.limit);
    const encs = await this.source.encounters(
      db,
      rows.map((r) => r.encounterId),
    );
    const visible: AdmissionRow[] = [];
    for (const r of rows)
      if (await this.can(db, r.branchId, encs.get(r.encounterId)?.departmentId ?? null, 'ipd:view'))
        visible.push(r);
    return { data: await this.describe(db, visible) };
  }

  async billing(db: Db, a: AdmissionRow) {
    const [b, deposit, bedDays] = await Promise.all([
      this.bills.forEncounter(db, a.encounterId),
      this.source.depositBalance(db, a.patientId, a.branchId),
      this.bedCharges.days(db, a.id),
    ]);
    const valid = b.bills.filter((x) => x.status !== 'cancelled');
    return {
      unbilledMinor: b.unbilledMinor,
      billedMinor: valid.reduce((s, x) => s + x.totalMinor, 0),
      paidMinor: valid.reduce((s, x) => s + x.paidMinor, 0),
      balanceMinor: valid.reduce((s, x) => s + x.patientBalanceMinor, 0),
      depositMinor: deposit,
      bedDays,
    };
  }

  /** R14-11: the clearances the branch requires, evaluated now. */
  async clearances(db: Db, tenantId: string, a: AdmissionRow) {
    if (a.status !== 'discharge_initiated') return [];
    const required = await this.settings.value<DischargeClearance[]>(
      db,
      tenantId,
      'ipd.dischargeClearances',
      {
        scopeType: 'branch',
        scopeId: a.branchId,
      },
    );
    const out: { key: DischargeClearance; met: boolean; detail: string }[] = [];
    if (required.includes('summary')) {
      const s = await this.source.dischargeSummary(db, a.encounterId);
      const exempt = a.dischargeType === 'absconded' || a.dischargeType === 'death';
      const signed = s?.status === 'final';
      out.push({
        key: 'summary',
        met: signed || exempt,
        detail: signed
          ? 'Discharge summary signed.'
          : exempt
            ? 'Not needed to complete this discharge; it stays on the incomplete list until signed.'
            : s
              ? 'The discharge summary is a draft. The doctor must sign it.'
              : 'No discharge summary yet.',
      });
    }
    if (required.includes('billing')) {
      const [b, pendingBedDays] = await Promise.all([
        this.billing(db, a),
        // Bed days up to now that discharge will charge (the final day included) count as unbilled.
        this.bedCharges.due(db, tenantId, a, { mode: 'final' }),
      ]);
      const allowed = a.dueAllowedMinor ?? 0;
      const unbilled = b.unbilledMinor > 0 || pendingBedDays.length > 0;
      const met = !unbilled && b.balanceMinor <= allowed;
      out.push({
        key: 'billing',
        met,
        detail: unbilled
          ? pendingBedDays.length && !b.unbilledMinor
            ? 'Bed days are not yet charged. Issue the final bill.'
            : 'Unbilled charges remain. Issue the final bill.'
          : b.balanceMinor > allowed
            ? allowed
              ? 'The balance is more than the amount allowed as due.'
              : 'The bill is not settled. Collect the balance or allow it as due.'
            : b.balanceMinor > 0
              ? 'Balance allowed as due.'
              : 'Bills settled.',
      });
    }
    if (required.includes('nursing'))
      out.push({ key: 'nursing', ...(await this.nursing.clearance(db, tenantId, a)) });
    if (required.includes('pharmacy'))
      out.push({ key: 'pharmacy', ...(await this.wardSupply.clearance(db, a)) });
    return out;
  }

  async detail(db: Db, tenantId: string, id: string): Promise<AdmissionDetail> {
    const a = await this.load(db, id, 'ipd:view');
    const [stays, events] = await Promise.all([
      db
        .select({
          id: bedStays.id,
          fromAt: bedStays.fromAt,
          toAt: bedStays.toAt,
          bedId: beds.id,
          bedCode: beds.code,
          wardId: wards.id,
          wardCode: wards.code,
          wardName: wards.name,
          categoryId: bedCategories.id,
          categoryName: bedCategories.name,
        })
        .from(bedStays)
        .innerJoin(beds, eq(beds.id, bedStays.bedId))
        .innerJoin(wards, eq(wards.id, bedStays.wardId))
        .innerJoin(bedCategories, eq(bedCategories.id, bedStays.categoryId))
        .where(eq(bedStays.admissionId, a.id))
        .orderBy(asc(bedStays.fromAt)),
      db
        .select()
        .from(admissionEvents)
        .where(eq(admissionEvents.admissionId, a.id))
        .orderBy(asc(admissionEvents.at)),
    ]);
    const names = await this.source.members(
      db,
      events.map((e) => e.createdBy),
    );
    await this.audit.record(db, {
      tenantId,
      action: 'admission.viewed',
      resourceType: 'admission',
      resourceId: a.id,
      branchId: a.branchId,
    });
    return {
      admission: await this.one(db, a),
      stays: stays.map((s) => ({
        id: s.id,
        bed: {
          id: s.bedId,
          code: s.bedCode,
          ward: { id: s.wardId, code: s.wardCode, name: s.wardName },
          category: { id: s.categoryId, name: s.categoryName },
        },
        fromAt: s.fromAt.toISOString(),
        toAt: iso(s.toAt),
      })),
      events: events.map((e) => ({
        id: e.id,
        kind: e.kind,
        at: e.at.toISOString(),
        by: e.createdBy ? { id: e.createdBy, name: names.get(e.createdBy) ?? '' } : null,
        summary: typeof e.details.summary === 'string' ? e.details.summary : '',
        reason: e.reason,
      })),
      billing: await this.billing(db, a),
      clearances: await this.clearances(db, tenantId, a),
    };
  }

  // ------------------------------------------------------------------------------------------------ admit (R14-5)
  /**
   * `fromEmergency`: the emergency department admits its patient (R14-43); the emergency service has checked
   * `emergency:dispose`, and the emergency visit becomes the source.
   */
  async admit(
    db: Db,
    tenantId: string,
    input: AdmitInput,
    fromEmergency?: { encounterId: string },
  ): Promise<Admission> {
    const bc = await this.access.chain(db, 'branch', input.branchId);
    if (!bc) throw Errors.notFound('Branch');
    if (!fromEmergency) this.access.assert('admission:manage', bc, 'Branch');
    const branch = await this.source.branch(db, input.branchId);
    if (!branch?.isActive)
      throw Errors.validation([{ field: 'branchId', code: 'inactive', message: 'The branch is inactive.' }]);
    const patient = (await this.source.patients(db, [input.patientId])).get(input.patientId);
    if (!patient || patient.status !== 'active')
      throw Errors.validation([{ field: 'patientId', code: 'not_found', message: 'Patient not found.' }]);
    await this.assertDepartment(db, input.branchId, input.departmentId);
    const admittedAt = input.admittedAt ? new Date(input.admittedAt) : new Date();
    if (admittedAt.getTime() > Date.now() + 5 * 60_000)
      throw Errors.validation([
        { field: 'admittedAt', code: 'future', message: 'The time of admission cannot be in the future.' },
      ]);
    let request: AdmissionRequestRow | undefined;
    if (input.requestId) {
      [request] = await db
        .select()
        .from(admissionRequests)
        .where(eq(admissionRequests.id, input.requestId))
        .for('update');
      if (!request || request.branchId !== input.branchId || request.patientId !== input.patientId)
        throw Errors.validation([
          { field: 'requestId', code: 'not_found', message: 'Admission request not found for this patient.' },
        ]);
      if (request.status !== 'requested') throw Errors.invalidTransition('This request is already closed.');
    }
    const [open] = await db
      .select({ number: admissions.number })
      .from(admissions)
      .where(
        and(
          eq(admissions.hospitalId, branch.hospitalId),
          eq(admissions.patientId, input.patientId),
          inArray(admissions.status, [...OPEN]),
        ),
      );
    if (open)
      throw Errors.conflict(`This patient is already admitted (${open.number}).`, {
        code: 'admission_open',
      });
    const encounter = await this.encounters.openInpatient(db, tenantId, {
      branchId: input.branchId,
      patientId: input.patientId,
      doctorId: input.doctorId,
      departmentId: input.departmentId,
      admittedAt,
      serviceDate: await this.cashDay.dateOf(db, tenantId, input.branchId, admittedAt),
      reason: input.reason ?? request?.reason.slice(0, 500) ?? null,
    });
    const { number } = await this.numbers.issue(db, tenantId, 'admission', input.branchId);
    let row: AdmissionRow;
    try {
      [row] = (await db
        .insert(admissions)
        .values({
          id: newId(),
          tenantId,
          number,
          hospitalId: branch.hospitalId,
          branchId: input.branchId,
          encounterId: encounter.id,
          patientId: input.patientId,
          requestId: request?.id ?? null,
          source: fromEmergency ? 'emergency' : request ? 'request' : 'direct',
          sourceEncounterId: fromEmergency?.encounterId ?? request?.encounterId ?? null,
          admittingDoctorId: input.doctorId,
          admittedAt,
          expectedDischargeDate: input.expectedDischargeDate ?? null,
          attendantName: input.attendant?.name ?? null,
          attendantRelation: input.attendant?.relation ?? null,
          attendantPhone: input.attendant?.phone ?? null,
          consentObtained: input.consentObtained,
          createdBy: actorId(),
          updatedBy: actorId(),
        })
        .returning()) as [AdmissionRow];
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('This patient is already admitted.', { code: 'admission_open' });
      throw e;
    }
    if (request)
      await db
        .update(admissionRequests)
        .set({
          status: 'admitted',
          admissionId: row.id,
          version: request.version + 1,
          updatedAt: new Date(),
          updatedBy: actorId(),
        })
        .where(eq(admissionRequests.id, request.id));
    await this.event(db, tenantId, row, 'admitted', {
      summary: `Admitted (${fromEmergency ? 'from emergency' : request ? 'from request' : 'direct'})`,
      encounter: encounter.number,
    });
    if (input.bedId) row = await this.placeInBed(db, tenantId, row, input.bedId, admittedAt);
    return this.one(db, row);
  }

  /** Locks a free, active bed of the admission's branch. */
  private async freeBed(db: Db, a: AdmissionRow, bedId: string): Promise<BedRow> {
    const [bed] = await db.select().from(beds).where(eq(beds.id, bedId)).for('update');
    if (!bed || bed.branchId !== a.branchId)
      throw Errors.validation([
        { field: 'bedId', code: 'not_found', message: 'Bed not found at this branch.' },
      ]);
    if (!bed.isActive || bed.status !== 'available')
      throw Errors.conflict(
        `Bed ${bed.code} is ${bed.isActive ? bed.status : 'inactive'}. Choose an available bed.`,
        { code: 'bed_not_available' },
      );
    const [ward] = await db.select().from(wards).where(eq(wards.id, bed.wardId));
    if (!ward?.isActive) throw Errors.conflict('This ward is closed.', { code: 'bed_not_available' });
    if (ward.kind !== 'inpatient')
      throw Errors.validation([
        {
          field: 'bedId',
          code: 'emergency_bay',
          message: 'Emergency bays do not take admissions. Choose a ward bed.',
        },
      ]);
    return bed;
  }

  private async placeInBed(db: Db, tenantId: string, a: AdmissionRow, bedId: string, at: Date) {
    const bed = await this.freeBed(db, a, bedId);
    await db.insert(bedStays).values({
      id: newId(),
      tenantId,
      admissionId: a.id,
      bedId: bed.id,
      wardId: bed.wardId,
      categoryId: bed.categoryId,
      fromAt: at,
      createdBy: actorId(),
      updatedBy: actorId(),
    });
    await this.wardsService.setOccupancy(db, bed, 'reserved', a.id);
    await this.event(db, tenantId, a, 'bed_assigned', { summary: `Bed ${bed.code}`, bedId: bed.id });
    return a;
  }

  private async openStay(db: Db, admissionId: string) {
    const [s] = await db
      .select()
      .from(bedStays)
      .where(and(eq(bedStays.admissionId, admissionId), sql`${bedStays.toAt} IS NULL`))
      .for('update');
    return s ?? null;
  }

  async assignBed(db: Db, tenantId: string, id: string, version: number, bedId: string) {
    const a = await this.locked(db, id, 'admission:manage', version);
    if (await this.openStay(db, a.id))
      throw Errors.invalidTransition('The patient already has a bed. Use a bed transfer.');
    const after = await this.save(db, a, {});
    await this.placeInBed(db, tenantId, after, bedId, new Date());
    return this.one(db, after);
  }

  /** R14-3: the ward receives the patient; the reserved bed becomes occupied. */
  async receive(db: Db, tenantId: string, id: string, version: number) {
    const a = await this.load(db, id, 'ipd:view', true);
    if (a.version !== version) throw Errors.versionMismatch();
    if (!isOpen(a)) throw Errors.invalidTransition('This admission is closed.');
    const stay = await this.openStay(db, a.id);
    if (!stay) throw Errors.invalidTransition('Assign a bed first.');
    const { bed } = await this.wardsService.loadBed(db, stay.bedId, 'bed:housekeeping', true);
    if (bed.status !== 'reserved') throw Errors.invalidTransition('The patient is already in the bed.');
    await this.wardsService.setOccupancy(db, bed, 'occupied', a.id);
    const after = await this.save(db, a, {});
    await this.audit.record(db, {
      tenantId,
      action: 'admission.received_in_ward',
      resourceType: 'admission',
      resourceId: a.id,
      branchId: a.branchId,
      changes: { bed: bed.code },
    });
    return this.one(db, after);
  }

  // ------------------------------------------------------------------------------------------------ transfers (R14-6)
  async transferBed(db: Db, tenantId: string, id: string, version: number, bedId: string, reason: string) {
    const a = await this.locked(db, id, 'admission:manage', version);
    const stay = await this.openStay(db, a.id);
    if (!stay) throw Errors.invalidTransition('The patient has no bed yet. Assign one.');
    if (stay.bedId === bedId)
      throw Errors.validation([{ field: 'bedId', code: 'same_bed', message: 'Choose a different bed.' }]);
    const next = await this.freeBed(db, a, bedId);
    const [old] = await db.select().from(beds).where(eq(beds.id, stay.bedId)).for('update');
    const now = new Date();
    await db
      .update(bedStays)
      .set({ toAt: now, updatedAt: now, updatedBy: actorId() })
      .where(eq(bedStays.id, stay.id));
    await db.insert(bedStays).values({
      id: newId(),
      tenantId,
      admissionId: a.id,
      bedId: next.id,
      wardId: next.wardId,
      categoryId: next.categoryId,
      fromAt: now,
      createdBy: actorId(),
      updatedBy: actorId(),
    });
    await this.wardsService.setOccupancy(db, old!, 'cleaning', null);
    await this.wardsService.setOccupancy(db, next, 'reserved', a.id);
    const after = await this.save(db, a, {});
    await this.event(
      db,
      tenantId,
      after,
      'bed_transfer',
      { summary: `Bed ${old!.code} → ${next.code}`, from: old!.id, to: next.id },
      reason,
    );
    return this.one(db, after);
  }

  async transferDoctor(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    doctorId: string,
    reason: string,
  ) {
    const a = await this.locked(db, id, 'admission:manage', version);
    const e = await this.source.encounter(db, a.encounterId);
    if (e?.doctorId === doctorId)
      throw Errors.validation([
        { field: 'doctorId', code: 'same_doctor', message: 'Choose a different doctor.' },
      ]);
    await this.encounters.changeInpatientCare(db, tenantId, a.encounterId, { doctorId });
    const names = await this.source.members(db, [e?.doctorId ?? null, doctorId]);
    const after = await this.save(db, a, {});
    await this.event(
      db,
      tenantId,
      after,
      'doctor_transfer',
      {
        summary: `Doctor ${names.get(e?.doctorId ?? '') ?? ''} → ${names.get(doctorId) ?? ''}`,
        from: e?.doctorId,
        to: doctorId,
      },
      reason,
    );
    return this.one(db, after);
  }

  async transferDepartment(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    departmentId: string,
    reason: string,
  ) {
    const a = await this.locked(db, id, 'admission:manage', version);
    await this.assertDepartment(db, a.branchId, departmentId);
    const e = await this.source.encounter(db, a.encounterId);
    if (e?.departmentId === departmentId)
      throw Errors.validation([
        { field: 'departmentId', code: 'same_department', message: 'Choose a different department.' },
      ]);
    await this.encounters.changeInpatientCare(db, tenantId, a.encounterId, { departmentId });
    const names = await this.source.departmentNames(db, [e?.departmentId ?? null, departmentId]);
    const after = await this.save(db, a, {});
    await this.event(
      db,
      tenantId,
      after,
      'department_transfer',
      {
        summary: `Department ${names.get(e?.departmentId ?? '') ?? ''} → ${names.get(departmentId) ?? ''}`,
        from: e?.departmentId,
        to: departmentId,
      },
      reason,
    );
    return this.one(db, after);
  }

  async update(db: Db, tenantId: string, id: string, version: number, input: UpdateAdmissionInput) {
    const a = await this.locked(db, id, 'admission:manage', version);
    const set: Partial<AdmissionRow> = {};
    if (input.expectedDischargeDate !== undefined) set.expectedDischargeDate = input.expectedDischargeDate;
    if (input.attendant !== undefined) {
      set.attendantName = input.attendant?.name ?? null;
      set.attendantRelation = input.attendant?.relation ?? null;
      set.attendantPhone = input.attendant?.phone ?? null;
    }
    const after = await this.save(db, a, set);
    await this.audit.record(db, {
      tenantId,
      action: 'admission.updated',
      resourceType: 'admission',
      resourceId: id,
      branchId: a.branchId,
      changes: { fields: Object.keys(input) },
    });
    return this.one(db, after);
  }

  // ------------------------------------------------------------------------------------------------ discharge (R14-10 to R14-12)
  async initiateDischarge(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: InitiateDischargeInput,
  ) {
    const a = await this.locked(db, id, 'discharge:initiate', version);
    if (a.status !== 'admitted') throw Errors.invalidTransition('The discharge is already initiated.');
    if (input.deathAt) {
      const t = new Date(input.deathAt);
      if (t < a.admittedAt || t.getTime() > Date.now() + 5 * 60_000)
        throw Errors.validation([
          { field: 'deathAt', code: 'out_of_range', message: 'The time must be during the admission.' },
        ]);
    }
    const after = await this.save(db, a, {
      status: 'discharge_initiated',
      dischargeType: input.type,
      dischargeInitiatedAt: new Date(),
      dischargeInitiatedBy: actorId(),
      expectedDischargeAt: input.expectedAt ? new Date(input.expectedAt) : null,
      referredTo: input.type === 'referred' ? input.referredTo! : null,
      damaAcknowledged: input.type === 'dama' ? input.damaAcknowledged! : null,
      deathAt: input.type === 'death' ? new Date(input.deathAt!) : null,
      dischargeNote: input.note ?? null,
    });
    await this.event(db, tenantId, after, 'discharge_initiated', {
      summary: `Discharge initiated: ${TYPE_LABEL[input.type]}`,
      type: input.type,
    });
    return this.one(db, after);
  }

  async revokeDischarge(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const a = await this.locked(db, id, 'discharge:initiate', version);
    if (a.status !== 'discharge_initiated') throw Errors.invalidTransition('No discharge is initiated.');
    const after = await this.save(db, a, {
      status: 'admitted',
      dischargeType: null,
      dischargeInitiatedAt: null,
      dischargeInitiatedBy: null,
      expectedDischargeAt: null,
      referredTo: null,
      damaAcknowledged: null,
      deathAt: null,
      dischargeNote: null,
    });
    await this.event(db, tenantId, after, 'discharge_revoked', { summary: 'Discharge revoked' }, reason);
    return this.one(db, after);
  }

  /** R14-11: the remaining balance may be left due by a holder of `discharge:allow_due`, with a reason. */
  async allowDue(db: Db, tenantId: string, id: string, version: number, amountMinor: number, reason: string) {
    const a = await this.locked(db, id, 'discharge:allow_due', version);
    if (a.status !== 'discharge_initiated')
      throw Errors.invalidTransition('Initiate the discharge before allowing a due.');
    const after = await this.save(db, a, {
      dueAllowedMinor: amountMinor,
      dueAllowedReason: reason,
      dueAllowedBy: actorId(),
    });
    await this.event(
      db,
      tenantId,
      after,
      'due_allowed',
      { summary: `Due allowed: ₹${(amountMinor / 100).toFixed(2)}`, amountMinor },
      reason,
    );
    return this.one(db, after);
  }

  async complete(db: Db, tenantId: string, id: string, version: number) {
    const a = await this.locked(db, id, 'admission:manage', version);
    if (a.status !== 'discharge_initiated') throw Errors.invalidTransition('Initiate the discharge first.');
    const now = new Date();
    // The final bed day is posted before the billing clearance is checked (R14-11).
    await this.bedCharges.post(db, tenantId, a, { mode: 'final', at: now, strict: true });
    const pending = (await this.clearances(db, tenantId, a)).filter((c) => !c.met);
    if (pending.length)
      throw Errors.conflict(`Discharge clearances pending: ${pending.map((c) => c.detail).join(' ')}`, {
        code: 'clearances_pending',
        clearances: pending.map((c) => c.key),
      });
    const stay = await this.openStay(db, a.id);
    if (stay) {
      await db
        .update(bedStays)
        .set({ toAt: now, updatedAt: now, updatedBy: actorId() })
        .where(eq(bedStays.id, stay.id));
      const [bed] = await db.select().from(beds).where(eq(beds.id, stay.bedId)).for('update');
      await this.wardsService.setOccupancy(db, bed!, 'cleaning', null);
    }
    // Medication orders end with the stay (R14-20).
    await this.medication.stopAll(db, tenantId, a, 'Patient discharged', now);
    await this.encounters.finishInpatient(db, tenantId, a.encounterId, now);
    const after = await this.save(db, a, {
      status: 'discharged',
      dischargedAt: now,
      dischargedBy: actorId(),
    });
    await this.event(db, tenantId, after, 'discharged', {
      summary: `Discharged: ${TYPE_LABEL[a.dischargeType ?? 'normal']}`,
      type: a.dischargeType,
    });
    return this.one(db, after);
  }

  /** R14-12: only an admission without signed documents, orders or bills; its bed is freed. */
  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string) {
    const a = await this.locked(db, id, 'admission:manage', version);
    const care = await this.source.careRecorded(db, a.encounterId);
    if (care.signed || care.orders || care.medication)
      throw Errors.invalidTransition(
        'Care has been recorded on this admission (signed notes, orders or medication). Discharge it instead.',
      );
    if (await this.bills.hasValidBills(db, a.encounterId))
      throw Errors.invalidTransition('This admission has a bill. Cancel the bill first.');
    const now = new Date();
    const stay = await this.openStay(db, a.id);
    if (stay) {
      await db
        .update(bedStays)
        .set({ toAt: now, updatedAt: now, updatedBy: actorId() })
        .where(eq(bedStays.id, stay.id));
      const [bed] = await db.select().from(beds).where(eq(beds.id, stay.bedId)).for('update');
      // A bed never used goes straight back; an occupied one is cleaned first.
      if (bed!.status === 'occupied') await this.wardsService.setOccupancy(db, bed!, 'cleaning', null);
      else
        await db
          .update(beds)
          .set({
            status: 'available',
            currentAdmissionId: null,
            statusChangedAt: now,
            version: sql`${beds.version} + 1`,
            updatedAt: now,
            updatedBy: actorId(),
          })
          .where(eq(beds.id, bed!.id));
    }
    await this.encounters.cancelInpatient(db, tenantId, a.encounterId, reason);
    const after = await this.save(db, a, {
      status: 'cancelled',
      dischargeType: null,
      dischargeInitiatedAt: null,
      dischargeInitiatedBy: null,
      expectedDischargeAt: null,
      referredTo: null,
      damaAcknowledged: null,
      deathAt: null,
      cancelReason: reason,
      cancelledAt: now,
      cancelledBy: actorId(),
    });
    await this.event(db, tenantId, after, 'cancelled', { summary: 'Admission cancelled' }, reason);
    return this.one(db, after);
  }

  // ------------------------------------------------------------------------------------------------ billing (R14-7, R14-9)
  async postBedCharges(db: Db, tenantId: string, id: string) {
    const a = await this.load(db, id, 'charge:create');
    if (!isOpen(a)) throw Errors.invalidTransition('This admission is closed.');
    return { posted: await this.bedCharges.postBeforeBill(db, tenantId, a) };
  }

  /** Interim or final bill: bed days are posted first, then every unbilled charge is billed. */
  async issueBill(db: Db, tenantId: string, id: string, input: IssueBillInput) {
    const a = await this.load(db, id, 'bill:create');
    if (isOpen(a)) await this.bedCharges.postBeforeBill(db, tenantId, a);
    return this.bills.issue(
      db,
      tenantId,
      { encounterId: a.encounterId, hospitalId: a.hospitalId, branchId: a.branchId, patientId: a.patientId },
      input,
    );
  }
}
