# Phase 14B – Nursing and inpatient medication: Review Report

Date: 2026-12-13 · Design: [PHASE_14_IPD_NURSING.md](PHASE_14_IPD_NURSING.md) §8–§10 · Previous part:
[PHASE_14A_REVIEW.md](PHASE_14A_REVIEW.md)

## 1. Result

Part 14B is complete and ready for product-owner review. All acceptance criteria AC-B1 to AC-B8 pass. Part 14C
(emergency and medical records) follows after approval.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries | Pass, 0 violations |
| Unit and integration tests | **451 passed (API 368, contracts 74, permissions 6, UI 3)** |
| New Phase 14B tests | 8 dose-schedule rule unit tests, 19 integration tests (`nursing.e2e.test.ts`); isolation checks cover the three new insert-only tables; the 14A tests pin clearances to summary and billing |
| Browser end-to-end tests (Playwright) | **22 passed (21 from Phases 04–14A, 1 new)** |
| OpenAPI | Regenerated: 391 paths (18 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-B1 | Medication orders and schedule | Frequency master only for `master:edit` (nurse `403`), times sorted and de-duplicated, duplicate code `409`, times of a frequency in use cannot change (`409`); a set of three orders (scheduled with duration, as-needed with indication, free-text medicine); a start before admission refused; change = stop + replacement with the reason; stopping twice `409`; nurses cannot order | Pass |
| AC-B2 | MAR outcomes, PRN, late flag | Due doses computed in the hospital time zone over 1–7 days; given with dose and supplied batch (another batch `422`), held, refused and omitted need a reason; a second entry for one dose `409`; future times and times before admission refused; an entry past `nursing.lateEntryMinutes` is flagged with its minutes late; as-needed doses only when given; entered in error once, then the dose is recorded again | Pass |
| AC-B3 | Ward supply, charge and return | Queue of admissions with units to supply; issue from a store first-expiry-first, numbered `…/WS/…`, stock `ward_issue`, one medicine charge per line at MRP with GST inside; short stock `422`; return of part of a line cancels the charge and charges the units kept, stock `ward_return`; return beyond the units kept `422`; return after billing `409` | Pass |
| AC-B4 | Nursing notes, I/O balance, handover | Intake and output with route checks and the daily balance; assessment, care plan and notes (the audit log keeps the kind, not the text); entries marked in error leave the balance; ward handovers by shift; tables refuse updates and deletes | Pass |
| AC-B5 | Station board | The ward's patients with overdue and upcoming doses and samples to collect; doses leave the board when recorded | Pass |
| AC-B6 | Nursing and pharmacy clearances | Nursing pending with an unrecorded due dose or no handover since admission; pharmacy pending after an issue until the pharmacist clears it, reset by a new issue; completion refused while pending (`409 clearances_pending`); completion stops active orders; cancelling an admission with medicines ordered refused | Pass |
| AC-B7 | Permissions, isolation, entitlement, read-only | Department-scoped nurses of another department are refused; nurses cannot edit frequencies, order or supply; `feature.module.pharmacy` off refuses ward supply while charting continues; in a read-only state ordering, recording, charting, supply and handover still work; orders and supplies are registered for patient merge; another tenant sees nothing (`404`) | Pass |
| AC-B8 | Browser test | `e2e/tests/phase14b.spec.ts`: frequency added on Ward set-up → medicine ordered on the inpatient chart → ward supply list, 5 issued, 1 returned → due dose recorded with the batch → intake 600 ml and output 450 ml (balance 150) → nursing assessment → handover on the nursing station → discharge initiated: nursing cleared, pharmacy pending → pharmacy clearance given → bill paid → all four cleared → discharge completed, the order shows Stopped. Screens in [phase14b-screens](phase14b-screens/) | Pass |

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0014_nursing.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.14; new trigger function `app.allow_once` for rows that may change once (stop, entered in error) |
| IPD module | `MedicationService` (frequencies, orders, MAR, open doses), `WardSupplyService` (queue, FEFO issue with medicine charges, returns, pharmacy clearance), `NursingService` (intake and output, notes, handovers, station board, nursing clearance), `AdmissionAccess` (shared admission and ward access, actual-time checks); three controllers |
| Billing | Charge origin `medicine` (no service, a medicine and its price); `cancelSystem` for charges cancelled by a return; revenue share skips them |
| Inventory | Movement kinds `ward_issue` and `ward_return` |
| Contracts | `nursing.ts`; settings, numbering, charge, movement and IPD schemas extended |
| Web | Inpatient chart: Medication orders and MAR (order, change, stop, record, mark in error), Ward medicines (issue, return, pharmacy clearance), Intake and output, Nursing notes; Nursing station page (board and handovers); Ward supply page (queue); frequencies on Ward set-up |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §23 |
| Settings | `nursing.lateEntryMinutes` (60), `numbering.ward_supply`; `ipd.dischargeClearances` now defaults to all four — 58 keys |

## 4. Issues found during implementation and review

| # | Issue | Resolution |
|---|---|---|
| 1 | Due doses are computed from the frequency's times, so editing a frequency in use would have moved the schedule of existing orders, recorded doses included. | The times of a frequency used by an order cannot change (`409`); it is deactivated and a new one added (found in review). |
| 2 | The new default clearances (nursing and pharmacy) made the 14A tests stop at discharge. | The 14A integration test and browser test set `ipd.dischargeClearances` to summary and billing. |
| 3 | The isolation test treated the new insert-only tables as updatable. | Added to its insert-only list. |
| 4 | Charges without a service broke the bill and revenue-share views. | The web shows the medicine description; revenue share skips them. |
| 5 | The browser test's order start was truncated to the minute by the date-time field, landing before admission. | The start is set one minute after admission (the API rule is right). |
| 6 | After completing a discharge, the inpatient chart still showed the medicine order as active until reloaded. | Discharge refreshes the medication orders and MAR (found by the browser test). |
| 7 | The browser test looked for a 24-hour dose time; the screen shows the browser's clock format. | The test matches the dialog by medicine. |
| 8 | The station board first missed a night dose of an order changed the same day. | The replacement's dose is shown; the test checks it. |

## 5. Choices taken (recommended options)

- Medication frequencies are an organization master (`master:edit`); due doses are computed, not stored.
- Orders are never edited: a change stops the order and writes a replacement linked to it; an order set is several
  orders saved together (no separate signing step).
- Late entries use `nursing.lateEntryMinutes` (default 60) and are kept, flagged with the minutes late.
- Ward supply is charged at MRP, tax inclusive, one charge per supply line; returns only while that charge is
  unbilled. Bill lines from these charges carry no batch, so a credit note on them does not return stock.
- Nursing clearance: no due dose unrecorded and a handover for the ward since admission.
- The station board is computed; there is no task table (tasks are completed by recording the dose or the sample).
- Orders stop automatically at discharge; an admission with medicines ordered cannot be cancelled.
- Care writes (orders, MAR, charting, supply, handovers) work in read-only subscription states.

**Deviations from the design**

| # | Design | Built | Why |
|---|---|---|---|
| R14-23 | Assessment and care plan as Phase 10 template notes; vitals chart view | Free-text nursing notes of kind assessment or care plan; vitals use the Phase 10 vitals as they are | No nursing templates exist and the product ships no clinical content; a chart view can follow |
| R14-25 | Pharmacy clearance: no issued medicine awaiting return | The pharmacist gives the clearance after reconciling (met when nothing was supplied; reset by a new issue) | The system cannot know which unused medicines remain on the ward |
| R14-26 | Nursing Supervisor with transfers within the ward | Nursing plus bed housekeeping, no `admission:manage` | That permission also admits, discharges and cancels; a hospital can grant it |

## 6. Open decisions

| # | Decision | Owner |
|---|---|---|
| P14-4 | Trial plan bed limit (see 14A). | Product owner (pricing) |
| P14-1 · P14-3 | Death certificate forms; consent and DAMA wording. | Product owner (legal) |
| P14-2 | Medico-legal case forms (14C). | Product owner (legal) |
| P13-1 · P13-2 | GST formats; statutory drug registers (ward issues of scheduled drugs included). | Product owner (tax, legal) |
| P11-1 · P12-1 | Schedule X and narcotics refused; PCPNDT Form F not built. | Product owner (legal) |
| D-15 | SMS/WhatsApp provider. | Product owner |

## 7. Next

Part 14C – emergency and medical records ([PHASE_14_IPD_NURSING.md](PHASE_14_IPD_NURSING.md) §11–§13), after
approval.
