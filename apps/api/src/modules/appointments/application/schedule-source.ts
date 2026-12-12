import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Db } from '../../../platform/database';
import { isoWeekday } from '../domain/rules';

export interface BranchInfo {
  id: string;
  name: string;
  hospitalId: string;
  hospitalName: string;
  isActive: boolean;
  address: string | null;
}
export interface DoctorInfo {
  id: string;
  name: string;
  status: string;
  isPrescriber: boolean;
  onlineBooking: boolean;
}
export interface PatientInfo {
  id: string;
  name: string;
  uhid: string;
  mobile: string | null;
  email: string | null;
  status: string;
  communicationOptOuts: string[];
}

/**
 * Read-only look-ups of data owned by other modules (organization, access, masters, patients), run in the
 * tenant's transaction so Row-Level Security applies. Kept in one place so the coupling is visible.
 */
@Injectable()
export class ScheduleSource {
  async branch(db: Db, branchId: string): Promise<BranchInfo | null> {
    const r = await db.execute<{
      id: string;
      name: string;
      hospital_id: string;
      hospital_name: string;
      is_active: boolean;
      address: string | null;
    }>(sql`SELECT b.id, b.name, b.hospital_id, h.name AS hospital_name, b.is_active AND h.is_active AS is_active,
                  nullif(concat_ws(', ', b.address_line1, b.address_line2, b.city), '') AS address
             FROM app.branches b JOIN app.hospitals h ON h.id = b.hospital_id WHERE b.id = ${branchId}`);
    const b = r.rows[0];
    return b
      ? {
          id: b.id,
          name: b.name,
          hospitalId: b.hospital_id,
          hospitalName: b.hospital_name,
          isActive: b.is_active,
          address: b.address,
        }
      : null;
  }

  async doctors(db: Db, ids: string[]): Promise<Map<string, DoctorInfo>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{
      id: string;
      name: string;
      status: string;
      is_prescriber: boolean;
      online_booking: boolean | null;
    }>(sql`SELECT m.id, u.name, m.status, m.is_prescriber, p.online_booking
             FROM app.memberships m
             JOIN identity.users u ON u.id = m.user_id
             LEFT JOIN app.doctor_profiles p ON p.membership_id = m.id
            WHERE m.id IN (${sql.join(
              ids.map((i) => sql`${i}::uuid`),
              sql`, `,
            )})`);
    return new Map(
      r.rows.map((d) => [
        d.id,
        {
          id: d.id,
          name: d.name,
          status: d.status,
          isPrescriber: d.is_prescriber,
          onlineBooking: d.online_booking === true,
        },
      ]),
    );
  }

  async doctor(db: Db, id: string): Promise<DoctorInfo | null> {
    return (await this.doctors(db, [id])).get(id) ?? null;
  }

  /** Availability rows of a doctor at a branch valid on the date (Phase 06). */
  async sessions(db: Db, doctorId: string, branchId: string, date: string) {
    const r = await db.execute<{ starts_at: string; ends_at: string; slot_minutes: number }>(
      sql`SELECT starts_at::text, ends_at::text, slot_minutes FROM app.doctor_availability
           WHERE membership_id = ${doctorId} AND branch_id = ${branchId} AND weekday = ${isoWeekday(date)}
             AND valid_from <= ${date}::date AND (valid_to IS NULL OR valid_to >= ${date}::date)
           ORDER BY starts_at`,
    );
    return r.rows.map((s) => ({ startsAt: s.starts_at, endsAt: s.ends_at, slotMinutes: s.slot_minutes }));
  }

  /** Doctors with availability at the branch on the date. */
  async doctorsOn(db: Db, branchId: string, date: string): Promise<string[]> {
    const r = await db.execute<{ membership_id: string }>(
      sql`SELECT DISTINCT membership_id FROM app.doctor_availability
           WHERE branch_id = ${branchId} AND weekday = ${isoWeekday(date)}
             AND valid_from <= ${date}::date AND (valid_to IS NULL OR valid_to >= ${date}::date)`,
    );
    return r.rows.map((x) => x.membership_id);
  }

  /** Doctors with any current or future availability at the branch. */
  async doctorsAt(db: Db, branchId: string, from: string): Promise<string[]> {
    const r = await db.execute<{ membership_id: string }>(
      sql`SELECT DISTINCT membership_id FROM app.doctor_availability
           WHERE branch_id = ${branchId} AND (valid_to IS NULL OR valid_to >= ${from}::date)`,
    );
    return r.rows.map((x) => x.membership_id);
  }

  /** Branches where the doctor has current or future availability. */
  async branchesOf(db: Db, doctorId: string, from: string): Promise<string[]> {
    const r = await db.execute<{ branch_id: string }>(
      sql`SELECT DISTINCT branch_id FROM app.doctor_availability
           WHERE membership_id = ${doctorId} AND (valid_to IS NULL OR valid_to >= ${from}::date)`,
    );
    return r.rows.map((x) => x.branch_id);
  }

  async doctorDepartments(db: Db, doctorId: string): Promise<string[]> {
    const r = await db.execute<{ department_id: string }>(
      sql`SELECT department_id FROM app.doctor_departments WHERE membership_id = ${doctorId}`,
    );
    return r.rows.map((x) => x.department_id);
  }

  async specialtiesOf(db: Db, ids: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!ids.length) return out;
    const r = await db.execute<{ membership_id: string; name: string }>(
      sql`SELECT ds.membership_id, s.name FROM app.doctor_specialties ds JOIN app.specialties s ON s.id = ds.specialty_id
           WHERE ds.membership_id IN (${sql.join(
             ids.map((i) => sql`${i}::uuid`),
             sql`, `,
           )}) ORDER BY s.name`,
    );
    for (const x of r.rows) out.set(x.membership_id, [...(out.get(x.membership_id) ?? []), x.name]);
    return out;
  }

  async holiday(db: Db, branchId: string, date: string): Promise<{ name: string } | null> {
    const r = await db.execute<{ name: string }>(
      sql`SELECT name FROM app.holidays WHERE branch_id = ${branchId} AND date = ${date}::date`,
    );
    return r.rows[0] ? { name: r.rows[0].name } : null;
  }

  async patients(db: Db, ids: string[]): Promise<Map<string, PatientInfo>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{
      id: string;
      name: string;
      uhid: string;
      mobile: string | null;
      email: string | null;
      status: string;
      communication_opt_outs: string[];
    }>(sql`SELECT id, name, uhid, mobile, email, status, communication_opt_outs FROM app.patients
            WHERE id IN (${sql.join(
              ids.map((i) => sql`${i}::uuid`),
              sql`, `,
            )})`);
    return new Map(
      r.rows.map((p) => [
        p.id,
        {
          id: p.id,
          name: p.name,
          uhid: p.uhid,
          mobile: p.mobile,
          email: p.email,
          status: p.status,
          communicationOptOuts: p.communication_opt_outs,
        },
      ]),
    );
  }

  async patient(db: Db, id: string): Promise<PatientInfo | null> {
    return (await this.patients(db, [id])).get(id) ?? null;
  }

  async visitTypes(
    db: Db,
    ids: string[],
  ): Promise<Map<string, { id: string; name: string; isActive: boolean }>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; name: string; is_active: boolean }>(
      sql`SELECT id, name, is_active FROM app.visit_types WHERE id IN (${sql.join(
        ids.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`,
    );
    return new Map(r.rows.map((v) => [v.id, { id: v.id, name: v.name, isActive: v.is_active }]));
  }

  async branchNames(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT id, name FROM app.branches WHERE id IN (${sql.join(
        ids.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`,
    );
    return new Map(r.rows.map((b) => [b.id, b.name]));
  }

  async departmentNames(db: Db, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT id, name FROM app.departments WHERE id IN (${sql.join(
        ids.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`,
    );
    return new Map(r.rows.map((b) => [b.id, b.name]));
  }

  async organizationName(db: Db): Promise<string> {
    const r = await db.execute<{ name: string }>(
      sql`SELECT coalesce(display_name, legal_name) AS name FROM app.organizations LIMIT 1`,
    );
    return r.rows[0]?.name ?? '';
  }
}
