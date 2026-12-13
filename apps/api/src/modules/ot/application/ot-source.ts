import { Injectable } from '@nestjs/common';
import { sql, SQL } from 'drizzle-orm';
import { RequestContextStore } from '../../../platform/context';
import type { Db } from '../../../platform/database';

export const actorId = () => RequestContextStore.get()?.actor?.id ?? null;
export const iso = (d: Date | null) => (d ? d.toISOString() : null);
export const uniq = (ids: (string | null | undefined)[]) => [...new Set(ids.filter((x): x is string => !!x))];
const uuidList = (ids: string[]): SQL =>
  sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );

export interface OtEncounter {
  id: string;
  number: string;
  type: string;
  status: string;
  hospitalId: string;
  branchId: string;
  departmentId: string | null;
  patientId: string;
}
export interface OtService {
  id: string;
  code: string;
  name: string;
  kind: string;
  isActive: boolean;
}

/** Reads of other modules' tables (visits, patients, staff, services, documents, charges) for the OT module. */
@Injectable()
export class OtSource {
  async encounter(db: Db, id: string): Promise<OtEncounter | null> {
    return (await this.encounters(db, [id])).get(id) ?? null;
  }

  async encounters(db: Db, ids: string[]): Promise<Map<string, OtEncounter>> {
    const list = uniq(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{
      id: string;
      number: string;
      type: string;
      status: string;
      hospital_id: string;
      branch_id: string;
      department_id: string | null;
      patient_id: string;
    }>(
      sql`SELECT id, number, type, status, hospital_id, branch_id, department_id, patient_id
            FROM app.encounters WHERE id IN (${uuidList(list)})`,
    );
    return new Map(
      r.rows.map((e) => [
        e.id,
        {
          id: e.id,
          number: e.number,
          type: e.type,
          status: e.status,
          hospitalId: e.hospital_id,
          branchId: e.branch_id,
          departmentId: e.department_id,
          patientId: e.patient_id,
        },
      ]),
    );
  }

  async patients(db: Db, ids: string[]) {
    const list = uniq(ids);
    const out = new Map<string, { id: string; name: string; uhid: string }>();
    if (!list.length) return out;
    const r = await db.execute<{ id: string; name: string; uhid: string }>(
      sql`SELECT id, name, uhid FROM app.patients WHERE id IN (${uuidList(list)})`,
    );
    for (const p of r.rows) out.set(p.id, p);
    return out;
  }

  /** Staff of the organization: name, whether active and a prescriber (doctor). */
  async members(db: Db, ids: (string | null)[]) {
    const list = uniq(ids);
    const out = new Map<string, { id: string; name: string; active: boolean; isPrescriber: boolean }>();
    if (!list.length) return out;
    const r = await db.execute<{ id: string; name: string; status: string; is_prescriber: boolean }>(
      sql`SELECT m.id, u.name, m.status, m.is_prescriber FROM app.memberships m
            JOIN identity.users u ON u.id = m.user_id WHERE m.id IN (${uuidList(list)})`,
    );
    for (const m of r.rows)
      out.set(m.id, { id: m.id, name: m.name, active: m.status === 'active', isPrescriber: m.is_prescriber });
    return out;
  }

  async services(db: Db, ids: (string | null)[]): Promise<Map<string, OtService>> {
    const list = uniq(ids);
    if (!list.length) return new Map();
    const r = await db.execute<{ id: string; code: string; name: string; kind: string; is_active: boolean }>(
      sql`SELECT id, code, name, kind, is_active FROM app.services WHERE id IN (${uuidList(list)})`,
    );
    return new Map(
      r.rows.map((s) => [
        s.id,
        { id: s.id, code: s.code, name: s.name, kind: s.kind, isActive: s.is_active },
      ]),
    );
  }

  /** Approved leave of a doctor overlapping [from, to) (Phase 08 scheduling: one conflict rule for doctors). */
  async onLeave(db: Db, doctorId: string, branchId: string, from: Date, to: Date): Promise<boolean> {
    const r = await db.execute(
      sql`SELECT 1 FROM app.doctor_leaves
           WHERE membership_id = ${doctorId}::uuid AND status = 'active'
             AND (branch_id IS NULL OR branch_id = ${branchId}::uuid)
             AND starts_at < ${to.toISOString()}::timestamptz AND ends_at > ${from.toISOString()}::timestamptz
           LIMIT 1`,
    );
    return r.rows.length > 0;
  }

  async patientDocument(db: Db, id: string): Promise<{ id: string; patientId: string } | null> {
    const r = await db.execute<{ id: string; patient_id: string }>(
      sql`SELECT id, patient_id FROM app.patient_documents WHERE id = ${id}::uuid`,
    );
    const d = r.rows[0];
    return d ? { id: d.id, patientId: d.patient_id } : null;
  }

  /** Current operation notes and anaesthesia records of surgeries (R15-24). */
  async documents(db: Db, surgeryIds: string[]) {
    const list = uniq(surgeryIds);
    if (!list.length) return [];
    const r = await db.execute<{
      id: string;
      document_id: string;
      kind: 'operation_note' | 'anaesthesia_record';
      status: string;
      version_no: number;
      author_membership_id: string;
      recorded_at: Date | string;
      version: number;
      surgery_id: string;
    }>(
      sql`SELECT id, document_id, kind, status, version_no, author_membership_id, recorded_at, version,
                 content ->> 'surgeryId' AS surgery_id
            FROM app.clinical_documents
           WHERE kind IN ('operation_note', 'anaesthesia_record') AND status IN ('draft', 'final')
             AND content ->> 'surgeryId' IN (${sql.join(
               list.map((i) => sql`${i}`),
               sql`, `,
             )})
           ORDER BY recorded_at`,
    );
    return r.rows.map((d) => ({
      id: d.id,
      documentId: d.document_id,
      kind: d.kind,
      status: d.status,
      versionNo: d.version_no,
      authorId: d.author_membership_id,
      recordedAt: new Date(d.recorded_at).toISOString(),
      version: d.version,
      surgeryId: d.surgery_id,
    }));
  }

  async charges(db: Db, ids: string[]) {
    const list = uniq(ids);
    const out = new Map<
      string,
      { description: string; quantity: number; amountMinor: number; status: string; serviceId: string | null }
    >();
    if (!list.length) return out;
    const r = await db.execute<{
      id: string;
      description: string;
      quantity: number;
      amount_minor: string | number;
      status: string;
      service_id: string | null;
    }>(
      sql`SELECT id, description, quantity, amount_minor, status, service_id
            FROM app.charges WHERE id IN (${uuidList(list)})`,
    );
    for (const c of r.rows)
      out.set(c.id, {
        description: c.description,
        quantity: c.quantity,
        amountMinor: Number(c.amount_minor),
        status: c.status,
        serviceId: c.service_id,
      });
    return out;
  }

  async batches(db: Db, ids: string[]) {
    const list = uniq(ids);
    const out = new Map<string, { batchNo: string; expiryDate: string }>();
    if (!list.length) return out;
    const r = await db.execute<{ id: string; batch_no: string; expiry_date: string }>(
      sql`SELECT id, batch_no, expiry_date::text FROM app.stock_batches WHERE id IN (${uuidList(list)})`,
    );
    for (const b of r.rows) out.set(b.id, { batchNo: b.batch_no, expiryDate: b.expiry_date });
    return out;
  }
}
