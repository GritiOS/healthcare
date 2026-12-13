# Phase 14A – Wards, beds and IPD: Review Report

Date: 2026-12-13 · Design: [PHASE_14_IPD_NURSING.md](PHASE_14_IPD_NURSING.md) · Previous phase:
[PHASE_13B_REVIEW.md](PHASE_13B_REVIEW.md)

## 1. Result

Part 14A is complete and ready for product-owner review. All acceptance criteria AC-A1 to AC-A9 pass. Parts 14B
(nursing) and 14C (emergency and medical records) follow after approval.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries | Pass, 0 violations |
| Unit and integration tests | **422 passed (API 341, contracts 72, permissions 6, UI 3)** — the full run gave 339 API tests; the two read-only and merge tests added after it pass on their own (16/16 in `ipd.e2e.test.ts`) |
| New Phase 14A tests | 7 bed-day and length-of-stay rule unit tests, 16 integration tests (`ipd.e2e.test.ts`); isolation checks cover the two insert-only tables |
| Browser end-to-end tests (Playwright) | **21 passed (20 from Phases 04–13B, 1 new)** |
| OpenAPI | Regenerated: 373 paths (30 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-A1 | Bed categories with tariffs, wards, beds; bed limit; block and unblock; bed board | `ipd.e2e.test.ts`: categories only with a `bed` service (`422` otherwise) and `master:edit`; wards and beds only for `ward:manage`, duplicate codes `409`; `limit.beds` 0 refuses a bed (`409 limit_exceeded`), 5 allows five and refuses the sixth; blocking with a reason and unblocking; board counts by status and lists the wards | Pass |
| AC-A2 | Admission request → admission with deposit and bed; one open admission; wristband and form | Doctor's request on an OPD visit (a second one `409`); admission from the request numbered `…/IP/…`, request closed, bed reserved; a second admission of the same patient `409 admission_open`; deposit balance on the admission; admission form, wristband and discharge-summary PDFs, audited | Pass |
| AC-A3 | Transfers with history; bed states | Receive (reserved → occupied); bed transfer (old bed to cleaning, new reserved), doctor and department transfers with reasons; events and stays listed | Pass |
| AC-A4 | Bed-day charges | Admission day and complete days charged at the category held at midnight, described per day, billed; posting twice adds nothing; no bed, no charge; the discharge day only after `ipd.checkoutTime`; interim bill posts the days first | Pass |
| AC-A5 | Progress notes, orders, discharge summary | Any doctor writes progress notes on the inpatient visit; progress notes refused on OPD visits; orders on the admission; discharge summary signed and amended as a new version | Pass |
| AC-A6 | Discharge and cancellation | Type details required (referral, DAMA acknowledgement, time of death); clearances pending until the summary is signed and the final bill paid, or the balance allowed as due by the Accountant; completion posts the final day, closes the stay, sends the bed to cleaning and ends the visit; revoke; cancellation refused after care or bills, otherwise frees the bed | Pass |
| AC-A7 | Reports | Census, movement (totals), occupancy and length of stay as JSON and CSV | Pass |
| AC-A8 | Permissions, isolation, entitlement, read-only, merge and timeline | A department-scoped nurse sees only the wards and admissions of their department (`404` otherwise); doctors cannot admit; `feature.module.ipd` off refuses every endpoint; in a read-only state admitting and ward set-up are refused while updating an admission works; admissions and requests move with a patient merge and appear on the timeline; insert-only tables have no update grant | Pass |
| AC-A9 | Browser test | `e2e/tests/phase14a.spec.ts`: ward set-up (category, ward, two beds) → the doctor advises admission → the receptionist takes a ₹1,000 deposit and admits to GW-1 → received in ward → transfer to GW-2, GW-1 cleaned on the bed board → signed progress note → dressing charged, interim bill paid from the deposit → discharge summary signed, discharge initiated (billing pending: the bed day is not yet charged) → final bill with the bed day paid → discharge completed → GW-2 cleaned → IPD reports. Screens in [phase14a-screens](phase14a-screens/) | Pass |

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0013_ipd.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.13 |
| IPD module | `WardsService` (categories, wards, beds, board, housekeeping, limit), `AdmissionsService` (requests, admission, transfers, discharge, clearances, cancellation, billing summary, bills), `BedChargesService` (bed days, idempotent, hourly worker job), `IpdPrintService` (admission form, wristband, discharge summary), `IpdReportsService` (four reports, CSV); controller with the entitlement check |
| OPD and clinical | Inpatient encounters (opened, re-assigned, finished and cancelled by the IPD module only; excluded from OPD lists and actions); progress notes and the discharge summary as clinical document kinds |
| Billing | Charge origin `bed` with a description; a bed charge without a tariff is refused |
| Contracts | `ipd.ts`; visit, charge and clinical schemas extended |
| Web | Bed board, Admissions (requests, admit dialog, inpatients), inpatient chart (admission, bed, timeline, billing, discharge, prints), Ward set-up, IPD reports; visit page: progress notes, discharge summary, "Advise admission", link to the chart |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §22 |
| Settings | `ipd.checkoutTime` (12:00), `ipd.dischargeClearances` (summary, billing); `numbering.admission` existed (Phase 06) — 56 keys |

## 4. Issues found during implementation and review

| # | Issue | Resolution |
|---|---|---|
| 1 | Right after discharge was initiated, the billing clearance showed "Cleared" although the final bed day was not yet charged, so completing the discharge was then refused. | The billing clearance counts the bed days the discharge would still charge (found by the browser test). |
| 2 | The web cancelled admission requests without the version the API requires. | The version is sent; the API docs list the requesting doctor as allowed to cancel. |
| 3 | Duplicate codes returned `422`; other masters return `409`. | `409 conflict`, code `duplicate`. |
| 4 | Unique-violation detection missed errors wrapped by the database layer. | The check unwraps the cause. |
| 5 | The visit page has no admission id, so it could not link to the chart. | `GET /admissions?encounterId=`. |
| 6 | The web would have hidden inpatient actions in read-only states although the API allows them. | `admission:manage`, `bed:housekeeping`, `discharge:initiate` and `discharge:allow_due` added to the read-only allow-list; the Admit button checks the read-only state itself. |
| 7 | The new read-only test first created its patient after switching to read-only, which the API rightly refused. | Patient created before the switch. |
| 8 | The isolation test treated the new insert-only tables as updatable. | Added to its insert-only list. |
| 9 | A literal byte-order mark in the CSV controller tripped the lint rule. | Written as an escape. |

## 5. Choices taken (recommended options)

- A bed given at admission or transfer is *reserved* until the ward receives the patient; bed charges count from the
  stay's start either way.
- Bed categories are an organization master edited with `master:edit`; their price is the tariff of a `bed`
  service, so branch prices and GST work as for every other service.
- The bed-day job runs hourly and posts only complete days (idempotent); bills and discharge post the rest.
- Inpatient bills are ordinary bills of the inpatient visit; payments, deposits, discounts and credit notes are those
  of Phase 13A.
- Any doctor may write progress notes and the discharge summary on an inpatient visit.
- Absconded and death discharges do not need the discharge summary to complete; it stays to be signed.
- The wristband uses the 50 × 25 mm label of specimen labels.
- Ward departments are optional; department-scoped staff see the wards of their department.
- The web shows times in the browser's time zone (as other pages without a branch schedule).

## 6. Open decisions

| # | Decision | Owner |
|---|---|---|
| P14-4 | The trial uses the Professional plan, whose bed limit is 0: a hospital on trial cannot add beds without a platform override. Recommended: hospital and enterprise sign-ups trial the Hospital plan. | Product owner (pricing) |
| P14-1 | Death records: time and cause are recorded; the Form 4/4A certificate and registrar reporting are not built. | Product owner (legal) |
| P14-3 | Admission consent and DAMA/LAMA wording: the product records that the hospital's own form was signed. | Product owner (legal) |
| P14-2 | Medico-legal case forms (14C). | Product owner (legal) |
| P13-1 · P13-2 | GST formats; statutory drug registers. | Product owner (tax, legal) |
| P11-1 · P12-1 | Schedule X and narcotics refused; PCPNDT Form F not built. | Product owner (legal) |
| D-11 | Plan defaults: `feature.module.ipd` is enabled by default like the other modules. | Product owner (pricing) |
| D-15 | SMS/WhatsApp provider. | Product owner |

## 7. Next

Part 14B – nursing and inpatient medication ([PHASE_14_IPD_NURSING.md](PHASE_14_IPD_NURSING.md) §8–§10), after
approval.
