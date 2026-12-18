# Phase 15D – HR: Review Report

Date: 2026-12-18 · Design: [PHASE_15_HOSPITAL_OPERATIONS.md](PHASE_15_HOSPITAL_OPERATIONS.md) §13–§15 · Reviewed
commit: `3511a22` "Phase 15D: HR services and API" · Previous part: [PHASE_15C_REVIEW.md](PHASE_15C_REVIEW.md)
(awaiting approval)

## 1. Result

**Final status, 2026-12-18: complete and approved** (product owner's standing approval of 2026-12-18 to complete the
roadmap). Every finding of this review is fixed (§4; register in [BUG_REGISTER.md](../BUG_REGISTER.md)), every
acceptance criterion passes (§2), and the decisions Q-1 to Q-4 are taken as recommended (§6). Formatting, build,
type-check, lint, all unit and integration tests, the OpenAPI check and all 27 browser tests pass. The rest of this
report records the review of `3511a22` and how each finding was closed.

At the reviewed commit, Part 15D was **not complete and not ready for product-owner approval**. The backend is built and mostly follows the
design: database, services, API, staff self-service API and the credential alert job. At the reviewed commit, these
were missing or failing:

- the staff web app did not build;
- one existing test failed;
- there were no Phase 15D tests;
- there were no HR screens and no browser test;
- OpenAPI and the documentation were not updated.

The review also found eight backend defects (§4.2), five of which change pay or leave balances, that should be
fixed before approval.

[IMPLEMENTATION_STATUS.md](../IMPLEMENTATION_STATUS.md) still shows Part 15C as awaiting approval, so work on 15D
started before that approval was recorded (AGENTS.md rule 3). The product owner should record the 15C decision
before deciding on 15D.

**Update 2026-12-18:** B1 to B5 (§4.1) are fixed; B6 (documentation) and the backend defects in §4.2 and §4.3 are
still open. Formatting, build, type-check, lint, all unit and integration tests (575 passed, 1 skipped, 9 to-do:
API 478, contracts 88, permissions 6, UI 3) and the OpenAPI check pass, and all 27 browser tests pass (26 from Phases
04–15C and the new `phase15d.spec.ts`). Writing the tests found one more major defect (M9) and two minor findings
(m11, fixed, and m12). The table below shows the reviewed commit.

| Check | Result at `3511a22` |
|---|---|
| Formatting | Pass |
| Build (5 packages, 3 web apps) | **Fail**: `@hms/web` does not compile. `src/pages/settings.tsx:143` `DOC_LABELS` has no label for the new document types `employee` and `payroll_run` (TS2739). API, admin, booking and the packages build. |
| Type-check | **Fail**: the same error |
| Lint and module boundaries | Pass, 0 violations (391 modules) |
| Unit and integration tests | **1 failed**, 535 passed, 1 skipped (API 438 passed, 1 failed, 1 skipped; contracts 88; permissions 6; UI 3) |
| Failing test | `isolation.test.ts` › "every tenant table: rows of another tenant are invisible and cannot be updated": `permission denied for table leave_adjustments`. The new insert-only tables are not in the test's append-only list. The test stops at the first error, so `payslips`, `payslip_lines` and `payroll_adjustments` (no `UPDATE` grant either) were not checked. |
| New Phase 15D tests | **None.** There is no `hr.e2e.test.ts`, and the API test count is the same as in 15C (440). The only HR-related assertions are the existing permission checks (support access never gets `payroll:view`; the HR Manager template exists). |
| Browser end-to-end tests (Playwright) | Not run: there is no Phase 15D spec and there are no HR screens |
| OpenAPI | **Out of date.** Regenerating it adds 44 HR paths (490 → 534), so the CI step "OpenAPI is up to date" fails. |

Tests were run locally with PostgreSQL 16 and Redis 7.0; CI uses PostgreSQL 17. The skipped test
(`patients.e2e.test.ts`, encrypted files on S3) needs a local S3-compatible server and skips itself without one.

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-D1 | Employees with and without login | Staff with a login are linked by membership, one record each (unique index), and their name and contact details come from the login (HR-01). Staff without a login have their own name; a login can be linked later. Leaving is recorded with a date and reason. Screens: Employees and the employee page. Tests: `hr.e2e.test.ts` AC-D1 (6). | **Pass** |
| AC-D2 | Credentials and expiry alerts | Registrations, licences and certifications with number, authority and expiry. Expiring list. A worker job every six hours emails the employee and `hr.alertEmail` once per expiry date (`hr.credentialAlertDays`, default 30). Screens: the employee page and the expiring list under Employees. Tests: AC-D2 (2), alerts included. Dates use UTC (§4.3 m2). | **Pass** (m2 fixed) |
| AC-D3 | Shifts, rosters | Shift master per branch (crossing midnight, late grace). Roster cells per employee and day (shift or weekly off) for up to six weeks, filtered by department. Screens: HR set-up (shifts) and Rosters. Tests: AC-D3 (2) and unit tests of shift lengths. Heads of department and nursing supervisors cannot list shifts or open the roster (M9). | **Pass** (M9 fixed) |
| AC-D4 | Attendance by hand and import | Daily entries. CSV import with codes P/A/HD/L/WO/H that checks every row before saving anything (at most 5,000 rows). Late and overtime minutes from the rostered shift. Entries lock once the month's payroll is approved. Screen: Attendance (day, month, import). Tests: AC-D4 (5), night shifts and import included, and unit tests of time zones and CSV lines. Defects M1, M2 and m3. | **Pass** (M1, M2 and m3 fixed) |
| AC-D5 | Leave types, requests, approval, balances | Organization leave types with yearly days and carry-forward. Balances worked out from entitlement, carry-forward, adjustments and approved leave. Requests by HR or by the employee, with an overlap check and a balance check. Approval by `leave:approve` holders or the reporting manager; no approving one's own leave. Screens: Leave, leave types in HR set-up, balances on the employee page and My HR. Tests: AC-D5 (4), carry-forward included. Defects M6 (managers blocked) and M7. | **Pass** (M6 and M7 fixed) |
| AC-D6 | Payroll components, run, approval, payslip | Fixed or percentage components, pay structure per employee, monthly run per branch with loss of pay, adjustments, approval (HR-02 enforced by triggers) and payslip PDF. Screens: Payroll, the run page and payslips, pay components in HR set-up, the pay structure on the employee page. Tests: AC-D6 (8), loss of pay, adjustments, maker-checker approval and HR-02 locks included, and unit tests of pay amounts. Defects M3, M4, M5 and M8 (the screens already show the P15-1 statement; the PDF does not). | **Pass** (M3, M4, M5 and M8 fixed) |
| AC-D7 | Permissions, isolation, entitlement, self-service | Every endpoint declares a permission and checks `feature.module.hr`. Scopes are checked in the services, and hidden records answer `404`. Self-service is under `/api/v1/me/hr`, with the My HR screen. The database isolation test passes since B2 was fixed. Tests: AC-D7 (3) and role checks throughout the file. Open question: department-level viewers see the staff without a department (m12, Q-4). | **Pass** (Q-4 decided, m12 fixed) |
| AC-D8 | Browser test: employee → roster → attendance import → leave → payroll run → payslip | `e2e/tests/phase15d.spec.ts` (added 2026-12-18): HR set-up on screen (a shift, a leave type, pay components with a percentage and a flat deduction) → an employee without a login, with a registration expiring soon and a pay structure → the owner linked as an employee → a week's roster → attendance imported from a biometric CSV (late, absent, half day, overtime) → leave entered and approved → a payroll run for the month that has ended, with 1.5 days of loss of pay checked to the rupee, the payslip and its PDF opened, the run approved → the owner's own payslip under My HR → with HR turned off for the organization, My HR says so. Screens in [phase15d-screens](phase15d-screens/). | **Pass** |

## 3. What was built (backend)

| Area | Delivered |
|---|---|
| Database (`0019_hr.sql`) | 14 tables with forced RLS and composite tenant foreign keys: `employees`, `employee_credentials`, `shifts`, `roster_entries`, `attendance`, `leave_types`, `leave_adjustments` (insert-only), `leave_requests`, `pay_components`, `employee_pay`, `payroll_runs`, `payroll_adjustments`, `payslips`, `payslip_lines`. Rejected or cancelled leave requests and approved or cancelled runs are final (`prevent_finalized_mutation`); payslips, their lines and adjustments change only while the run is a draft (`payroll_draft_only`). Entitlement `feature.module.hr` enabled by default. Not yet described in [DATABASE_DESIGN.md](../DATABASE_DESIGN.md). |
| HR module (new) | `EmployeesService`, `RostersService`, `AttendanceService`, `LeaveService`, `PayrollService`, `HrSource` (reads of branches, departments, staff users and settings), `HrJobs` (credential alerts in the worker); 12 controllers, 53 operations on 44 paths |
| Contracts | `hr.ts`; settings `hr.credentialAlertDays`, `hr.alertEmail`, `payroll.unmarkedDays`; numbering `employee` (`EMP{SEQ:5}`) and `payroll_run` (`{BRANCH}/PAY/{FY}/{SEQ:3}`) |
| Permissions | `hr:self` (in every role's base set), `hr:configure`, `employee:view`, `employee:manage`, `roster:manage`, `attendance:manage`, `leave:approve`, `payroll:view`, `payroll:manage`, `payroll:approve`. The HR Manager template prepares payroll; only Hospital Owner and Hospital Admin hold `payroll:approve` (maker-checker). Support access never includes `payroll:view` (HR-03). Not yet described in [ROLE_PERMISSION_MATRIX.md](../ROLE_PERMISSION_MATRIX.md). |
| Web (added 2026-12-18) | Employees (filters, expiring registrations and licences) and the employee page (details, changes, linking a login, leaving, registrations and licences, leave balances with adjustments, pay structure); HR set-up (shifts, leave types, pay components); Rosters (a weekly grid that can be filled with one shift and Sundays off); Attendance (a day with marking by hand, a month's counts, CSV import); Leave (approve, reject or cancel requests; leave entered by HR); Payroll (runs, the run page with payslips, PDFs, adjustments, recalculation, approval and cancellation); My HR (own details, roster, attendance, leave balances and requests, payslips of approved runs). Self-service, rosters, attendance and leave stay usable in a read-only subscription, as the API allows (`packages/ui` access rules). |

## 4. Findings

### 4.1 Delivery: must be done before approval

| # | Finding | What is needed |
|---|---|---|
| B1 | The staff web app does not build or type-check: `DOC_LABELS` in `apps/web/src/pages/settings.tsx` has no entries for `employee` and `payroll_run`. | Add the two labels. **Fixed 2026-12-18** ("Employee", "Payroll run"). |
| B2 | The database isolation test fails on `leave_adjustments`. | Add `app.leave_adjustments`, `app.payslips`, `app.payslip_lines` and `app.payroll_adjustments` to the test's list of tables without `UPDATE`, and re-run it. **Fixed 2026-12-18**: the test passes and now reaches every table. |
| B3 | No Phase 15D tests exist. | Integration tests for each endpoint (DEVELOPMENT_STANDARDS §6): happy path, validation, permission denied, entitlement denied and not found across tenants. Unit tests for `structureAmounts`, `sheets()` (loss of pay), leave balances and carry-forward, `zonedInstant` and night shifts, and CSV parsing. **Fixed 2026-12-18**: 30 integration tests in `apps/api/test/integration/hr.e2e.test.ts` and 9 unit tests (`hr/domain/time.test.ts`, `hr/application/pay.test.ts`). Loss of pay and leave balances need the database and are covered by the integration tests. The open defects M1 to M9 are listed in the test file as to-dos. |
| B4 | No HR screens, no staff self-service pages and no browser test (R15-66, AC-D8). | Screens for employees and credentials, shifts and rosters, attendance (day, month, import), leave (types, requests, balances), payroll (components, structures, runs, payslips) and "My HR". Add `e2e/tests/phase15d.spec.ts` and the screenshots folder. **Fixed 2026-12-18**: screens in §3, browser test `phase15d.spec.ts`, screenshots in [phase15d-screens](phase15d-screens/). |
| B5 | `docs/openapi/openapi.json` is not regenerated (44 paths missing). | Run `pnpm --filter @hms/api openapi` and commit the result. **Fixed 2026-12-18**: 534 paths (44 new, 53 operations); the only existing path changed is `/api/v1/numbering/preview`, which gains the two new document types. |
| B6 | Documentation is not updated (AGENTS.md rule 10). | CHANGELOG, DATABASE_DESIGN §6.19, API_DOCUMENTATION, ROLE_PERMISSION_MATRIX §28, IMPLEMENTATION_STATUS, and the "Part D – implementation notes" in PHASE_15 that record the routine choices taken while building. **Fixed 2026-12-18**: all of them, and [BUG_REGISTER.md](../BUG_REGISTER.md). |

### 4.2 Backend defects (major)

| # | Finding | Where | Suggested fix |
|---|---|---|---|
| M1 | **Approved leave does not cover a day already marked absent.** In the month sheet an attendance entry always wins over leave. A biometric import marks a missed day `A`; if leave for that day is approved afterwards, the employee loses pay for the day **and** the day is taken from their leave balance. | `attendance.service.ts` `sheets()`, lines 339–366 | When approved leave covers a day, count an `absent` entry as that leave. Alternatively, on approval, turn the absent entries into `leave`, or refuse approval while absent entries exist. **Fixed 2026-12-18.** |
| M2 | **An attendance entry marked `leave` without an approved request counts as paid leave and uses no balance.** Anyone with `attendance:manage`, or a CSV import with `L`, can give unlimited paid leave. | `attendance.service.ts` lines 355–358 | Count an unbacked `leave` entry as loss of pay, or refuse `leave` entries without an approved request. **Fixed 2026-12-18.** |
| M3 | **A payroll run can be approved before the month is over.** A run can be created once the month has begun, and approval does not check the date. Approving mid-month locks attendance and leave for the rest of the month (no leave can then be requested or approved for those days) and pays the future days as unmarked under `payroll.unmarkedDays`. | `payroll.service.ts` `create()` lines 417–422, `approve()` lines 620–654 | Refuse approval until the month has ended in the branch time zone, unless the product owner wants advance payroll (Q-1 in §6). **Fixed 2026-12-18.** |
| M4 | **Approval does not recalculate.** Approval freezes the payslips as they were at `computed_at`. Attendance, leave or pay-structure changes made since then are silently left out, and the month is then locked. | `payroll.service.ts` `approve()` | Recalculate inside `approve()` before freezing, or refuse when inputs changed after `computed_at`. **Fixed 2026-12-18.** |
| M5 | **An employee can be paid twice for one month after a branch transfer.** Runs pick employees by their *current* branch, and payslips are unique only within a run. If branch A's run is approved and the employee then moves to branch B, B's run for the same month pays them again. The month lock also looks only at the employee's current branch. | `payroll.service.ts` `compute()` lines 475–485; `attendance.service.ts` `locked()` and `assertOpen()` lines 106–133 | Refuse a second live payslip for the same employee and month across runs. Base the lock on the run that holds the employee's payslip, or refuse a branch change while a month has a draft or approved run. **Fixed 2026-12-18.** |
| M6 | **Reporting managers cannot decide leave unless they hold `leave:approve` somewhere.** R15-64 allows approval "by the manager or HR", and `LeaveService.mayDecide` allows the manager. But the routes for list, approve, reject and cancel require `leave:approve`, and the permission guard refuses anyone who holds it at no scope. Doctors, nurses and most other templates do not have it. | `controllers.ts` lines 527–582; `permission.guard.ts` | Let these routes require `hr:self` and keep the scope or manager check in the service, or add a "my team" route for managers. **Fixed 2026-12-18.** |
| M7 | **An employee can cancel their own approved leave after the days have passed** (until payroll is approved). The days are returned to the balance and fall back to unmarked, which is paid by default. The My HR screen offers cancelling approved leave only before its first day, but the API still allows it. | `leave.service.ts` `cancelRow()` and `cancelOwn()`, lines 437–471 | Allow self-cancellation of approved leave only before its first day. Later cancellations should go through an approver with a reason. **Fixed 2026-12-18.** |
| M8 | **Payslips do not say that no statutory deductions are computed.** P15-1 requires that "payslips say so"; the PDF footer reads only "This payslip is computer generated." | `payroll.service.ts` line 943 | Add a fixed line, for example "Statutory deductions (PF, ESI, professional tax, TDS) are not computed by this system", to the PDF and to the self-service payslip view. **Fixed 2026-12-18.** |
| M9 | **Heads of department and nursing supervisors cannot open the roster or list shifts** (found while writing the tests). Both templates hold `roster:manage` at department scope by default. But listing shifts and loading the roster check `roster:manage` at the branch, which a department grant does not cover (only view permissions cover the levels above), so both answer `404`. Saving roster cells works, because it checks each employee. On screen, Rosters shows a "not found" error for them. | `rosters.service.ts` `listShifts()` and `roster()` (through `assertBranch()`) | Accept the permission at any department of the branch and list only the employees the caller covers, as `inScope()` already does. **Fixed 2026-12-18.** |

### 4.3 Backend findings (minor)

| # | Finding | Where |
|---|---|---|
| m1 | Branch holidays (Phase 06 holiday master) are ignored. An unmarked holiday counts as loss of pay when `payroll.unmarkedDays` is `loss_of_pay`, and leave spanning a holiday uses balance for it (only rostered weekly offs are skipped). | `attendance.service.ts` `sheets()`; `leave.service.ts` `countDays()` · **Fixed 2026-12-18.** |
| m2 | "Today" is the UTC date for the credential state, the expiring list and the alert job, so it is wrong between midnight and 05:30 India time (the same issue as 15C finding 8). `HrSource.today()` with the branch time zone is already available. | `employees.service.ts` lines 488 and 598; `hr-jobs.ts` lines 46 and 110 · **Fixed 2026-12-18.** |
| m3 | The import accepts impossible dates such as `2026-02-30` (`Date.parse` rolls them over), which then fail in the database with a server error instead of a line error. | `attendance.service.ts` lines 562–568 · **Fixed 2026-12-18.** |
| m4 | Races. Marking the same day twice at once hits the unique index without a friendly error. Two leave requests or approvals can each pass the balance check. | `attendance.service.ts` `create()`; `leave.service.ts` `submit()` and `approve()` · **Fixed 2026-12-18.** |
| m5 | The `payroll:approve` description says "Approve or cancel payroll runs", but cancelling a run needs `payroll:manage`. | `packages/permissions/src/index.ts` line 142; `controllers.ts` line 708 · **Fixed 2026-12-18.** |
| m6 | Reporting loops (A reports to B, B reports to A) are accepted; only reporting to oneself is refused. | `employees.service.ts` `checkManager()` · **Fixed 2026-12-18.** |
| m7 | Credential alerts are still sent for tenants whose `feature.module.hr` is turned off. | `hr-jobs.ts` `alertTenant()` · **Fixed 2026-12-18.** |
| m8 | The leave allowance is not prorated for someone joining mid-year (they get the full yearly days). This is an undocumented choice (Q-3 in §6). | `leave.service.ts` `balancesOf()` · **Fixed 2026-12-18.** |
| m9 | Employees without a pay structure are silently left out of a run, and the run does not list them. | `payroll.service.ts` `compute()` · **Fixed 2026-12-18.** |
| m10 | An approver can cancel approved leave without a reason (the note is optional). | `leave.service.ts` `cancel()` · **Fixed 2026-12-18.** |
| m11 | Eleven action endpoints (leaving, linking a login, attendance import, leave approval, rejection and cancellation, payroll recalculation, approval and cancellation, removing an adjustment, cancelling one's own leave) answered `201 Created`, while the API contract documents `200` and the other modules return `200` for actions. **Fixed 2026-12-18** with `@HttpCode(200)`, found while writing the tests. | `controllers.ts` |
| m12 | An employee without a department is checked at the branch, and view permissions held for any department of that branch cover the branch. So a head of department sees the records of all staff without a department, including the HR manager's own record (masked bank details, emergency contact, credentials). They do not see other departments' staff. Whether that is wanted is Q-4. | `employees.service.ts` `chain()`; `packages/permissions` `covers()` · **Fixed 2026-12-18.** |

### 4.4 Checked and in order

- Tenancy: every new table has `tenant_id`, forced RLS and composite foreign keys; the tenant is never taken from
  input.
- HR-01: one employee record per membership (unique index); name and contact details come from the login; a later
  login can be linked.
- HR-02: approved and cancelled runs are final (trigger); payslips, their lines and adjustments are frozen with the
  run (trigger); corrections are adjustments in a later run.
- HR-03: bank account numbers are encrypted with the shared `FieldCipher` and only the last four digits are stored
  in clear or returned. Pay amounts are not written to the audit trail. Support access excludes `payroll:view`. An
  employee sees only payslips of approved runs.
- P15-1: no statutory rate, ceiling or slab is shipped; components are entered by the hospital.
- Every endpoint declares a permission and checks the HR entitlement. Read-only subscriptions keep attendance,
  leave and self-service open, and refuse set-up, the employee master and payroll.
- Night shifts: in and out times are stored as instants in the branch time zone, and an out time before the in
  time rolls to the next day.

## 5. Choices taken while building (to be recorded in PHASE_15 Part D implementation notes)

- Approved leave is not copied into attendance: a day without an entry counts as leave, and an entry always wins
  (see M1 and M2).
- Leave is counted in calendar days less rostered weekly offs, one calendar year per request, with balances worked
  out on the fly. Types with no yearly days (for example unpaid leave) keep no balance.
- Loss of pay covers absences, the missing half of a half day, unpaid leave, days outside employment and, by
  setting, unmarked days. It reduces only components marked prorated. Percentages are taken of fixed components
  only.
- There is one live payroll run per branch and month. An approved run locks that month's attendance and leave for
  the branch.
- Credential alerts go out once per expiry date; a renewal with a new expiry date is alerted again.

## 6. Open decisions

| # | Decision | Owner |
|---|---|---|
| Q-1 | Can payroll be approved before the month ends (advance payroll)? **Decided 2026-12-18: no**, as recommended (M3). | Product owner |
| Q-2 | Should branch holidays from the holiday master count as paid days off automatically? **Decided 2026-12-18: yes** (m1). | Product owner |
| Q-3 | Should the leave allowance be prorated for people joining or leaving mid-year? **Decided 2026-12-18: yes, by a setting per leave type** (m8). | Product owner |
| Q-4 | Who may see the records of staff without a department? **Decided 2026-12-18: only holders of `employee:view` at the branch or above** (m12). | Product owner |
| P15-1 | Statutory payroll (PF, ESI, professional tax, TDS, Form 16, bank files): none shipped. | Product owner (legal/compliance) |
| P15-2 … P15-5 · P14-1 … P14-4 · P13-1 · P13-2 · P11-1 · P12-1 · D-15 | As before. | Product owner |

## 7. Next

Phase 16 – analytics, enterprise, integrations and production readiness (DEVELOPMENT_ROADMAP.md row 16), under the
product owner's standing approval of 2026-12-18.
