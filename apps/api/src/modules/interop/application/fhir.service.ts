import { Injectable } from '@nestjs/common';
import { FHIR_PATIENT_TYPES, type FhirReadType } from '@hms/contracts';
import { sql } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit';
import { AccessService } from '../../../platform/authorization';
import { RequestContextStore } from '../../../platform/context';
import { Db, newId } from '../../../platform/database';
import { Errors } from '../../../platform/http';
import type { ScopeChain } from '../../../platform/scopes';
import { SensitiveRecordsService } from '../../clinical';
import { PatientsService } from '../../patients';
import {
  allergy,
  capabilityStatement,
  claim,
  clinicalDocumentReference,
  conditions,
  coverage,
  diagnosticReport,
  encounter,
  type Fhir,
  fileDocumentReference,
  medicationRequests,
  organization,
  patient,
  practitioner,
  searchset,
  vitalObservations,
} from '../domain/fhir';
import { type DocRow, FhirSource } from './fhir-source';

/** Signed notes shared as DocumentReference. */
export const NOTE_KINDS = [
  'consultation_note',
  'template_note',
  'progress_note',
  'discharge_summary',
  'operation_note',
  'anaesthesia_record',
] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

/** Collects the ids of the practitioners and organizations that resources refer to. */
export function referencedIds(resources: Fhir[]): { practitioners: string[]; organizations: string[] } {
  const practitioners = new Set<string>();
  const organizations = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const r = (v as { reference?: unknown }).reference;
      if (typeof r === 'string') {
        const [type, id] = r.split('/');
        if (type === 'Practitioner' && id) practitioners.add(id);
        if (type === 'Organization' && id) organizations.add(id);
      }
      Object.values(v).forEach(walk);
    }
  };
  walk(resources);
  return { practitioners: [...practitioners], organizations: [...organizations] };
}

/**
 * R16-40 FHIR R4 read API, scoped like the internal API: a staff session with the same permissions, each record
 * checked against the scope of its visit, sensitive records left out unless the caller may read them (16B), archived
 * patients only after a declared reason, and every read logged as patient access.
 */
@Injectable()
export class FhirService {
  constructor(
    private readonly source: FhirSource,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly patients: PatientsService,
    private readonly sensitive: SensitiveRecordsService,
  ) {}

  capability(tenantId: string) {
    return capabilityStatement(
      this.source.base(tenantId),
      [
        'Patient',
        'Practitioner',
        'Organization',
        'Encounter',
        'Condition',
        'AllergyIntolerance',
        'Observation',
        'DiagnosticReport',
        'MedicationRequest',
        'DocumentReference',
        'Claim',
        'Coverage',
      ],
      FHIR_PATIENT_TYPES,
    );
  }

  private holds(permission: string) {
    return RequestContextStore.requireAccess().refs(permission).length > 0;
  }

  private async openPatient(db: Db, tenantId: string, id: string) {
    const row = await this.patients.load(db, id);
    await this.patients.assertReadable(db, row);
    const facts = await this.source.patient(db, id);
    if (!facts) throw Errors.notFound('Patient');
    await this.audit.record(db, {
      tenantId,
      action: 'patient.fhir_read',
      resourceType: 'patient',
      resourceId: id,
      branchId: row.registrationBranchId,
    });
    return facts;
  }

  /** The patient's resources of the wanted types that the caller may read (`want` empty: every type). */
  async collect(db: Db, tenantId: string, patientId: string, want?: Set<string>): Promise<Fhir[]> {
    const b = this.source.base(tenantId);
    const wants = (t: string) => !want || want.has(t);
    const p = await this.openPatient(db, tenantId, patientId);
    const out: Fhir[] = [];
    if (wants('Patient')) out.push(patient(b, p));
    const visits = await this.source.encounters(db, { patientId });
    const chains = new Map<string, ScopeChain>(
      visits.map((e) => [
        e.id,
        {
          organizationId: tenantId,
          hospitalId: e.hospitalId,
          branchId: e.branchId,
          ...(e.departmentId ? { departmentId: e.departmentId } : {}),
        },
      ]),
    );
    const may = (permission: string, encounterId: string) => {
      const chain = chains.get(encounterId);
      return !!chain && this.access.covers(permission, chain);
    };
    if (wants('Encounter'))
      for (const e of visits) if (may('encounter:view', e.id)) out.push(encounter(b, e));

    if (
      wants('Condition') ||
      wants('Observation') ||
      wants('MedicationRequest') ||
      wants('DocumentReference')
    ) {
      const docs = await this.source.documents(db, { patientId }, [
        'diagnosis',
        'vitals',
        'prescription',
        ...NOTE_KINDS,
      ]);
      const readable = docs.filter((d) =>
        d.kind === 'prescription'
          ? may('prescription:view', d.encounterId) || may('clinical_document:view', d.encounterId)
          : may('clinical_document:view', d.encounterId),
      );
      const restricted = await this.sensitive.restricted(db, readable);
      for (const d of readable.filter((x) => !restricted.has(x.id)))
        out.push(...this.mapDocument(b, d, wants));
    }
    if (wants('AllergyIntolerance') && this.holds('patient:view'))
      for (const a of await this.source.allergies(db, { patientId }))
        if (a.status !== 'entered_in_error') out.push(allergy(b, a));
    if (wants('Observation') || wants('DiagnosticReport'))
      for (const r of await this.source.results(db, { patientId }))
        if (may('result:view', r.encounterId)) {
          const { report, observations } = diagnosticReport(b, r);
          if (wants('DiagnosticReport')) out.push(report);
          if (wants('Observation')) out.push(...observations);
        }
    if (wants('DocumentReference') && this.holds('patient:view'))
      for (const f of await this.source.files(db, { patientId })) out.push(fileDocumentReference(b, f));
    if (wants('Coverage') && this.holds('patient:view'))
      for (const c of await this.source.coverages(db, { patientId })) out.push(coverage(b, c));
    if (wants('Claim'))
      for (const c of await this.source.claims(db, { patientId }))
        if (may('insurance:view', c.encounterId)) out.push(claim(b, c));
    return out;
  }

  private mapDocument(b: ReturnType<FhirSource['base']>, d: DocRow, wants: (t: string) => boolean): Fhir[] {
    if (d.kind === 'diagnosis') return wants('Condition') ? conditions(b, this.source.diagnosisFacts(d)) : [];
    if (d.kind === 'vitals')
      return wants('Observation') ? vitalObservations(b, this.source.vitalsFacts(d)) : [];
    if (d.kind === 'prescription')
      return wants('MedicationRequest') ? medicationRequests(b, this.source.prescriptionFacts(d)) : [];
    return wants('DocumentReference') ? [clinicalDocumentReference(b, this.source.noteFacts(d))] : [];
  }

  /** Practitioners and organizations the resources refer to. */
  async included(db: Db, tenantId: string, resources: Fhir[]): Promise<Fhir[]> {
    const b = this.source.base(tenantId);
    const ids = referencedIds(resources);
    const [people, orgs] = await Promise.all([
      this.source.practitioners(db, ids.practitioners),
      this.source.organizations(db, ids.organizations),
    ]);
    return [...people.map((x) => practitioner(b, x)), ...orgs.map((x) => organization(b, x))];
  }

  /** `Patient/{id}/$everything`: a searchset of the patient's records with the resources they refer to. */
  async everything(db: Db, tenantId: string, patientId: string, types?: string) {
    const want = types
      ? new Set(
          types
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
        )
      : undefined;
    const resources = await this.collect(db, tenantId, patientId, want);
    const included = await this.included(db, tenantId, resources);
    const b = this.source.base(tenantId);
    const bundle = searchset(b, `${b.url}/Patient/${patientId}/$everything`, resources, newId());
    (bundle.entry as unknown[]).push(
      ...included.map((resource) => ({
        fullUrl: `${b.url}/${resource.resourceType}/${resource.id}`,
        resource,
        search: { mode: 'include' },
      })),
    );
    return bundle;
  }

  /** `{type}?patient={id}`. */
  async search(db: Db, tenantId: string, type: string, patientId: string) {
    const resources = (await this.collect(db, tenantId, patientId, new Set([type]))).filter(
      (r) => r.resourceType === type,
    );
    const b = this.source.base(tenantId);
    return searchset(b, `${b.url}/${type}?patient=${patientId}`, resources, newId());
  }

  /** `{type}/{id}`: found through its patient, so the same checks apply. */
  async read(db: Db, tenantId: string, type: FhirReadType, id: string): Promise<Fhir> {
    const b = this.source.base(tenantId);
    if (type === 'Practitioner') {
      if (!UUID.test(id) || id.length !== 36) throw Errors.notFound('Practitioner');
      const [x] = await this.source.practitioners(db, [id]);
      if (!x) throw Errors.notFound('Practitioner');
      return practitioner(b, x);
    }
    if (type === 'Organization') {
      if (!UUID.test(id) || id.length !== 36) throw Errors.notFound('Organization');
      const [x] = await this.source.organizations(db, [id]);
      if (!x) throw Errors.notFound('Organization');
      return organization(b, x);
    }
    const key = UUID.exec(id)?.[0];
    if (!key) throw Errors.notFound(type);
    const patientId = type === 'Patient' ? key : await this.patientOf(db, type, key);
    if (!patientId) throw Errors.notFound(type);
    const found = (await this.collect(db, tenantId, patientId, new Set([type]))).find(
      (r) => r.resourceType === type && r.id === id,
    );
    if (!found) throw Errors.notFound(type);
    return found;
  }

  private async patientOf(db: Db, type: string, key: string): Promise<string | null> {
    const tables: Record<string, string[]> = {
      Encounter: ['app.encounters'],
      Condition: ['app.clinical_documents'],
      MedicationRequest: ['app.clinical_documents'],
      Observation: ['app.clinical_documents', 'app.investigation_results'],
      DiagnosticReport: ['app.investigation_results'],
      DocumentReference: ['app.clinical_documents', 'app.patient_documents'],
      AllergyIntolerance: ['app.patient_allergies'],
      Coverage: ['app.patient_coverages'],
      Claim: ['app.claims'],
    };
    for (const t of tables[type] ?? []) {
      const r = await db.execute<{ patient_id: string }>(
        sql`SELECT patient_id::text FROM ${sql.raw(t)} WHERE id = ${key}::uuid`,
      );
      if (r.rows[0]) return r.rows[0].patient_id;
    }
    return null;
  }
}
