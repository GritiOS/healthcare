# Phase 12 – Laboratory & Radiology

Status: **Done** (approved 2026-12-12) · Date: 2026-12-12 · Roadmap row 12 · Modules: K (Laboratory), L (Radiology); Order
service extended with processing statuses (ADJ-09); result versioning; charge posting unchanged from Phase 11

## 1. Objective

Take the investigation orders placed in Phase 11 through the department: for the laboratory, from sample collection
to a verified, released report; for radiology, from scheduling on a modality to a report finalized by a radiologist.
Results are versioned like clinical documents: a released result is never changed, a correction is a new version with
a reason and the earlier values stay visible. Released reports are read on the visit and the patient record, printed
as PDFs and emailed to the patient.

## 2. Decisions

| # | Decision |
|---|---|
| — | Phase 11 approved 2026-12-12 (P11-1 stays open). Routine choices follow the recommended option (product-owner instruction). |
| — | No clinical content is shipped (D-08, MD-11): test parameters, units, reference ranges, critical limits, delta limits and report templates are entered by the organization. The product computes flags only from those numbers. |
| P12-1 | **Open (legal):** PCPNDT Form F for obstetric ultrasound. Not built until the legal requirements are validated (catalog L). Organizations doing obstetric ultrasound keep the statutory register outside the product. |

Recommended options taken (routine):

| # | Choice |
|---|---|
| R12-1 | New **diagnostics** module (K and L). Orders stay in the orders module; diagnostics moves them through processing statuses using the orders module's public interface. |
| R12-2 | **Investigation definitions** per lab or radiology service, versioned like clinical templates (draft → published → retired, published versions never change). Lab: parameters (numeric, text or choice) with unit, decimals, reference ranges by sex and age, critical low/high, delta-check percentage, choices; method and container. Radiology: preparation instructions, exam duration and report sections with optional default text. A service without a published definition is processed with one free-text "Result" parameter carrying the service's unit and reference text (Phase 06 fields). Results store the definition version used. |
| R12-3 | Order statuses (PATIENT_WORKFLOW §2.4): lab *ordered → collected → received → in progress → resulted → reported*, with *rejected* (back to collection); radiology *ordered → scheduled → in progress → resulted → reported*. *Corrected* is shown from the result version, not as an order status. Procedure orders keep *ordered / cancelled* (procedures and OT are Phase 14–15). |
| R12-4 | **Specimens**: collecting selects the patient's pending lab orders; one specimen per sample type is created with a number (`numbering.specimen`) and labels are printed as a PDF with a Code 128 barcode (specimen number, UHID, patient name, sample type, time). Receipt (accession) and rejection with a reason act on the specimen and all its orders; a rejected specimen is kept and the orders go back to collection. |
| R12-5 | **Results**: one current result per order. Entering saves a draft (order *in progress*); submitting marks it entered (order *resulted*); verification by a holder of `lab_result:verify` finalizes and releases it (order *reported*). Verified and released are one step (no separate release queue). A user may verify their own entry unless `lab.allowSelfVerification` is off (default on, for one-person labs; audited either way). |
| R12-6 | **Flags**: each numeric value is compared with the range that matches the patient's sex and age on the collection date: *low*, *high*, *critical low*, *critical high*. **Delta check**: when the parameter defines a percentage and the patient has an earlier released value of the same parameter, a larger change is flagged *delta*. Flags are record comparisons, not interpretation. |
| R12-7 | **Critical results**: on release the advising doctor is emailed a notice with the order number and a link only (no values, no patient name; PHI rule), when `lab.criticalNotify` is on (default). The visit and the doctor's Results list show critical results until a clinician acknowledges them; acknowledgement is recorded. |
| R12-8 | **Correction**: a released result is corrected by starting a new version with a reason (holders of `lab:process` for lab, `radiology_report:write` for radiology); the released version stays current until the new version is verified, then becomes superseded. Both versions remain readable; reports print "Corrected report" with the reason. |
| R12-9 | **Outsourced tests** (external integrations, manual): after collection a lab order can be marked sent out to a named external laboratory; its result is entered from the external report and the external PDF is attached. Without the laboratory module (Starter add-on scope, SUBSCRIPTION_MATRIX), the desk can still attach an external report to an order; processing screens need `feature.module.laboratory` / `feature.module.radiology` through the entitlement service. |
| R12-10 | **Attachments**: files on an order (external reports, images, scanned films) are stored as patient documents (Phase 07, categories *lab_report* and *imaging*, counted against storage) and linked to the order. Radiology results can carry an image-viewer link (PACS) — HTTPS only. Analyzer, HL7/ASTM, DICOM and PACS interfaces are Phase 16 (roadmap row 16, integration gateway). |
| R12-11 | **Modalities**: branch master of rooms or machines (code, name, type, slot length). Scheduling books an order on a modality at a time; overlapping bookings on one modality are refused; the patient is emailed the time and preparation instructions when they have an email and have not opted out. |
| R12-12 | **Reports**: PDF per order and a combined visit lab report (all released lab results of the visit), rendered from the released version (never stored): letterhead, patient, visit, order and specimen numbers, collection, receipt and report times, values with unit, range and flags (lab) or sections and impression (radiology), entered by and verified by, footer `report.footerNote`. Superseded versions print with a "replaced" banner. Email to the patient as for prescriptions (R11-12). |
| R12-13 | Turnaround: an order is *due* at order time plus the service's turnaround hours (Phase 06); worklists show overdue orders. |
| R12-14 | Cancelling (Phase 11) is allowed until a specimen is received or an exam started (statuses ordered, scheduled, collected, rejected). Ending a visit (cancel, entered in error, day-end) cancels only its orders that have not started; started orders continue. |
| R12-15 | Direct (walk-in) laboratory patients without a visit wait for Phase 13 billing of standalone bills; until then the desk creates a visit (as today). |
| R12-16 | Two new role templates from ROLE_PERMISSION_MATRIX §3: **Pathologist** (lab verification) and **Radiology Technician**. Branch Admin gains `result:view` and `radiology:schedule` so it can still grant the Receptionist role (a role can only be granted by a holder of all its permissions). |
| R12-17 | **Read-only subscription** (expired, unpaid, suspended): work already in the department can be finished, so patients get their reports: receive and reject specimens, enter, submit and verify results, start exams, write and finalize reports, acknowledge critical results. New work is refused: collection, scheduling, send-out, definitions, modalities and email sharing. |
| R12-18 | The critical-result notice is also sent when the released result has already been superseded by a correction by the time the notice is processed: the doctor still has to look at the result history. |
| R12-19 | `feature.module.laboratory` and `feature.module.radiology` default to **enabled** at platform level (migration 0010), so existing organizations keep processing orders; plans and organization overrides can turn them off (for example the Starter basic add-on). Prices and limits remain D-11. |
| R12-20 | Definitions are **organization-wide** (one per service, like the service master): any holder of `investigation_definition:edit` can edit them, whatever the scope of the grant. Modalities are per branch and follow the branch scope. |

## 3. Scope

1. **Investigation definitions**: create a draft for a lab or radiology service, edit, publish, retire; list versions.
2. **Modalities**: create, edit, deactivate per branch.
3. **Lab worklist**: orders to collect, specimens to receive, in the lab (in process and awaiting verification),
   reported; filters by branch, date, status and search; overdue.
4. **Collection** (specimens, labels PDF), **receipt**, **rejection**, **send out**.
5. **Result entry** from the definition with live flags; submit; **verify**; **correct** (new version).
6. **Radiology worklist**: schedule (modality, time), start exam, write report from the template sections, finalize,
   correct; image-viewer link.
7. **Attachments** on orders (upload, list, download).
8. **Critical results**: notice to the advising doctor; acknowledgement.
9. **Reports**: order PDF, visit lab report PDF, email to the patient.
10. **Read**: results on the visit page and the patient record (Results tab with earlier values), timeline events;
    merge moves specimens and results.
11. **Web**: Laboratory and Radiology pages, an Investigations setup page (definitions and modalities), Results on
    the visit and the patient record, critical results on the doctor's "My patients" page, order files.

## 4. Rules

| # | Rule |
|---|---|
| LB-01 | Only lab orders are collected; only collected specimens are received or rejected; rejection needs a reason. |
| LB-02 | Results are entered only on received (or sent-out) orders; values are checked against the definition (type, choices, decimals). |
| LB-03 | Only holders of `lab_result:verify` release lab results; self-verification follows `lab.allowSelfVerification`. |
| LB-04 | A released result is never changed; a correction is a new version with a reason; the old version stays readable. |
| RD-01 | Only radiology orders are scheduled; a modality cannot hold two overlapping bookings. |
| RD-02 | Radiology reports are written and finalized only by holders of `radiology_report:write` (Radiologist). |
| RS-01 | Only released results are visible outside the department (visit, patient record, PDF, email). |
| RS-02 | Critical results notify the advising doctor without PHI in the message and stay flagged until acknowledged. |
| DF-01 | Published definitions never change; results keep the definition version they used. |
| AT-01 | Attachments are patient documents: immutable, type-checked, counted against storage, marked entered in error rather than deleted. |

## 5. Permissions

| Permission | Meaning | Default roles |
|---|---|---|
| `investigation_definition:edit` | Create and publish lab and radiology definitions; manage modalities | Department Head, Pathologist, Radiologist |
| `specimen:collect` | Collect samples and print labels | Nurse, Lab Technician, Pathologist |
| `lab:process` | Receive and reject specimens, send out, enter results, start corrections | Lab Technician, Pathologist |
| `lab_result:verify` | Verify and release lab results | Pathologist |
| `radiology:schedule` | Schedule radiology orders on modalities | Branch Admin, Receptionist, Radiologist, Radiology Technician |
| `radiology:perform` | Start exams, attach images | Radiologist, Radiology Technician |
| `radiology_report:write` | Write, finalize and correct radiology reports | Radiologist |
| `result:view` | Read, print and email released results; acknowledge critical results (clinicians) | Branch Admin, Department Head, Receptionist, Doctor, Nurse, Lab Technician, Radiologist, Pathologist, Radiology Technician |

Acknowledging a critical result additionally needs `clinical_document:view` (clinicians). Owner and Hospital Admin
hold all keys. Pathologist and Radiology Technician also get the read keys their department needs (`patient:view`,
`encounter:view`, `order:view`, `patient_document:create`).

## 6. Settings

| Key | Default | Meaning |
|---|---|---|
| `lab.allowSelfVerification` | `true` | The person who entered a result may verify it |
| `lab.criticalNotify` | `true` | Email the advising doctor when a critical result is released |
| `report.footerNote` | empty | Text printed at the foot of lab and radiology reports |
| `numbering.specimen` | `{BRANCH}/SP/{YY}{MM}/{SEQ:6}` | Specimen numbers |

## 7. Acceptance criteria

| # | Criterion |
|---|---|
| AC-01 | Definitions: draft, publish (the previous version is retired automatically), published unchangeable; lab parameters validated; radiology sections. |
| AC-02 | Collection and accession: specimens per sample type numbered, labels PDF, receipt, rejection with reason back to collection, recollection; cancel refused after receipt; visit end cancels only unstarted orders. |
| AC-03 | Results: draft, submit, flags (high, low, critical by sex and age range), delta check, verification (self-verification setting, permission), release; free-text fallback without a definition. |
| AC-04 | Correction: new version with reason; old stays current until verified; superseded readable; report shows corrected. |
| AC-05 | Critical: email notice without PHI to the advising doctor; acknowledgement. |
| AC-06 | Radiology: modality, scheduling with overlap refused and patient email, start, report from template, finalize only by radiologist, image link, correction. |
| AC-07 | Outsourced and attachments: send out, external PDF attached, Starter without lab module can attach but not process (entitlement). |
| AC-08 | Reports: order and visit PDFs, superseded banner, email share, only released results visible to doctors and desk. |
| AC-09 | Permissions, isolation, read-only subscription, merge, timeline. |
| AC-10 | Browser test: CBC ordered → collected with label → received → results with a critical value → verified → doctor sees critical and acknowledges → PDF; X-ray scheduled → report → finalized. |
