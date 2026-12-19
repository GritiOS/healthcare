/**
 * FHIR R4 mapping (Phase 16D, R16-40): pure functions from the platform's records to FHIR resources, with the
 * NRCeS (India) profiles named in `meta.profile` where they exist. Nothing clinical is added: every value comes from a
 * record, and standard terminology (LOINC for vital signs and document types, HL7 code systems, SNOMED CT for the
 * ABDM composition types) is used only to label what the record already says.
 */

export type Fhir = { resourceType: string; id?: string } & Record<string, unknown>;

/** Where the resources live: the FHIR base URL of this server and the organization whose records they are. */
export interface FhirBase {
  url: string;
  tenantId: string;
}

const NRCES = 'https://nrces.in/ndhm/fhir/r4/StructureDefinition';
const V2_0203 = 'http://terminology.hl7.org/CodeSystem/v2-0203';
const ICD10 = 'http://hl7.org/fhir/sid/icd-10';
const LOINC = 'http://loinc.org';
const SNOMED = 'http://snomed.info/sct';
const UCUM = 'http://unitsofmeasure.org';
/** ABHA number and address systems (as in the NRCeS examples; to be confirmed against the sandbox validator). */
export const ABHA_NUMBER_SYSTEM = 'https://healthid.ndhm.gov.in';
export const ABHA_ADDRESS_SYSTEM = 'https://healthid.abdm.gov.in';
export const HFR_SYSTEM = 'https://facility.ndhm.gov.in';

const meta = (profile: string | null, lastUpdated?: Date | string | null) => ({
  ...(profile ? { profile: [`${NRCES}/${profile}`] } : {}),
  ...(lastUpdated ? { lastUpdated: iso(lastUpdated) } : {}),
});
const iso = (d: Date | string) => (typeof d === 'string' ? d : d.toISOString());
const coding = (system: string, code: string, display?: string) => ({
  system,
  code,
  ...(display ? { display } : {}),
});
const concept = (system: string, code: string, display: string) => ({
  coding: [coding(system, code, display)],
  text: display,
});
export const ref = (type: string, id: string, display?: string) => ({
  reference: `${type}/${id}`,
  ...(display ? { display } : {}),
});
/** A tenant-scoped identifier system (UHID, visit number, order number, ...). */
export const naming = (b: FhirBase, name: string) => `${b.url}/NamingSystem/${b.tenantId}/${name}`;
/** A tenant-scoped code system for the organization's own codes (services, lab parameters). */
export const localCodes = (b: FhirBase, name: string) => `${b.url}/CodeSystem/${b.tenantId}/${name}`;
const compact = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(
    Object.entries(o).filter(
      ([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0),
    ),
  ) as T;
const money = (minor: number) => ({ value: minor / 100, currency: 'INR' });
const textAttachment = (title: string, text: string) => ({
  contentType: 'text/plain; charset=utf-8',
  language: 'en-IN',
  title,
  data: Buffer.from(text, 'utf8').toString('base64'),
});

// ------------------------------------------------------------------------------------------------ Patient
export interface AddressFacts {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  district?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
}
const address = (a: AddressFacts | null | undefined) =>
  a && (a.line1 || a.city || a.state || a.postalCode)
    ? [
        compact({
          line: [a.line1, a.line2].filter((x): x is string => !!x),
          city: a.city ?? undefined,
          district: a.district ?? undefined,
          state: a.state ?? undefined,
          postalCode: a.postalCode ?? undefined,
          country: a.country ?? undefined,
        }),
      ]
    : undefined;

export interface PatientFacts {
  id: string;
  uhid: string;
  name: string;
  sex: string;
  birthDate: string | null;
  mobile: string | null;
  email: string | null;
  address: AddressFacts | null;
  status: string;
  mergedIntoId: string | null;
  identifiers: { type: string; value: string }[];
  updatedAt: Date;
}
const IDENTIFIER_TYPES: Record<string, { code?: string; display: string }> = {
  passport: { code: 'PPN', display: 'Passport number' },
  driving_licence: { code: 'DL', display: "Driver's license number" },
  pan: { code: 'TAX', display: 'Tax ID number' },
  voter_id: { display: 'Voter ID' },
  other: { display: 'Other identifier' },
};
export function patient(b: FhirBase, p: PatientFacts): Fhir {
  const identifier: unknown[] = [
    { type: concept(V2_0203, 'MR', 'Medical record number'), system: naming(b, 'uhid'), value: p.uhid },
  ];
  for (const i of p.identifiers) {
    if (i.type === 'abha_number')
      identifier.push({ type: { text: 'ABHA number' }, system: ABHA_NUMBER_SYSTEM, value: i.value });
    else if (i.type === 'abha_address')
      identifier.push({ type: { text: 'ABHA address' }, system: ABHA_ADDRESS_SYSTEM, value: i.value });
    else {
      const t = IDENTIFIER_TYPES[i.type] ?? IDENTIFIER_TYPES.other!;
      identifier.push({
        type: t.code ? concept(V2_0203, t.code, t.display) : { text: t.display },
        system: naming(b, i.type),
        value: i.value,
      });
    }
  }
  return compact({
    resourceType: 'Patient',
    id: p.id,
    meta: meta('Patient', p.updatedAt),
    identifier,
    active: p.status === 'active',
    name: [{ text: p.name }],
    telecom: [
      ...(p.mobile ? [{ system: 'phone', value: p.mobile, use: 'mobile' }] : []),
      ...(p.email ? [{ system: 'email', value: p.email }] : []),
    ],
    gender: ['male', 'female', 'other'].includes(p.sex) ? p.sex : 'unknown',
    birthDate: p.birthDate ?? undefined,
    address: address(p.address),
    link: p.mergedIntoId ? [{ other: ref('Patient', p.mergedIntoId), type: 'replaced-by' }] : undefined,
  });
}

// ------------------------------------------------------------------------------------------------ Practitioner
export interface PractitionerFacts {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  registrationCouncil: string | null;
  registrationNumber: string | null;
  qualifications: string | null;
}
export function practitioner(b: FhirBase, p: PractitionerFacts): Fhir {
  return compact({
    resourceType: 'Practitioner',
    id: p.id,
    meta: meta('Practitioner'),
    identifier: p.registrationNumber
      ? [
          compact({
            type: concept(V2_0203, 'MD', 'Medical License number'),
            system: naming(b, 'medical-registration'),
            value: p.registrationNumber,
            assigner: p.registrationCouncil ? { display: p.registrationCouncil } : undefined,
          }),
        ]
      : undefined,
    name: [{ text: p.name }],
    telecom: [
      ...(p.phone ? [{ system: 'phone', value: p.phone }] : []),
      ...(p.email ? [{ system: 'email', value: p.email }] : []),
    ],
    qualification: p.qualifications ? [{ code: { text: p.qualifications } }] : undefined,
  });
}

// ------------------------------------------------------------------------------------------------ Organization
export interface OrganizationFacts extends AddressFacts {
  id: string;
  name: string;
  level: 'organization' | 'hospital' | 'branch' | 'payer';
  partOfId: string | null;
  hfrId?: string | null;
  phone: string | null;
  email: string | null;
  /** Payers: kind and participant code on the claims exchange. */
  payerKind?: string | null;
  nhcxCode?: string | null;
}
export function organization(b: FhirBase, o: OrganizationFacts): Fhir {
  const identifier = [
    ...(o.hfrId
      ? [{ type: concept(V2_0203, 'PRN', 'Provider number'), system: HFR_SYSTEM, value: o.hfrId }]
      : []),
    ...(o.nhcxCode ? [{ system: naming(b, 'nhcx-participant'), value: o.nhcxCode }] : []),
  ];
  const type =
    o.level === 'payer'
      ? {
          coding: [
            coding('http://terminology.hl7.org/CodeSystem/organization-type', 'ins', 'Insurance Company'),
          ],
        }
      : {
          coding: [
            coding('http://terminology.hl7.org/CodeSystem/organization-type', 'prov', 'Healthcare Provider'),
          ],
        };
  return compact({
    resourceType: 'Organization',
    id: o.id,
    meta: meta('Organization'),
    identifier,
    active: true,
    type: [type],
    name: o.name,
    telecom: [
      ...(o.phone ? [{ system: 'phone', value: o.phone }] : []),
      ...(o.email ? [{ system: 'email', value: o.email }] : []),
    ],
    address: address(o),
    partOf: o.partOfId ? ref('Organization', o.partOfId) : undefined,
  });
}

// ------------------------------------------------------------------------------------------------ Encounter
export interface EncounterFacts {
  id: string;
  number: string;
  type: string;
  status: string;
  patientId: string;
  doctorId: string | null;
  branchId: string;
  department: string | null;
  start: Date;
  end: Date | null;
  reason: string | null;
  dischargeType?: string | null;
}
const ENCOUNTER_STATUS: Record<string, string> = {
  arrived: 'arrived',
  in_progress: 'in-progress',
  on_hold: 'in-progress',
  finished: 'finished',
  cancelled: 'cancelled',
  entered_in_error: 'entered-in-error',
};
const ENCOUNTER_CLASS: Record<string, [string, string]> = {
  opd: ['AMB', 'ambulatory'],
  direct: ['AMB', 'ambulatory'],
  ipd: ['IMP', 'inpatient encounter'],
  emergency: ['EMER', 'emergency'],
};
export function encounter(b: FhirBase, e: EncounterFacts): Fhir {
  const [code, display] = ENCOUNTER_CLASS[e.type] ?? ENCOUNTER_CLASS.opd!;
  return compact({
    resourceType: 'Encounter',
    id: e.id,
    meta: meta('Encounter'),
    identifier: [{ system: naming(b, 'encounter'), value: e.number }],
    status: ENCOUNTER_STATUS[e.status] ?? 'unknown',
    class: coding('http://terminology.hl7.org/CodeSystem/v3-ActCode', code, display),
    subject: ref('Patient', e.patientId),
    participant: e.doctorId ? [{ individual: ref('Practitioner', e.doctorId) }] : undefined,
    period: compact({ start: iso(e.start), end: e.end ? iso(e.end) : undefined }),
    reasonCode: e.reason ? [{ text: e.reason }] : undefined,
    serviceType: e.department ? { text: e.department } : undefined,
    hospitalization: e.dischargeType ? { dischargeDisposition: { text: e.dischargeType } } : undefined,
    serviceProvider: ref('Organization', e.branchId),
  });
}

// ------------------------------------------------------------------------------------------------ Condition
export interface DiagnosisFacts {
  documentId: string;
  encounterId: string;
  patientId: string;
  recordedAt: Date;
  authorId: string;
  entries: {
    code: { system: string; code: string; display: string } | null;
    display: string;
    type: string;
    certainty: string;
    note: string | null;
  }[];
}
const codeSystemUrl = (b: FhirBase, system: string) => (system === 'icd10' ? ICD10 : localCodes(b, system));
export function conditions(b: FhirBase, d: DiagnosisFacts): Fhir[] {
  return d.entries.map((x, i) =>
    compact({
      resourceType: 'Condition',
      id: `${d.documentId}-${i + 1}`,
      meta: meta('Condition'),
      verificationStatus: concept(
        'http://terminology.hl7.org/CodeSystem/condition-ver-status',
        x.certainty,
        x.certainty[0]!.toUpperCase() + x.certainty.slice(1),
      ),
      category: [
        {
          coding: [
            coding(
              'http://terminology.hl7.org/CodeSystem/condition-category',
              'encounter-diagnosis',
              'Encounter Diagnosis',
            ),
          ],
          text: x.type === 'primary' ? 'Primary diagnosis' : 'Secondary diagnosis',
        },
      ],
      code: x.code
        ? { coding: [coding(codeSystemUrl(b, x.code.system), x.code.code, x.code.display)], text: x.display }
        : { text: x.display },
      subject: ref('Patient', d.patientId),
      encounter: ref('Encounter', d.encounterId),
      recordedDate: iso(d.recordedAt),
      recorder: ref('Practitioner', d.authorId),
      note: x.note ? [{ text: x.note }] : undefined,
    }),
  );
}

// ------------------------------------------------------------------------------------------------ AllergyIntolerance
export interface AllergyFacts {
  id: string;
  patientId: string;
  category: string;
  substance: string;
  reaction: string | null;
  severity: string | null;
  status: string;
  note: string | null;
  recordedAt: Date;
}
export function allergy(_b: FhirBase, a: AllergyFacts): Fhir {
  const error = a.status === 'entered_in_error';
  const notes = [a.note, !a.reaction && a.severity ? `Severity: ${a.severity}` : null].filter(Boolean);
  return compact({
    resourceType: 'AllergyIntolerance',
    id: a.id,
    meta: meta('AllergyIntolerance'),
    clinicalStatus: error
      ? undefined
      : concept(
          'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
          a.status,
          a.status === 'active' ? 'Active' : 'Inactive',
        ),
    verificationStatus: error
      ? concept(
          'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification',
          'entered-in-error',
          'Entered in Error',
        )
      : undefined,
    category: ['medication', 'food', 'environment'].includes(a.category) ? [a.category] : undefined,
    code: { text: a.substance },
    patient: ref('Patient', a.patientId),
    recordedDate: iso(a.recordedAt),
    reaction: a.reaction
      ? [compact({ manifestation: [{ text: a.reaction }], severity: a.severity ?? undefined })]
      : undefined,
    note: notes.length ? notes.map((text) => ({ text })) : undefined,
  });
}

// ------------------------------------------------------------------------------------------------ Observation: vitals
export interface VitalsFacts {
  documentId: string;
  encounterId: string;
  patientId: string;
  recordedAt: Date;
  authorId: string;
  amended: boolean;
  values: Partial<Record<string, number>>;
  note?: string | null;
}
/** LOINC codes and UCUM units of the FHIR vital-signs profiles for the platform's measurements. */
const VITAL_CODES: Record<
  string,
  { loinc: string; display: string; unit: string; ucum: string; lab?: boolean }
> = {
  temperatureC: { loinc: '8310-5', display: 'Body temperature', unit: '°C', ucum: 'Cel' },
  pulsePerMin: { loinc: '8867-4', display: 'Heart rate', unit: '/min', ucum: '/min' },
  respiratoryRatePerMin: { loinc: '9279-1', display: 'Respiratory rate', unit: '/min', ucum: '/min' },
  spo2Percent: {
    loinc: '59408-5',
    display: 'Oxygen saturation in Arterial blood by Pulse oximetry',
    unit: '%',
    ucum: '%',
  },
  heightCm: { loinc: '8302-2', display: 'Body height', unit: 'cm', ucum: 'cm' },
  weightKg: { loinc: '29463-7', display: 'Body weight', unit: 'kg', ucum: 'kg' },
  bloodGlucoseMgDl: {
    loinc: '2339-0',
    display: 'Glucose [Mass/volume] in Blood',
    unit: 'mg/dL',
    ucum: 'mg/dL',
    lab: true,
  },
};
const quantity = (value: number, unit: string, ucum: string) => ({ value, unit, system: UCUM, code: ucum });
const category = (code: string, display: string) => [
  { coding: [coding('http://terminology.hl7.org/CodeSystem/observation-category', code, display)] },
];
export function vitalObservations(_b: FhirBase, v: VitalsFacts): Fhir[] {
  const common = (key: string) => ({
    resourceType: 'Observation',
    id: `${v.documentId}-${key}`,
    meta: meta(null),
    status: v.amended ? 'amended' : 'final',
    subject: ref('Patient', v.patientId),
    encounter: ref('Encounter', v.encounterId),
    effectiveDateTime: iso(v.recordedAt),
    performer: [ref('Practitioner', v.authorId)],
    note: v.note ? [{ text: v.note }] : undefined,
  });
  const out: Fhir[] = [];
  for (const [key, c] of Object.entries(VITAL_CODES)) {
    const value = v.values[key];
    if (value === undefined) continue;
    out.push(
      compact({
        ...common(key),
        meta: meta(c.lab ? 'Observation' : 'ObservationVitalSigns'),
        category: c.lab ? category('laboratory', 'Laboratory') : category('vital-signs', 'Vital Signs'),
        code: concept(LOINC, c.loinc, c.display),
        valueQuantity: quantity(value, c.unit, c.ucum),
      }),
    );
  }
  const sys = v.values.systolicMmHg;
  const dia = v.values.diastolicMmHg;
  if (sys !== undefined && dia !== undefined)
    out.push(
      compact({
        ...common('bp'),
        meta: meta('ObservationVitalSigns'),
        category: category('vital-signs', 'Vital Signs'),
        code: concept(LOINC, '85354-9', 'Blood pressure panel with all children optional'),
        component: [
          {
            code: concept(LOINC, '8480-6', 'Systolic blood pressure'),
            valueQuantity: quantity(sys, 'mmHg', 'mm[Hg]'),
          },
          {
            code: concept(LOINC, '8462-4', 'Diastolic blood pressure'),
            valueQuantity: quantity(dia, 'mmHg', 'mm[Hg]'),
          },
        ],
      }),
    );
  return out;
}

// ------------------------------------------------------------------------------------------------ results
export interface ResultFacts {
  id: string;
  kind: 'lab' | 'radiology';
  orderNumber: string;
  serviceCode: string;
  serviceName: string;
  encounterId: string;
  patientId: string;
  branchId: string;
  corrected: boolean;
  effectiveAt: Date;
  issuedAt: Date;
  verifierId: string | null;
  studyInstanceUid?: string | null;
  content:
    | {
        kind: 'lab';
        values: {
          code: string;
          name: string;
          type: string;
          unit: string | null;
          value: number | string | null;
          display: string;
          range: string | null;
          flag: string | null;
          comment: string | null;
        }[];
        comment: string | null;
      }
    | {
        kind: 'radiology';
        sections: { key: string; label: string; text: string }[];
        impression: string;
        imageLink: string | null;
      };
}
const FLAGS: Record<string, [string, string]> = {
  low: ['L', 'Low'],
  high: ['H', 'High'],
  critical_low: ['LL', 'Critical low'],
  critical_high: ['HH', 'Critical high'],
  abnormal: ['A', 'Abnormal'],
};
/** A released lab or radiology result as a DiagnosticReport and, for lab results, one Observation per value. */
export function diagnosticReport(b: FhirBase, r: ResultFacts): { report: Fhir; observations: Fhir[] } {
  const status = r.corrected ? 'corrected' : 'final';
  const observations: Fhir[] = [];
  if (r.content.kind === 'lab')
    r.content.values.forEach((v, i) => {
      if (v.value === null) return;
      observations.push(
        compact({
          resourceType: 'Observation',
          id: `${r.id}-${i + 1}`,
          meta: meta('Observation'),
          status,
          category: category('laboratory', 'Laboratory'),
          code: { coding: [coding(localCodes(b, 'lab-parameter'), v.code, v.name)], text: v.name },
          subject: ref('Patient', r.patientId),
          encounter: ref('Encounter', r.encounterId),
          effectiveDateTime: iso(r.effectiveAt),
          issued: iso(r.issuedAt),
          performer: r.verifierId ? [ref('Practitioner', r.verifierId)] : undefined,
          valueQuantity:
            typeof v.value === 'number' ? compact({ value: v.value, unit: v.unit ?? undefined }) : undefined,
          valueString: typeof v.value === 'number' ? undefined : v.display,
          interpretation:
            v.flag && FLAGS[v.flag]
              ? [
                  concept(
                    'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation',
                    FLAGS[v.flag]![0],
                    FLAGS[v.flag]![1],
                  ),
                ]
              : undefined,
          referenceRange: v.range ? [{ text: v.range }] : undefined,
          note: v.comment ? [{ text: v.comment }] : undefined,
        }),
      );
    });
  const lab = r.content.kind === 'lab';
  const reportText =
    r.content.kind === 'radiology'
      ? [
          ...r.content.sections.map((s) => `${s.label}\n${s.text}`),
          `Impression\n${r.content.impression}`,
        ].join('\n\n')
      : null;
  const report = compact({
    resourceType: 'DiagnosticReport',
    id: r.id,
    meta: meta(lab ? 'DiagnosticReportLab' : 'DiagnosticReportImaging'),
    identifier: [
      { system: naming(b, 'order'), value: r.orderNumber },
      ...(r.studyInstanceUid ? [{ system: 'urn:dicom:uid', value: `urn:oid:${r.studyInstanceUid}` }] : []),
    ],
    status,
    category: [
      concept(
        'http://terminology.hl7.org/CodeSystem/v2-0074',
        lab ? 'LAB' : 'RAD',
        lab ? 'Laboratory' : 'Radiology',
      ),
    ],
    code: { coding: [coding(localCodes(b, 'service'), r.serviceCode, r.serviceName)], text: r.serviceName },
    subject: ref('Patient', r.patientId),
    encounter: ref('Encounter', r.encounterId),
    effectiveDateTime: iso(r.effectiveAt),
    issued: iso(r.issuedAt),
    performer: [ref('Organization', r.branchId)],
    resultsInterpreter: r.verifierId ? [ref('Practitioner', r.verifierId)] : undefined,
    result: observations.map((o) => ref('Observation', o.id!)),
    conclusion: r.content.kind === 'lab' ? (r.content.comment ?? undefined) : r.content.impression,
    presentedForm: reportText ? [textAttachment(r.serviceName, reportText)] : undefined,
  });
  return { report, observations };
}

// ------------------------------------------------------------------------------------------------ MedicationRequest
export interface PrescriptionFacts {
  documentId: string;
  number: string | null;
  encounterId: string;
  patientId: string;
  signedAt: Date;
  authorId: string;
  items: {
    genericName: string;
    brandName?: string;
    form?: string;
    strength?: string;
    route?: string;
    dose?: string;
    frequency?: string;
    timing?: string;
    duration?: { value: number; unit: string } | 'continue';
    quantity?: string;
    instructions?: string;
  }[];
}
const DURATION_UCUM: Record<string, string> = { days: 'd', weeks: 'wk', months: 'mo' };
export function medicationRequests(b: FhirBase, p: PrescriptionFacts): Fhir[] {
  return p.items.map((x, i) => {
    const name = [x.genericName, x.strength, x.form].filter(Boolean).join(' ');
    const duration =
      x.duration && x.duration !== 'continue' ? `for ${x.duration.value} ${x.duration.unit}` : x.duration;
    const text = [x.dose, x.frequency, x.timing?.replace(/_/g, ' '), duration].filter(Boolean).join(', ');
    return compact({
      resourceType: 'MedicationRequest',
      id: `${p.documentId}-${i + 1}`,
      meta: meta('MedicationRequest'),
      groupIdentifier: p.number ? { system: naming(b, 'prescription'), value: p.number } : undefined,
      status: 'active',
      intent: 'order',
      medicationCodeableConcept: { text: x.brandName ? `${name} (${x.brandName})` : name },
      subject: ref('Patient', p.patientId),
      encounter: ref('Encounter', p.encounterId),
      authoredOn: iso(p.signedAt),
      requester: ref('Practitioner', p.authorId),
      dosageInstruction: [
        compact({
          sequence: 1,
          text: text || undefined,
          additionalInstruction: x.instructions ? [{ text: x.instructions }] : undefined,
          route: x.route ? { text: x.route } : undefined,
        }),
      ],
      dispenseRequest:
        x.duration && x.duration !== 'continue'
          ? {
              expectedSupplyDuration: {
                value: x.duration.value,
                unit: x.duration.unit,
                system: UCUM,
                code: DURATION_UCUM[x.duration.unit],
              },
            }
          : undefined,
      note: x.quantity ? [{ text: `Quantity: ${x.quantity}` }] : undefined,
    });
  });
}

// ------------------------------------------------------------------------------------------------ DocumentReference
export interface ClinicalDocFacts {
  id: string;
  kind: string;
  title: string;
  encounterId: string;
  patientId: string;
  signedAt: Date;
  authorId: string;
  amended: boolean;
  /** The document's text, already rendered from its sections. */
  text: string;
}
/** LOINC document types for the platform's signed notes. */
const DOCUMENT_TYPES: Record<string, [string, string]> = {
  consultation_note: ['11488-4', 'Consult note'],
  progress_note: ['11506-3', 'Progress note'],
  discharge_summary: ['18842-5', 'Discharge summary'],
  operation_note: ['11504-8', 'Surgical operation note'],
  anaesthesia_record: ['11505-5', 'Physician procedure note'],
};
export function clinicalDocumentReference(_b: FhirBase, d: ClinicalDocFacts): Fhir {
  const t = DOCUMENT_TYPES[d.kind];
  return compact({
    resourceType: 'DocumentReference',
    id: d.id,
    meta: meta('DocumentReference'),
    status: 'current',
    docStatus: d.amended ? 'amended' : 'final',
    type: t ? concept(LOINC, t[0], t[1]) : { text: d.title },
    subject: ref('Patient', d.patientId),
    date: iso(d.signedAt),
    author: [ref('Practitioner', d.authorId)],
    description: d.title,
    content: [{ attachment: textAttachment(d.title, d.text) }],
    context: { encounter: [ref('Encounter', d.encounterId)] },
  });
}
export interface PatientFileFacts {
  id: string;
  patientId: string;
  category: string;
  title: string;
  date: string | null;
  contentType: string;
  size: number;
  url: string;
  createdAt: Date;
}
export function fileDocumentReference(_b: FhirBase, f: PatientFileFacts): Fhir {
  return compact({
    resourceType: 'DocumentReference',
    id: f.id,
    meta: meta('DocumentReference'),
    status: 'current',
    type: { text: f.category.replace(/_/g, ' ') },
    subject: ref('Patient', f.patientId),
    date: iso(f.createdAt),
    description: f.title,
    content: [
      {
        attachment: compact({
          contentType: f.contentType,
          url: f.url,
          size: f.size,
          title: f.title,
          creation: f.date ?? undefined,
        }),
      },
    ],
  });
}

// ------------------------------------------------------------------------------------------------ Coverage, Claim
export interface CoverageFacts {
  id: string;
  patientId: string;
  payerName: string;
  planName: string | null;
  policyNumber: string | null;
  memberId: string | null;
  validFrom: string | null;
  validTo: string | null;
  isActive: boolean;
  payerId?: string | null;
}
export function coverage(b: FhirBase, c: CoverageFacts): Fhir {
  return compact({
    resourceType: 'Coverage',
    id: c.id,
    meta: meta('Coverage'),
    identifier: c.policyNumber ? [{ system: naming(b, 'policy'), value: c.policyNumber }] : undefined,
    status: c.isActive ? 'active' : 'cancelled',
    subscriberId: c.memberId ?? undefined,
    beneficiary: ref('Patient', c.patientId),
    period:
      c.validFrom || c.validTo
        ? compact({ start: c.validFrom ?? undefined, end: c.validTo ?? undefined })
        : undefined,
    payor: [c.payerId ? ref('Organization', c.payerId, c.payerName) : { display: c.payerName }],
    class: c.planName
      ? [
          {
            type: concept('http://terminology.hl7.org/CodeSystem/coverage-class', 'plan', 'Plan'),
            value: c.planName,
          },
        ]
      : undefined,
  });
}
export interface ClaimFacts {
  id: string;
  number: string;
  use: 'claim' | 'preauthorization';
  status: string;
  inpatient: boolean;
  patientId: string;
  encounterId: string;
  branchId: string;
  coverageId: string;
  payerId: string;
  createdAt: Date;
  totalMinor: number;
  diagnoses: { code: { system: string; code: string; display: string } | null; display: string }[];
  items: { code: string; name: string; quantity: number; unitMinor: number; netMinor: number }[];
  /** Pre-authorization: what is planned and for how long. */
  treatment?: string | null;
  expectedDays?: number | null;
}
const CLAIM_STATUS: Record<string, string> = { draft: 'draft', cancelled: 'cancelled' };
export function claim(b: FhirBase, c: ClaimFacts): Fhir {
  return compact({
    resourceType: 'Claim',
    id: c.id,
    meta: meta('Claim'),
    identifier: [{ system: naming(b, c.use === 'claim' ? 'claim' : 'preauthorization'), value: c.number }],
    status: CLAIM_STATUS[c.status] ?? 'active',
    type: concept(
      'http://terminology.hl7.org/CodeSystem/claim-type',
      c.inpatient ? 'institutional' : 'professional',
      c.inpatient ? 'Institutional' : 'Professional',
    ),
    use: c.use,
    patient: ref('Patient', c.patientId),
    created: iso(c.createdAt),
    insurer: ref('Organization', c.payerId),
    provider: ref('Organization', c.branchId),
    priority: concept('http://terminology.hl7.org/CodeSystem/processpriority', 'normal', 'Normal'),
    insurance: [{ sequence: 1, focal: true, coverage: ref('Coverage', c.coverageId) }],
    diagnosis: c.diagnoses.map((d, i) => ({
      sequence: i + 1,
      diagnosisCodeableConcept: d.code
        ? { coding: [coding(codeSystemUrl(b, d.code.system), d.code.code, d.code.display)], text: d.display }
        : { text: d.display },
    })),
    item: c.items.map((x, i) => ({
      sequence: i + 1,
      productOrService: { coding: [coding(localCodes(b, 'service'), x.code, x.name)], text: x.name },
      quantity: { value: x.quantity },
      unitPrice: money(x.unitMinor),
      net: money(x.netMinor),
      encounter: [ref('Encounter', c.encounterId)],
    })),
    supportingInfo:
      c.use === 'preauthorization'
        ? [
            ...(c.treatment
              ? [{ sequence: 1, category: { text: 'Proposed treatment' }, valueString: c.treatment }]
              : []),
            ...(c.expectedDays
              ? [
                  {
                    sequence: c.treatment ? 2 : 1,
                    category: { text: 'Expected length of stay' },
                    valueQuantity: { value: c.expectedDays, unit: 'days', system: UCUM, code: 'd' },
                  },
                ]
              : []),
          ]
        : undefined,
    total: money(c.totalMinor),
  });
}

// ------------------------------------------------------------------------------------------------ bundles
export const fullUrl = (b: FhirBase, r: Fhir) => `${b.url}/${r.resourceType}/${r.id}`;
export function searchset(b: FhirBase, self: string, resources: Fhir[], id: string): Fhir {
  return {
    resourceType: 'Bundle',
    id,
    meta: { lastUpdated: new Date().toISOString() },
    type: 'searchset',
    total: resources.length,
    link: [{ relation: 'self', url: self }],
    entry: resources.map((resource) => ({
      fullUrl: fullUrl(b, resource),
      resource,
      search: { mode: 'match' },
    })),
  };
}

/** ABDM health information types and the NRCeS composition that carries each (SNOMED CT document types). */
export const HI_TYPE_DOCUMENTS: Record<string, { profile: string; code: string | null; display: string }> = {
  OPConsultation: { profile: 'OPConsultRecord', code: '371530004', display: 'Clinical consultation report' },
  Prescription: { profile: 'PrescriptionRecord', code: '440545006', display: 'Prescription record' },
  DiagnosticReport: {
    profile: 'DiagnosticReportRecord',
    code: '721981007',
    display: 'Diagnostic studies report',
  },
  DischargeSummary: { profile: 'DischargeSummaryRecord', code: '373942005', display: 'Discharge summary' },
  HealthDocumentRecord: { profile: 'HealthDocumentRecord', code: '419891008', display: 'Record artifact' },
  WellnessRecord: { profile: 'WellnessRecord', code: null, display: 'Wellness Record' },
  ImmunizationRecord: { profile: 'ImmunizationRecord', code: '41000179103', display: 'Immunization record' },
};
export interface DocumentSection {
  title: string;
  entries: Fhir[];
  text?: string;
}
/**
 * An NRCeS document bundle: a Composition of the given type for one visit, followed by every resource it refers to
 * (patient, author, custodian and the section entries).
 */
export function documentBundle(
  b: FhirBase,
  input: {
    id: string;
    hiType: string;
    title: string;
    date: Date;
    patient: Fhir;
    encounter: Fhir;
    authors: Fhir[];
    custodian: Fhir;
    sections: DocumentSection[];
  },
): Fhir {
  const doc = HI_TYPE_DOCUMENTS[input.hiType]!;
  const composition = compact({
    resourceType: 'Composition',
    id: input.id,
    meta: meta(doc.profile, input.date),
    identifier: { system: naming(b, 'composition'), value: input.id },
    status: 'final',
    type: doc.code ? concept(SNOMED, doc.code, doc.display) : { text: doc.display },
    subject: ref('Patient', input.patient.id!),
    encounter: ref('Encounter', input.encounter.id!),
    date: iso(input.date),
    author: input.authors.length
      ? input.authors.map((a) => ref(a.resourceType, a.id!))
      : [ref('Organization', input.custodian.id!)],
    title: input.title,
    custodian: ref('Organization', input.custodian.id!),
    section: input.sections
      .filter((s) => s.entries.length || s.text)
      .map((s) =>
        compact({
          title: s.title,
          entry: s.entries.map((e) => ref(e.resourceType, e.id!)),
          text: s.text
            ? {
                status: 'generated',
                div: `<div xmlns="http://www.w3.org/1999/xhtml">${escapeXml(s.text)}</div>`,
              }
            : undefined,
        }),
      ),
  });
  const seen = new Set<string>();
  const resources = [
    composition,
    input.patient,
    input.encounter,
    ...input.authors,
    input.custodian,
    ...input.sections.flatMap((s) => s.entries),
  ].filter((r) => {
    const key = `${r.resourceType}/${r.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    resourceType: 'Bundle',
    id: input.id,
    meta: meta('DocumentBundle', input.date),
    identifier: { system: naming(b, 'bundle'), value: input.id },
    type: 'document',
    timestamp: iso(input.date),
    entry: resources.map((resource) => ({ fullUrl: fullUrl(b, resource), resource })),
  };
}
const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br/>');

/** The CapabilityStatement of the read API. */
export function capabilityStatement(
  b: FhirBase,
  types: readonly string[],
  patientTypes: readonly string[],
): Fhir {
  return {
    resourceType: 'CapabilityStatement',
    status: 'active',
    date: '2026-12-19',
    kind: 'instance',
    fhirVersion: '4.0.1',
    format: ['application/fhir+json'],
    implementation: { description: 'Hospital management platform FHIR R4 read API', url: b.url },
    rest: [
      {
        mode: 'server',
        security: {
          description: 'Bearer token of a staff session; the same permissions as the application.',
        },
        resource: types.map((type) => ({
          type,
          interaction: [{ code: 'read' }, ...(patientTypes.includes(type) ? [{ code: 'search-type' }] : [])],
          ...(patientTypes.includes(type) ? { searchParam: [{ name: 'patient', type: 'reference' }] } : {}),
          ...(type === 'Patient'
            ? {
                operation: [
                  {
                    name: 'everything',
                    definition: 'http://hl7.org/fhir/OperationDefinition/Patient-everything',
                  },
                ],
              }
            : {}),
        })),
      },
    ],
  };
}
