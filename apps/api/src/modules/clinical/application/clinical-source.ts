import { Injectable } from '@nestjs/common';
import type { TemplateDefinition } from '@hms/contracts';
import { sql, SQL } from 'drizzle-orm';
import type { Db } from '../../../platform/database';

const uuidList = (ids: string[]): SQL =>
  sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );

export interface VisitInfo {
  id: string;
  number: string;
  hospitalId: string;
  branchId: string;
  departmentId: string | null;
  doctorId: string;
  patientId: string;
  status: string;
  serviceDate: string;
  type: string;
}

export interface TemplateVersionInfo {
  id: string;
  templateId: string;
  name: string;
  number: number;
  status: string;
  definition: TemplateDefinition;
}

/**
 * Read-only look-ups of data owned by other modules (visits, templates, staff names), in the tenant's transaction
 * so Row-Level Security applies. The clinical module never writes these tables.
 */
@Injectable()
export class ClinicalSource {
  /** A surgery (Phase 15B) for operation notes and anaesthesia records. */
  async surgery(
    db: Db,
    id: string,
  ): Promise<{ id: string; number: string; encounterId: string; status: string } | null> {
    const r = await db.execute<{ id: string; number: string; encounter_id: string; status: string }>(
      sql`SELECT id, number, encounter_id, status FROM app.surgeries WHERE id = ${id}::uuid`,
    );
    const x = r.rows[0];
    return x ? { id: x.id, number: x.number, encounterId: x.encounter_id, status: x.status } : null;
  }

  async visit(db: Db, id: string): Promise<VisitInfo | null> {
    return (await this.visits(db, [id])).get(id) ?? null;
  }

  async visits(db: Db, ids: string[]): Promise<Map<string, VisitInfo>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{
      id: string;
      number: string;
      hospital_id: string;
      branch_id: string;
      department_id: string | null;
      doctor_membership_id: string;
      patient_id: string;
      status: string;
      service_date: string;
      type: string;
    }>(sql`SELECT id, number, hospital_id, branch_id, department_id, doctor_membership_id, patient_id, status,
                  service_date::text AS service_date, type
             FROM app.encounters WHERE id IN (${uuidList(ids)})`);
    return new Map(
      r.rows.map((v) => [
        v.id,
        {
          id: v.id,
          number: v.number,
          hospitalId: v.hospital_id,
          branchId: v.branch_id,
          departmentId: v.department_id,
          doctorId: v.doctor_membership_id,
          patientId: v.patient_id,
          status: v.status,
          serviceDate: v.service_date,
          type: v.type,
        },
      ]),
    );
  }

  async templateVersions(db: Db, ids: string[]): Promise<Map<string, TemplateVersionInfo>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{
      id: string;
      template_id: string;
      name: string;
      number: number;
      status: string;
      definition: TemplateDefinition;
    }>(sql`SELECT v.id, v.template_id, t.name, v.number, v.status, v.definition
             FROM app.clinical_template_versions v JOIN app.clinical_templates t ON t.id = v.template_id
            WHERE v.id IN (${uuidList(ids)})`);
    return new Map(
      r.rows.map((v) => [
        v.id,
        {
          id: v.id,
          templateId: v.template_id,
          name: v.name,
          number: v.number,
          status: v.status,
          definition: v.definition,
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

  // ------------------------------------------------------------------------------------------- Phase 11 look-ups
  /** A code in a code-system version, with its status (R11-2). */
  async code(db: Db, versionId: string, code: string): Promise<CodeInfo | null> {
    const r = await db.execute<{ system: string; label: string; status: string; display: string }>(
      sql`SELECT v.system_code AS system, v.label, v.status, c.display
            FROM platform.codes c JOIN platform.code_system_versions v ON v.id = c.version_id
           WHERE c.version_id = ${versionId}::uuid AND c.code = ${code}`,
    );
    const x = r.rows[0];
    return x ? { system: x.system, versionLabel: x.label, status: x.status, display: x.display } : null;
  }

  async diagnosisTerms(db: Db, ids: string[]): Promise<Map<string, DiagnosisTermInfo>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{
      id: string;
      display: string;
      is_active: boolean;
      code_version_id: string | null;
      code: string | null;
      code_display: string | null;
    }>(sql`SELECT id, display, is_active, code_version_id, code, code_display FROM app.diagnosis_terms
            WHERE id IN (${uuidList(ids)})`);
    return new Map(
      r.rows.map((t) => [
        t.id,
        {
          id: t.id,
          display: t.display,
          isActive: t.is_active,
          codeVersionId: t.code_version_id,
          code: t.code,
          codeDisplay: t.code_display,
        },
      ]),
    );
  }

  async medicines(db: Db, ids: string[]): Promise<Map<string, MedicineInfo>> {
    if (!ids.length) return new Map();
    const r = await db.execute<{
      id: string;
      generic_name: string;
      brand_name: string | null;
      schedule: string;
      is_active: boolean;
    }>(sql`SELECT id, generic_name, brand_name, schedule, is_active FROM app.medicines
            WHERE id IN (${uuidList(ids)})`);
    return new Map(
      r.rows.map((m) => [
        m.id,
        {
          id: m.id,
          genericName: m.generic_name,
          brandName: m.brand_name,
          schedule: m.schedule,
          isActive: m.is_active,
        },
      ]),
    );
  }

  /** Allergy status and active allergies, for the prescription safety checks (R11-5). */
  async allergies(db: Db, patientId: string): Promise<PatientAllergyInfo> {
    const p = await db.execute<{ allergy_status: string }>(
      sql`SELECT allergy_status FROM app.patients WHERE id = ${patientId}::uuid`,
    );
    const a = await db.execute<{ substance: string; medicine_id: string | null; category: string }>(
      sql`SELECT substance, medicine_id, category FROM app.patient_allergies
           WHERE patient_id = ${patientId}::uuid AND status = 'active'`,
    );
    return {
      status: p.rows[0]?.allergy_status ?? 'unknown',
      allergies: a.rows.map((x) => ({
        substance: x.substance,
        medicineId: x.medicine_id,
        category: x.category,
      })),
    };
  }

  async prescriber(db: Db, membershipId: string): Promise<PrescriberInfo | null> {
    const r = await db.execute<{
      name: string;
      is_prescriber: boolean;
      registration_council: string | null;
      registration_number: string | null;
      qualifications: string | null;
    }>(sql`SELECT u.name, m.is_prescriber, d.registration_council, d.registration_number, d.qualifications
             FROM app.memberships m JOIN identity.users u ON u.id = m.user_id
             LEFT JOIN app.doctor_profiles d ON d.membership_id = m.id
            WHERE m.id = ${membershipId}::uuid`);
    const x = r.rows[0];
    return x
      ? {
          name: x.name,
          isPrescriber: x.is_prescriber,
          registrationCouncil: x.registration_council,
          registrationNumber: x.registration_number,
          qualifications: x.qualifications,
        }
      : null;
  }

  async patient(db: Db, id: string): Promise<PatientInfo | null> {
    const r = await db.execute<{
      name: string;
      uhid: string;
      sex: string;
      birth_date: string | null;
      birth_date_estimated: boolean;
      email: string | null;
      communication_opt_outs: string[];
    }>(sql`SELECT name, uhid, sex, birth_date::text AS birth_date, birth_date_estimated, email, communication_opt_outs
             FROM app.patients WHERE id = ${id}::uuid`);
    const x = r.rows[0];
    return x
      ? {
          name: x.name,
          uhid: x.uhid,
          sex: x.sex,
          birthDate: x.birth_date,
          birthDateEstimated: x.birth_date_estimated,
          email: x.email,
          optOuts: x.communication_opt_outs,
        }
      : null;
  }

  /** Header lines for printed documents. */
  async letterhead(db: Db, branchId: string): Promise<Letterhead> {
    const r = await db.execute<{
      organization: string;
      hospital: string;
      branch: string;
      address: string | null;
      phone: string | null;
      email: string | null;
    }>(sql`SELECT o.display_name AS organization, h.name AS hospital, b.name AS branch,
                  nullif(concat_ws(', ', coalesce(b.address_line1, h.address_line1), coalesce(b.address_line2, h.address_line2),
                  coalesce(b.city, h.city), coalesce(b.state, h.state), coalesce(b.postal_code, h.postal_code)), '') AS address,
                  coalesce(b.contact_phone, h.contact_phone, o.contact_phone) AS phone,
                  coalesce(b.contact_email, h.contact_email, o.contact_email) AS email
             FROM app.branches b JOIN app.hospitals h ON h.id = b.hospital_id
             JOIN app.organizations o ON o.id = b.tenant_id WHERE b.id = ${branchId}::uuid`);
    return r.rows[0]!;
  }

  /** Orders of a visit, printed as "investigations advised" (R11-10). */
  async visitOrders(
    db: Db,
    encounterId: string,
  ): Promise<{ name: string; priority: string; note: string | null }[]> {
    const r = await db.execute<{ service_name: string; priority: string; clinical_note: string | null }>(
      sql`SELECT service_name, priority, clinical_note FROM app.service_orders
           WHERE encounter_id = ${encounterId}::uuid AND status <> 'cancelled' ORDER BY ordered_at, number`,
    );
    return r.rows.map((o) => ({ name: o.service_name, priority: o.priority, note: o.clinical_note }));
  }
}

export interface CodeInfo {
  system: string;
  versionLabel: string;
  status: string;
  display: string;
}
export interface DiagnosisTermInfo {
  id: string;
  display: string;
  isActive: boolean;
  codeVersionId: string | null;
  code: string | null;
  codeDisplay: string | null;
}
export interface MedicineInfo {
  id: string;
  genericName: string;
  brandName: string | null;
  schedule: string;
  isActive: boolean;
}
export interface PatientAllergyInfo {
  status: string;
  allergies: { substance: string; medicineId: string | null; category: string }[];
}
export interface PrescriberInfo {
  name: string;
  isPrescriber: boolean;
  registrationCouncil: string | null;
  registrationNumber: string | null;
  qualifications: string | null;
}
export interface PatientInfo {
  name: string;
  uhid: string;
  sex: string;
  birthDate: string | null;
  birthDateEstimated: boolean;
  email: string | null;
  optOuts: string[];
}
export interface Letterhead {
  organization: string;
  hospital: string;
  branch: string;
  address: string | null;
  phone: string | null;
  email: string | null;
}
