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
export const uniq = (ids: (string | null | undefined)[]) => [...new Set(ids.filter((x): x is string => !!x))];

export interface InsuranceEncounter {
  id: string;
  number: string;
  type: string;
  status: string;
  hospitalId: string;
  branchId: string;
  patientId: string;
  payerCoverageId: string | null;
  version: number;
}
export interface InsuranceCoverage {
  id: string;
  patientId: string;
  payerName: string;
  payerId: string | null;
  planName: string | null;
  policyNumber: string | null;
  memberId: string | null;
  validFrom: string | null;
  validTo: string | null;
  isActive: boolean;
}

/** Reads of other modules' tables (visits, patients, coverages, documents, users) for the insurance module. */
@Injectable()
export class InsuranceSource {
  async encounter(db: Db, id: string): Promise<InsuranceEncounter | null> {
    const r = await db.execute<{
      id: string;
      number: string;
      type: string;
      status: string;
      hospital_id: string;
      branch_id: string;
      patient_id: string;
      payer_coverage_id: string | null;
      version: number;
    }>(
      sql`SELECT id, number, type, status, hospital_id, branch_id, patient_id, payer_coverage_id, version
            FROM app.encounters WHERE id = ${id}`,
    );
    const e = r.rows[0];
    return e
      ? {
          id: e.id,
          number: e.number,
          type: e.type,
          status: e.status,
          hospitalId: e.hospital_id,
          branchId: e.branch_id,
          patientId: e.patient_id,
          payerCoverageId: e.payer_coverage_id,
          version: e.version,
        }
      : null;
  }

  async encounters(db: Db, ids: string[]) {
    const out = new Map<string, { id: string; number: string; type: string; status: string }>();
    if (!ids.length) return out;
    const r = await db.execute<{ id: string; number: string; type: string; status: string }>(
      sql`SELECT id, number, type, status FROM app.encounters WHERE id IN (${uuidList(ids)})`,
    );
    for (const e of r.rows) out.set(e.id, e);
    return out;
  }

  private coverageRow(c: Record<string, unknown>): InsuranceCoverage {
    return {
      id: c.id as string,
      patientId: c.patient_id as string,
      payerName: c.payer_name as string,
      payerId: (c.payer_id as string | null) ?? null,
      planName: (c.plan_name as string | null) ?? null,
      policyNumber: (c.policy_number as string | null) ?? null,
      memberId: (c.member_id as string | null) ?? null,
      validFrom: (c.valid_from as string | null) ?? null,
      validTo: (c.valid_to as string | null) ?? null,
      isActive: c.is_active as boolean,
    };
  }

  private readonly coverageColumns = sql`id, patient_id, payer_name, payer_id, plan_name, policy_number, member_id,
    valid_from::text, valid_to::text, is_active`;

  async coverages(db: Db, ids: string[]): Promise<Map<string, InsuranceCoverage>> {
    if (!ids.length) return new Map();
    const r = await db.execute(
      sql`SELECT ${this.coverageColumns} FROM app.patient_coverages WHERE id IN (${uuidList(ids)})`,
    );
    return new Map(r.rows.map((c) => [c.id as string, this.coverageRow(c)]));
  }

  async patientCoverages(db: Db, patientId: string): Promise<InsuranceCoverage[]> {
    const r = await db.execute(
      sql`SELECT ${this.coverageColumns} FROM app.patient_coverages
           WHERE patient_id = ${patientId} AND is_active ORDER BY created_at`,
    );
    return r.rows.map((c) => this.coverageRow(c));
  }

  async patients(db: Db, ids: string[]) {
    const out = new Map<string, { id: string; name: string; uhid: string }>();
    if (!ids.length) return out;
    const r = await db.execute<{ id: string; name: string; uhid: string }>(
      sql`SELECT id, name, uhid FROM app.patients WHERE id IN (${uuidList(ids)})`,
    );
    for (const p of r.rows) out.set(p.id, p);
    return out;
  }

  async categoryNames(db: Db, ids: string[]) {
    const out = new Map<string, string>();
    if (!ids.length) return out;
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT id, name FROM app.patient_categories WHERE id IN (${uuidList(ids)})`,
    );
    for (const c of r.rows) out.set(c.id, c.name);
    return out;
  }

  async categoryActive(db: Db, id: string): Promise<boolean> {
    const r = await db.execute(sql`SELECT 1 FROM app.patient_categories WHERE id = ${id} AND is_active`);
    return r.rows.length > 0;
  }

  async userNames(db: Db, ids: string[]) {
    const out = new Map<string, string>();
    if (!ids.length) return out;
    const r = await db.execute<{ id: string; name: string }>(
      sql`SELECT m.id, u.name FROM app.memberships m JOIN identity.users u ON u.id = m.user_id
           WHERE m.id IN (${uuidList(ids)})`,
    );
    for (const u of r.rows) out.set(u.id, u.name);
    return out;
  }

  /** An active patient document (Phase 07) of the patient. */
  async document(db: Db, id: string) {
    const r = await db.execute<{ id: string; patient_id: string; status: string }>(
      sql`SELECT id, patient_id, status FROM app.patient_documents WHERE id = ${id}`,
    );
    return r.rows[0] ?? null;
  }

  async documents(db: Db, ids: string[]) {
    const out = new Map<string, { title: string; category: string }>();
    if (!ids.length) return out;
    const r = await db.execute<{ id: string; title: string; category: string }>(
      sql`SELECT id, title, category FROM app.patient_documents WHERE id IN (${uuidList(ids)})`,
    );
    for (const d of r.rows) out.set(d.id, { title: d.title, category: d.category });
    return out;
  }
}
