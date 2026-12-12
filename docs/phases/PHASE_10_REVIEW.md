# Phase 10 – EMR & Clinical Assessment: Review Report

Date: 2026-12-12 · Reviewer: Claude · Scope: [PHASE_10_EMR.md](PHASE_10_EMR.md)

## 1. Result

Approved by the product owner on 2026-12-12, including the R10-14 deferral of sensitive record categories and
break-glass access to Phase 16.

**Ready for product-owner approval.** All acceptance criteria pass. R10-1 to R10-14 are implemented as written
(R10-14 is a deferral). Signed clinical records are never changed: corrections are amendments (a new version with a
reason, the earlier version kept), additions are addenda, and wrong records are marked entered in error by a second
person. No record is deleted. No clinical content is shipped: vital-sign ranges and templates come from the
organization (D-08, MD-11).

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries | Pass, 0 violations |
| Unit and integration tests | **301 passed** (API 250, contracts 42, permissions 6, UI 3) |
| New Phase 10 tests | Clinical rule unit tests (content hash, template answers), 9 clinical integration tests, isolation test covers the insert-only addenda, OPD completion with drafts |
| Browser end-to-end tests (Playwright) | **16 passed** (15 from Phases 04–09, 1 new) |
| OpenAPI | Regenerated: 244 paths (10 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-01 | Vitals | `clinical.e2e.test.ts` AC-01 (nurse records before the consultation, saved signed with a hash, BMI 25, no flags until ranges are set, then high temperature and systolic flags; empty, implausible, diastolic ≥ systolic, one blood-pressure value and unknown keys refused; reception 403, billing cannot read; °F setting returned) | Pass |
| AC-02 | Consultation note | AC-02 (another doctor 409, nurse 403, one note per visit `note_exists`, PATCH without `If-Match` 428 and with a stale one 412, only the author signs, SHA-256 stored, signed note not editable, database trigger refuses `UPDATE` and `DELETE` fails); empty note cannot be signed | Pass |
| AC-03 | Amend, addendum, discard | AC-03 (reason required, unchanged content refused, another doctor cannot amend, version 2 with reason and version 1 superseded and unchanged, the visit lists the current version only, addendum by another doctor, nurse 403, template draft discarded with a reason) | Pass |
| AC-04 | Template notes | AC-04 (draft template version refused, wrong option and out-of-range number reported per field, required answer needed to sign, signed once filled; title and version from the template) | Pass |
| AC-05 | Completion and visit end | AC-05 (`409 drafts_open` with the count, completed with a reason and the draft kept, no new documents after the visit, draft still signable; cancel keeps signed vitals; entered-in-error visit marks its vitals with the visit's reason) | Pass |
| AC-06 | Entered in error | AC-06 (nurse and doctor 403, reason required, Department Head marks it; the owner cannot mark their own record (`own_record`); the author corrects by amendment) | Pass |
| AC-07 | Attachments, chart, merge, timeline | AC-07 (upload linked to the visit, refused for another patient's visit; chart shows signed vitals and notes only, filter by kind, billing 403; merge registry includes `clinical_documents`; timeline shows signing) | Pass |
| AC-08 | Isolation and read-only | AC-08 (other organization 404; vitals and signing work with an expired subscription) | Pass |
| AC-09 | Browser test | `e2e/tests/phase10.spec.ts`: vitals with a flag from the organization's ranges and BMI → write, save and sign the note → amend with a reason → version history → template note signed, another left as a draft → attach an X-ray → completion asks for a reason → patient Clinical record (vitals over time, signed notes, version history) → timeline | Pass |

Screens captured during the browser run: [`phase10-screens/`](phase10-screens/) (record vitals, consultation
draft, version history, template note, documented visit, completion with a draft, patient clinical record).

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0008_clinical_documents.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.8. One row per version, partial unique indexes for the current version and the one consultation note, two final-status triggers, insert-only addenda, check constraints for signatures, reasons and versions, no `DELETE` grants |
| Clinical module | `ClinicalDocumentsService` (vitals, notes, template notes, sign, discard, amend, addenda, entered in error, chart); `domain/rules.ts` (canonical JSON and SHA-256, template answer checks); reads visits and templates through `ClinicalSource` (no dependency on the OPD or masters modules) |
| OPD hooks | Completion refuses open drafts without a reason (R10-8); cancel, entered in error and the day-end job pass the visit's end to the clinical module (R10-10) |
| Patients | Documents can be linked to a visit (`encounterId`) |
| Web | Visit page: Vitals (record in °C or °F, BMI, flags, correct, entered in error), Consultation note (complaints, sections, save draft, sign, discard, amend, addenda, version history), Template notes (picker of published templates, form from the definition), Attachments; Complete dialog asks for a reason when notes are unsigned; patient Clinical record tab; timeline labels |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §17 |
| Settings | `clinical.temperatureUnit`, `clinical.vitalRanges` (organization, hospital or branch) |

## 4. Issues found during implementation and review

| # | Severity | Issue | Fix |
|---|---|---|---|
| F-01 | High | Entered in error checked only the permission, so the owner (who holds every permission) could void their own record, against R10-9's second-person rule. | Refused with `409 own_record`; the button is hidden on one's own records; tested. |
| F-02 | Medium | The patient chart showed only a version badge; scope item 9 asks for each document's versions. | Version history on the chart; covered by the browser test. |
| F-03 | Low | The isolation test would try to `UPDATE` the new insert-only addenda table, which has no `UPDATE` grant. | Listed with the other insert-only tables. |

## 5. Known limitations (accepted for this phase)

| Item | Plan |
|---|---|
| Sensitive record categories and break-glass access (catalog H) | Phase 16 security work (R10-14). Access follows the Phase 07 patient rules and every read is audited. |
| A doctor working alone cannot mark their own signed record entered in error | They amend it; a record on the wrong patient goes with the visit when the desk marks the visit entered in error. A second person is required by R10-9. |
| Diagnoses, prescriptions and printed notes | Phase 11. |
| Vitals trend is a table | A chart can follow with the Phase 16 analytics work. |
| Version history shows temperatures in °C | The visit and chart views use the organization's unit. |

## 6. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| D-11 | Plan prices and final limits | Enter in the admin console; no code change needed. |
| R10-14 | Break-glass and sensitive categories deferred to Phase 16 | Accept the deferral; no organization data is restricted beyond role access until then. |
