import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { ENV, Env } from '../../../platform/config';
import { Db } from '../../../platform/database';
import type {
  AllergyFacts,
  ClaimFacts,
  ClinicalDocFacts,
  CoverageFacts,
  DiagnosisFacts,
  EncounterFacts,
  FhirBase,
  OrganizationFacts,
  PatientFacts,
  PatientFileFacts,
  PractitionerFacts,
  PrescriptionFacts,
  ResultFacts,
  VitalsFacts,
} from '../domain/fhir';

type Row = Record<string, unknown>;
const arr = (xs: readonly string[]) => `{${[...new Set(xs)].join(',')}}`;
const date = (v: unknown) => (v instanceof Date ? v : new Date(String(v)));
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

/** A selection of records: one patient's, some visits', or given ids. */
export interface Where {
  patientId?: string;
  encounterIds?: string[];
  ids?: string[];
}

/** A signed clinical document as loaded, with the facts the sensitive-record policy needs. */
export interface DocRow {
  id: string;
  kind: string;
  title: string;
  encounterId: string;
  patientId: string;
  templateVersionId: string | null;
  authorMembershipId: string;
  versionNo: number;
  number: string | null;
  content: Record<string, unknown>;
  recordedAt: Date;
  signedAt: Date;
}

const words = (key: string) => {
  const s = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return s[0]!.toUpperCase() + s.slice(1);
};
/** The text of a signed note, section by section, as written (no labels are invented beyond the field names). */
export function documentText(kind: string, content: Record<string, unknown>): string {
  const parts: string[] = [];
  if (kind === 'consultation_note') {
    const complaints = (content.complaints as { text: string; duration?: string }[] | undefined) ?? [];
    if (complaints.length)
      parts.push(
        `Complaints\n${complaints.map((c) => `- ${c.text}${c.duration ? ` (${c.duration})` : ''}`).join('\n')}`,
      );
    for (const [k, label] of [
      ['hpi', 'History of present illness'],
      ['examination', 'Examination'],
      ['assessment', 'Assessment'],
      ['plan', 'Plan'],
      ['followUpNote', 'Follow-up'],
    ] as const)
      if (content[k]) parts.push(`${label}\n${String(content[k])}`);
    return parts.join('\n\n');
  }
  if (kind === 'template_note') {
    const values = (content.values as Record<string, unknown>) ?? {};
    return Object.entries(values)
      .filter(([, v]) => v !== null && v !== '')
      .map(([k, v]) => `${words(k)}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
      .join('\n');
  }
  for (const [k, v] of Object.entries(content))
    if (k !== 'surgeryId' && typeof v === 'string' && v.trim()) parts.push(`${words(k)}\n${v}`);
  return parts.join('\n\n');
}

/**
 * Reads the records the FHIR mapping needs, with row-level security of the caller's organization. Only released
 * records leave: signed (final) clinical documents and verified (final) results; drafts and superseded versions never.
 */
@Injectable()
export class FhirSource {
  constructor(@Inject(ENV) private readonly env: Env) {}

  base(tenantId: string): FhirBase {
    return { url: `${this.env.API_PUBLIC_URL.replace(/\/$/, '')}/api/fhir/r4`, tenantId };
  }

  private async q(db: Db, query: SQL): Promise<Row[]> {
    return (await db.execute<Row>(query)).rows;
  }

  private filter(w: Where, alias: string, idColumn = 'id'): SQL {
    const parts: SQL[] = [];
    if (w.patientId) parts.push(sql`${sql.raw(alias)}.patient_id = ${w.patientId}::uuid`);
    if (w.encounterIds) parts.push(sql`${sql.raw(alias)}.encounter_id = ANY(${arr(w.encounterIds)}::uuid[])`);
    if (w.ids) parts.push(sql`${sql.raw(`${alias}.${idColumn}`)} = ANY(${arr(w.ids)}::uuid[])`);
    return parts.length ? sql.join(parts, sql` AND `) : sql`false`;
  }

  async patient(db: Db, id: string): Promise<(PatientFacts & { archived: boolean }) | null> {
    const [p] = await this.q(
      db,
      sql`SELECT p.id::text, p.uhid, p.name, p.sex, p.birth_date::text AS birth_date, p.mobile, p.email, p.address,
                 p.status, p.merged_into_id::text AS merged_into_id, p.updated_at, p.archived_at IS NOT NULL AS archived
            FROM app.patients p WHERE p.id = ${id}::uuid`,
    );
    if (!p) return null;
    const ids = await this.q(
      db,
      sql`SELECT type, value FROM app.patient_identifiers WHERE patient_id = ${id}::uuid AND is_active ORDER BY created_at`,
    );
    return {
      id: String(p.id),
      uhid: String(p.uhid),
      name: String(p.name),
      sex: String(p.sex),
      birthDate: str(p.birth_date),
      mobile: str(p.mobile),
      email: str(p.email),
      address: (p.address as PatientFacts['address']) ?? null,
      status: String(p.status),
      mergedIntoId: str(p.merged_into_id),
      identifiers: ids.map((i) => ({ type: String(i.type), value: String(i.value) })),
      updatedAt: date(p.updated_at),
      archived: Boolean(p.archived),
    };
  }

  async practitioners(db: Db, ids: string[]): Promise<PractitionerFacts[]> {
    if (!ids.length) return [];
    const rows = await this.q(
      db,
      sql`SELECT m.id::text, u.name, u.email, u.phone, dp.registration_council, dp.registration_number, dp.qualifications
            FROM app.memberships m JOIN identity.users u ON u.id = m.user_id
            LEFT JOIN app.doctor_profiles dp ON dp.membership_id = m.id
           WHERE m.id = ANY(${arr(ids)}::uuid[])`,
    );
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      email: str(r.email),
      phone: str(r.phone),
      registrationCouncil: str(r.registration_council),
      registrationNumber: str(r.registration_number),
      qualifications: str(r.qualifications),
    }));
  }

  /** The organization, its hospitals and branches, and payers, by id. */
  async organizations(db: Db, ids: string[]): Promise<OrganizationFacts[]> {
    if (!ids.length) return [];
    const a = arr(ids);
    const rows = await this.q(
      db,
      sql`SELECT id::text, display_name AS name, 'organization' AS level, NULL AS part_of, NULL AS hfr_id,
                 contact_phone AS phone, contact_email AS email, address_line1, address_line2, city, district, state,
                 postal_code, country, NULL AS payer_kind, NULL AS nhcx_code
            FROM app.organizations WHERE id = ANY(${a}::uuid[])
          UNION ALL
          SELECT id::text, name, 'hospital', tenant_id::text, NULL, contact_phone, contact_email, address_line1,
                 address_line2, city, district, state, postal_code, country, NULL, NULL
            FROM app.hospitals WHERE id = ANY(${a}::uuid[])
          UNION ALL
          SELECT id::text, name, 'branch', hospital_id::text, hfr_id, contact_phone, contact_email, address_line1,
                 address_line2, city, district, state, postal_code, country, NULL, NULL
            FROM app.branches WHERE id = ANY(${a}::uuid[])
          UNION ALL
          SELECT id::text, name, 'payer', NULL, NULL, phone, email, address, NULL, NULL, NULL, NULL, NULL, NULL, kind,
                 nhcx_code
            FROM app.payers WHERE id = ANY(${a}::uuid[])`,
    );
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      level: r.level as OrganizationFacts['level'],
      partOfId: str(r.part_of),
      hfrId: str(r.hfr_id),
      phone: str(r.phone),
      email: str(r.email),
      line1: str(r.address_line1),
      line2: str(r.address_line2),
      city: str(r.city),
      district: str(r.district),
      state: str(r.state),
      postalCode: str(r.postal_code),
      country: str(r.country),
      payerKind: str(r.payer_kind),
      nhcxCode: str(r.nhcx_code),
    }));
  }

  async encounters(
    db: Db,
    w: Where,
  ): Promise<(EncounterFacts & { hospitalId: string; departmentId: string | null; serviceDate: string })[]> {
    const where = w.ids
      ? sql`e.id = ANY(${arr(w.ids)}::uuid[])`
      : this.filter({ patientId: w.patientId }, 'e');
    const rows = await this.q(
      db,
      sql`SELECT e.id::text, e.number, e.type, e.status, e.patient_id::text, e.doctor_membership_id::text AS doctor_id,
                 e.branch_id::text, e.hospital_id::text, e.department_id::text, d.name AS department, e.reason,
                 e.service_date::text,
                 coalesce(a.admitted_at, e.arrived_at) AS start_at,
                 coalesce(a.discharged_at, e.finished_at) AS end_at, a.discharge_type
            FROM app.encounters e LEFT JOIN app.departments d ON d.id = e.department_id
            LEFT JOIN app.admissions a ON a.encounter_id = e.id AND a.status <> 'cancelled'
           WHERE ${where} ORDER BY e.arrived_at, e.number`,
    );
    return rows.map((r) => ({
      id: String(r.id),
      number: String(r.number),
      type: String(r.type),
      status: String(r.status),
      patientId: String(r.patient_id),
      doctorId: str(r.doctor_id),
      branchId: String(r.branch_id),
      hospitalId: String(r.hospital_id),
      departmentId: str(r.department_id),
      department: str(r.department),
      reason: str(r.reason),
      serviceDate: String(r.service_date),
      start: date(r.start_at),
      end: r.end_at ? date(r.end_at) : null,
      dischargeType: str(r.discharge_type),
    }));
  }

  /** Signed (current) clinical documents of the given kinds. */
  async documents(db: Db, w: Where, kinds: readonly string[]): Promise<DocRow[]> {
    const rows = await this.q(
      db,
      sql`SELECT c.id::text, c.kind, c.title, c.encounter_id::text, c.patient_id::text,
                 c.template_version_id::text, c.author_membership_id::text, c.version_no, c.document_number,
                 c.content, c.recorded_at, c.signed_at
            FROM app.clinical_documents c
           WHERE c.status = 'final' AND c.kind = ANY(${arr(kinds)}::text[]) AND ${this.filter(w, 'c')}
           ORDER BY c.recorded_at, c.id`,
    );
    return rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind),
      title: String(r.title),
      encounterId: String(r.encounter_id),
      patientId: String(r.patient_id),
      templateVersionId: str(r.template_version_id),
      authorMembershipId: String(r.author_membership_id),
      versionNo: Number(r.version_no),
      number: str(r.document_number),
      content: (r.content as Record<string, unknown>) ?? {},
      recordedAt: date(r.recorded_at),
      signedAt: date(r.signed_at),
    }));
  }

  diagnosisFacts(d: DocRow): DiagnosisFacts {
    return {
      documentId: d.id,
      encounterId: d.encounterId,
      patientId: d.patientId,
      recordedAt: d.signedAt,
      authorId: d.authorMembershipId,
      entries: ((d.content.entries as DiagnosisFacts['entries'] | undefined) ?? []).map((e) => ({
        code: e.code ?? null,
        display: e.display,
        type: e.type,
        certainty: e.certainty,
        note: e.note ?? null,
      })),
    };
  }

  vitalsFacts(d: DocRow): VitalsFacts {
    const { note, ...values } = d.content as Record<string, number> & { note?: string };
    return {
      documentId: d.id,
      encounterId: d.encounterId,
      patientId: d.patientId,
      recordedAt: d.recordedAt,
      authorId: d.authorMembershipId,
      amended: d.versionNo > 1,
      values,
      note: note ?? null,
    };
  }

  prescriptionFacts(d: DocRow): PrescriptionFacts {
    return {
      documentId: d.id,
      number: d.number,
      encounterId: d.encounterId,
      patientId: d.patientId,
      signedAt: d.signedAt,
      authorId: d.authorMembershipId,
      items: (d.content.items as PrescriptionFacts['items'] | undefined) ?? [],
    };
  }

  noteFacts(d: DocRow): ClinicalDocFacts {
    return {
      id: d.id,
      kind: d.kind,
      title: d.title,
      encounterId: d.encounterId,
      patientId: d.patientId,
      signedAt: d.signedAt,
      authorId: d.authorMembershipId,
      amended: d.versionNo > 1,
      text: documentText(d.kind, d.content),
    };
  }

  async allergies(db: Db, w: Where): Promise<AllergyFacts[]> {
    const rows = await this.q(
      db,
      sql`SELECT a.id::text, a.patient_id::text, a.category, a.substance, a.reaction, a.severity, a.status, a.note,
                 a.created_at FROM app.patient_allergies a WHERE ${this.filter({ patientId: w.patientId, ids: w.ids }, 'a')}
           ORDER BY a.created_at`,
    );
    return rows.map((r) => ({
      id: String(r.id),
      patientId: String(r.patient_id),
      category: String(r.category),
      substance: String(r.substance),
      reaction: str(r.reaction),
      severity: str(r.severity),
      status: String(r.status),
      note: str(r.note),
      recordedAt: date(r.created_at),
    }));
  }

  /** Released (final) results; a correction is the current final version of its order. */
  async results(db: Db, w: Where): Promise<ResultFacts[]> {
    const rows = await this.q(
      db,
      sql`SELECT r.id::text, r.kind, o.number AS order_number, o.service_code, o.service_name, r.encounter_id::text,
                 r.patient_id::text, r.branch_id::text, r.version_number, coalesce(s.collected_at, o.started_at,
                 r.entered_at, r.verified_at) AS effective_at, r.verified_at, r.verified_by::text, r.content,
                 o.study_instance_uid
            FROM app.investigation_results r JOIN app.service_orders o ON o.id = r.order_id
            LEFT JOIN app.lab_specimens s ON s.id = o.specimen_id
           WHERE r.status = 'final' AND ${this.filter(w, 'r')}
           ORDER BY r.verified_at, r.id`,
    );
    return rows.map((r) => ({
      id: String(r.id),
      kind: r.kind as 'lab' | 'radiology',
      orderNumber: String(r.order_number),
      serviceCode: String(r.service_code),
      serviceName: String(r.service_name),
      encounterId: String(r.encounter_id),
      patientId: String(r.patient_id),
      branchId: String(r.branch_id),
      corrected: Number(r.version_number) > 1,
      effectiveAt: date(r.effective_at),
      issuedAt: date(r.verified_at),
      verifierId: str(r.verified_by),
      studyInstanceUid: str(r.study_instance_uid),
      content: r.content as ResultFacts['content'],
    }));
  }

  async files(db: Db, w: Where): Promise<PatientFileFacts[]> {
    const rows = await this.q(
      db,
      sql`SELECT d.id::text, d.patient_id::text, d.category, d.title, d.document_date::text, d.content_type,
                 d.size_bytes, d.created_at
            FROM app.patient_documents d
           WHERE d.status = 'active' AND ${this.filter({ patientId: w.patientId, ids: w.ids }, 'd')}
           ORDER BY d.created_at`,
    );
    const api = this.env.API_PUBLIC_URL.replace(/\/$/, '');
    return rows.map((r) => ({
      id: String(r.id),
      patientId: String(r.patient_id),
      category: String(r.category),
      title: String(r.title),
      date: str(r.document_date),
      contentType: String(r.content_type),
      size: Number(r.size_bytes),
      url: `${api}/api/v1/patients/${String(r.patient_id)}/documents/${String(r.id)}/content`,
      createdAt: date(r.created_at),
    }));
  }

  async coverages(db: Db, w: Where): Promise<CoverageFacts[]> {
    const rows = await this.q(
      db,
      sql`SELECT c.id::text, c.patient_id::text, c.payer_name, c.plan_name, c.policy_number, c.member_id,
                 c.valid_from::text, c.valid_to::text, c.is_active
            FROM app.patient_coverages c WHERE ${this.filter({ patientId: w.patientId, ids: w.ids }, 'c')}
           ORDER BY c.created_at`,
    );
    return rows.map((r) => ({
      id: String(r.id),
      patientId: String(r.patient_id),
      payerName: String(r.payer_name),
      planName: str(r.plan_name),
      policyNumber: str(r.policy_number),
      memberId: str(r.member_id),
      validFrom: str(r.valid_from),
      validTo: str(r.valid_to),
      isActive: Boolean(r.is_active),
    }));
  }

  /** Diagnoses of the visits' signed diagnosis documents, in order. */
  private async visitDiagnoses(db: Db, encounterIds: string[]) {
    const docs = await this.documents(db, { encounterIds }, ['diagnosis']);
    const out = new Map<string, ClaimFacts['diagnoses']>();
    for (const d of docs)
      out.set(
        d.encounterId,
        this.diagnosisFacts(d).entries.map((e) => ({ code: e.code, display: e.display })),
      );
    return out;
  }

  async claims(db: Db, w: Where): Promise<ClaimFacts[]> {
    const rows = await this.q(
      db,
      sql`SELECT c.id::text, c.number, c.status, c.patient_id::text, c.encounter_id::text, c.branch_id::text,
                 c.coverage_id::text, c.payer_id::text, c.created_at, c.claimed_minor, e.type AS encounter_type
            FROM app.claims c JOIN app.encounters e ON e.id = c.encounter_id
           WHERE ${this.filter({ patientId: w.patientId, ids: w.ids }, 'c')} ORDER BY c.created_at`,
    );
    if (!rows.length) return [];
    const lines = await this.q(
      db,
      sql`SELECT cb.claim_id::text, coalesce(s.code, 'LINE') AS code, l.description, l.quantity, l.unit_price_minor,
                 l.amount_minor + l.tax_minor AS net_minor
            FROM app.claim_bills cb JOIN app.bill_lines l ON l.bill_id = cb.bill_id
            LEFT JOIN app.charges ch ON ch.id = l.charge_id LEFT JOIN app.services s ON s.id = ch.service_id
           WHERE cb.claim_id = ANY(${arr(rows.map((r) => String(r.id)))}::uuid[])
           ORDER BY cb.added_at, l.line_no`,
    );
    const diagnoses = await this.visitDiagnoses(
      db,
      rows.map((r) => String(r.encounter_id)),
    );
    return rows.map((r) => ({
      id: String(r.id),
      number: String(r.number),
      use: 'claim' as const,
      status: String(r.status),
      inpatient: r.encounter_type === 'ipd',
      patientId: String(r.patient_id),
      encounterId: String(r.encounter_id),
      branchId: String(r.branch_id),
      coverageId: String(r.coverage_id),
      payerId: String(r.payer_id),
      createdAt: date(r.created_at),
      totalMinor: Number(r.claimed_minor),
      diagnoses: diagnoses.get(String(r.encounter_id)) ?? [],
      items: lines
        .filter((l) => l.claim_id === r.id)
        .map((l) => ({
          code: String(l.code),
          name: String(l.description),
          quantity: Number(l.quantity),
          unitMinor: Number(l.unit_price_minor),
          netMinor: Number(l.net_minor),
        })),
    }));
  }

  async preauthorization(db: Db, id: string): Promise<ClaimFacts | null> {
    const [r] = await this.q(
      db,
      sql`SELECT p.id::text, p.number, p.status, p.patient_id::text, p.encounter_id::text, p.branch_id::text,
                 p.coverage_id::text, p.payer_id::text, p.created_at, p.requested_minor, p.diagnosis, p.treatment,
                 p.expected_days, e.type AS encounter_type
            FROM app.preauthorizations p JOIN app.encounters e ON e.id = p.encounter_id WHERE p.id = ${id}::uuid`,
    );
    if (!r) return null;
    const coded = (await this.visitDiagnoses(db, [String(r.encounter_id)])).get(String(r.encounter_id)) ?? [];
    return {
      id: String(r.id),
      number: String(r.number),
      use: 'preauthorization',
      status: String(r.status),
      inpatient: r.encounter_type === 'ipd',
      patientId: String(r.patient_id),
      encounterId: String(r.encounter_id),
      branchId: String(r.branch_id),
      coverageId: String(r.coverage_id),
      payerId: String(r.payer_id),
      createdAt: date(r.created_at),
      totalMinor: Number(r.requested_minor),
      diagnoses: coded.length ? coded : [{ code: null, display: String(r.diagnosis) }],
      items: [],
      treatment: str(r.treatment),
      expectedDays: r.expected_days === null ? null : Number(r.expected_days),
    };
  }
}
