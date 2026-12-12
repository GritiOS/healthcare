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
    }>(sql`SELECT id, number, hospital_id, branch_id, department_id, doctor_membership_id, patient_id, status,
                  service_date::text AS service_date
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
}
