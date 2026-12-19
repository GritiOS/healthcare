# Phase 16D – Interoperability: Review Report

Date: 2026-12-19 · Design: [PHASE_16_ENTERPRISE_INTEGRATIONS.md](PHASE_16_ENTERPRISE_INTEGRATIONS.md) §8 · Previous
part: [PHASE_16C_REVIEW.md](PHASE_16C_REVIEW.md) (approved)

## 1. Result

**Complete; approved under the product owner's standing approval of 2026-12-18** to complete the roadmap through
Phase 16. Every acceptance criterion passes (§2) against local stand-ins built from each system's published interface.
ABDM, NHCX and the image archive still need a check in their sandboxes before use (§4.3); national systems stay
switched off in production until certification and onboarding (P16-3, P16-4). No bug in earlier work was found
([bug register](../BUG_REGISTER.md)).

Checks run on 2026-12-19:

| Check | Result |
|---|---|
| Formatting (`prettier --check .`) | Pass |
| Build | Pass |
| Type-check | Pass (build and type-check: 13 tasks) |
| Lint (9 tasks; module boundaries) | Pass, no violations |
| Unit and integration tests | **645 passed**, 1 skipped (API 545 in 59 files, contracts 91, permissions 6, UI 3). The skipped test needs a local S3 storage server and is not related to this part. |
| OpenAPI | Regenerated: 608 paths, 34 new |
| Browser tests | **All 31 passed**, `phase16d.spec.ts` included |

Tests ran against PostgreSQL 16 (CI uses 17).

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-D1 | FHIR read and export | `/api/fhir/r4`: `metadata`, `{type}/{id}`, `{type}?patient=` and `Patient/{id}/$everything` for Patient, Practitioner, Organization, Encounter, Condition, AllergyIntolerance, Observation (vital signs with LOINC codes, lab values), DiagnosticReport, MedicationRequest, DocumentReference, Claim and Coverage, with the NRCeS profiles named in `meta.profile`. Scoped like the application: each record is checked against its visit's scope and its own view permission, sensitive records stay out unless the caller may read them (16B), archived patients need a declared reason, only signed documents and verified results leave, and every read is logged as `patient.fhir_read`. Tests: `interop.e2e.test.ts` AC-D1 (3), including what a receptionist does and does not get. Browser: the FHIR export downloaded from the patient record. | **Pass** |
| AC-D2 | ABDM linking and sharing in the sandbox | ABHA number and address (patient identifiers since Phase 05) verified against the card or with an ABDM OTP (profile differences shown); a care context per visit with signed records, linked through the gateway (HIP-initiated linking); consent artefacts notified to us; health information shared only under a granted, unexpired consent for the visits, types and dates it lists (IO-01), as NRCeS document bundles encrypted with the ABDM (Fidelius) scheme; every share and refusal logged. HIU: consent requests by staff, artefacts fetched when granted, records received, decrypted and shown read-only, erased when the consent ends. Tests: AC-D2 (6) against a gateway stand-in; encryption unit tests (4), including agreement with an independent Weierstrass implementation and the standard curve constants. Browser: ABHA checked, visit linked, a consented share seen in the ABDM log. | **Pass** (stand-in) |
| AC-D3 | Laboratory interface | Analyzers per branch with a code map; HL7 v2 ORU^R01 messages (MLLP framing accepted) matched to the sample by barcode and to the order's parameters by the map; values entered for verification and never verified by the interface (IO-02); a message taken once by its control id; ACK with AA, AE or AR; ORM^O01 work lists of the samples waiting; middleware may post with an API key (`lab_results:write`), its results staying drafts for the laboratory to hand over. Tests: AC-D3 (6) and HL7 unit tests (5). Browser: analyzer set up and results uploaded on screen. | **Pass** |
| AC-D4 | Image links | The organization's DICOMweb archive (vault, connection test, https and public addresses only); a radiology order finds its study by accession number (QIDO-RS) and opens it in the archive's viewer, which replaces the free image link; the study UID appears on the FHIR DiagnosticReport. Tests: AC-D4 (1). Browser: the X-ray finds its study and opens the viewer. | **Pass** (stand-in) |
| AC-D5 | Claim bundles | Claim and pre-authorization bundles (NRCeS claim profile, `collection`) with Claim, Patient, Coverage, Encounter and the provider and payer organizations; submission through the HCX protocol (JWE with RSA-OAEP-256 and A256GCM to the payer's certificate from the participant registry); the payer's answer recorded from its ClaimResponse. Payers carry their NHCX participant code. Tests: AC-D5 (1), decrypting the submission as the payer and answering it. Browser: a pre-authorization sent through the exchange. | **Pass** (stand-in) |
| AC-D6 | Permissions, isolation, entitlement | New permissions `abdm:view` (Owner, Admin, Medical Records Officer, Privacy Officer) and `abdm:request` (Owner, Admin, Doctor); the rest uses existing permissions (patient, result, lab, radiology and insurance). Another organization sees nothing and cannot use the bridge; ABDM needs `feature.module.abdm`, the laboratory interface `feature.module.laboratory`, image links `feature.module.radiology`, the exchange `feature.module.insurance`. Tests: AC-D6 (1); the isolation test covers the new tables. | **Pass** |
| AC-D7 | Browser test | `e2e/tests/phase16d.spec.ts`: analyzer and HL7 upload → image archive and ABDM connected and tested → X-ray study linked → ABHA checked and visit linked → FHIR export → consented share in the ABDM log → pre-authorization sent through NHCX. Screens in [phase16d-screens](phase16d-screens/). | **Pass** |

## 3. What was built

- **Module** `modules/interop`: `FhirSource` and `FhirService` (mappers in `domain/fhir.ts`), `LabInterfaceService`
  (`domain/hl7.ts`), `ImagingService`, `AbdmService` with `AbdmRecords` (document bundles per visit and HI type) and
  the encryption in `domain/abdm-crypto.ts`, `NhcxService`; calls to ABDM, ABHA, DICOMweb and NHCX in
  `domain/gateways.ts`, with all their paths kept together so sandbox certification can correct them in one place.
- **Other modules**: the credentials vault takes the `dicomweb`, `abdm` and `nhcx` connections and connection tests
  registered by other modules; API scope `lab_results:write`; the clinical module shares its sensitive-record policy,
  the diagnostics module its result service; payers carry an NHCX participant code; the JSON body limit is 10 MB.
- **Database**: migration `0024_interop`; permissions `abdm:view` and `abdm:request`; entitlement
  `feature.module.abdm` (on by default, switched off until the organization connects).
- **Screens**: Lab analyzers (code maps, HL7 upload with what was skipped and why, message log, work list); ABDM (consents
  and the sharing log); an ABDM tab on the patient (ABHA verification, linked visits, records from other providers);
  FHIR export on the patient; the archive's viewer on radiology reports; the exchange card on pre-authorizations and
  claims; image archive, ABDM and NHCX forms on Integrations; the NHCX code on payers.

## 4. Findings

### 4.1 Bugs in earlier work

None found. The Phase 15A browser test selected the payer form's "Code" field by a partial label; with the new "NHCX
participant code" field it matched two fields, so it now selects by the exact label. This was a test selector, not a
product bug.

### 4.2 Decided while building

- ABHA numbers and addresses stay patient identifiers (Phase 05); 16D adds how each was verified instead of new fields.
- A care context is a visit (OPD, diagnostics, admission or emergency) with signed records; its reference is the visit
  number, and its HI types follow the records it holds.
- The consent artefact is the authority for ABDM sharing (IO-01): the patient's consent is not narrowed by staff
  permissions or the sensitive-record policy, which govern staff access.
- Results posted by analyzer middleware stay drafts, because an entered result needs a member of staff as the person
  who entered it; staff uploads are handed over for verification at once.
- Lab parameters and services keep the organization's own codes in FHIR (no LOINC mapping is shipped: no clinical
  content is invented); vital signs use the LOINC codes of the FHIR vital-signs profiles.

### 4.3 Limits and residual risks

- **Not yet tried against the real systems.** ABDM (gateway v3 and ABHA v3), NHCX and DICOMweb are built from their
  published interfaces and tested with local stand-ins. Before use they need sandbox checks: ABDM paths and payloads,
  the key encoding of the encryption (the maths is checked against an independent implementation and the standard
  curve constants), the NRCeS profiles with a FHIR validator, and the HCX headers and registry lookup at onboarding.
- **ABDM security.** Gateway callbacks are accepted by the facility's secret bridge address; the gateway's signed
  token and the consent artefact's signature are not verified yet.
- **ABDM scope.** User-initiated linking (discovery from the patient's app) is not built. Records are shared within the
  gateway's callback request; large records should move to a background job. Expired received records are erased on
  every read and when a revocation or expiry arrives; a scheduled daily erase is not wired.
- **Laboratory.** No MLLP listener (HTTPS upload and middleware only); work lists are downloaded, not pushed to the
  machine; quality-control messages are not handled.
- **Image archive.** The archive must be reachable from the cloud over https; images open in the archive's viewer
  (no retrieval in the application).
- **FHIR.** Staff sessions only (no API-key access); errors are problem details, not OperationOutcome.
- **Exchange.** Only the `on_submit` answer is handled; status checks, queries and communications are not built.

## 5. Choices taken while building

Recorded in the design's *Part D – implementation notes*.

## 6. Open decisions

P16-3 (ABDM sandbox registration and certification) and P16-4 (NHCX onboarding) stay open: the integrations are built
and stay switched off until an organization saves its credentials, and in production until certified.

## 7. Next

Part 16E: operations integrations (accounting export with TDS, bank payment files, biometric device push, barcode
scanning, discharge summary sharing).
