# Bug Register

Every bug found in reviews and while building since the Phase 15D review (2026-12-18), with where it was, what it
did and how it was closed. Details and test evidence are in the phase review reports. New findings are added here as they are found.

Severity: **Blocker** stops delivery (build, tests, missing parts) · **Major** wrong money, pay, leave or access · **Minor**
smaller defects and rough edges.

## Summary

| Severity | Found | Fixed | Open |
|---|---|---|---|
| Blocker | 6 | 6 | 0 |
| Major | 10 | 10 | 0 |
| Minor | 12 | 12 | 0 |
| **Total** | **28** | **28** | **0** |

## Phase 15D – HR ([review](phases/PHASE_15D_REVIEW.md))

### Blockers

| ID | Area | What was wrong | Status | Fix |
|---|---|---|---|---|
| B1 | Staff web app | The app did not build or type-check: the settings page had no labels for the new number types `employee` and `payroll_run`. | Fixed 2026-12-18 | Labels "Employee" and "Payroll run" added. |
| B2 | Tests | The tenant isolation test failed on the new tables without an update grant (`leave_adjustments`, `payslips`, `payslip_lines`, `payroll_adjustments`) and stopped checking every table after them. | Fixed 2026-12-18 | The tables added to the test's list; the test passes and reaches every table. |
| B3 | Tests | There were no Phase 15D tests. | Fixed 2026-12-18 | 33 integration tests (`hr.e2e.test.ts`) and 9 unit tests. |
| B4 | Staff web app | There were no HR screens, no self-service pages and no browser test. | Fixed 2026-12-18 | Employees, HR set-up, Rosters, Attendance, Leave, Payroll and My HR; browser test `phase15d.spec.ts`. |
| B5 | API reference | `openapi.json` was not regenerated: 44 HR paths were missing. | Fixed 2026-12-18 | Regenerated. |
| B6 | Documentation | Changelog, database design, API reference, role matrix, status page and implementation notes were not updated. | Fixed 2026-12-18 | All updated. |

### Major

| ID | Area | What was wrong | Status | Fix |
|---|---|---|---|---|
| M1 | Attendance and pay | Leave approved for a day already marked absent (for example by a biometric import) still cost a day's pay, and the day was also taken from the leave balance. | Fixed 2026-12-18 | Approved leave covers an absence marked before it. |
| M2 | Attendance and pay | A day marked as leave in attendance, with no approved request, was paid and used no balance: unlimited paid leave. | Fixed 2026-12-18 | Such a day is loss of pay. |
| M3 | Payroll | A run could be approved before its month was over, locking the rest of the month and paying future days. | Fixed 2026-12-18 | Approval only once the month is over (decision Q-1). |
| M4 | Payroll | Approval froze the payslips as last worked out, leaving out later attendance, leave or pay changes. | Fixed 2026-12-18 | Approval works the payslips out again. |
| M5 | Payroll | After a branch transfer an employee could be paid twice for one month, and the month did not stay closed for them. | Fixed 2026-12-18 | One payslip per employee and month across runs; the month stays closed for whoever was paid. |
| M6 | Leave | Reporting managers could not decide their team's leave unless they also held `leave:approve`. | Fixed 2026-12-18 | Leave routes open to all staff; the service checks approver or manager; "Leave requests of my team" in My HR. |
| M7 | Leave | An employee could cancel approved leave after taking it and get the days back. | Fixed 2026-12-18 | Only before the leave starts; later an approver cancels it with a reason. |
| M8 | Payslips | Payslips did not say that statutory deductions are not computed (required by P15-1). | Fixed 2026-12-18 | Statement on the PDF and on screen. |
| M9 | Rosters | Heads of department and nursing supervisors could not list shifts or open the roster ("not found"). | Fixed 2026-12-18 | Permission accepted at a department of the branch; lists limited to the staff they cover. |

### Minor

| ID | Area | What was wrong | Status | Fix |
|---|---|---|---|---|
| m1 | Attendance and leave | Branch holidays were ignored: unmarked holidays could be loss of pay and leave over a holiday used balance. | Fixed 2026-12-18 | Holidays are paid days off and not leave days (decision Q-2). |
| m2 | Credentials | Expiry dates were judged in UTC, wrong between midnight and 05:30 India time. | Fixed 2026-12-18 | The organization's time zone. |
| m3 | Attendance import | Impossible dates such as 30 February rolled over and failed in the database with a server error. | Fixed 2026-12-18 | Refused as a line error. |
| m4 | Attendance and leave | Simultaneous marking hit the database without a friendly error; two leave requests could both pass the balance check. | Fixed 2026-12-18 | Friendly `409`; balance checks one at a time per employee. |
| m5 | Permissions | The `payroll:approve` description said it also cancels runs; cancelling needs `payroll:manage`. | Fixed 2026-12-18 | Description corrected. |
| m6 | Employees | Reporting loops (A reports to B, B to A) were accepted. | Fixed 2026-12-18 | Refused. |
| m7 | Credential alerts | Alerts were still sent for organizations whose plan has HR turned off. | Fixed 2026-12-18 | No alerts while HR is off. |
| m8 | Leave | The allowance was not prorated for people joining mid-year. | Fixed 2026-12-18 | Optional proration per leave type (decision Q-3, migration `0020`). |
| m9 | Payroll | Staff without a pay structure were left out of a run silently. | Fixed 2026-12-18 | The run lists everyone without a payslip. |
| m10 | Leave | An approver could cancel approved leave without a reason. | Fixed 2026-12-18 | A reason is required. |
| m11 | API | Eleven HR action endpoints answered `201` while their contract documents `200`. | Fixed 2026-12-18 | `@HttpCode(200)`. |
| m12 | Employees | Heads of department could see the records of all staff without a department (for example the HR manager's own record). | Fixed 2026-12-18 | Only holders at the branch or above see them (decision Q-4). |

## Found while building Phase 16A – analytics ([review](phases/PHASE_16A_REVIEW.md))

The dashboard's money figures had to agree with the billing rules, and checking them against the existing reports
turned up one bug in earlier work.

### Major

| ID | Area | What was wrong | Status | Fix |
|---|---|---|---|---|
| F-1 | Finance reports (Phase 13A) | The *Outstanding bills* report worked out dues with its own formula, which was not updated when Phase 15A added payer TDS, write-offs and shares moved to the patient. After an insurer settled a claim it still showed the TDS and the written-off amount as owed by the insurer, and it left out what was moved to the patient. Example from the test: the bill said patient ₹170, insurer ₹0; the report said patient ₹100, insurer ₹140. | Fixed 2026-12-19 | The report uses the same rules as the bill (`billBalances`); `insurance.e2e.test.ts` now checks the report against the bill after a settlement. |

## Found while building Phase 16B – enterprise and security ([review](phases/PHASE_16B_REVIEW.md))

No bug in earlier work was found. Two changes were needed because of the new screens, not because earlier work was
wrong: the browser tests' sign-in helper now clicks the exact "Sign in" button, and two role tests expect the new
Privacy Officer template and the owner-only export permission.

## Found while building Phase 16C – integration platform ([review](phases/PHASE_16C_REVIEW.md))

No bug in earlier work was found.

## Found while building Phase 16D – interoperability ([review](phases/PHASE_16D_REVIEW.md))

No bug in earlier work was found. (The Phase 15A browser test now selects the payer code field by its exact label,
because the new NHCX code field also matched; a test selector, not a product bug.)

## Found while building Phase 16E – operations integrations ([review](phases/PHASE_16E_REVIEW.md))

No bug in earlier work was found. One bug in the new 16E code was found by its browser test and fixed before
delivery: the Bank files screen asked for payroll runs and goods receipts without the branch and store the API
requires, so both lists stayed empty. The screen now has a branch choice (and a store choice for vendor payments).

## Found while building Phase 16F – production readiness ([review](phases/PHASE_16F_REVIEW.md))

Two bugs in earlier work, both fixed in 16F:

1. **Spreadsheet formulas in two 16E exports** (security, medium). The accounting CSV journal and the bank payment file
   wrote names and narrations as they were, so a patient, employee or vendor named like `=HYPERLINK(…)` became a live
   formula when the file was opened in a spreadsheet. Every other export already prefixed such cells. Found by the ASVS
   review; fixed with unit tests (`vouchers.test.ts`).
2. **Vulnerable email library** (security, high). nodemailer 8 had 3 high and 12 moderate advisories, so CI's
   `pnpm audit --audit-level high` step would fail. Upgraded to 10.6.8; the audit is clean and email still reaches
   Mailpit in the browser tests.

Also improved: 429 responses now carry a `Retry-After` header (the time was only in the body).

Four tests depended on the time of day (test fixes, not product bugs), found because the 16F checks ran around
midnight India time:

3. The 16C API client test booked "two days from now, rounded up to 15 minutes", which fell on 23:45 India time, the
   end of the doctor's hours, when run between 23:30 and 23:45. It now books 10:00 India time two days ahead.
4. The Phase 08 browser test books and checks in one of today's slots; after 23:30 India time none is left. It now
   skips with a printed reason after 23:20 India time instead of failing.
5. The Phase 14B browser test set a dose time 20 minutes ago; in the first 20 minutes after midnight that dose belongs to
   yesterday's medicine chart. It now stays within today.
6. The Phase 15A browser test admitted the patient two hours ago and expected no bed day; between midnight and 02:00
   India time the stay crosses midnight, where a bed day is rightly charged. The admission now stays within today.

