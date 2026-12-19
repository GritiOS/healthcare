import { Injectable } from '@nestjs/common';
import { Db, newId } from '../../../platform/database';
import {
  allergy,
  clinicalDocumentReference,
  conditions,
  diagnosticReport,
  type DocumentSection,
  documentBundle,
  encounter,
  type Fhir,
  medicationRequests,
  organization,
  patient,
  practitioner,
  vitalObservations,
} from '../domain/fhir';
import { type DocRow, FhirSource } from './fhir-source';

const OTHER_NOTES = ['progress_note', 'operation_note', 'anaesthesia_record'];
const ALL_KINDS = [
  'consultation_note',
  'template_note',
  'diagnosis',
  'prescription',
  'vitals',
  'discharge_summary',
  ...OTHER_NOTES,
];
const AMBULATORY = ['opd', 'direct', 'emergency'];

/**
 * The records of one visit as ABDM health-information documents (NRCeS composition per HI type). Used for sharing
 * under a consent artefact, which is the authority here (IO-01); staff permissions do not apply to the patient's own
 * consented share.
 */
@Injectable()
export class AbdmRecords {
  constructor(private readonly source: FhirSource) {}

  /** The HI types each visit has records for. */
  async hiTypesOf(db: Db, encounterIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!encounterIds.length) return out;
    const [visits, docs, results] = await Promise.all([
      this.source.encounters(db, { ids: encounterIds }),
      this.source.documents(db, { encounterIds }, ALL_KINDS),
      this.source.results(db, { encounterIds }),
    ]);
    for (const e of visits) {
      const kinds = new Set(docs.filter((d) => d.encounterId === e.id).map((d) => d.kind));
      const types: string[] = [];
      if (
        AMBULATORY.includes(e.type) &&
        (kinds.has('consultation_note') || kinds.has('diagnosis') || kinds.has('template_note'))
      )
        types.push('OPConsultation');
      if (kinds.has('prescription')) types.push('Prescription');
      if (results.some((r) => r.encounterId === e.id)) types.push('DiagnosticReport');
      if (kinds.has('discharge_summary')) types.push('DischargeSummary');
      if (kinds.has('vitals')) types.push('WellnessRecord');
      if (OTHER_NOTES.some((k) => kinds.has(k))) types.push('HealthDocumentRecord');
      out.set(e.id, types);
    }
    return out;
  }

  /** Document bundles of a visit for the asked HI types, with the records inside the date range. */
  async bundles(
    db: Db,
    tenantId: string,
    encounterId: string,
    hiTypes: string[],
    range: { from: Date; to: Date },
  ): Promise<{ hiType: string; bundle: Fhir }[]> {
    const b = this.source.base(tenantId);
    const [visit] = await this.source.encounters(db, { ids: [encounterId] });
    if (!visit) return [];
    const p = await this.source.patient(db, visit.patientId);
    if (!p) return [];
    const within = (d: Date) => d >= range.from && d <= range.to;
    const docs = (await this.source.documents(db, { encounterIds: [encounterId] }, ALL_KINDS)).filter((d) =>
      within(d.signedAt),
    );
    const results = (await this.source.results(db, { encounterIds: [encounterId] })).filter((r) =>
      within(r.issuedAt),
    );
    const of = (kinds: string[]) => docs.filter((d) => kinds.includes(d.kind));
    const map = (d: DocRow): Fhir[] =>
      d.kind === 'diagnosis'
        ? conditions(b, this.source.diagnosisFacts(d))
        : d.kind === 'vitals'
          ? vitalObservations(b, this.source.vitalsFacts(d))
          : d.kind === 'prescription'
            ? medicationRequests(b, this.source.prescriptionFacts(d))
            : [clinicalDocumentReference(b, this.source.noteFacts(d))];
    const reports = results.map((r) => diagnosticReport(b, r));
    const complaints = of(['consultation_note'])
      .flatMap((d) => (d.content.complaints as { text: string; duration?: string }[] | undefined) ?? [])
      .map((c) => `${c.text}${c.duration ? ` (${c.duration})` : ''}`)
      .join('\n');

    const sectionsFor = async (hiType: string): Promise<DocumentSection[]> => {
      switch (hiType) {
        case 'OPConsultation': {
          const allergies = (await this.source.allergies(db, { patientId: p.id }))
            .filter((a) => a.status === 'active')
            .map((a) => allergy(b, a));
          return [
            { title: 'Chief complaints', entries: [], text: complaints || undefined },
            { title: 'Allergies', entries: allergies },
            { title: 'Diagnoses', entries: of(['diagnosis']).flatMap(map) },
            { title: 'Vital signs', entries: of(['vitals']).flatMap(map) },
            { title: 'Medications', entries: of(['prescription']).flatMap(map) },
            { title: 'Clinical notes', entries: of(['consultation_note', 'template_note']).flatMap(map) },
          ];
        }
        case 'Prescription':
          return [{ title: 'Prescription', entries: of(['prescription']).flatMap(map) }];
        case 'DiagnosticReport':
          return [
            {
              title: 'Diagnostic reports',
              entries: reports.flatMap((r) => [r.report, ...r.observations]),
            },
          ];
        case 'DischargeSummary':
          return [
            { title: 'Discharge summary', entries: of(['discharge_summary']).flatMap(map) },
            { title: 'Diagnoses', entries: of(['diagnosis']).flatMap(map) },
            { title: 'Medications', entries: of(['prescription']).flatMap(map) },
          ];
        case 'WellnessRecord':
          return [{ title: 'Vital signs', entries: of(['vitals']).flatMap(map) }];
        case 'HealthDocumentRecord':
          return [{ title: 'Health documents', entries: of(OTHER_NOTES).flatMap(map) }];
        default:
          return [];
      }
    };

    const branchOrg = (await this.source.organizations(db, [visit.branchId]))[0];
    if (!branchOrg) return [];
    const custodian = organization(b, branchOrg);
    const out: { hiType: string; bundle: Fhir }[] = [];
    for (const hiType of hiTypes) {
      const sections = await sectionsFor(hiType);
      const entries = sections.flatMap((s) => s.entries);
      if (!entries.length) continue;
      const authorIds = [
        ...new Set([
          ...docs.map((d) => d.authorMembershipId),
          ...results.map((r) => r.verifierId).filter((x): x is string => !!x),
          ...(visit.doctorId ? [visit.doctorId] : []),
        ]),
      ];
      const authors = (await this.source.practitioners(db, authorIds)).map((x) => practitioner(b, x));
      const dates = [...docs.map((d) => d.signedAt), ...results.map((r) => r.issuedAt)];
      out.push({
        hiType,
        bundle: documentBundle(b, {
          id: newId(),
          hiType,
          title: `${hiType.replace(/([a-z])([A-Z])/g, '$1 $2')} – ${visit.number}`,
          date: dates.length ? new Date(Math.max(...dates.map((d) => d.getTime()))) : new Date(),
          patient: patient(b, p),
          encounter: encounter(b, visit),
          authors,
          custodian,
          sections,
        }),
      });
    }
    return out;
  }
}
