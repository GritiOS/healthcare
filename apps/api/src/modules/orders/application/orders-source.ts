import { Injectable } from '@nestjs/common';
import { sql, SQL } from 'drizzle-orm';
import type { Db } from '../../../platform/database';

const uuidList = (ids: string[]): SQL =>
  sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );

export interface OrderVisit {
  id: string;
  number: string;
  hospitalId: string;
  branchId: string;
  departmentId: string | null;
  /** Null on direct visits (R13-8). */
  doctorId: string | null;
  type: 'opd' | 'direct' | 'ipd' | 'emergency';
  referringDoctor: string | null;
  patientId: string;
  status: string;
}

export interface OrderableService {
  id: string;
  code: string;
  name: string;
  kind: string;
  isActive: boolean;
  turnaroundHours: number | null;
}

export interface OrderProcessing {
  specimens: Map<string, { id: string; number: string; status: string; version: number }>;
  modalities: Map<string, { id: string; code: string; name: string }>;
  results: Map<
    string,
    { id: string; versionNumber: number; hasAbnormal: boolean; hasCritical: boolean; corrected: boolean }
  >;
}

/** Read-only look-ups of visits, services and staff names (owned by other modules), under Row-Level Security. */
@Injectable()
export class OrdersSource {
  async visit(db: Db, id: string): Promise<OrderVisit | null> {
    const r = await db.execute<{
      id: string;
      number: string;
      hospital_id: string;
      branch_id: string;
      department_id: string | null;
      doctor_membership_id: string | null;
      type: 'opd' | 'direct' | 'ipd' | 'emergency';
      referring_doctor: string | null;
      patient_id: string;
      status: string;
    }>(sql`SELECT id, number, hospital_id, branch_id, department_id, doctor_membership_id, type, referring_doctor,
                  patient_id, status
             FROM app.encounters WHERE id = ${id}::uuid`);
    const v = r.rows[0];
    return v
      ? {
          id: v.id,
          number: v.number,
          hospitalId: v.hospital_id,
          branchId: v.branch_id,
          departmentId: v.department_id,
          doctorId: v.doctor_membership_id,
          type: v.type,
          referringDoctor: v.referring_doctor,
          patientId: v.patient_id,
          status: v.status,
        }
      : null;
  }

  async encounterNumbers(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; number: string }>(
      sql`SELECT id, number FROM app.encounters WHERE id IN (${uuidList(ids)})`,
    );
    return new Map(r.rows.map((x) => [x.id, x.number]));
  }

  async services(db: Db, ids: string[]): Promise<Map<string, OrderableService>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{
      id: string;
      code: string;
      name: string;
      kind: string;
      is_active: boolean;
      turnaround_hours: number | null;
    }>(
      sql`SELECT id, code, name, kind, is_active, turnaround_hours FROM app.services WHERE id IN (${uuidList(ids)})`,
    );
    return new Map(
      r.rows.map((s) => [
        s.id,
        {
          id: s.id,
          code: s.code,
          name: s.name,
          kind: s.kind,
          isActive: s.is_active,
          turnaroundHours: s.turnaround_hours,
        },
      ]),
    );
  }

  async names(db: Db, membershipIds: string[]): Promise<Map<string, string>> {
    if (!membershipIds.length) return new Map();
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT m.id, u.name FROM app.memberships m JOIN identity.users u ON u.id = m.user_id
           WHERE m.id IN (${uuidList(membershipIds)})`,
    );
    return new Map(r.rows.map((x) => [x.id, x.name]));
  }

  /** Specimens, modalities and released results shown with orders (tables of the diagnostics module, Phase 12). */
  async processing(
    db: Db,
    specimenIds: string[],
    modalityIds: string[],
    orderIds: string[],
  ): Promise<OrderProcessing> {
    const none = Promise.resolve({ rows: [] });
    const [sp, mo, rs] = await Promise.all([
      specimenIds.length
        ? db.execute<{ id: string; number: string; status: string }>(
            sql`SELECT id, number, status, version FROM app.lab_specimens WHERE id IN (${uuidList(specimenIds)})`,
          )
        : none,
      modalityIds.length
        ? db.execute<{ id: string; code: string; name: string }>(
            sql`SELECT id, code, name FROM app.modalities WHERE id IN (${uuidList(modalityIds)})`,
          )
        : none,
      orderIds.length
        ? db.execute<{
            id: string;
            order_id: string;
            version_number: number;
            has_abnormal: boolean;
            has_critical: boolean;
          }>(
            sql`SELECT id, order_id, version_number, has_abnormal, has_critical FROM app.investigation_results
                 WHERE order_id IN (${uuidList(orderIds)}) AND status = 'final'`,
          )
        : none,
    ]);
    return {
      specimens: new Map(
        (sp.rows as { id: string; number: string; status: string; version: number }[]).map((x) => [x.id, x]),
      ),
      modalities: new Map((mo.rows as { id: string; code: string; name: string }[]).map((x) => [x.id, x])),
      results: new Map(
        (
          rs.rows as {
            id: string;
            order_id: string;
            version_number: number;
            has_abnormal: boolean;
            has_critical: boolean;
          }[]
        ).map((x) => [
          x.order_id,
          {
            id: x.id,
            versionNumber: x.version_number,
            hasAbnormal: x.has_abnormal,
            hasCritical: x.has_critical,
            corrected: x.version_number > 1,
          },
        ]),
      ),
    };
  }

  /** Referring doctors (free text) of direct visits, for orders and results (R13-8). */
  async referringDoctors(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; referring_doctor: string }>(
      sql`SELECT id, referring_doctor FROM app.encounters
           WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[]) AND referring_doctor IS NOT NULL`,
    );
    return new Map(r.rows.map((x) => [x.id, x.referring_doctor]));
  }
}
