import { Injectable } from '@nestjs/common';
import { sql, SQL } from 'drizzle-orm';
import { RequestContextStore } from '../../../platform/context';
import type { Db } from '../../../platform/database';

export const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
export const iso = (d: Date | null) => (d ? d.toISOString() : null);
const uuidList = (ids: string[]): SQL =>
  sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );
const uniq = (ids: (string | null | undefined)[]) => [...new Set(ids.filter((x): x is string => !!x))];

export interface IpdPatient {
  id: string;
  name: string;
  uhid: string;
  sex: string;
  birthDate: string | null;
  birthDateEstimated: boolean;
  isUnknown: boolean;
  status: string;
}
export interface IpdEncounter {
  id: string;
  number: string;
  type: string;
  status: string;
  branchId: string;
  hospitalId: string;
  patientId: string;
  doctorId: string | null;
  departmentId: string | null;
}

/**
 * Read-only look-ups of data owned by other modules (organization, masters, patients, visits), in the tenant's
 * transaction so Row-Level Security applies.
 */
@Injectable()
export class IpdSource {
  async branch(db: Db, id: string) {
    const r = await db.execute<{ id: string; hospital_id: string; is_active: boolean }>(
      sql`SELECT b.id, b.hospital_id, b.is_active AND h.is_active AS is_active
            FROM app.branches b JOIN app.hospitals h ON h.id = b.hospital_id WHERE b.id = ${id}`,
    );
    const b = r.rows[0];
    return b ? { id: b.id, hospitalId: b.hospital_id, isActive: b.is_active } : null;
  }

  async department(db: Db, id: string) {
    const r = await db.execute<{ id: string; branch_id: string; name: string; is_active: boolean }>(
      sql`SELECT id, branch_id, name, is_active FROM app.departments WHERE id = ${id}`,
    );
    const d = r.rows[0];
    return d ? { id: d.id, branchId: d.branch_id, name: d.name, isActive: d.is_active } : null;
  }

  async departmentNames(db: Db, ids: (string | null)[]): Promise<Map<string, string>> {
    const list = uniq(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT id, name FROM app.departments WHERE id IN (${uuidList(list)})`,
    );
    return new Map(r.rows.map((d) => [d.id, d.name]));
  }

  async service(db: Db, id: string) {
    const r = await db.execute<{ id: string; code: string; name: string; kind: string; is_active: boolean }>(
      sql`SELECT id, code, name, kind, is_active FROM app.services WHERE id = ${id}`,
    );
    const s = r.rows[0];
    return s ? { id: s.id, code: s.code, name: s.name, kind: s.kind, isActive: s.is_active } : null;
  }

  async services(db: Db, ids: string[]): Promise<Map<string, { code: string; name: string }>> {
    const list = uniq(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{ id: string; code: string; name: string }>(
      sql`SELECT id, code, name FROM app.services WHERE id IN (${uuidList(list)})`,
    );
    return new Map(r.rows.map((s) => [s.id, { code: s.code, name: s.name }]));
  }

  async patients(db: Db, ids: string[]): Promise<Map<string, IpdPatient>> {
    const list = uniq(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{
      id: string;
      name: string;
      uhid: string;
      sex: string;
      birth_date: string | null;
      birth_date_estimated: boolean;
      is_unknown: boolean;
      status: string;
    }>(sql`SELECT id, name, uhid, sex, birth_date::text, birth_date_estimated, is_unknown, status
             FROM app.patients WHERE id IN (${uuidList(list)})`);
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
          isUnknown: p.is_unknown,
          status: p.status,
        },
      ]),
    );
  }

  /** Display names of memberships (staff). */
  async members(db: Db, ids: (string | null)[]): Promise<Map<string, string>> {
    const list = uniq(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT m.id, u.name FROM app.memberships m JOIN identity.users u ON u.id = m.user_id
           WHERE m.id IN (${uuidList(list)})`,
    );
    return new Map(r.rows.map((x) => [x.id, x.name]));
  }

  async encounters(db: Db, ids: (string | null)[]): Promise<Map<string, IpdEncounter>> {
    const list = uniq(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{
      id: string;
      number: string;
      type: string;
      status: string;
      branch_id: string;
      hospital_id: string;
      patient_id: string;
      doctor_membership_id: string | null;
      department_id: string | null;
    }>(sql`SELECT id, number, type, status, branch_id, hospital_id, patient_id, doctor_membership_id, department_id
             FROM app.encounters WHERE id IN (${uuidList(list)})`);
    return new Map(
      r.rows.map((e) => [
        e.id,
        {
          id: e.id,
          number: e.number,
          type: e.type,
          status: e.status,
          branchId: e.branch_id,
          hospitalId: e.hospital_id,
          patientId: e.patient_id,
          doctorId: e.doctor_membership_id,
          departmentId: e.department_id,
        },
      ]),
    );
  }

  async encounter(db: Db, id: string): Promise<IpdEncounter | null> {
    return (await this.encounters(db, [id])).get(id) ?? null;
  }

  /** Signed clinical documents, orders and medication orders on the encounter (R14-12 cancellation rule). */
  async careRecorded(
    db: Db,
    encounterId: string,
  ): Promise<{ signed: number; orders: number; medication: number }> {
    const r = await db.execute<{ signed: number; orders: number; medication: number }>(
      sql`SELECT (SELECT count(*)::int FROM app.clinical_documents
                   WHERE encounter_id = ${encounterId} AND status IN ('final', 'superseded')) AS signed,
                 (SELECT count(*)::int FROM app.service_orders
                   WHERE encounter_id = ${encounterId} AND status <> 'cancelled') AS orders,
                 (SELECT count(*)::int FROM app.medication_orders WHERE encounter_id = ${encounterId}) AS medication`,
    );
    return r.rows[0]!;
  }

  /** The current signed discharge summary of the encounter, if any. */
  async dischargeSummary(db: Db, encounterId: string) {
    const r = await db.execute<{
      id: string;
      status: string;
      content: Record<string, string>;
      signed_at: string | null;
      version_no: number;
      author: string;
    }>(
      sql`SELECT d.id, d.status, d.content, d.signed_at::text, d.version_no, u.name AS author
            FROM app.clinical_documents d
            JOIN app.memberships m ON m.id = d.author_membership_id JOIN identity.users u ON u.id = m.user_id
           WHERE d.encounter_id = ${encounterId} AND d.kind = 'discharge_summary' AND d.status IN ('draft', 'final')
           ORDER BY d.version_no DESC LIMIT 1`,
    );
    const d = r.rows[0];
    return d
      ? {
          id: d.id,
          status: d.status,
          content: d.content,
          signedAt: d.signed_at,
          versionNo: d.version_no,
          author: d.author,
        }
      : null;
  }

  /** Unapplied deposits of the patient at the branch (R14-9). */
  async depositBalance(db: Db, patientId: string, branchId: string): Promise<number> {
    const r = await db.execute<{ n: string | null }>(
      sql`SELECT sum(amount_minor - applied_minor - refunded_minor)::text AS n FROM app.deposits
           WHERE patient_id = ${patientId} AND branch_id = ${branchId} AND status = 'received'`,
    );
    return Number(r.rows[0]?.n ?? 0);
  }
}
