import { Injectable } from '@nestjs/common';
import { sql, SQL } from 'drizzle-orm';
import type { Db } from '../../../platform/database';

const uuidList = (ids: string[]): SQL =>
  sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );

export interface PatientInfo {
  id: string;
  name: string;
  uhid: string;
  sex: 'male' | 'female' | 'other' | 'unknown';
  birthDate: string | null;
  birthDateEstimated: boolean;
  email: string | null;
  optOuts: string[];
}

export interface InvestigationService {
  id: string;
  code: string;
  name: string;
  kind: string;
  isActive: boolean;
  sampleType: string | null;
  modality: string | null;
  resultUnit: string | null;
  referenceRange: string | null;
}

export type Letterhead = {
  organization: string;
  hospital: string;
  branch: string;
  address: string | null;
  phone: string | null;
  email: string | null;
};

/** Age in days on a date, for reference-range selection (R12-6). */
export function ageDays(birthDate: string | null, on: Date): number | null {
  if (!birthDate) return null;
  const days = Math.floor((on.getTime() - new Date(`${birthDate}T00:00:00Z`).getTime()) / 86_400_000);
  return days >= 0 ? days : null;
}

/** Age as printed: years, or months under two years. */
export function ageText(birthDate: string | null, estimated: boolean, on = new Date()): string | null {
  if (!birthDate) return null;
  const b = new Date(`${birthDate}T00:00:00Z`);
  let months = (on.getUTCFullYear() - b.getUTCFullYear()) * 12 + on.getUTCMonth() - b.getUTCMonth();
  if (on.getUTCDate() < b.getUTCDate()) months -= 1;
  const text = months < 24 ? `${Math.max(months, 0)} mo` : `${Math.floor(months / 12)} y`;
  return estimated ? `${text} (approx.)` : text;
}

/**
 * Read-only look-ups of patients, services, staff and letterheads (owned by other modules), under Row-Level
 * Security.
 */
@Injectable()
export class DiagnosticsSource {
  async patients(db: Db, ids: string[]): Promise<Map<string, PatientInfo>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{
      id: string;
      name: string;
      uhid: string;
      sex: PatientInfo['sex'];
      birth_date: string | null;
      birth_date_estimated: boolean;
      email: string | null;
      communication_opt_outs: string[];
    }>(sql`SELECT id, name, uhid, sex, birth_date::text AS birth_date, birth_date_estimated, email,
                  communication_opt_outs
             FROM app.patients WHERE id IN (${uuidList(ids)})`);
    return new Map(
      r.rows.map((x) => [
        x.id,
        {
          id: x.id,
          name: x.name,
          uhid: x.uhid,
          sex: x.sex,
          birthDate: x.birth_date,
          birthDateEstimated: x.birth_date_estimated,
          email: x.email,
          optOuts: x.communication_opt_outs,
        },
      ]),
    );
  }

  async patient(db: Db, id: string): Promise<PatientInfo | null> {
    return (await this.patients(db, [id])).get(id) ?? null;
  }

  async services(db: Db, ids: string[]): Promise<Map<string, InvestigationService>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{
      id: string;
      code: string;
      name: string;
      kind: string;
      is_active: boolean;
      sample_type: string | null;
      modality: string | null;
      result_unit: string | null;
      reference_range: string | null;
    }>(sql`SELECT id, code, name, kind, is_active, sample_type, modality, result_unit, reference_range
             FROM app.services WHERE id IN (${uuidList(ids)})`);
    return new Map(
      r.rows.map((s) => [
        s.id,
        {
          id: s.id,
          code: s.code,
          name: s.name,
          kind: s.kind,
          isActive: s.is_active,
          sampleType: s.sample_type,
          modality: s.modality,
          resultUnit: s.result_unit,
          referenceRange: s.reference_range,
        },
      ]),
    );
  }

  async investigationServices(db: Db, kind?: 'lab' | 'radiology') {
    const r = await db.execute<{
      id: string;
      code: string;
      name: string;
      kind: 'lab' | 'radiology';
      is_active: boolean;
    }>(
      sql`SELECT id, code, name, kind, is_active FROM app.services
           WHERE kind IN ('lab', 'radiology') ${kind ? sql`AND kind = ${kind}` : sql``}
           ORDER BY name`,
    );
    return r.rows;
  }

  async names(db: Db, membershipIds: string[]): Promise<Map<string, string>> {
    if (!membershipIds.length) return new Map();
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT m.id, u.name FROM app.memberships m JOIN identity.users u ON u.id = m.user_id
           WHERE m.id IN (${uuidList(membershipIds)})`,
    );
    return new Map(r.rows.map((x) => [x.id, x.name]));
  }

  /** The advising doctor's email, for critical-result notices (R12-7). */
  async staffEmail(db: Db, membershipId: string): Promise<string | null> {
    const r = await db.execute<{ email: string }>(
      sql`SELECT u.email FROM app.memberships m JOIN identity.users u ON u.id = m.user_id
           WHERE m.id = ${membershipId}::uuid AND m.status = 'active'`,
    );
    return r.rows[0]?.email ?? null;
  }

  async encounter(db: Db, id: string) {
    const r = await db.execute<{ number: string; service_date: string; referring_doctor: string | null }>(
      sql`SELECT number, service_date::text AS service_date, referring_doctor FROM app.encounters WHERE id = ${id}::uuid`,
    );
    const e = r.rows[0];
    return e ? { number: e.number, serviceDate: e.service_date, referringDoctor: e.referring_doctor } : null;
  }

  async branch(db: Db, id: string) {
    const r = await db.execute<{ id: string; hospital_id: string; code: string }>(
      sql`SELECT id, hospital_id, code FROM app.branches WHERE id = ${id}::uuid`,
    );
    return r.rows[0] ? { id: r.rows[0].id, hospitalId: r.rows[0].hospital_id, code: r.rows[0].code } : null;
  }

  /** Header lines for printed reports. */
  async letterhead(db: Db, branchId: string): Promise<Letterhead> {
    const r =
      await db.execute<Letterhead>(sql`SELECT o.display_name AS organization, h.name AS hospital, b.name AS branch,
                  nullif(concat_ws(', ', coalesce(b.address_line1, h.address_line1), coalesce(b.address_line2, h.address_line2),
                  coalesce(b.city, h.city), coalesce(b.state, h.state), coalesce(b.postal_code, h.postal_code)), '') AS address,
                  coalesce(b.contact_phone, h.contact_phone, o.contact_phone) AS phone,
                  coalesce(b.contact_email, h.contact_email, o.contact_email) AS email
             FROM app.branches b JOIN app.hospitals h ON h.id = b.hospital_id
             JOIN app.organizations o ON o.id = b.tenant_id WHERE b.id = ${branchId}::uuid`);
    return r.rows[0]!;
  }

  /** Patients whose name or UHID matches, for worklist search. */
  async matchPatients(db: Db, search: string): Promise<string[]> {
    const like = `%${search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const r = await db.execute<{ id: string }>(
      sql`SELECT id FROM app.patients WHERE name ILIKE ${like} OR uhid ILIKE ${like} LIMIT 200`,
    );
    return r.rows.map((x) => x.id);
  }
}
