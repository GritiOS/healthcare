# Phase 15 – Hospital Operations

Status: **Done — 15A approved 2026-12-13, 15B 2026-12-15, 15C and 15D 2026-12-18** · Date: 2026-12-13 · Roadmap row 15 · Modules: O (Insurance & TPA), S (Operation
theatre), T (Inventory & purchase), BE (Housekeeping & biomedical maintenance, ADJ-14), BD (Ambulance), U (HR &
payroll); BA (Blood bank) see P15-2

## 1. Objective

Run the non-clinical and semi-clinical operations of a small or medium hospital on the cores built so far:
insurance and TPA business on top of the payer share (ADJ-11), the operation theatre on top of the encounter, order,
document, scheduling and stock cores, general stores, transfers and assets on top of the stock and procurement cores
(ADJ-10, ADJ-14), and HR on top of the user and staff record (ADJ-13, "one person record").

As before, no clinical or statutory content is shipped: checklists, consent wording, anaesthesia forms, payroll
components and statutory rules are entered by the hospital (D-08, CLN-10). Finalized records are never overwritten
or deleted; corrections are new versions or reversing entries with a reason.

## 2. Delivery

Four parts, each with its own review report and product-owner approval:

| Part | Content | Review |
|---|---|---|
| **15A Insurance and TPA** | §4–§6 | `PHASE_15A_REVIEW.md` |
| **15B Operation theatre** | §7–§9 | `PHASE_15B_REVIEW.md` |
| **15C Stores, assets and support services** (general items, indents, transfers, asset register and maintenance, housekeeping tasks, ambulance trips) | §10–§12 | `PHASE_15C_REVIEW.md` |
| **15D HR** (employees, shifts and rosters, attendance, leave, credential expiry, payroll) | §13–§15 | `PHASE_15D_REVIEW.md` |

## 3. Decisions

| # | Decision |
|---|---|
| — | Phase 14 approved 2026-12-13 (P14-1 … P14-4 stay open). Routine choices follow the recommended option (product-owner instruction). |
| P15-1 | **Open (legal/compliance):** statutory payroll (PF, ESI, professional tax, TDS, Form 16, bank payment file formats). Recommended and built by default: payroll computes only from components the hospital configures (fixed amounts or a percentage of other components); no statutory rate, ceiling or slab is shipped, and payslips say so. Statutory calculation needs professional validation before it is offered. |
| P15-2 | **Open (legal/scope):** blood bank (BA). A blood centre is separately licensed (Drugs and Cosmetics Rules; NBTC guidelines) and blood issue is safety-critical. The catalogue lists BA as a later specialty module. Recommended: not built in Phase 15; transfusions continue to be ordered as services and recorded in clinical notes. Building it needs a decision and the applicable rules. |
| P15-3 | **Open (integration):** electronic claims (NHCX, PM-JAY TMS, TPA portals). Recommended and built by default: claims are prepared, tracked and settled in the product and submitted outside it (portal, email, courier); electronic exchange is Phase 16 with ABDM. |
| P15-4 | **Open (legal):** surgical, anaesthesia and blood consent wording (as P14-3). The product records that the hospital's own signed form was obtained, with an optional scanned copy. |
| P15-5 | **Open (pricing, D-11):** which plans include insurance, OT, general stores and HR. Built as entitlements (`feature.module.insurance`, `feature.module.ot`, `feature.module.stores`, `feature.module.hr`) enabled by default at platform level like the other modules; plans and overrides can turn them off. |
| Q-1 | **Decided 2026-12-18** (product owner's standing approval; recommended option): payroll for a month is approved once the month is over in the branch's time zone; a draft can be worked out earlier (PHASE_15D_REVIEW M3). |
| Q-2 | **Decided 2026-12-18:** branch holidays of the holiday master are paid days off and are not counted as leave days (PHASE_15D_REVIEW m1). |
| Q-3 | **Decided 2026-12-18:** a leave type may prorate its yearly allowance by whole months in the year someone joins or leaves, chosen per leave type (PHASE_15D_REVIEW m8). |
| Q-4 | **Decided 2026-12-18:** staff without a department are seen only by holders of `employee:view` at their branch or above (PHASE_15D_REVIEW m12). |

## 4. Part A – routine choices (recommended options taken)

| # | Choice |
|---|---|
| R15-1 | **Payer master** (organization): code, name, kind `insurer`, `tpa`, `corporate` or `government_scheme`, contact person, email, phone, address, claim submission note, credit days (default 30), active flag. An insurer or scheme may name the TPA that administers it. Never deleted. |
| R15-2 | **Payer prices**: a payer may name a patient category (Phase 06) as its price list; tariffs for that category (existing tariff resolution) then price the services of visits billed to that payer. Without one, ordinary prices apply. |
| R15-3 | **Coverage**: a patient's coverage (Phase 07) may be linked to a payer (and its TPA); the free-text payer name stays for coverages without a master. |
| R15-4 | **Payer on the visit**: an OPD, emergency or inpatient visit may be marked as billed to one of the patient's active coverages (set, changed or cleared with a reason while the visit is open). New charges on it are priced by the payer's price list; charges already posted keep their price. The coverage is proposed when a bill of that visit is issued (payer share, R13-7). |
| R15-5 | **Pre-authorization** (mainly inpatient, cashless): numbered `numbering.preauth`; visit and coverage; requested amount, diagnosis and treatment text, expected stay, documents (patient documents, Phase 07); status `draft` → `submitted` → `query` ⇄ `submitted` → `approved` / `partially_approved` / `rejected`; `cancelled`. Every step is an event with time, user, note and (for approvals) amount and payer reference. **Enhancements** are further requests on the same pre-authorization; the approved total is the sum of approvals. |
| R15-6 | **Approved amount caps the payer share**: when a bill of a visit with approved pre-authorization is issued, the proposed payer share is the smaller of the bill total and the approved total not yet used by earlier bills of the visit; the biller may enter less, never more, unless they hold `claim:manage` and give a reason. |
| R15-7 | **Claims**: numbered `numbering.claim`; one per visit and coverage, made from the issued bills with a payer share; claimed amount = their open payer share; documents; status `draft` → `submitted` → `query` ⇄ `submitted` → `settled` / `partially_settled` / `rejected`; `cancelled` while draft. Submission date, payer claim reference, events as for pre-authorizations. |
| R15-8 | **Settlement**: one or more settlement entries per claim: amount received, TDS deducted by the payer, disallowed amount with reason, payer reference (UTR), date. The amount received is recorded as payer payments on the claim's bills (13A), oldest first. A disallowed amount is either **moved to the patient share** (patient then owes it) or **written off** (a new bill column `payer_written_off_minor`); each needs `claim:settle` and a reason. TDS is a receivable recorded on the claim (no accounting entries; accounting export is Phase 16). |
| R15-9 | **Reports** (screen and CSV): pre-authorizations by status; claims by status with days since submission; payer receivables ageing by payer (0–30, 31–60, 61–90, 90+ days from submission, or from the bill date for unclaimed payer shares); settlement and deduction summary by payer. |
| R15-10 | **Screens**: Payers (set-up), Insurance desk (pre-authorization tracker and claim workbench with filters), pre-authorization and claim pages, settlement entry, payer on the visit and on the inpatient chart, insurance reports. |
| R15-11 | Entitlement `feature.module.insurance`, enabled by default (P15-5). Read-only subscription states: pre-authorizations, claims and settlements continue (they collect money); payer set-up is refused. |

## 5. Part A – rules

| # | Rule |
|---|---|
| IN-01 | Pre-authorization and claim events are insert-only; a decided pre-authorization or settled claim is final (a reversal is a new entry with a reason). |
| IN-02 | Patient payable and payer payable stay separate on every bill; the payer share never exceeds the approved pre-authorization without an explicit, audited override. |
| IN-03 | Settlement entries are insert-only; their payments follow the 13A payment rules (no deletes; reversals by refund or credit note). |
| IN-04 | Claim documents are patient documents (encrypted storage); no PHI in file names, URLs or logs. |

## 6. Part A – permissions, settings and acceptance criteria

| Permission | Meaning | Default roles |
|---|---|---|
| `payer:manage` | Payer master, payer price list | Hospital Admin (organization) |
| `insurance:view` | Insurance desk, pre-authorizations, claims, reports | Branch Admin, Billing Executive, Accountant, Insurance Executive |
| `preauth:manage` | Create, submit, record queries and decisions, enhancements; payer on the visit | Billing Executive, Insurance Executive |
| `claim:manage` | Create and submit claims, record queries; override the approved cap | Insurance Executive, Accountant |
| `claim:settle` | Settlement entries, move or write off disallowed amounts | Accountant |

New role template **Insurance Executive** (branch scope). Settings: `numbering.preauth`
(`{HOSPITAL}/PA/{FY}/{SEQ:5}`), `numbering.claim` (`{HOSPITAL}/CL/{FY}/{SEQ:5}`).

| # | Criterion |
|---|---|
| AC-1 | Payers (kinds, TPA link, price list), duplicate code, coverage linked to a payer. |
| AC-2 | Payer on a visit: set with a reason, new charges priced by the payer's price list, earlier charges unchanged. |
| AC-3 | Pre-authorization life cycle with query, approval, enhancement and rejection; events; cap on the bill's payer share and its override. |
| AC-4 | Claim from bills, submission, query, settlement with TDS and disallowed amount moved to the patient or written off; balances. |
| AC-5 | Reports: pre-authorizations, claims, receivables ageing, settlements; CSV. |
| AC-6 | Permissions, isolation, entitlement, read-only behaviour, patient merge. |
| AC-7 | Browser test: payer set-up → inpatient with coverage → pre-authorization approved and enhanced → final bill with payer share → claim submitted → partial settlement with a deduction moved to the patient → patient pays → receivables clear. |

### Part A – implementation notes (routine choices taken while building)

- The payer of a visit is stored on the encounter (`payer_coverage_id`); a bill of the visit proposes it.
- Pre-authorizations and claims need a coverage linked to an active payer master; free-text coverages can still carry
  a payer share on a bill but cannot be claimed.
- The approved cap applies once any pre-authorization of the visit is past draft (approved total of the
  non-cancelled ones minus the payer share already billed); with none, the payer share is not capped.
- A claim is closed when nothing is outstanding: `rejected` when nothing was received or deducted as TDS, `settled`
  when nothing was disallowed, otherwise `partially_settled`. TDS counts as settled on the bill.
- Billing Executive holds `preauth:manage` as in §6, so it may set the payer of a visit.
- The inpatient chart's "Issue bill" opens the bill form so the payer share can be entered (it issued directly
  before).

## 7. Part B – routine choices (recommended options taken)

| # | Choice |
|---|---|
| R15-20 | **Theatres** per branch (code, name, active) as scheduling resources; OT equipment is recorded in the asset register (15C). |
| R15-21 | **Surgery request** on an inpatient (or day-care OPD) visit by a surgeon: procedure (a service of kind `procedure`, or free text), side, urgency (`elective`, `urgent`, `emergency`), planned duration, surgeon, assistant, anaesthetist, anaesthesia type (hospital list), notes. |
| R15-22 | **Scheduling**: a request is booked to a theatre and time; theatre, surgeon and anaesthetist overlaps are refused (the scheduling conflict logic, one implementation); rescheduling and cancellation with a reason. OT list per day and theatre. |
| R15-23 | **Pre-operative checklist**: hospital-defined items (organization master, each mandatory or optional), completed per surgery with time and user. Surgery cannot start until every mandatory item is done and consent is recorded (S business rule; P15-4). |
| R15-24 | **Intra-operative record**: times (in theatre, anaesthesia start, incision, closure, out of theatre), anaesthesia record and operation notes as clinical documents of new kinds `anaesthesia_record` and `operation_note` (free-text sections, signed, versioned), post-operative orders through the existing order service. |
| R15-25 | **Consumables and implants** issued from an OT store to the surgery (stock core, FEFO, batch; implants with serial and batch recorded), charged to the visit at MRP or price; returns while unbilled (as ward supply, 14B). |
| R15-26 | **OT charges**: theatre charge and surgeon and anaesthetist fees as services posted at completion; **packages** (a priced service of kind `package` with included services; charges inside the package are posted at zero and the excess beyond the package is charged) — package rules are entered by the hospital. |
| R15-27 | OT register report (CSV); entitlement `feature.module.ot`. |

## 8. Part B – rules

| # | Rule |
|---|---|
| OT-01 | No surgery starts without consent recorded and every mandatory checklist item completed. |
| OT-02 | A theatre, surgeon or anaesthetist cannot be booked for overlapping times. |
| OT-03 | Operation notes and anaesthesia records follow clinical document versioning (never overwritten). |

## 9. Part B – acceptance criteria

AC-B1 theatres and checklist set-up · AC-B2 request, booking, conflicts, reschedule and cancel · AC-B3 checklist and
consent gate · AC-B4 times, notes and anaesthesia record with versioning · AC-B5 consumables and implants with stock and
charges · AC-B6 OT and package charges · AC-B7 permissions, isolation, entitlement · AC-B8 browser test: request →
booking → checklist → surgery → notes → consumables → charges.

### Part B – implementation notes (routine choices taken while building)

- Surgeries are requested on any open visit (inpatient, OPD or direct day-care visit) with `surgery:request`, checked
  at the visit's department when it has one, otherwise its branch. The surgeon and anaesthetist must be active
  prescribers; the assistant any active staff member.
- Booking end = start + planned minutes. Overlaps are checked against booked and running surgeries for the theatre,
  the surgeon and the anaesthetist (either role), under advisory locks taken in a fixed order; a doctor on approved
  leave (Phase 08 leave) is refused (`409 on_leave`). OPD appointments are not checked against OT bookings.
- A change to a booked surgery (team or planned minutes) keeps the slot only if it still fits; moving a booking needs
  a reason. A surgery holding unreturned consumables cannot be cancelled.
- Checklist items and consent are recorded while requested or booked; each item once, with a snapshot of its label
  and mandatory flag. Starting sets the in-theatre time to now if not recorded.
- Times are recorded while the surgery runs: in order (in theatre ≤ anaesthesia start ≤ incision ≤ closure ≤ out of
  theatre) and not in the future.
- Completion needs the out-of-theatre time and a signed operation note. It posts the charges the user confirms; the
  screen proposes the theatre's charge, the procedure service (credited to the surgeon) and the anaesthesia type's
  charge (credited to the anaesthetist). A completed or cancelled surgery is final.
- Packages: the package service is charged once at its tariff (credited to the surgeon); a completion charge whose
  service the package includes is posted at zero up to the included quantity ("in package"), the excess at tariff.
  Consumables are charged on issue, outside the package. Package rules are set with `master:edit`.
- Operation notes and anaesthesia records are clinical documents whose content names the surgery: one current
  document of each kind per surgery (draft or signed), written by any doctor with `clinical_document:write` for a
  booked, running or completed surgery, amended by new version (OT-03).
- Consumables and implants are items of the pharmacy item master (`medicines`) until the general item master of 15C;
  issued from any active store of the branch (FEFO or a chosen batch), charged at MRP with tax included; an implant is
  issued one at a time with its serial number. Stock movements `ot_issue` and `ot_return`.
- The OT register lists booked, running, completed and cancelled surgeries by the local date of the in-theatre time
  (else the booked start); CSV with the formula-injection guard.

## 10. Part C – routine choices (recommended options taken)

| # | Choice |
|---|---|
| R15-40 | **General items** (organization master: code, name, unit, category, optional HSN and tax code, batch-tracked or not, reorder levels per store). The stock core is extended so a stock row names either a medicine or an item (one ledger, ADJ-10); purchase orders, goods receipts, purchase returns and adjustments accept items. |
| R15-41 | **Stores** gain kinds `central`, `department`, `ot` besides `pharmacy`; a department store belongs to a department. |
| R15-42 | **Indents**: a department or ward requests items from a store; the store issues in full or part (FEFO), closes or rejects with a reason; issues are stock movements `indent_issue`; consumption by department report. |
| R15-43 | **Transfers** between stores of the organization (within and across branches): dispatched (stock out, in transit) and received (stock in), with discrepancies recorded with a reason. |
| R15-44 | **Asset register** (ADJ-14): asset number (`numbering.asset`), name, category, location (branch, department, ward or theatre), serial, make and model, vendor, purchase date and cost, warranty and AMC end dates, status `in_use`, `under_repair`, `condemned`. Condemned assets stay in the register. |
| R15-45 | **Maintenance**: preventive schedules per asset (every N days), breakdown tickets (raised by any user with `asset:report`), work records (action, parts, cost, vendor, downtime), calibration due dates; due and overdue lists. |
| R15-46 | **Housekeeping tasks**: tasks for areas and beds (the bed `cleaning` state from 14A creates a task; others are raised by hand), assigned, started, done; turnaround report. |
| R15-47 | **Ambulance**: vehicles are assets of category ambulance; trips (patient optional, pickup, drop, driver, start and end time and odometer, charge as a service on the patient's visit when billed). |
| R15-48 | Entitlement `feature.module.stores` (general items, indents, transfers, assets, housekeeping, ambulance). |

## 11. Part C – rules

| # | Rule |
|---|---|
| ST-01 | Stock changes only through ledger movements (indent issues, transfers, receipts, adjustments); no direct quantity edits. |
| ST-02 | A transfer's stock is in transit until received; received quantity plus recorded discrepancy equals dispatched. |
| ST-03 | Assets, tickets and work records are never deleted. |

## 12. Part C – acceptance criteria

AC-C1 items and stores · AC-C2 purchase and receipt of items · AC-C3 indents and consumption · AC-C4 transfers with
discrepancy · AC-C5 assets, maintenance schedules, tickets, calibration · AC-C6 housekeeping tasks from bed cleaning ·
AC-C7 ambulance trips and charges · AC-C8 permissions, isolation, entitlement · AC-C9 browser test: item set-up → PO →
receipt → indent issued to a ward → transfer → asset breakdown and repair → bed cleaning task (and an ambulance trip).

### Part C – implementation notes (routine choices taken while building)

- One ledger: `stock_batches`, `stock_movements`, `goods_receipt_lines`, `purchase_order_lines` and
  `purchase_return_lines` name either a medicine or an item (exactly one). Items carry MRP 0 (the MRP check now applies
  to medicines only); an item that is not batch-tracked is batched per receipt line as `<GRN number>/<line>` without an
  expiry. Pharmacy sale, ward administration and OT issue keep allocating medicines only, so item batches never reach
  a patient bill through those flows.
- The stock core (stock, purchasing, reports) opens with either `feature.module.pharmacy` or `feature.module.stores`;
  items, indents, transfers, assets, housekeeping and ambulance need `feature.module.stores`. Purchase and receipt
  screens list medicines and items together as "articles".
- Indents are raised for a department or ward (`indent:create`, checked at that department; requesters see the
  branch's active stores through a lookup endpoint) on a store of the same branch; the store issues with
  `indent:issue` (FEFO), in one or more issues, each an `indent_issue` movement booked as consumption of the
  department; it rejects (while nothing is issued) or closes with a reason; the requester can withdraw a submitted
  indent. Consumption by department is a stock report.
- Transfers: dispatched by a holder of `stock:transfer` at the sending store (FEFO, batch kept), received at the
  receiving store; a short receipt needs a reason per line and the shortfall is kept on the transfer line as a
  discrepancy, so received plus discrepancy equals dispatched (ST-02); cross-branch transfers are allowed within the organization.
- Assets follow their department for access (else the ward's department, else the branch). Users with only
  `asset:report` see a reportable list and raise tickets; `under_repair` is derived from an open ticket marked out of
  service and clears when its repair is recorded. Preventive or calibration work moves the schedule's next due date to
  the work date plus its interval; the due list shows the next 30 days and overdue items. Condemning is refused while
  tickets are open or ambulance trips are booked, and stops the asset's schedules.
- Bed cleaning: IPD publishes bed events through a small registry (`BedHousekeeping`), so IPD does not import the
  facilities module. A bed entering `cleaning` creates one open `bed_cleaning` task when the stores module is enabled;
  marking the task done makes the bed available, and a bed cleaned on the bed board closes its task. Bed tasks cannot
  be cancelled; area tasks are raised by hand. Turnaround is averaged over tasks done on the day (branch time zone).
- Ambulance trips use assets of kind ambulance that are in use. Starting needs an odometer not below the vehicle's last
  completed trip and a vehicle not on another trip; completing needs an end reading not below the start. A trip with a
  charge service and an open visit posts the charge (origin `ambulance`) on completion. Trips are linked to the
  patient record and timeline.
- Two permission templates added: `biomedical_engineer` (assets) and `housekeeping_supervisor` (housekeeping).

## 13. Part D – routine choices (recommended options taken)

| # | Choice |
|---|---|
| R15-60 | **Employee record** extends the user and staff record (no second person record, ADJ-13): employee number (`numbering.employee`), designation, department, employment type, joining and leaving dates, reporting manager, bank account (masked, encrypted), emergency contact; staff without a login (e.g. housekeeping) are employees without a user account but in the same person table. |
| R15-61 | **Credentials**: registrations and licences with number, authority and expiry; expiry alerts (30 days) to HR and the employee by email. |
| R15-62 | **Shifts and rosters**: shift master (name, start, end, crossing midnight), weekly or monthly rosters per department; nurse rosters are rosters of nursing departments. |
| R15-63 | **Attendance**: daily entries (present, absent, half day, leave, weekly off, holiday) by hand or by CSV import (biometric export); late and overtime from the roster. |
| R15-64 | **Leave**: leave types with yearly entitlement and carry-forward set by the hospital; requests, approval by the manager or HR, balances. |
| R15-65 | **Payroll** (P15-1): components (earning or deduction, fixed or a percentage of other components) per employee; monthly runs computing gross, deductions and net from attendance (loss of pay), locked when approved; payslip PDFs; no statutory rules shipped. |
| R15-66 | Entitlement `feature.module.hr`; employees see their own attendance, leave and payslips (self-service in the staff app). |

## 14. Part D – rules

| # | Rule |
|---|---|
| HR-01 | One person record: an employee is the staff member's record, never a copy. |
| HR-02 | An approved payroll run is final; corrections are arrears in a later run. |
| HR-03 | Bank details are encrypted and shown masked; payroll amounts are visible only to `payroll:view` holders and the employee. |

## 15. Part D – acceptance criteria

AC-D1 employees with and without login · AC-D2 credentials and expiry alerts · AC-D3 shifts, rosters · AC-D4 attendance
by hand and import · AC-D5 leave types, requests, approval, balances · AC-D6 payroll components, run, approval, payslip ·
AC-D7 permissions, isolation, entitlement, self-service · AC-D8 browser test: employee → roster → attendance import →
leave → payroll run → payslip.

### Part D – implementation notes (routine choices taken while building)

- One person record: a staff user is linked by membership and their name and contact come from the login; staff
  without a login hold their own and can be linked to a login later. Bank account numbers are stored encrypted and
  shown as their last four digits (HR-03).
- Rosters are a plan, one shift or weekly off per employee and day, edited a week at a time. Heads of department and
  nursing supervisors plan their own department; shifts belong to the branch.
- Attendance is one entry per day, by hand or by CSV import (all rows checked before any is saved). Late minutes are
  measured from the rostered shift start after its grace; overtime is time worked beyond the shift length on a
  present day; an out time before the in time is the next morning.
- Approved leave is not copied into attendance. A day without an entry counts as the leave; an absence marked before
  the leave was approved is covered by it; a day marked as leave without approved leave is loss of pay. Branch
  holidays without an entry are paid days off (Q-2).
- Leave days are calendar days less rostered weekly offs and branch holidays, one calendar year per request, with
  balances worked out on the fly: allowance (prorated for the year of joining or leaving when the type says so,
  Q-3), carry-forward up to the type's limit, adjustments, less approved leave. Leave approvers over the employee and
  the reporting manager decide; nobody decides their own leave; an employee gives back approved leave only before it
  starts.
- Loss of pay covers absences, the uncovered half of a half day, unpaid leave, leave days nobody approved, days
  outside employment and, by setting, unmarked days. It reduces components marked prorated; percentages are taken of
  fixed components only.
- One live payroll run per branch and month and one live payslip per employee and month. Runs are approved once the
  month is over (Q-1), by a holder of `payroll:approve`, after working the payslips out again; an approved run closes
  the month's attendance and leave for the people it paid and for its branch. Payslips state that no statutory
  deduction is computed (P15-1).
- Credential expiry alerts go to the employee and the HR mailbox once per expiry date, judged in the organization's
  time zone, and not while HR is turned off.

## 16. Out of scope

Blood bank (P15-2), dietary and kitchen (BB), CSSD (BC), patient feedback (BF), electronic claims (P15-3, Phase 16),
accounting export and bank payment files (Phase 16), biometric device integration beyond CSV import (Phase 16).
