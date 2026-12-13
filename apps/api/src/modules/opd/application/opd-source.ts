import { Injectable } from '@nestjs/common';
import { sql, SQL } from 'drizzle-orm';
import type { Db } from '../../../platform/database';

const uuidList = (ids: string[]): SQL =>
  sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );

export interface VisitTypeInfo {
  id: string;
  name: string;
  category: string;
  serviceId: string | null;
  followUpDays: number | null;
  isActive: boolean;
}
export interface VisitPatient {
  id: string;
  name: string;
  uhid: string;
  sex: string;
  birthDate: string | null;
  birthDateEstimated: boolean;
  allergyStatus: string;
  status: string;
}

/**
 * Read-only look-ups of data owned by other modules (organization, masters, patients, appointments), in the
 * tenant's transaction so Row-Level Security applies.
 */
@Injectable()
export class OpdSource {
  async branch(
    db: Db,
    id: string,
  ): Promise<{ id: string; name: string; hospitalId: string; type: string; isActive: boolean } | null> {
    const r = await db.execute<{
      id: string;
      name: string;
      hospital_id: string;
      type: string;
      is_active: boolean;
    }>(sql`SELECT b.id, b.name, b.hospital_id, b.type, b.is_active AND h.is_active AS is_active
             FROM app.branches b JOIN app.hospitals h ON h.id = b.hospital_id WHERE b.id = ${id}`);
    const b = r.rows[0];
    return b
      ? { id: b.id, name: b.name, hospitalId: b.hospital_id, type: b.type, isActive: b.is_active }
      : null;
  }

  async visitType(db: Db, id: string): Promise<VisitTypeInfo | null> {
    return (await this.visitTypes(db, [id])).get(id) ?? null;
  }

  async visitTypes(db: Db, ids: string[]): Promise<Map<string, VisitTypeInfo>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{
      id: string;
      name: string;
      category: string;
      service_id: string | null;
      follow_up_days: number | null;
      is_active: boolean;
    }>(sql`SELECT id, name, category, service_id, follow_up_days, is_active FROM app.visit_types
            WHERE id IN (${uuidList(ids)})`);
    return new Map(
      r.rows.map((v) => [
        v.id,
        {
          id: v.id,
          name: v.name,
          category: v.category,
          serviceId: v.service_id,
          followUpDays: v.follow_up_days,
          isActive: v.is_active,
        },
      ]),
    );
  }

  /** Payer names of coverages (R15-4). */
  async coverageNames(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; payer_name: string }>(
      sql`SELECT id, payer_name FROM app.patient_coverages WHERE id IN (${uuidList(ids)})`,
    );
    return new Map(r.rows.map((c) => [c.id, c.payer_name]));
  }

  async patients(db: Db, ids: string[]): Promise<Map<string, VisitPatient>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{
      id: string;
      name: string;
      uhid: string;
      sex: string;
      birth_date: string | null;
      birth_date_estimated: boolean;
      allergy_status: string;
      status: string;
    }>(sql`SELECT id, name, uhid, sex, birth_date::text, birth_date_estimated, allergy_status, status
             FROM app.patients WHERE id IN (${uuidList(ids)})`);
    return new Map(
      r.rows.map((p) => [
        p.id,
        {
          id: p.id,
          name: p.name,
          uhid: p.uhid,
          sex: p.sex,
          birthDate: p.birth_date,
          birthDateEstimated: p.birth_date_estimated,
          allergyStatus: p.allergy_status,
          status: p.status,
        },
      ]),
    );
  }

  async appointmentNumbers(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; number: string }>(
      sql`SELECT id, number FROM app.appointments WHERE id IN (${uuidList(ids)})`,
    );
    return new Map(r.rows.map((a) => [a.id, a.number]));
  }

  async tokens(db: Db, ids: string[]): Promise<Map<string, { token: number; status: string }>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; token_number: number; status: string }>(
      sql`SELECT id, token_number, status FROM app.queue_entries WHERE id IN (${uuidList(ids)})`,
    );
    return new Map(r.rows.map((q) => [q.id, { token: q.token_number, status: q.status }]));
  }

  async departmentNames(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT id, name FROM app.departments WHERE id IN (${uuidList(ids)})`,
    );
    return new Map(r.rows.map((d) => [d.id, d.name]));
  }

  /** The doctor's department for a new visit: the first active one, by name. */
  async doctorDepartment(db: Db, doctorId: string): Promise<string | null> {
    const r = await db.execute<{ id: string }>(
      sql`SELECT d.id FROM app.doctor_departments dd JOIN app.departments d ON d.id = dd.department_id
           WHERE dd.membership_id = ${doctorId} AND d.is_active ORDER BY d.name LIMIT 1`,
    );
    return r.rows[0]?.id ?? null;
  }
}
