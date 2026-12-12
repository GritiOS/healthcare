# Phase 11 – Diagnosis & Prescription: Review Report

Date: 2026-12-12 · Reviewer: Claude · Scope: [PHASE_11_DIAGNOSIS_PRESCRIPTION.md](PHASE_11_DIAGNOSIS_PRESCRIPTION.md)

## 1. Result

Approved by the product owner on 2026-12-12. P11-1 stays open as a legal item: Schedule X and narcotic medicines
remain refused on electronic prescriptions until a legal review.

**Ready for product-owner approval.** All acceptance criteria pass. R11-1 to R11-14 are implemented as written, with
the two clarifications recorded in the phase document (R11-8: orders also on completed visits; R11-14: clinicians and
pharmacists read prescriptions through `prescription:view`). One decision stays open: **P11-1**, the legal rules for
e-prescribing Schedule X and narcotic medicines; until it is decided those medicines are refused on electronic
prescriptions and must be written by hand.

Signed prescriptions and diagnoses follow the Phase 10 rules: never edited, corrected by amendment (the prescription
keeps its number), no record deleted. No clinical content is shipped: diagnosis codes, terms, medicines, doses and
sets all come from the organization or the doctor (D-08, MD-11). Alerts are record matches, not clinical advice.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries | Pass, 0 violations |
| Unit and integration tests | **317 passed (API 261, contracts 47, permissions 6, UI 3)** |
| New Phase 11 tests | Prescription rule unit tests (allergy, controlled, duplicate, unknown status, diagnosis rules), 8 integration tests (`prescription.e2e.test.ts`), isolation test covers the new tables |
| Browser end-to-end tests (Playwright) | **17 passed (16 from Phases 04–10, 1 new)** |
| OpenAPI | Regenerated: 255 paths (11 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-01 | Diagnosis | `prescription.e2e.test.ts` AC-01 (unknown code 422; code from a published version stored with system, version and display; list term; free text with note; second diagnosis `diagnosis_exists`; no primary `422 primary`; stored form accepted on edit; `diagnosis.codingRequired` refuses free text per entry; amend to version 2) | Pass |
| AC-02 | Prescription | AC-02 (invalid line 422; allergy alert by name and medicine, duplicate warning; `prescription_exists`; narcotic medicine alert and `422 controlled`; `409 allergy_alert` then signed with a reason stored in `allergyOverride`; number `…/RX/…`; amendment keeps the number and the override); unregistered prescriber `409 registration_missing`; unknown allergy status warns; empty prescription 422 | Pass |
| AC-03 | Orders | AC-03 (consultation service `422 not_orderable`; lab order `…/LAB/…` charged ₹350 at the tariff; radiology `…/OR/…` not priced; one `order` charge on the visit; desk order advised by the visit's doctor; billing reads but cannot order; cancel needs a reason and cancels the charge; billed order `409 order_billed`; patient list); a cancelled visit cancels its orders | Pass |
| AC-04 | Doctor sets | AC-04 (prescription and order sets; duplicate name; non-orderable service 422; another doctor sees none and gets 404; update with `If-Match`; receptionist 403) | Pass |
| AC-05 | PDF | AC-05/06 (draft 409; pharmacist downloads `application/pdf`, `no-store`; receptionist 403; a diagnosis has no prescription PDF; superseded version prints on A5; bill and receipt PDFs). Rendered samples: [`phase11-screens/7-prescription-pdf.png`](phase11-screens/7-prescription-pdf.png), [`8-bill-pdf.png`](phase11-screens/8-bill-pdf.png) | Pass |
| AC-06 | Email share | AC-05/06 (receptionist 403; superseded version 409; queued with a masked address; the worker sends one email with the PDF attached and the number in the text; opted-out patient `409 opted_out`; no email `409 no_email`) | Pass |
| AC-07 | Permissions, isolation, read-only, merge, timeline | AC-07 (pharmacist reads the visit's and patient's prescriptions but not the clinical record; receptionist 403; other organization 404 on orders, PDF, cancel and sets; orders refused with an expired subscription while diagnosis signing and printing work; merge registry includes `service_orders`; timeline shows orders and signing) | Pass |
| AC-08 | Browser test | `e2e/tests/phase11.spec.ts`: diagnosis from the organization's list → prescription from a personal set plus a medicine matching the allergy → alert → sign with a reason → numbered → Print / PDF opens → email queued → urgent CBC order charged ₹400 → complete → patient Prescriptions and Orders tabs → timeline | Pass |

Screens: [`phase11-screens/`](phase11-screens/) (diagnosis, prescription allergy alert, signed prescription, order
dialog, visit orders, patient orders, prescription PDF, bill PDF).

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0009_diagnosis_prescription.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.9 |
| Clinical module | Diagnosis and prescription content checks, alerts on drafts (`domain/prescription.ts`), signing checks (controlled, prescriber registration, allergy reason) and numbering; `PrescriptionsService` (pharmacy reads, PDF, email sharing, notification template `prescription.shared`) |
| Orders module (new) | `OrdersService` (create, cancel, lists, visit-end hook) charging through the Charge service; `DoctorSetsService`; merge registration |
| Billing | Charge origin `order`, order charge cancellation; `BillPrintService` (bill and receipt PDFs) |
| Platform | `PdfService` (PDFKit, DejaVu Sans fonts with the ₹ sign, A4/A5, tables, banners, page numbers); email attachments in the mail and notification services |
| OPD | Cancelled, entered-in-error and unseen visits cancel their orders |
| Web | Diagnosis and Prescription cards (list, code or free text; medicine list or typed lines; alerts; allergy-reason dialog; personal sets), Investigations card, Print / PDF and Email buttons, patient Prescriptions and Orders tabs, pharmacist view of the visit's prescription, bill and receipt PDF buttons, timeline labels |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §18 |
| Settings | `numbering.service_order`, `diagnosis.codingRequired`, `prescription.showDiagnosis`, `print.paperSize`, `print.footerNote` |

## 4. Issues found during implementation and review

| # | Severity | Issue | Fix |
|---|---|---|---|
| F-01 | High | Giving receptionists `order:create` meant Branch Admins no longer held every Receptionist permission, so they could not grant the role (escalation guard; caught by the RBAC test). | Branch Admin gained `order:view` and `order:create`; matrix updated. |
| F-02 | Medium | The diagnosis editor lost the "list term" or "code" choice until a value was picked (caught by the browser test). | The editor keeps the chosen source as an editor-only field that is never sent. |
| F-03 | Low | PDFs printed times in a fixed Indian time zone. | Times use the branch's `general.timeZone`; calendar dates print without a shift. |
| F-04 | Low | Clinicians read prescriptions through two permissions, which made the pharmacy endpoints inconsistent. | `prescription:view` granted to Department Head, Doctor and Nurse; R11-14 updated. |
| F-05 | Low | The field-encryption unit test (Phase 04) failed about once in many runs: it tampered with the last base64 character, whose low bits can be ignored when decoding. | The test changes a character in the middle. |

## 5. Known limitations (accepted for this phase)

| Item | Plan |
|---|---|
| Schedule X and narcotic medicines cannot be e-prescribed | Until P11-1 is decided (legal). |
| Printed prescriptions are in English | R11-11; regional languages later with font review. |
| Sharing by email only | SMS and WhatsApp wait for the provider decision (D-15). |
| Allergy checks match the same medicine or the allergy's substance in the medicine's name | No drug-interaction or class data is shipped (D-08); a licensed drug database can be added later. |
| Orders have no processing status | Phase 12 adds sample collection, results and reports. |
| The PDF shows the first 16 characters of the content hash | The full hash is on the version history screen. |

## 6. Decisions needed

| # | Decision | Recommendation |
|---|---|---|
| P11-1 | E-prescribing Schedule X and narcotic medicines | Keep them refused until a legal review confirms the requirements (for example special forms, quantities and record-keeping). |
| D-11 | Plan prices and final limits | Enter in the admin console; no code change needed. |
