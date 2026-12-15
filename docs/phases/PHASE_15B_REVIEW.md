# Phase 15B – Operation Theatre: Review Report

Date: 2026-12-13 · Design: [PHASE_15_HOSPITAL_OPERATIONS.md](PHASE_15_HOSPITAL_OPERATIONS.md) §7–§9 · Previous part:
[PHASE_15A_REVIEW.md](PHASE_15A_REVIEW.md) (approved 2026-12-13)

## 1. Result

Part 15B is complete; approved by the product owner on 2026-12-15. All acceptance criteria AC-B1 to AC-B8 pass. Part 15C
(stores, assets and support services) starts only after approval.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries | Pass, 0 violations (365 modules) |
| Unit and integration tests | **511 passed (API 424, contracts 78, permissions 6, UI 3)** |
| New Phase 15B tests | 24 integration tests (`ot.e2e.test.ts`); the isolation test covers the new insert-only `surgery_events`, `surgery_checklist`, `surgery_charges`, `ot_supply_lines` and `ot_supply_returns`; the RBAC test counts the new OT Coordinator template |
| Browser end-to-end tests (Playwright) | **25 passed (24 from Phases 04–15A, 1 new)** |
| OpenAPI | Regenerated: 458 paths (19 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-B1 | Theatres and checklist set-up | Theatres per branch with their charge; duplicate code `409`; users without `ot:configure` `403`; anaesthesia types and checklist items at organization scope, mandatory or optional, none shipped; package rules only on a service of kind `package` | Pass |
| AC-B2 | Request, booking, conflicts, reschedule and cancel | Request on an open visit by a surgeon; booking with theatre, surgeon and anaesthetist overlaps refused (`409 slot_taken` naming the clash, OT-02); doctor on approved leave `409 on_leave`; moving needs a reason; a change keeps the slot only if it still fits; OT day list; cancellation with a reason | Pass |
| AC-B3 | Checklist and consent gate | Each item recorded once by OT staff of the visit; start refused without consent or a mandatory item (OT-01), allowed with optional items open | Pass |
| AC-B4 | Times, notes and anaesthesia record | Times in order and not in the future; completion needs the out-of-theatre time and a signed operation note; one current operation note and anaesthesia record per surgery, amended by new version, never overwritten (OT-03) | Pass |
| AC-B5 | Consumables and implants | FEFO or a chosen batch; implant one at a time with its serial; charged to the visit at MRP; stock movements `ot_issue`; returns while unbilled (`ot_return`, charge replaced); cancellation refused while consumables are kept | Pass |
| AC-B6 | OT and package charges | Package charged once at its tariff; included services at zero up to the included quantity, the excess at tariff; without a package at tariff; completed surgery final | Pass |
| AC-B7 | Register, permissions, isolation, entitlement, read-only, merge | OT register JSON and CSV; roles per ROLE_PERMISSION_MATRIX §26; a nurse of another department `404`; another tenant `404`; read-only subscription: OT work continues, set-up refused; `feature.module.ot` off refuses the module (`403 entitlement-required`); patient merge moves surgeries and consumable issues | Pass |
| AC-B8 | Browser test | `e2e/tests/phase15b.spec.ts`: OT set-up (theatre, anaesthesia type, checklist) → surgery requested from the visit with the signed-in surgeon proposed → booked → start refused without consent → consent and mandatory item → started → times → operation note signed, anaesthesia record drafted → suture and clip implant (serial CLP-55821) issued → completed with theatre ₹8,000, procedure ₹30,000 and anaesthesia ₹5,000 → OT list. Screens in [phase15b-screens](phase15b-screens/) | Pass |

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0017_ot.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.17 |
| OT module (new) | `OtSetupService` (theatres, anaesthesia types, checklist, package rules), `SurgeriesService` (request, booking with clash and leave checks under advisory locks, checklist, consent, start, times, completion with charges, register), `OtSupplyService` and `OtSupplyView` (issues and returns); six controllers; tables registered for patient merge |
| Billing | Charge origin `ot`; package charges and included services at zero |
| Clinical | Document kinds `operation_note` and `anaesthesia_record` linked to the surgery |
| Inventory | Movements `ot_issue` and `ot_return` |
| Contracts | `ot.ts`; numbering `surgery` and `ot_supply` |
| Web | OT set-up, Operation theatre (day list by theatre, waiting to be booked, register with CSV), surgery page, Surgeries card on the visit and the inpatient chart |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §26; new template OT Coordinator |

## 4. Issues found during implementation and review

| # | Issue | Resolution |
|---|---|---|
| 1 | The surgeries service and the supply service imported each other. | The read side of supplies moved to `OtSupplyView`. |
| 2 | The request dialog chose its default surgeon before the doctors list had loaded, so the signed-in surgeon was not proposed. | The default is derived at render once the list is there. |
| 3 | The consumables and charges tables were clipped on the surgery page. | Those cards span the full width. |
| 4 | The OT register CSV carried a literal byte-order mark, flagged by lint. | Written as the `﻿` escape. |
| 5 | The first draft of the tests expected `403` for a nurse of another department. | Hidden surgeries answer `404`, as every other chained resource; the test was corrected. |
| 6 | The isolation test tried to update the new insert-only tables. | They are listed with the other append-only tables. |
| 7 | Two batch lookups in the OT test were possibly undefined for the type-checker. | Asserted as present. |

## 5. Choices taken (recommended options)

See PHASE_15 "Part B – implementation notes". In short: surgeries on any open visit; OPD appointments not checked
against OT bookings; consumables from the pharmacy item master until 15C; package and procedure charges credited to the
surgeon, anaesthesia to the anaesthetist; the register is dated by the in-theatre time.

No deviation from the design.

## 6. Open decisions

| # | Decision | Owner |
|---|---|---|
| P15-1 | Statutory payroll (PF, ESI, professional tax, TDS, Form 16, bank files): none shipped; payroll in 15D computes only the hospital's own components. | Product owner (legal/compliance) |
| P15-2 | Blood bank: not built in Phase 15. | Product owner (legal/scope) |
| P15-3 | Electronic claims (NHCX, PM-JAY TMS, TPA portals): Phase 16. | Product owner (integration) |
| P15-4 | Surgical and anaesthesia consent wording: the product records that the hospital's own signed form was obtained, with an optional scanned copy. | Product owner (legal) |
| P15-5 | Which plans include insurance, OT, stores and HR: entitlements enabled by default; plans can turn them off. | Product owner (pricing) |
| P14-1 … P14-4 · P13-1 · P13-2 · P11-1 · P12-1 · D-15 | As before. | Product owner |

## 7. Next

Part 15C – stores, assets, housekeeping and ambulance, after approval of Part 15B.
