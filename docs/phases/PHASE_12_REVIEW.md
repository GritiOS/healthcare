# Phase 12 – Laboratory & Radiology: Review Report

Date: 2026-12-12 · Reviewer: Claude · Scope: [PHASE_12_LABORATORY_RADIOLOGY.md](PHASE_12_LABORATORY_RADIOLOGY.md)

## 1. Result

Approved by the product owner on 2026-12-12. P12-1 stays open as a legal item: PCPNDT Form F is not built.

All acceptance criteria pass. R12-1 to R12-16 are implemented as written; four
clarifications found during implementation are recorded in the phase document as R12-17 to R12-20 (read-only
behaviour, critical notice after a correction, module entitlement defaults, organization-wide definitions). One
decision stays open: **P12-1**, PCPNDT Form F for obstetric ultrasound (legal); it is not built.

Released results follow the clinical-record rules: never changed, corrected by a new version with a reason, the
earlier version kept readable and printed with a "replaced" banner, no record deleted. No clinical content is shipped:
parameters, units, reference ranges, critical and delta limits and report sections all come from the organization
(D-08, MD-11). Flags are comparisons with those numbers, not interpretation. The critical-result email carries only
the order number and a link, never patient details or values.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries | Pass, 0 violations |
| Unit and integration tests | **350 passed (API 283, contracts 58, permissions 6, UI 3)** |
| New Phase 12 tests | Range selection, flag, delta and definition unit tests (contracts), Code 128 unit test, 11 integration tests (`diagnostics.e2e.test.ts`), schema drift check covers the new tables |
| Browser end-to-end tests (Playwright) | **18 passed (17 from Phases 04–11, 1 new)** |
| OpenAPI | Regenerated: 289 paths (34 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-01 | Definitions | `diagnostics.e2e.test.ts` AC-01 (draft from the fallback; invalid parameters 422 with field paths; second draft `409 draft_exists`; publish; a published version cannot be edited; a new version copies it and publishing retires the old one; radiology sections; kind mismatch 422; receptionist 403) | Pass |
| AC-02 | Collection and accession | AC-02 (two tests with different sample types give two specimens, numbered `…/SP/…`; nurse collects, receptionist 403; collecting again 422; label PDF; receipt (nurse 403); rejection with a reason returns the orders to collection and recollection gives a new specimen; cancel after receipt `409 order_in_process`; a cancelled visit cancels only orders not started) | Pass |
| AC-03 | Results, flags, verification | AC-03 (draft, value checks, flags by sex and age range, critical, choice abnormal; submit; verify releases; `409 self_verification` with the setting off; technician cannot verify; free-text fallback; delta check against the previous released value) | Pass |
| AC-04 | Correction | AC-04 (reason required; the released version stays current while the correction is in work; verifying supersedes it; both readable; PDF banner) | Pass |
| AC-05 | Critical results | AC-05 (one email to the advising doctor with the order number and a link, no name or values; listed under the doctor's critical results; receptionist 403; acknowledgement recorded; `409 already_acknowledged`) | Pass |
| AC-06 | Radiology | AC-06 (modality with duplicate code refused; booking emails the patient with the preparation; overlap `409 slot_taken`; start; report from the sections; http image link 422; only the radiologist finalizes; correction) | Pass |
| AC-07 | Outsourced and attachments | AC-07 (send-out after receipt; external PDF attached as a `lab_report` patient document; with the laboratory module turned off processing is `403 entitlement_required` while attaching still works) | Pass |
| AC-08 | Reports and sharing | AC-08 (unreleased result: no PDF (409) and not in the visit's results; result and visit report PDFs with `no-store`; billing 403; email share queued and sent once with the PDF attached; patient results list) | Pass |
| AC-09 | Permissions, isolation, read-only, merge, timeline | AC-09 (other organization 404; read-only subscription: receipt, entry, verification and acknowledgement work, collection and scheduling refused; merge registry includes the new tables; timeline shows the specimen) | Pass |
| AC-10 | Browser test | `e2e/tests/phase12.spec.ts`: published CBC definition and a new modality on the setup page → urgent CBC collected with a label PDF → received → critical haemoglobin and high leucocyte count flagged live → submitted → verified → the doctor acknowledges the critical result on "My patients" → visit Results card and lab report PDF → X-ray booked on the modality → exam started → report written and finalized → patient Results tab | Pass |

Screens: [`phase12-screens/`](phase12-screens/) (definitions list and definition, lab worklist, result entry with
flags, verified result, critical results, visit results, radiology booking and report, patient results).

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0010_laboratory_radiology.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.10 |
| Diagnostics module (new) | `DefinitionsService` (versions, publish), `ModalitiesService`, `ProcessingService` (worklists, collection, labels, receipt, rejection, send-out, scheduling with an advisory lock, exam start), `ResultsService` (form, entry, flags, delta, submit, release with content hash, correction, critical notice, acknowledgement), `ReportsService` (result and visit PDFs, email), `AttachmentsService`; notification templates `radiology.scheduled`, `result.critical`, `result.shared`; merge and timeline registration |
| Orders module | Processing statuses and columns, due time from turnaround hours, optimistic `advance` used by diagnostics, cancel only before processing, visit end cancels only orders not started |
| Contracts | `diagnostics.ts`: definitions, worklists, specimens, results, and the shared functions `pickRange`, `labFlag`, `deltaCheck` used by both the API and the result-entry screen |
| Platform | Code 128 barcodes and a 50 × 25 mm label page size in `PdfService` |
| Web | Laboratory and Radiology pages, result entry with live flags, Investigations setup (definitions editor, modalities), Results card on the visit, patient Results tab, critical results on "My patients", order files, order status badges, menu entries |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §19 |
| Settings | `numbering.specimen`, `lab.allowSelfVerification`, `lab.criticalNotify`, `report.footerNote` |

## 4. Issues found during implementation and review

| # | Severity | Issue | Fix |
|---|---|---|---|
| F-01 | High | A correction verified before the critical-result notice was processed made the notice skip the doctor, because the result was already superseded (caught by the integration test). | The notice is sent for final and superseded results (R12-18). |
| F-02 | Medium | `patient_documents` had no `(tenant_id, id)` unique index, so order attachments could not use a composite tenant key. | Added in migration 0010. |
| F-03 | Medium | The web hid every non-view action in read-only subscription states, although the API lets the department finish started work. | The four processing permissions are usable in read-only states; collection, scheduling, send-out and sharing stay hidden (R12-17). |
| F-04 | Low | Lab orders with a saved draft (status *in progress*) did not appear in any laboratory tab. | "In the lab" lists received, in-progress and resulted orders. |
| F-05 | Low | A receptionist acknowledging a critical result received 404 instead of 403. | 403 `permission_denied` for people who can see the result but are not clinicians. |
| F-06 | Low | Barcodes had no quiet zone, which some scanners need. | Ten-module quiet zones on both sides. |

## 5. Known limitations (accepted for this phase)

| Item | Plan |
|---|---|
| PCPNDT Form F for obstetric ultrasound is not built | Until P12-1 is decided (legal). Keep the statutory register outside the product. |
| Analyzer, HL7/ASTM, DICOM and PACS interfaces | Phase 16 integration gateway; an https image link and attachments are available now. |
| Walk-in lab patients need a visit | Standalone bills arrive in Phase 13 (R12-15). |
| With the default specimen number (19 characters) the barcode bars are about 0.5 pt wide on a 50 mm label | Checked visually only, not with a physical scanner; a shorter `numbering.specimen` format makes scanning more tolerant. Test with the clinic's scanner and label printer at the pilot. |
| Definitions are organization-wide | Any holder of `investigation_definition:edit` can change any service's definition; branch-specific definitions can follow if customers need them (R12-20). |
| Reports print in English | As prescriptions (R11-11). |
| Sharing by email only | SMS and WhatsApp wait for the provider decision (D-15). |

## 6. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| P12-1 | PCPNDT Form F for obstetric ultrasound | Keep it out until a legal review confirms the form, retention and reporting requirements. |
| P11-1 | E-prescribing Schedule X and narcotic medicines | Keep them refused until a legal review. |
| D-11 | Plan prices and final limits; whether the laboratory and radiology modules are part of Starter | The modules are enabled by default at platform level (R12-19); turn them off per plan in the admin console if Starter should only attach external reports. |
