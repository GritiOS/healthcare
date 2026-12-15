# Phase 15C – Stores, Assets and Support Services: Review Report

Date: 2026-12-15 · Design: [PHASE_15_HOSPITAL_OPERATIONS.md](PHASE_15_HOSPITAL_OPERATIONS.md) §10–§12 · Previous part:
[PHASE_15B_REVIEW.md](PHASE_15B_REVIEW.md) (approved 2026-12-15)

## 1. Result

Part 15C is complete and awaits product-owner approval. All acceptance criteria AC-C1 to AC-C9 pass. Part 15D (HR)
starts only after approval.

| Check | Result |
|---|---|
| Build, type-check, lint, formatting (5 packages, 3 web apps) | Pass |
| Module boundaries | Pass, 0 violations (378 modules) |
| Unit and integration tests | **532 passed (API 440, contracts 83, permissions 6, UI 3)** |
| New Phase 15C tests | 16 integration tests (`stores.e2e.test.ts`); the isolation test covers the new insert-only `indent_issues`, `indent_issue_lines` and `asset_work_records`; the pharmacy entitlement test now turns off both the pharmacy and the stores entitlement before expecting stock to be refused |
| Browser end-to-end tests (Playwright) | **26 passed (25 from Phases 04–15B, 1 new)** |
| OpenAPI | Regenerated: 490 paths (32 new) |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-C1 | Items and stores | General item master (code unique, unit, category, HSN, tax code, batch-tracked or not); central, department and OT stores; a department store names its department | Pass |
| AC-C2 | Purchase and receipt of items | Purchase order with item lines, approved and received; untracked items batched per receipt line (`<GRN>/<n>`) without expiry or MRP; reports name the article with its unit | Pass |
| AC-C3 | Indents and consumption | A ward asks a store of its branch; the store issues in parts (FEFO, `indent_issue`), closes or rejects with a reason; the requester withdraws; another department's indent is hidden (`404`); consumption by department report | Pass |
| AC-C4 | Transfers with discrepancy | Dispatch puts stock in transit (`transfer_out`); receipt books what arrived (`transfer_in`); a shortage needs a reason and received + discrepancy = dispatched (ST-02) | Pass |
| AC-C5 | Assets, schedules, tickets, calibration | Register managed only by biomedical staff; preventive and calibration schedules move to the work date plus the interval; due list with overdue; any reporter raises a ticket; out of service sets `under_repair`; the repair resolves it; condemning refused with open tickets; assets and work never deleted (ST-03) | Pass |
| AC-C6 | Housekeeping from bed cleaning | A bed transfer leaves the bed in cleaning and creates one task; done makes the bed available; a bed cleaned on the bed board closes its task; area tasks by hand; average turnaround | Pass |
| AC-C7 | Ambulance trips and charges | Booked, started and completed with odometer checks; a vehicle on the road cannot start another trip; a trip with a visit and a service posts the charge (origin `ambulance`); an ambulance under repair is refused | Pass |
| AC-C8 | Permissions, isolation, entitlement | Roles per ROLE_PERMISSION_MATRIX §27; another tenant `404`; trips move with a patient merge; `feature.module.stores` off refuses items, indents, transfers, assets, housekeeping and ambulance (`403 entitlement-required`) while pharmacy stock stays open | Pass |
| AC-C9 | Browser test | `e2e/tests/phase15c.spec.ts`: general item added → main and ward stores → purchase order submitted, approved and received → ward indent issued from the main store → transfer received one box short with a reason → defibrillator added, breakdown reported out of service, repair recorded → the bed a patient left becomes a cleaning task, started and done, the bed available → ambulance trip booked, started and completed. Screens in [phase15c-screens](phase15c-screens/) | Pass |

## 3. What was built

| Area | Delivered |
|---|---|
| Database (`0018_stores.sql`) | See [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §6.18 |
| Inventory | `ItemsService`, `IndentsService`, `TransfersService` and their controllers; stock, purchasing, adjustments and reports accept items; store kinds; indent store lookup |
| Facilities module (new) | `AssetsService` (register, schedules, due list, tickets, work, condemn), `HousekeepingService` (bed listener, tasks, turnaround), `AmbulanceService` (trips, odometer checks, charges); five controllers; trips registered for patient merge and the timeline |
| IPD | `BedHousekeeping` registry publishing beds entering and leaving cleaning; `markClean` for housekeeping |
| Billing | Charge origin `ambulance` |
| Contracts | `stores.ts`; numbering `indent`, `stock_transfer`, `asset`, `asset_ticket`, `ambulance_trip` |
| Web | General items, Indents (store and department views), Store transfers, Assets (register or report-only view) and the asset page, Housekeeping, Ambulance; store kind and department in Pharmacy setup; article-aware purchase and receipt forms |
| Permissions | See [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md) §27; new templates Biomedical Engineer and Housekeeping Supervisor |

## 4. Issues found during implementation and review

| # | Issue | Resolution |
|---|---|---|
| 1 | Receiving an item was refused: the 13B checks required a positive MRP on every batch and receipt line. | The checks in `0018_stores.sql` apply the positive MRP to medicines only. |
| 2 | The IPD module would have had to import the new facilities module to create cleaning tasks, and facilities imports IPD. | IPD publishes bed events through the `BedHousekeeping` registry, which facilities subscribes to at start-up. |
| 3 | The pharmacy entitlement test expected stock to be refused, but stock now stays open with the stores entitlement. | The test turns both entitlements off. |
| 4 | A bulk rename of the purchase form sent article keys where the API expects `medicineId` or `itemId`. | `articleBody()` turns an article key into the right field. |
| 5 | Draft tests expected `403` for a nurse raising an indent for another department, and a `received` status for a fully received PO. | Hidden departments answer `404` like every chained resource; a fully received PO is `closed`. |
| 6 | Pharmacy sale, ward supply and OT issue could in principle pick an item batch. | Verified: all three allocate by medicine only. |
| 7 | The 13B browser test looked for "Medicine n" labels. | Labels are "Article n"; the test was updated. |
| 8 | The 15A insurance report test queried the UTC date, while reports follow the branch's time zone; it failed between midnight and 05:30 India time. | The test queries a day either side. |

## 5. Choices taken (recommended options)

See PHASE_15 "Part C – implementation notes". In short: one ledger for medicines and items; items carry no MRP and
untracked items are batched per receipt; stock core opens with either entitlement; indents issued as consumption of
the department from a store of the same branch; transfers across branches allowed; asset access follows the
department; under-repair derived from open out-of-service tickets; ambulances are assets; bed tasks only while the
stores entitlement is on and never cancelled.

No deviation from the design.

## 6. Open decisions

| # | Decision | Owner |
|---|---|---|
| P15-1 | Statutory payroll (PF, ESI, professional tax, TDS, Form 16, bank files): none shipped; payroll in 15D computes only the hospital's own components. | Product owner (legal/compliance) |
| P15-2 | Blood bank: not built in Phase 15. | Product owner (legal/scope) |
| P15-3 | Electronic claims (NHCX, PM-JAY TMS, TPA portals): Phase 16. | Product owner (integration) |
| P15-4 | Surgical and anaesthesia consent wording: the hospital's own signed form is recorded. | Product owner (legal) |
| P15-5 | Which plans include insurance, OT, stores and HR: entitlements enabled by default; plans can turn them off. | Product owner (pricing) |
| P14-1 … P14-4 · P13-1 · P13-2 · P11-1 · P12-1 · D-15 | As before. | Product owner |

## 7. Next

Part 15D – HR (employees, shifts and rosters, attendance, leave, credential expiry, payroll from configured
components), after approval of Part 15C.
