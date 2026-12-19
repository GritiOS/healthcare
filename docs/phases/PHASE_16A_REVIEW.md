# Phase 16A – Analytics and Reports: Review Report

Date: 2026-12-19 · Design: [PHASE_16_ENTERPRISE_INTEGRATIONS.md](PHASE_16_ENTERPRISE_INTEGRATIONS.md) §4–§5 ·
Previous part: [PHASE_15D_REVIEW.md](PHASE_15D_REVIEW.md) (approved)

## 1. Result

**Complete; approved under the product owner's standing approval of 2026-12-18** to complete the roadmap through
Phase 16. Every acceptance criterion passes (§2). Building 16A found one bug in earlier work, F-1 in the finance
*Outstanding bills* report, which is fixed and tested (§4; [bug register](../BUG_REGISTER.md)).

Checks run on 2026-12-19:

| Check | Result |
|---|---|
| Formatting (`prettier --check .`) | Pass |
| Build (6 packages) | Pass |
| Type-check (9 tasks) | Pass |
| Lint (9 tasks) | Pass |
| Unit and integration tests | **594 passed**, 1 skipped (API 497 in 52 files, contracts 88, permissions 6, UI 3). The skipped test needs a local S3 storage server and is not related to this part. |
| OpenAPI | Regenerated: 539 paths, 5 new (`/api/v1/analytics/dashboard`, `/api/v1/report-schedules` and its `{id}`, `/send`, `/sends`) |
| Browser tests | **All 28 passed**, `phase16a.spec.ts` included |

Tests ran against PostgreSQL 16 (CI uses 17).

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-A1 | Dashboard figures per scope and range with the previous range | `GET /api/v1/analytics/dashboard` for the organization, a hospital or a branch, up to 366 days, against the range of the same length before (R16-1). Activity, clinical, money and staff figures (R16-2 to R16-5); money from issued documents only (AN-02). Tests: `analytics.e2e.test.ts` AC-A1 (4): three visits at two branches with a payment, a credit note, a refund, a deposit and a UPI payment give billed ₹1,400, collected ₹1,900 and patient dues ₹500 exactly; branch scopes count their own branch only; range and scope validation. | **Pass** |
| AC-A2 | Trends and comparison | Daily points, weekly from Monday beyond 92 days (R16-6); hospitals compared for the organization, branches for a hospital (R16-7); billing by department and by who pays, adding up to the billed figure. CSV download, audited, with no patient names. Tests: AC-A2 (3). | **Pass** |
| AC-A3 | Report library | Screen *Report library* lists the reports of each module the user may open (dashboard, finance, stock, IPD, insurance, attendance, payroll, medical records, audit) with links (R16-8). Browser test. | **Pass** |
| AC-A4 | Scheduled reports sent and logged | Daily, weekly (Monday) or monthly (1st) at 07:00 in the scope's time zone; pause and resume; a test send; the worker job sends due reports once, logs each send and queues one email per recipient with the figures as text and the CSV attached, without pay figures or patient data (R16-9, AN-03). Tests: AC-A4 (3) and unit tests of the periods. | **Pass** |
| AC-A5 | Permissions, isolation, entitlement | `analytics:view` must be held at the scope or above (a Branch Admin gets `403` for the hospital and the organization, `404` for another branch); receptionists `403`; another organization sees none of the figures and `404` for our scopes; pay figures only with `payroll:view` over the scope; analytics turned off by plan answers `entitlement-required` and due reports move on unsent. The database isolation test includes `report_schedules` and the insert-only `report_sends`. Tests: AC-A5 (3). | **Pass** |
| AC-A6 | Browser test: activity → dashboard figures → comparison → scheduled report | `e2e/tests/phase16a.spec.ts`: three billed visits at two branches → the organization's month (₹3,000 billed, ₹2,000 collected, ₹1,000 due) → the hospital's branches compared → one branch's day as a table → the CSV downloaded and checked → the report library → a weekly report created, sent now, seen in its history, paused. Screens in [phase16a-screens](phase16a-screens/). | **Pass** |

## 3. What was built

- **API** (`apps/api/src/modules/analytics`): `AnalyticsService` computes every figure with aggregate SQL over the
  scope's branches in a read-only transaction; `ReportSchedulesService` handles schedules, periods, sends and the
  email summary; `AnalyticsJobs` runs every 15 minutes in the worker and renders the `analytics.report` email.
- **Database**: migration `0021_analytics` (`report_schedules`, insert-only `report_sends`, entitlement
  `feature.module.analytics`). The dashboard itself stores nothing.
- **Contracts and permissions**: `packages/contracts/src/analytics.ts`; `analytics:view` (Owner, Admin, Branch Admin)
  and `report_schedule:manage` (Owner, Admin).
- **Screens**: Analytics (scope and period pickers, figure cards with the change on the previous period, trend chart
  with a table view, comparison, department and payer splits, CSV), Report library, Scheduled reports (create,
  change, pause and resume, send now, history).

## 4. Findings

### 4.1 Bug found in earlier work

| ID | Severity | Finding | Status |
|---|---|---|---|
| F-1 | Major | The finance *Outstanding bills* report (Phase 13A) used its own due formula, never updated for the payer TDS, write-offs and shares moved to the patient added in Phase 15A. After a settlement it showed patient ₹100 and insurer ₹140 where the bill said ₹170 and ₹0. | **Fixed**: the report uses the bill's own rules (`billBalances`); `insurance.e2e.test.ts` checks the report against the bill after a settlement, and fails with the old formula. |

### 4.2 Found and fixed while building 16A (not in earlier work)

- The recipients box passed an unsupported attribute to the browser (a React warning in the browser test log); fixed.
- The history dialog had no close button (only the Escape key); added.

### 4.3 Limits and residual risks

- **Figures tested with zero data only**: admissions, discharges, length of stay, bed occupancy, surgeries, laboratory
  results and turnaround, radiology reports, prescriptions, attendance with leave, and payroll cost of approved runs
  run in every test, but the tests record no such activity, so only their zero and empty values are checked. Their
  columns and status values were checked against the migrations, and occupancy follows the IPD occupancy report.
  Recommended: cross-check them against the module reports when the Phase 16F test data seeding exists.
- **Live queries**: the dashboard reads the live tables. Load is measured in 16F, where a reporting replica is
  configuration (R16-10).
- **Scheduled emails in the browser test**: the browser tests run the API without the worker, so they check the send
  log, not the email. The integration test renders the email with its CSV attachment.
- **Staff figures** count employees at their current branch, so after a transfer their history moves with them.
  **Payroll cost** counts the approved runs of every month the range touches.

## 5. Choices taken while building

Recorded in the design's *Part A – implementation notes*: what **collected**, **billed** and **dues** include, how
occupancy, attendance rate, leave days and payroll cost are worked out, that `analytics:view` does not reach up from a
lower scope, and that a test send does not move the schedule.

## 6. Open decisions

None for 16A. The Phase 16 decisions P16-1 to P16-8 stay open for the later parts.

## 7. Next

Part 16B: enterprise and security (single sign-on, copying configuration between hospitals, sensitive record
categories and break-glass access, retention and archiving, organization data export).
