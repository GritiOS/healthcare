import { Injectable } from '@nestjs/common';
import type { Trip, TripInput } from '@hms/contracts';
import { OPEN_ENCOUNTER_STATUSES } from '@hms/contracts';
import { and, asc, eq, SQL, sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { Db, isPgError, newId, PG } from '../../../platform/database';
import { Errors, FieldError } from '../../../platform/http';
import { DocumentNumberService } from '../../../platform/numbering';
import { ChargesService } from '../../billing';
import { AssetRow, ambulanceTrips, TripRow, TripStatus } from '../infrastructure/schema';
import { AssetsService } from './assets.service';
import { actorId, FacilitiesSource, iso } from './facilities-source';

/**
 * Ambulance trips (R15-47): vehicles are assets of kind `ambulance`; a trip is booked, started with the odometer,
 * completed with the odometer, or cancelled. With a service and a visit, completing posts the trip's service as a
 * charge on the visit (origin `ambulance`). A vehicle is on one trip at a time and must be in use (not under repair).
 */
@Injectable()
export class AmbulanceService {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly numbers: DocumentNumberService,
    private readonly charges: ChargesService,
    private readonly assets: AssetsService,
    private readonly source: FacilitiesSource,
  ) {}

  private async assertBranch(db: Db, branchId: string, permission: string) {
    const chain = await this.access.chain(db, 'branch', branchId);
    if (!chain) throw Errors.notFound('Branch');
    this.access.assert(permission, chain, 'Branch');
  }

  async describe(db: Db, rows: TripRow[]): Promise<Trip[]> {
    if (!rows.length) return [];
    const vehicleIds = [...new Set(rows.map((r) => r.vehicleId))];
    const vehicles = new Map<string, AssetRow>();
    for (const id of vehicleIds) {
      const v = await this.assets.find(db, id);
      if (v) vehicles.set(id, v);
    }
    const [patients, encounters, people, services, charges] = await Promise.all([
      this.source.patients(
        db,
        rows.map((r) => r.patientId),
      ),
      this.source.encounters(
        db,
        rows.map((r) => r.encounterId),
      ),
      this.source.members(
        db,
        rows.map((r) => r.driverId),
      ),
      this.source.services(
        db,
        rows.map((r) => r.serviceId),
      ),
      this.source.charges(
        db,
        rows.map((r) => r.chargeId),
      ),
    ]);
    return rows.map((r) => {
      const v = vehicles.get(r.vehicleId)!;
      const p = r.patientId ? patients.get(r.patientId) : undefined;
      const e = r.encounterId ? encounters.get(r.encounterId) : undefined;
      const d = r.driverId ? people.get(r.driverId) : undefined;
      const s = r.serviceId ? services.get(r.serviceId) : undefined;
      const c = r.chargeId ? charges.get(r.chargeId) : undefined;
      return {
        id: r.id,
        number: r.number,
        branchId: r.branchId,
        vehicle: { id: v.id, number: v.number, name: v.name, registrationNo: v.registrationNo },
        patient: p ? { id: p.id, uhid: p.uhid, name: p.name } : null,
        encounter: e ? { id: e.id, number: e.number } : null,
        pickup: r.pickup,
        dropoff: r.dropoff,
        driver: d ? { id: d.id, name: d.name } : null,
        driverName: r.driverName,
        note: r.note,
        status: r.status,
        scheduledAt: r.scheduledAt.toISOString(),
        startedAt: iso(r.startedAt),
        startOdometer: r.startOdometer,
        endedAt: iso(r.endedAt),
        endOdometer: r.endOdometer,
        distanceKm:
          r.endOdometer !== null && r.startOdometer !== null ? r.endOdometer - r.startOdometer : null,
        service: s ? { id: s.id, code: s.code, name: s.name } : null,
        charge: c ?? null,
        cancelReason: r.cancelReason,
        version: r.version,
      };
    });
  }

  async list(
    db: Db,
    tenantId: string,
    q: { branchId: string; date?: string; status?: TripStatus; vehicleId?: string },
  ): Promise<{ data: Trip[] }> {
    await this.assertBranch(db, q.branchId, 'ambulance:view');
    const where: SQL[] = [eq(ambulanceTrips.branchId, q.branchId)];
    if (q.status) where.push(eq(ambulanceTrips.status, q.status));
    if (q.vehicleId) where.push(eq(ambulanceTrips.vehicleId, q.vehicleId));
    if (q.date) {
      const { tz } = await this.source.today(db, tenantId, q.branchId);
      where.push(sql`(${ambulanceTrips.scheduledAt} AT TIME ZONE ${tz})::date = ${q.date}::date`);
    }
    const rows = await db
      .select()
      .from(ambulanceTrips)
      .where(and(...where))
      .orderBy(asc(ambulanceTrips.scheduledAt))
      .limit(500);
    return { data: await this.describe(db, rows) };
  }

  async get(db: Db, id: string): Promise<Trip> {
    const row = await this.load(db, id, 'ambulance:view');
    return (await this.describe(db, [row]))[0]!;
  }

  private async load(db: Db, id: string, permission: string, lock = false): Promise<TripRow> {
    const q = db.select().from(ambulanceTrips).where(eq(ambulanceTrips.id, id));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw Errors.notFound('Trip');
    const chain = await this.access.chain(db, 'branch', row.branchId);
    if (!chain || !this.access.covers('ambulance:view', chain)) throw Errors.notFound('Trip');
    this.access.assert(permission, chain, 'Trip');
    return row;
  }

  /** An ambulance of the branch that is in use (not under repair or condemned). */
  private async vehicle(db: Db, id: string, branchId: string, lock = false): Promise<AssetRow> {
    const v = await this.assets.find(db, id, lock);
    if (!v || v.kind !== 'ambulance' || v.branchId !== branchId)
      throw Errors.validation([
        { field: 'vehicleId', code: 'not_found', message: 'Choose an ambulance of this branch.' },
      ]);
    if (v.status !== 'in_use')
      throw Errors.invalidTransition(
        v.status === 'condemned' ? 'This ambulance is condemned.' : 'This ambulance is under repair.',
      );
    return v;
  }

  async create(db: Db, tenantId: string, input: TripInput): Promise<Trip> {
    await this.assertBranch(db, input.branchId, 'ambulance:manage');
    const branch = await this.source.branch(db, input.branchId);
    if (!branch) throw Errors.notFound('Branch');
    await this.vehicle(db, input.vehicleId, input.branchId);
    const errors: FieldError[] = [];
    if (input.patientId && !(await this.source.patients(db, [input.patientId])).get(input.patientId))
      errors.push({ field: 'patientId', code: 'not_found', message: 'Patient not found.' });
    if (input.encounterId) {
      const e = (await this.source.encounters(db, [input.encounterId])).get(input.encounterId);
      if (!e || e.patientId !== input.patientId || e.hospitalId !== branch.hospitalId)
        errors.push({ field: 'encounterId', code: 'not_found', message: 'Choose a visit of this patient.' });
    }
    if (input.driverId && !(await this.source.members(db, [input.driverId])).get(input.driverId)?.active)
      errors.push({ field: 'driverId', code: 'not_found', message: 'Choose an active staff member.' });
    if (
      input.serviceId &&
      !(await this.source.services(db, [input.serviceId])).get(input.serviceId)?.isActive
    )
      errors.push({ field: 'serviceId', code: 'not_found', message: 'Choose an active service.' });
    if (errors.length) throw Errors.validation(errors);
    const { number } = await this.numbers.issue(db, tenantId, 'ambulance_trip', input.branchId);
    const [row] = await db
      .insert(ambulanceTrips)
      .values({
        id: newId(),
        tenantId,
        number,
        hospitalId: branch.hospitalId,
        branchId: input.branchId,
        vehicleId: input.vehicleId,
        patientId: input.patientId ?? null,
        encounterId: input.encounterId ?? null,
        pickup: input.pickup,
        dropoff: input.dropoff,
        driverId: input.driverId ?? null,
        driverName: input.driverName ?? null,
        note: input.note ?? null,
        scheduledAt: new Date(input.scheduledAt),
        serviceId: input.serviceId ?? null,
        createdBy: actorId(),
        updatedBy: actorId(),
      })
      .returning();
    await this.audit.record(db, {
      tenantId,
      action: 'ambulance.trip_booked',
      resourceType: 'ambulance_trip',
      resourceId: row!.id,
      branchId: row!.branchId,
      changes: { number, vehicleId: input.vehicleId },
    });
    return (await this.describe(db, [row!]))[0]!;
  }

  private async save(
    db: Db,
    tenantId: string,
    row: TripRow,
    version: number,
    set: Partial<TripRow>,
    action: string,
    reason?: string,
  ): Promise<Trip> {
    let after: TripRow | undefined;
    try {
      [after] = await db
        .update(ambulanceTrips)
        .set({ ...set, version: row.version + 1, updatedAt: new Date(), updatedBy: actorId() })
        .where(and(eq(ambulanceTrips.id, row.id), eq(ambulanceTrips.version, version)))
        .returning();
    } catch (e) {
      if (isPgError(e, PG.UNIQUE_VIOLATION))
        throw Errors.conflict('This ambulance is already on a trip.', { code: 'vehicle_busy' });
      throw e;
    }
    if (!after) throw Errors.versionMismatch();
    await this.audit.record(db, {
      tenantId,
      action: `ambulance.${action}`,
      resourceType: 'ambulance_trip',
      resourceId: row.id,
      branchId: row.branchId,
      reason,
    });
    return (await this.describe(db, [after]))[0]!;
  }

  async start(db: Db, tenantId: string, id: string, version: number, startOdometer: number): Promise<Trip> {
    const row = await this.load(db, id, 'ambulance:manage', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'scheduled') throw Errors.invalidTransition('Only a booked trip can be started.');
    await this.vehicle(db, row.vehicleId, row.branchId, true);
    const [last] = await db
      .select({ end: sql<number | null>`max(${ambulanceTrips.endOdometer})` })
      .from(ambulanceTrips)
      .where(and(eq(ambulanceTrips.vehicleId, row.vehicleId), eq(ambulanceTrips.status, 'completed')));
    if (last?.end != null && startOdometer < Number(last.end))
      throw Errors.validation([
        {
          field: 'startOdometer',
          code: 'invalid',
          message: `The odometer read ${last.end} at the end of this ambulance's last trip.`,
        },
      ]);
    return this.save(
      db,
      tenantId,
      row,
      version,
      { status: 'on_trip', startedAt: new Date(), startOdometer },
      'trip_started',
    );
  }

  /** Completes a trip; with a service and a visit (and `charge`), posts the service on the visit. */
  async complete(
    db: Db,
    tenantId: string,
    id: string,
    version: number,
    input: { endOdometer: number; charge: boolean },
  ): Promise<Trip> {
    const row = await this.load(db, id, 'ambulance:manage', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'on_trip') throw Errors.invalidTransition('Only a trip under way can be completed.');
    if (input.endOdometer < (row.startOdometer ?? 0))
      throw Errors.validation([
        { field: 'endOdometer', code: 'invalid', message: 'The end reading is below the start reading.' },
      ]);
    let chargeId: string | null = null;
    if (input.charge && row.serviceId && row.encounterId) {
      const e = (await this.source.encounters(db, [row.encounterId])).get(row.encounterId)!;
      if (!(OPEN_ENCOUNTER_STATUSES as readonly string[]).includes(e.status))
        throw Errors.invalidTransition('The visit is closed; complete the trip without the charge.');
      const c = await this.charges.post(
        db,
        tenantId,
        { encounterId: e.id, hospitalId: e.hospitalId, branchId: e.branchId, patientId: e.patientId },
        { serviceId: row.serviceId, quantity: 1, origin: 'ambulance', description: undefined },
      );
      chargeId = c?.id ?? null;
    }
    return this.save(
      db,
      tenantId,
      row,
      version,
      { status: 'completed', endedAt: new Date(), endOdometer: input.endOdometer, chargeId },
      'trip_completed',
    );
  }

  async cancel(db: Db, tenantId: string, id: string, version: number, reason: string): Promise<Trip> {
    const row = await this.load(db, id, 'ambulance:manage', true);
    if (row.version !== version) throw Errors.versionMismatch();
    if (row.status !== 'scheduled' && row.status !== 'on_trip')
      throw Errors.invalidTransition('This trip is already closed.');
    return this.save(
      db,
      tenantId,
      row,
      version,
      { status: 'cancelled', cancelReason: reason },
      'trip_cancelled',
      reason,
    );
  }
}
