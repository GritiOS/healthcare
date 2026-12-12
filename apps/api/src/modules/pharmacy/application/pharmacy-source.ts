import { Injectable } from '@nestjs/common';
import type { PrescriptionItemInput } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import type { Db } from '../../../platform/database';

export interface PrescriptionInfo {
  id: string;
  documentId: string;
  branchId: string;
  patient: { id: string; name: string; uhid: string };
  encounter: { id: string; number: string };
  doctor: { id: string; name: string; registrationNumber: string | null } | null;
  signedAt: Date;
  items: PrescriptionItemInput[];
  /** Ids of every version of the prescription, for what was dispensed against earlier versions. */
  versionIds: string[];
  closed: { reason: string; at: Date } | null;
}

type Row = {
  id: string;
  document_id: string;
  branch_id: string;
  patient_id: string;
  patient_name: string;
  uhid: string;
  encounter_id: string;
  encounter_number: string;
  signed_by: string | null;
  doctor_name: string | null;
  registration_number: string | null;
  signed_at: Date;
  content: { items?: PrescriptionItemInput[] };
  version_ids: string[];
  close_reason: string | null;
  closed_at: Date | null;
};

const SELECT = sql`SELECT d.id, d.document_id, d.branch_id, d.patient_id, p.name AS patient_name, p.uhid,
         d.encounter_id, e.number AS encounter_number, d.signed_by, u.name AS doctor_name, dp.registration_number,
         d.signed_at, d.content,
         ARRAY(SELECT v.id FROM app.clinical_documents v WHERE v.document_id = d.document_id) AS version_ids,
         c.reason AS close_reason, c.closed_at
    FROM app.clinical_documents d
    JOIN app.patients p ON p.id = d.patient_id
    JOIN app.encounters e ON e.id = d.encounter_id
    LEFT JOIN app.memberships m ON m.id = d.signed_by
    LEFT JOIN identity.users u ON u.id = m.user_id
    LEFT JOIN app.doctor_profiles dp ON dp.membership_id = m.id
    LEFT JOIN app.prescription_closures c ON c.prescription_id IN
      (SELECT v.id FROM app.clinical_documents v WHERE v.document_id = d.document_id)`;

const toInfo = (r: Row): PrescriptionInfo => ({
  id: r.id,
  documentId: r.document_id,
  branchId: r.branch_id,
  patient: { id: r.patient_id, name: r.patient_name, uhid: r.uhid },
  encounter: { id: r.encounter_id, number: r.encounter_number },
  doctor: r.signed_by
    ? { id: r.signed_by, name: r.doctor_name ?? '', registrationNumber: r.registration_number }
    : null,
  signedAt: new Date(r.signed_at),
  items: r.content.items ?? [],
  versionIds: r.version_ids,
  closed: r.close_reason ? { reason: r.close_reason, at: new Date(r.closed_at!) } : null,
});

/** Read-only look-ups of signed prescriptions (Phase 11) and patients for the pharmacy. */
@Injectable()
export class PharmacySource {
  /** The current signed version of a prescription, given any of its version ids; null if none is signed. */
  async prescription(db: Db, id: string): Promise<PrescriptionInfo | null> {
    const r = await db.execute<Row>(sql`${SELECT}
      WHERE d.kind = 'prescription' AND d.status = 'final'
        AND d.document_id = (SELECT document_id FROM app.clinical_documents WHERE id = ${id})`);
    return r.rows[0] ? toInfo(r.rows[0]) : null;
  }

  /** Signed prescriptions of a branch signed since a time, not closed. */
  async signedSince(db: Db, branchId: string, since: Date): Promise<PrescriptionInfo[]> {
    const r = await db.execute<Row>(sql`${SELECT}
      WHERE d.kind = 'prescription' AND d.status = 'final' AND d.branch_id = ${branchId}
        AND d.signed_at >= ${since.toISOString()}::timestamptz AND c.id IS NULL
      ORDER BY d.signed_at LIMIT 500`);
    return r.rows.map(toInfo);
  }

  async patient(db: Db, id: string): Promise<{ id: string; name: string; status: string } | null> {
    const r = await db.execute<{ id: string; name: string; status: string }>(
      sql`SELECT id, name, status FROM app.patients WHERE id = ${id}`,
    );
    return r.rows[0] ?? null;
  }
}
