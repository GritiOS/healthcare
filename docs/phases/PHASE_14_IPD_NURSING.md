# Phase 14 – IPD, Nursing & Emergency

Status: **14A and 14B approved, 14C in review** · Date: 2026-12-13 · Roadmap row 14 · Modules: P (IPD), R (Ward & bed management),
Q (Nursing), AC (Emergency, ADJ-12), AF (Medical records, ADJ-15)

## 1. Objective

Take a patient from an admission decision to discharge: wards and beds with a live bed board, admission with a bed,
bed charges that accrue by rule, transfers, daily progress notes and orders, interim and final bills, discharge with
a signed summary and clearances. Then the nursing record (assessments, charting, intake and output, medication
administration against inpatient medication orders, tasks and handover), the emergency department (rapid and
unknown-patient registration, hospital-defined triage, disposition into IPD) and the medical-records checks on a
discharged file.

The same Encounter core, clinical documents, order service, charge service and billing are reused (ADJ-13): an
admission is an encounter of type `ipd`, an emergency visit an encounter of type `emergency`. Signed clinical
records are never overwritten: corrections are new versions with a reason. No clinical content (assessment
scales, triage scales, care plans, discharge templates) is shipped; hospitals enter their own (D-08, CLN-10).

## 2. Delivery

Three parts, each with its own review report and product-owner approval:

| Part | Content | Review |
|---|---|---|
| **14A Wards, beds and IPD** | §4–§7 | `PHASE_14A_REVIEW.md` |
| **14B Nursing and inpatient medication** | §8–§10 | `PHASE_14B_REVIEW.md` |
| **14C Emergency and medical records** | §11–§13 | `PHASE_14C_REVIEW.md` |

## 3. Decisions

| # | Decision |
|---|---|
| — | Phase 13 approved 2026-12-13 (P13-1, P13-2 stay open). Routine choices follow the recommended option (product-owner instruction). |
| P14-1 | **Open (legal):** death records. The product records the time of death, the recording doctor and the cause as written in the discharge summary; it does not produce the Medical Certificate of Cause of Death (Form 4/4A under the Registration of Births and Deaths Act) or report to the registrar until the format is confirmed. |
| P14-2 | **Open (legal):** medico-legal cases (14C). The product records the MLC flag, police station, intimation time and officer, restricts access and amendment, and prints no statutory form until the format is confirmed. |
| P14-3 | **Open (legal):** DAMA/LAMA and admission consent wording. The product stores that a signed acknowledgement was obtained (and an optional scanned copy as a patient document); the hospital supplies its own form text. |
| P14-4 | **Open (pricing, D-11):** the 30-day trial uses the Professional plan, whose bed limit is 0, so a hospital on trial cannot add beds. Recommended: hospital and enterprise sign-ups trial the Hospital plan. Until decided, nothing changes; a platform override can raise a tenant's bed limit. `feature.module.ipd` and `feature.module.emergency` are enabled by default like the other modules; the bed limit (hard, at bed activation) still applies. |

## 4. Part A – routine choices (recommended options taken)

| # | Choice |
|---|---|
| R14-1 | **Bed categories** (organization master: code, name, e.g. "General ward", "Private room", "ICU") each linked to a priced service of kind `bed`; the day rate comes from the existing tariff resolution (organization → hospital → branch). Changing a tariff affects days charged after the change. |
| R14-2 | **Wards** per branch (code unique per branch, name, optional department, active flag); **beds** per ward (code unique per ward, optional room label, category, active flag). Activating a bed counts against `limit.beds` (hard; existing beds are never deactivated by a downgrade). A bed is never deleted. |
| R14-3 | **Bed status**: available → reserved (for a pending admission) → occupied → cleaning → available; any free bed can be blocked (maintenance, isolation) with a reason and unblocked. Occupied and cleaning are set by admissions and discharges, not by hand. A bed holds one patient (mother–baby and other exceptions later). |
| R14-4 | **Admission requests**: a doctor advises admission on an OPD (or direct) visit: expected date, bed category, department, treating doctor, reason, estimate note. Requests appear at the admission desk; they are admitted or cancelled with a reason. Direct admission without a request is allowed. |
| R14-5 | **Admission** creates an encounter of type `ipd` (numbered `numbering.visit`, as every encounter) and an admission record numbered `numbering.admission` (IP number, per hospital and financial year): patient, admitting and treating doctor, department, source (OPD visit, direct; emergency in 14C), admitted at, expected discharge date, attendant (name, relation, phone), and that the consent was obtained (P14-3). A bed may be assigned at once or later. One open admission per patient per hospital (unique index). Admissions count as visits for `limit.monthly_visits` like other non-emergency encounters. |
| R14-6 | **Transfers** are events on the admission, each with time, reason and user: bed (within or across wards of the branch), treating doctor, department. A bed transfer closes the current bed stay and opens a new one; the old bed goes to cleaning. |
| R14-7 | **Bed charges** (charge origin `bed`): one charge per calendar day at the rate of the bed category the patient held at the end of that day (or at discharge). The admission day is charged; the discharge day is charged only if the discharge is after `ipd.checkoutTime` (default `12:00`). A day without a bed (waiting for a bed) is not charged. Days are posted by the nightly job and before every interim or final bill; posting is idempotent (one charge per admission and day). |
| R14-8 | **Clinical record during the stay**: progress notes (new document kind `progress_note`, many per admission, signed by doctors) and the existing documents (vitals, notes, diagnosis) and orders (lab, radiology, procedure) on the `ipd` encounter. Inpatient medication orders are 14B. |
| R14-9 | **Bills**: interim bills are ordinary bills of the admission's unbilled charges at any time; deposits (13A) are taken at admission and applied to bills. The final bill is the last bill, issued at discharge clearance. |
| R14-10 | **Discharge**: the treating doctor initiates it with the discharge type (normal, on request, DAMA/LAMA with acknowledgement, referred with destination, absconded, death with time of death) and expected time; writes the **discharge summary** (new kind `discharge_summary`, free-text sections the hospital fills: diagnosis, presenting complaints, course, procedures, investigations, condition at discharge, medicines and advice, follow-up), signed by a doctor; clearances follow; the desk completes the discharge. Absconded and death discharges do not wait for the summary to be signed but it stays on the incomplete list. |
| R14-11 | **Clearances** configured per branch in `ipd.dischargeClearances` (default `["summary","billing"]`; `pharmacy` and `nursing` become available in 14B): *summary* — a signed discharge summary; *billing* — no unbilled charges after the final bed day is posted, and the patient balance settled or the remaining amount explicitly left due by a holder of `discharge:allow_due` with a reason. |
| R14-12 | Completing the discharge finishes the encounter, closes the bed stay, sends the bed to cleaning, and records discharged at/by. A discharged admission is final. An admission can be **cancelled** (reason) only if it has no signed documents, no orders and no bills; its unbilled charges are cancelled and the bed freed. |
| R14-13 | **Screens**: bed board (wards, beds by status, patient on each), admission desk (requests, admit, census), inpatient chart (admission details, bed stays and transfers, notes, orders, charges and bills, discharge), ward setup. Prints: admission form and wristband label (Code 128 IP number, name, UHID, age/sex, admission date, treating doctor) and discharge summary PDF. |
| R14-14 | **Reports** (screen and CSV): census (current inpatients by ward), admissions and discharges by period with discharge type, bed occupancy by ward and category (bed-days occupied ÷ bed-days available), average length of stay. |
| R14-15 | Entitlement `feature.module.ipd`, enabled by default (P14-4). Read-only subscription states: existing inpatients keep being treated, transferred, billed and discharged; new admissions and ward set-up changes are refused (SUBSCRIPTION_MATRIX: open encounters can be completed). |

## 5. Part A – rules

| # | Rule |
|---|---|
| IP-01 | One open admission per patient per hospital; one patient per occupied bed (unique partial indexes, row locks on the bed). |
| IP-02 | Bed stays never overlap for an admission; a stay is closed only by a transfer or the discharge. |
| IP-03 | Bed-day charges are unique per admission and day and are never recomputed once billed (reversals through credit notes). |
| IP-04 | Admission events, bed stays and discharge records are never deleted; discharged and cancelled admissions are final. |
| IP-05 | A signed discharge summary is changed only by a new version with a reason (Phase 10 versioning). |

## 6. Part A – permissions and settings

| Permission | Meaning | Default roles |
|---|---|---|
| `ward:manage` | Bed categories, wards, beds, block and unblock | Branch Admin |
| `ipd:view` | Bed board, census, inpatient chart, IPD reports | Branch Admin, Doctor, Nurse, Receptionist, Billing Executive |
| `admission:request` | Advise admission from a visit | Doctor |
| `admission:manage` | Admit, assign and transfer beds, change doctor or department, cancel, complete discharge | Branch Admin, Receptionist |
| `bed:housekeeping` | Mark a bed cleaned | Branch Admin, Nurse, Receptionist |
| `discharge:initiate` | Initiate discharge, write the discharge summary and progress notes | Doctor |
| `discharge:allow_due` | Discharge with an amount left due | Branch Admin, Accountant |

Owner and Hospital Admin hold all keys.

| Key | Default | Meaning |
|---|---|---|
| `numbering.admission` | `{HOSPITAL}/IP/{FY}/{SEQ:5}` (financial year, hospital; defined in Phase 06) | IP numbers |
| `ipd.checkoutTime` | `12:00` | The discharge day is charged when discharge is after this time |
| `ipd.dischargeClearances` | `["summary","billing"]` | Clearances needed before discharge |

## 7. Part A – acceptance criteria

| # | Criterion |
|---|---|
| AC-A1 | Bed categories with tariffs, wards, beds; bed limit at activation; block and unblock; bed board. |
| AC-A2 | Admission request from an OPD visit → admission with deposit and bed; one open admission per patient; wristband and admission form. |
| AC-A3 | Bed, doctor and department transfers with history; bed states (reserved, occupied, cleaning, available). |
| AC-A4 | Bed-day charges by the rule (admission day, check-out time, category at end of day, no bed no charge), idempotent; interim bill. |
| AC-A5 | Progress notes and orders on the admission; discharge summary versioning. |
| AC-A6 | Discharge: types, clearances (summary, billing, allow-due), final bill, bed to cleaning; cancellation rules. |
| AC-A7 | Reports: census, admissions and discharges, occupancy, average length of stay, CSV. |
| AC-A8 | Permissions, isolation, entitlement, read-only behaviour, merge and timeline. |
| AC-A9 | Browser test: ward set-up → admission request → admission with deposit and bed → transfer → progress note → interim bill → discharge summary → final bill → discharge → bed cleaned. |

### Part A – implementation notes (2026-12-13)

Built as designed, with these routine choices (recommended options): a bed given at admission or by transfer stays
*reserved* until the ward receives the patient; bed categories are edited with `master:edit` like other
organization masters; the wristband uses the 50 × 25 mm label size of specimen labels; inpatient bills are ordinary
bills of the inpatient visit; the bed-day job runs hourly (posting only complete days, so it is idempotent); the
billing clearance also counts bed days that the discharge would still charge; `numbering.admission` keeps its
Phase 06 format `{HOSPITAL}/IP/{FY}/{SEQ:5}`. Review: [PHASE_14A_REVIEW.md](PHASE_14A_REVIEW.md).

## 8. Part B – routine choices (recommended options taken)

| # | Choice |
|---|---|
| R14-20 | **Inpatient medication orders**: doctors order medicines on the admission (medicine, dose, route, frequency, start, end or duration, PRN with indication, instructions) as a signed order set; changes stop the old order and start a new one (never edited). Frequencies map to administration times from a hospital-defined frequency master (for example `1-0-1` → 08:00, 20:00). |
| R14-21 | **MAR**: the schedule of due doses per order; nurses record each dose as given (time, dose, batch if issued from ward stock), held, refused or omitted with a reason; late entries are flagged with the delay. PRN doses are recorded on demand. Nothing is deleted; a wrong entry is marked entered in error with a reason. |
| R14-22 | **Ward medication supply** (pharmacy): the pharmacy issues medicines against inpatient orders to the patient (FEFO, charged to the admission at MRP as pharmacy lines on the IPD bill); unused medicines are returned before discharge (clearance *pharmacy*). |
| R14-23 | **Nursing documentation**: nursing assessment and care plan as template notes (hospital templates, Phase 10); vitals charting reuses Phase 10 vitals with a chart view; intake and output entries (kind, route, volume, time) with 24-hour balance; nursing notes; shift handover note per ward and shift. All time-stamped at entry; back-dated entries flagged as late. |
| R14-24 | **Tasks**: due doses, pending specimen collections and order-derived tasks on the nursing station board per ward; tasks are completed by the documenting action itself. |
| R14-25 | Clearance *nursing*: no due doses left unrecorded and the handover written; clearance *pharmacy*: no issued medicine awaiting return. |
| R14-26 | Permissions `medication_order:write` (Doctor), `mar:record` and `nursing:chart` (Nurse), `ward_supply:issue` (Pharmacist); new role template **Nursing Supervisor** (nursing plus bed housekeeping and transfers within the ward). |

## 9. Part B – rules

| # | Rule |
|---|---|
| NU-01 | Every administration record has who, when (recorded and actual), dose and outcome; omissions need a reason. |
| NU-02 | Entries are time-stamped at entry; an actual time more than `nursing.lateEntryMinutes` (default 60) before entry is flagged late. |
| NU-03 | Medication orders and MAR entries are never edited or deleted. |

## 10. Part B – acceptance criteria

AC-B1 medication orders and schedule · AC-B2 MAR outcomes, PRN, late flag · AC-B3 ward supply, charge and return ·
AC-B4 nursing notes, I/O balance, charting, handover · AC-B5 station board and tasks · AC-B6 nursing and pharmacy
clearances · AC-B7 permissions, isolation, entitlement, read-only · AC-B8 browser test: order → supply → MAR →
I/O → handover → discharge with all clearances.

### Part B – implementation notes (2026-12-13)

Built as designed, with these routine choices (recommended options) and deviations:

- The frequency master is an organization master (`master:edit`); due doses are computed from it in the hospital
  time zone, not stored. So that a schedule never moves, the times of a frequency used by an order cannot change
  (`409`): it is deactivated and a new one added.
- An order set is several orders posted together; there is no separate signing step (the doctor's write is the
  signature, as for prescriptions).
- Ward supply is charged at MRP, tax inclusive, one charge per supply line; a return is allowed only while that
  charge is unbilled (after billing, a credit note is the route, and it does not return stock).
- **Deviation (R14-25)**: pharmacy clearance is given by the pharmacist after reconciling returns (or is met when
  nothing was supplied); a new issue resets it. The system cannot know which unused medicines are "awaiting return".
- **Deviation (R14-23)**: nursing assessment and care plan are nursing notes of those kinds (free text), not Phase 10
  templates; vitals charting uses the Phase 10 vitals as they are, without a separate inpatient chart view.
- **Deviation (R14-26)**: the Nursing Supervisor template gets nursing and bed housekeeping, not transfers:
  `admission:manage` also admits, discharges and cancels, so it stays with the desk; a hospital can grant it.
- The station board is computed (no task table): doses overdue or due in the next hours and samples to collect.
- Discharge completion stops active orders; an admission with medicines ordered can no longer be cancelled.

Review: [PHASE_14B_REVIEW.md](PHASE_14B_REVIEW.md).

## 11. Part C – routine choices (recommended options taken)

| # | Choice |
|---|---|
| R14-40 | **Emergency registration** never blocked by billing, plan limits, subscription state or missing data (SUBSCRIPTION_MATRIX): known patient, or unknown patient ("Unknown male ~40 y", unknown flag, temporary name, regular UHID) merged later with the existing merge tool. Encounter type `emergency`, numbered `numbering.visit`, exempt from `limit.monthly_visits`. |
| R14-41 | **Triage**: hospital-defined triage categories (name, colour, order, target time) — no scale shipped (CLN-10); category, time and user recorded; re-triage keeps history. |
| R14-42 | **ER board**: bays as beds of an emergency ward (reusing R14-2); waiting, triaged, under treatment, awaiting disposition; time since arrival against the triage target. |
| R14-43 | **Disposition**: admit (creates the IPD admission linked to the emergency encounter), refer out (destination, letter), discharge (summary and prescription), death (P14-1), LAMA (P14-3). Billing deferred: charges accrue and are billed at disposition. |
| R14-44 | **MLC** flag with police details (P14-2); access to MLC records needs `mlc:access` and is audited; amendments need a reason and are listed. |
| R14-45 | **Medical records (AF)**: discharge file completeness checklist per branch (configured items such as signed summary, signed consent scan, all results reviewed); deficiencies per doctor with ageing; record requests and release-of-information log (who, what, purpose, released at); legal hold flag on a patient. |

## 12. Part C – rules

| # | Rule |
|---|---|
| ER-01 | No check refuses an emergency registration or emergency treatment for billing, limits or subscription state. |
| ER-02 | Unknown-patient records keep their temporary identity history after a merge. |
| MR-01 | Release of information is logged with the requester, purpose and items released; logs are insert-only. |

## 13. Part C – acceptance criteria

AC-C1 emergency registration (known, unknown, during read-only and over the visit limit) · AC-C2 triage and ER
board · AC-C3 dispositions including admission into IPD · AC-C4 MLC restrictions and audit · AC-C5 file
completeness, deficiencies, release log · AC-C6 permissions, isolation, entitlement · AC-C7 browser test: unknown
patient → triage → treatment and order → admission → merge with the real patient.

### Part C – implementation notes (2026-12-13)

Built as designed, with these routine choices (recommended options) and deviations:

- Emergency and medical records live in the IPD module: they share wards, beds and admissions directly.
- Emergency bays are beds of a ward of kind `emergency`; they count toward `limit.beds`, are left out of the bed board
  and of admission, and go to cleaning when the patient leaves.
- An emergency visit starts `in_progress` without a doctor until one takes the case; it is excluded from the monthly
  visit gauge. Its charges stay on the emergency visit and are billed there; disposition is not blocked by payment.
- An admit disposition creates the admission directly (source `emergency`, linked to the emergency visit) under
  `emergency:dispose`; no separate admission request.
- **Deviation (R14-44)**: the permission is `mlc:access`, not `mlc:view`, so time-limited support access (every
  `:view` permission) does not reveal medico-legal details. Other users see that a case is medico-legal, not its
  details or amendment reasons.
- **Deviation (R14-43)**: no referral letter PDF; the destination and a note are recorded. Death and LAMA record the
  time and the acknowledgement of the hospital's own form; no statutory forms (P14-1, P14-2, P14-3 stay open).
- The triage scale is an organization master (`triage:configure`); none is shipped.
- Medical records is part of the IPD feature. A file is complete when every active checklist item is checked, no
  deficiency is open and the discharge summary is signed; it can be reopened with a reason. Deficiencies are resolved
  by the doctor they were raised against (or medical records).
- A legal hold blocks merging only; records are never deleted in any case.
- Request decisions are set once in the database (`app.allow_once`).
- ER-02: an unknown patient merged into the real record keeps its temporary identity on the merged record; the
  emergency case moves to the survivor.
- A case can be cancelled as registered in error only before a note is signed or an order placed.

Review: [PHASE_14C_REVIEW.md](PHASE_14C_REVIEW.md).

## 14. Out of scope

Operation theatre and surgical packages (Phase 15), insurance pre-authorization and claims (Phase 15), diet
orders and kitchen (Phase 15), barcode wristband scanning (Phase 16), nurse rosters (Phase 15 with HR), ABDM
discharge-summary sharing (Phase 16), death certificate and statutory MLC forms (P14-1, P14-2).
