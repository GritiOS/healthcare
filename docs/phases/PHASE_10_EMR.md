# Phase 10 – EMR & Clinical Assessment

Status: **In review** · Date: 2026-12-12 · Roadmap row 10 · Modules: G (Clinical Assessment), H (EMR, chart
view), Clinical document versioning (draft / final / amend) and e-sign (finalization)

## 1. Objective

Let the visit's doctor document the consultation: chief complaints, history of present illness, examination,
assessment, treatment plan and follow-up notes; let nurses and doctors record vitals; let doctors fill structured
forms from the organization's published clinical templates (Phase 06); attach files to the visit. Notes are drafts
until the author signs them. Signed documents are never changed: corrections are amendments (a new version with a
reason, the old one kept), additions are addenda, and records made for the wrong patient are marked entered in error.
The patient chart shows vitals and signed documents across visits. Diagnosis and prescription are Phase 11.

## 2. Decisions

| # | Decision |
|---|---|
| — | Phase 09 approved 2026-12-12. Routine choices follow the recommended option (product-owner instruction). |
| — | No clinical content is shipped: no normal ranges, scores or specialty templates (D-08, MD-11). Ranges and templates are supplied by the organization. |

Recommended options taken (routine):

| # | Choice |
|---|---|
| R10-1 | One **clinical document** store for every kind (vitals, consultation note, template note), each row one version. Phase 11 (diagnosis, prescription) and Phase 14 (nursing) add kinds to it. |
| R10-2 | Histories, allergies and current medications stay in the Phase 07 **clinical summary** (patient-level, already editable with audit). The workspace shows it and asks for the allergy status when it is unknown; it is not copied into notes. |
| R10-3 | Vitals: temperature, pulse, respiratory rate, blood pressure, SpO₂, height, weight, blood glucose (random); BMI is calculated, not stored. Values are checked only for physical plausibility. Out-of-range flags appear only where the organization has entered ranges (`clinical.vitalRanges`); none are shipped. Temperature is stored in °C and shown in °C or °F (`clinical.temperatureUnit`). |
| R10-4 | Vitals are saved signed (a measurement has no draft); a wrong value is corrected by amendment. Notes and template forms start as drafts. |
| R10-5 | **E-sign** = the signed-in author finalizes the document. The signature records the author, time and a SHA-256 hash of the content. No second password prompt: staff sign in with a password and, where required, MFA (Phase 04). |
| R10-6 | Only the author edits, signs, discards or amends a document. Consultation notes and template forms are written by the visit's doctor; vitals by anyone with `vitals:record` at the branch. Any clinician with `clinical_document:write` at the branch can add an addendum to a signed document. |
| R10-7 | New documents only while the visit is open (arrived, in progress or on hold). After the visit is finished: amendments and addenda. Vitals can be recorded from arrival (pre-consult by the nurse). |
| R10-8 | Completing a visit with unsigned drafts needs a reason (the drafts stay drafts, the reason is audited) — PATIENT_WORKFLOW §2.2 completion rule. |
| R10-9 | Marking a signed document entered in error needs a reason and a second person: holders of `clinical_document:void` (Department Head, Hospital Admin, Owner), not the author alone. |
| R10-10 | A visit marked entered in error takes its documents with it (same reason); a cancelled visit discards its drafts and keeps signed vitals. |
| R10-11 | Drafts are shown to the care team labelled **Draft**; the chart (other visits) shows signed documents only. |
| R10-12 | Attachments use the Phase 07 patient documents service with an optional link to the visit. |
| R10-13 | Visit status does not change when vitals are recorded (no separate *triaged* status); the worklist shows that vitals were taken. |
| R10-14 | Sensitive record categories and break-glass access (catalog H) need the restricted-category policy first; they are deferred to the security work in Phase 16. Access to clinical documents follows the Phase 07 patient visibility rules and is audited. |

## 3. Scope

1. **Clinical documents** (`app.clinical_documents`): kind, visit, patient, hospital, branch, author, recorded time,
   title, content (JSON validated per kind), template version (template notes), status draft → final → superseded,
   draft → discarded, final → entered in error; version number, logical document id, previous version, amendment
   reason, signature (time, signer, content hash). Final, superseded, discarded and entered-in-error rows cannot be
   edited (database trigger).
2. **Addenda** (`app.clinical_addenda`): text added to a signed version by a clinician; insert-only.
3. **Vitals**: record, list per visit, trend per patient; BMI; flags from organization ranges.
4. **Consultation note**: one per visit; chief complaints (text with duration), history of present illness,
   examination, assessment, treatment plan, follow-up notes. Save draft, sign, discard, amend, addendum.
5. **Template notes**: any number per visit from a published template version; answers validated against the
   definition (required fields, types, number limits, list options); the template version is stored with the note.
6. **Visit completion**: refused with `409 drafts_open` while drafts exist unless a reason is given (R10-8).
7. **Visit end**: cancel discards drafts; entered in error marks every document entered in error (R10-10).
8. **Attachments**: upload to the visit; listed on the workspace.
9. **Patient chart**: Clinical tab with the vitals trend and signed documents across visits; each document shows its
   versions and addenda.
10. **Merge and timeline**: documents move with patient merges and appear on the timeline.

## 4. Rules

| # | Rule |
|---|---|
| CD-01 | A document version is edited only while it is a draft and only by its author (optimistic locking with `If-Match`). |
| CD-02 | Signing stores the signer, the time and the SHA-256 of the canonical content. A signed version is never updated except to be superseded or marked entered in error. |
| CD-03 | An amendment creates the next version (signed at once) with a reason; the previous version becomes *superseded* and stays readable. |
| CD-04 | A visit has at most one current consultation note. |
| CD-05 | Template notes reference a **published** template version; values must satisfy its definition. |
| CD-06 | Vitals need at least one measurement; each value is within physical limits; diastolic below systolic. |
| CD-07 | Documents can be created only on open visits (R10-7); amendments and addenda on any signed document of a visit that is not entered in error. |
| CD-08 | Reading clinical documents needs `clinical_document:view` at the visit's branch and the Phase 07 visibility of the patient; opening a document or the chart is audited. |

## 5. Permissions

| Permission | Meaning | Default roles |
|---|---|---|
| `clinical_document:view` | Read vitals and clinical documents | Department Head, Doctor, Nurse |
| `vitals:record` | Record and amend own vitals | Doctor, Nurse |
| `clinical_document:write` | Write, sign, discard and amend own notes and template forms; add addenda | Doctor |
| `clinical_document:void` | Mark signed documents entered in error | Department Head |

Owner and Hospital Admin hold all of them.

## 6. Settings

| Key | Default | Meaning |
|---|---|---|
| `clinical.temperatureUnit` | `C` | Entry and display unit for temperature (`C` or `F`); stored in °C |
| `clinical.vitalRanges` | `{}` | Organization-supplied ranges per vital (`low`, `high`) used only for flags; none shipped |

## 7. Acceptance criteria

| # | Criterion |
|---|---|
| AC-01 | Vitals: nurse and doctor record, plausibility and blood-pressure checks, BMI, flags only from configured ranges, temperature unit, trend. |
| AC-02 | Consultation note: one per visit, only the visit's doctor writes; draft edit with `If-Match`, sign with hash, signed row immutable in the database. |
| AC-03 | Amend creates version 2 with reason and supersedes version 1; addendum by another doctor; discard draft with reason. |
| AC-04 | Template note validated against a published version; draft templates refused. |
| AC-05 | Completion refused with drafts unless a reason is given; cancel discards drafts; entered-in-error visit marks its documents. |
| AC-06 | Entered in error needs `clinical_document:void`; the author alone is refused. |
| AC-07 | Attachments linked to the visit; patient chart lists signed documents and vitals across visits; merge moves documents; timeline entries. |
| AC-08 | Permissions (billing and reception cannot read), tenant isolation, read-only subscription keeps documentation working. |
| AC-09 | Browser test: vitals with a flag from the organization's ranges → doctor writes and signs the note → amends it → template note signed and another left as a draft → attachment → completion asks for a reason → patient chart shows the signed notes with both versions. |
