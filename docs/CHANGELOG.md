# Changelog

All notable changes to product behaviour, architecture or documentation. Newest first.

## 2026-12-19 – Phase 16F: production readiness

### Added
- Request budgets per endpoint group (R16-61): a signed-in user, a public address and a provider address per minute,
  with `Retry-After` on 429; settings `RATE_LIMIT_USER_PER_MINUTE`, `RATE_LIMIT_PUBLIC_PER_MINUTE`,
  `RATE_LIMIT_PROVIDER_PER_MINUTE` and `RATE_LIMIT_NAMESPACE`.
- Monitoring (R16-64): `/metrics` for Prometheus behind `METRICS_TOKEN` (requests by route and status, latency by
  read and write, job queues, outbox backlog, database pool, backup age, process); 14 alert rules with promtool tests,
  Prometheus and Alertmanager configuration and a compose overlay (`infra/monitoring`, `compose.monitoring.yaml`).
- Security headers for the browser apps (R16-61): strict CSP without `unsafe-inline`, framing denied, permissions
  policy; served by `vite preview` and written to `dist/_headers` for static hosting.
- CI (R16-61): secret scan of the whole history (gitleaks, `.gitleaks.toml`), image scan (Trivy), CodeQL workflow.
- Least-privilege database roles verified by test: no superuser, BYPASSRLS, CREATE or ownership; deletes only where
  designed; forced row-level security on every tenant table.
- Backup and DR (R16-63): `infra/deploy/backup/` with `backup.sh` (encrypted dump and documents, checksums, off-server
  copy, status file), `restore.sh`, `dr-drill.sh` (timed restore drill) and `rehearse-migration.sh`; WAL archiving
  overlay `compose.wal.yaml`; the backup service runs nightly at about 02:00 IST.
- Load tests (R16-60): `load/seed.ts` and the k6 scenarios `load/k6/hospital.js` for a 300-bed hospital's peak hour.
- Release smoke tests `scripts/smoke.mjs` (R16-65).
- Documents: RUNBOOK.md, RELEASE_CHECKLIST.md, releases/RC-1.md, performance/LOAD_TEST_RESULTS.md,
  operations/DR_DRILL_LOG.md, security/ASVS_L2_CHECKLIST.md, security/THREAT_MODEL.md, security/VAPT_FINDINGS.md.
- Tests: `production.e2e.test.ts` (9), security header unit tests (3), CSV formula tests (2), browser test
  `phase16f.spec.ts` (the production build under its CSP).

### Fixed
- The accounting CSV journal and the bank file (16E) now neutralise formula-like cells, like every other export.
- nodemailer upgraded from 8 to 10.6.8: the dependency audit reported 3 high and 12 moderate advisories.

## 2026-12-19 – Phase 16E: operations integrations

### Added
- Migration `0025_operations`: the organization's ledger names, the accounting export log, vendor bank details
  (account encrypted), the bank file log, attendance devices (platform, key stored as a hash) and their punch log,
  medicine barcodes, and the discharge summary sharing log. Attendance source `device`. Permissions
  `accounting:export`, `bank_file:export`, `biometric_device:manage`.
- Accounting export (R16-50): day books of bills, credit notes, payments, deposits, refunds, payer settlements with
  TDS and write-offs, goods receipts and approved payroll as balanced vouchers, in Tally XML or a CSV journal, posted
  to the organization's ledger names; each export is logged and a period exported before is flagged (OP-01).
- Bank files (R16-51): approved payroll runs and chosen goods receipts as a bulk-payment CSV; account numbers are
  decrypted only into the file and shown elsewhere as the last four digits; each file is logged and audited.
- Attendance devices (R16-52): devices registered with a key shown once push punches to `/api/device/v1/punches`;
  the first and last punch of a day become the attendance; punches outside employment are refused and logged (OP-02).
- Barcode scanning (R16-53): a medicine's pack barcode (GTIN/EAN) or a batch number found in a store with the batch to
  use first; scanning in the pharmacy counter sale; the wristband check before giving medicines.
- Discharge summary sharing (R16-54): the signed summary emailed to the patient with the PDF (WhatsApp notice when set
  up), logged, and announced to ABDM when the patient's ABHA is verified and ABDM is connected.
- Screens: Accounting export, Bank files, Attendance devices; scan boxes on the counter sale and the medicine chart;
  the barcode field on medicines; "Send summary to patient" on the admission.
- Tests: `operations.e2e.test.ts` (9), voucher unit tests (3), browser test `phase16e.spec.ts`.

## 2026-12-19 – Phase 16D: interoperability

### Added
- Migration `0024_interop`: lab analyzers and their message log, ABDM care contexts, consent requests, consent
  artefacts, sharing log and received records, NHCX submissions; how an ABHA identifier was verified; a radiology
  order's study; the payer's NHCX participant code; vault providers `dicomweb`, `abdm`, `nhcx`; API scope
  `lab_results:write`. Permissions `abdm:view`, `abdm:request`. Entitlement `feature.module.abdm`.
- FHIR R4 read API (R16-40) at `/api/fhir/r4`: read, search by patient and `Patient/$everything` for twelve resource
  types with NRCeS profiles, scoped like the application and logged as patient access.
- ABDM (R16-41, sandbox): ABHA verification by card or OTP, care contexts per visit linked through the gateway,
  consented sharing of encrypted NRCeS documents (IO-01) with a sharing log, and records requested from other
  providers, shown read-only and erased when the consent ends.
- Laboratory interface (R16-42): analyzers with code maps, HL7 v2 ORU^R01 results entered for verification and never
  verified automatically (IO-02), ACKs, ORM^O01 work lists, and an API scope for analyzer middleware.
- Image archive links (R16-43): a radiology order finds its study in the organization's DICOMweb archive by accession
  number and opens it in the archive's viewer.
- Claims exchange (R16-44): claim and pre-authorization bundles and their submission through NHCX, with the payer's
  answer recorded.
- Screens: Lab analyzers, ABDM, the patient's ABDM tab and FHIR export, the archive viewer on radiology reports, the
  exchange card on pre-authorizations and claims, and the new connections on Integrations.
- Tests: `interop.e2e.test.ts` (18, against local stand-ins), HL7 and encryption unit tests, browser test
  `phase16d.spec.ts`.

### Changed
- JSON request bodies may be up to 10 MB (ABDM records, HL7 batches).
- The Phase 15A browser test selects the payer code field by its exact label.

## 2026-12-19 – Phase 16C: integration platform

### Added
- Migration `0023_integrations`: credentials vault (organization and platform), API clients, webhook subscriptions
  and deliveries, payment links; payment mode `online`; notification provider ids and delivery receipts; audit actor
  `api_client`. Entitlement `feature.module.api` (Enterprise plan). Permission `integration:manage`.
- Credentials vault (R16-30): Razorpay, MSG91 and WhatsApp Cloud API credentials stored encrypted, write-only, with
  a connection test (IN-10).
- API clients and the external API `/api/ext/v1` (R16-31): scoped keys shown once and kept as hashes, expiry and
  revocation, 120 requests a minute and the plan's monthly quota; patients, appointments, visits and bills to read,
  appointments to book.
- Webhooks (R16-32): eight domain events published from the audit of their actions through the outbox, signed
  deliveries with retries for 24 hours, a delivery log, test events and redelivery; https to public addresses only.
- Online payments (R16-33): Razorpay payment links for a bill's balance; the signed callback records the payment once
  (IN-12).
- SMS and WhatsApp (R16-34): MSG91 and WhatsApp Cloud API senders for the notification service with template maps
  and delivery receipts; without credentials messages stay skipped as before.
- Screens: Integrations (providers, API clients, webhooks with deliveries) and "Payment link" on bills.
- Tests: `integrations.e2e.test.ts` (6, against a local stand-in of each provider), security unit tests, browser test
  `phase16c.spec.ts`.

## 2026-12-19 – Phase 16B: enterprise and security

### Added
- Migration `0022_enterprise`: single sign-on connections, sensitive rules, record access requests and reviews,
  organization exports, configuration copies; sessions record how they signed in; patients can be archived. Settings
  `retention.outpatientYears`, `retention.inpatientYears`, `retention.medicoLegalYears` (0 = no limit; no statutory
  period shipped). Entitlement `feature.module.sso` (Enterprise plan).
- Single sign-on with the organization's OpenID Connect provider (authorization code with PKCE), found by email
  domain; members are matched by verified email and never created (EN-01); an SSO-only policy with an owner
  exception (R16-20).
- Sensitive records (R10-14, R16-22): departments, templates and diagnosis codes marked sensitive; their records are
  restricted outside the treating team until a reason is declared (break-glass, one hour); every access is audited
  and reviewed by the privacy officer. New role template Privacy Officer.
- Retention (R16-23): records past the organization's periods listed for archiving; legal holds are never archived;
  archived records leave everyday lists, open for 24 hours with a reason, and can be restored. Nothing is deleted.
- Organization export (R16-24): the owner's CSV export in a ZIP, kept encrypted for 24 hours.
- Configuration copy (R16-21): settings, tariffs, departments, opening hours, holidays and shifts copied to another
  hospital or branch, previewed and logged.
- Screens: Single sign-on, Sensitive records, Record access review, Retention, Copy configuration, Data export, the
  restricted-record and archived-record notices, and "Sign in with single sign-on".
- Tests: `enterprise.e2e.test.ts` (10, with a local OpenID Connect provider), ZIP and CSV unit tests, browser test
  `phase16b.spec.ts`.

### Changed
- Hospital Admins no longer hold `organization:export` (owner only); the Medical Records Officer template gains
  `retention:manage`.
- The browser tests' sign-in helper clicks the exact "Sign in" button (the login screen now has a second one).

## 2026-12-19 – Phase 16A: analytics and reports

### Added
- Migration `0021_analytics`: scheduled reports and their insert-only send log; entitlement
  `feature.module.analytics` enabled by default. Permissions `analytics:view` (Owner, Admin, Branch Admin) and
  `report_schedule:manage` (Owner, Admin).
- Management dashboard per organization, hospital or branch for up to 366 days against the period before: patients
  registered, OPD visits, emergency arrivals, admissions, discharges, length of stay, bed occupancy, surgeries;
  laboratory results with median turnaround, radiology reports, prescriptions; billed, collected, patient and payer
  dues, pharmacy sales; employees, attendance rate, leave days and payroll cost (with payroll access only) (R16-1 to
  R16-5). Daily or weekly trend, comparison of hospitals or branches, billing by department and by who pays, CSV
  download (R16-6, R16-7).
- Report library listing every report the user may open (R16-8).
- Scheduled email reports of the dashboard: daily, weekly on Monday or monthly on the 1st at 07:00, summary with the
  CSV attached, pause and resume, test send, send log; worker job `analytics-reports` every 15 minutes (R16-9).
- Tests: `analytics.e2e.test.ts` (13), unit tests for the periods, browser test `phase16a.spec.ts`.

### Fixed
- F-1: the finance *Outstanding bills* report now works out patient and payer dues by the bill's own rules, so payer
  TDS, write-offs and shares moved to the patient are counted ([bug register](BUG_REGISTER.md)).

## 2026-12-18 – Phase 16 design

### Added
- `docs/phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md`: Phase 16 in six parts (16A analytics and reports, 16B
  enterprise and security, 16C integration platform, 16D interoperability, 16E operations integrations, 16F
  production readiness) with routine choices R16-1 to R16-65, rules, acceptance criteria and open decisions P16-1 to
  P16-8. Approved under the product owner's standing approval of 2026-12-18.

## 2026-12-18 – Phase 15D: HR (approved)

### Added
- Migration `0019_hr`: employees on the one person record (HR-01) with credentials, shifts, roster entries,
  attendance, leave types, leave adjustments and requests, pay components, pay structures, payroll runs with
  adjustments, payslips and payslip lines; entitlement `feature.module.hr` enabled by default. Migration
  `0020_hr_leave_proration`: a leave type may prorate its allowance (Q-3).
- Employees with and without a login, a login linked later, leaving; registrations and licences with expiry alerts to
  the employee and the HR mailbox (`hr.credentialAlertDays`, `hr.alertEmail`) (R15-60, R15-61).
- Shifts per branch, crossing midnight; rosters per employee and day (R15-62).
- Attendance by hand and by CSV import from biometric exports, with late and overtime minutes from the roster
  (R15-63).
- Leave types with a yearly allowance, carry-forward and optional proration; requests by staff and by HR; approval by
  leave approvers or the reporting manager; balances (R15-64).
- Payroll from the hospital's own pay components: monthly runs per branch with loss of pay, arrears and recoveries,
  approval by someone other than the preparer once the month is over, payslip PDFs; no statutory deduction is
  computed (R15-65, P15-1).
- Staff self-service "My HR": own record, roster, attendance, leave, the team's leave for reporting managers, and the
  payslips of approved runs (R15-66).
- Screens Employees, HR set-up, Rosters, Attendance, Leave, Payroll and My HR; browser test `phase15d.spec.ts`;
  integration tests `hr.e2e.test.ts` and unit tests of time zones, CSV lines, pay amounts and shift lengths.
- Settings `hr.credentialAlertDays`, `hr.alertEmail`, `payroll.unmarkedDays`; numbering `employee`, `payroll_run`.
- Permissions `hr:self`, `hr:configure`, `employee:view`, `employee:manage`, `roster:manage`, `attendance:manage`,
  `leave:approve`, `payroll:view`, `payroll:manage`, `payroll:approve`; role template HR Manager.
- `docs/BUG_REGISTER.md`: every bug found since the Phase 15D review, with its status.

### Changed
- HR action endpoints answer `200`, as their contract documents (they answered `201`).
- `AccessService.coversWithin`: a scope check without the upward reach of view permissions (Q-4).

### Fixed (PHASE_15D_REVIEW.md)
- M1 approved leave covers an absence marked before it; M2 a leave day without approved leave is loss of pay; M3
  payroll is approved once the month is over; M4 approval works out the payslips again; M5 one payslip per employee
  and month across branches, and the month stays closed after a transfer; M6 reporting managers decide their team's
  leave; M7 approved leave is given back by the employee only before it starts; M8 payslips state that no statutory
  deduction is computed; M9 heads of department and nursing supervisors open their department's roster.
- m1 branch holidays are paid days off and not leave days; m2 dates in the organization's time zone; m3 impossible
  import dates refused; m4 concurrent marking and balance checks; m5 permission description; m6 reporting loops; m7
  no alerts while HR is off; m9 runs list staff without a payslip; m10 a reason to cancel approved leave; m12 staff
  without a department are seen from their branch only.
- The staff web app built again (`DOC_LABELS`); the isolation test covers the new tables; OpenAPI regenerated.

## 2026-12-15 – Phase 15C: Stores, assets and support services (awaiting approval)

### Added
- Migration `0018_stores`: general items; store kinds and department stores; stock rows, movements, reorder levels,
  purchase, receipt, return and adjustment lines naming a medicine or an item; indents with issues; store transfers;
  assets, maintenance schedules, breakdown tickets and work records; housekeeping tasks; ambulance trips; entitlement
  `feature.module.stores` enabled by default.
- General item master and purchasing of items through the same purchase orders and goods receipts as medicines
  (R15-40, R15-41).
- Indents from a department or ward to a store, issued in full or part (FEFO), closed, rejected or withdrawn;
  consumption by department report (R15-42).
- Transfers between stores of the organization, in transit until received, shortages recorded with a reason
  (R15-43, ST-02).
- Asset register, preventive and calibration schedules with a due list, breakdown tickets reported by staff, work
  records; under-repair status while out of service; condemning (R15-44, R15-45).
- Housekeeping tasks: a bed left by a patient creates a cleaning task, done makes the bed available; area tasks;
  turnaround (R15-46).
- Ambulance trips with odometer checks and an optional charge on the patient's visit (R15-47).
- Web: General items, Indents, Store transfers, Assets and asset page, Housekeeping, Ambulance; store kind and
  department in Pharmacy setup; purchase and receipt forms list medicines and items as articles.
- Permissions `indent:create`, `indent:issue`, `stock:transfer`, `asset:view`, `asset:manage`, `asset:report`,
  `housekeeping:view`, `housekeeping:manage`, `ambulance:view`, `ambulance:manage`; role templates Biomedical Engineer
  and Housekeeping Supervisor (ROLE_PERMISSION_MATRIX §27).

### Changed
- The stock core opens with the pharmacy or the stores entitlement. MRP is required only for medicines.
- Charges have a new origin `ambulance`. Beds entering cleaning notify housekeeping through the IPD module's
  `BedHousekeeping` registry.

## 2026-12-13 – Phase 15B: Operation theatre (approved 2026-12-15)

### Added
- Migration `0017_ot`: theatres, anaesthesia types, pre-operative checklist items, package rules, surgeries with
  insert-only events and checklist entries, surgery charges, OT supplies and their lines; clinical document kinds
  `operation_note` and `anaesthesia_record`; stock movements `ot_issue` and `ot_return`; entitlement
  `feature.module.ot` enabled by default.
- OT set-up (R15-20, R15-23): theatres per branch with their charge, anaesthesia types with their charge, the
  hospital's checklist items (mandatory or optional; none shipped), surgery packages with included services.
- Surgery requests on an open visit (R15-21); booking to a theatre and time with theatre, surgeon and anaesthetist
  clash checks and approved leave (R15-22, OT-02); moving with a reason; cancellation.
- Consent and checklist gate before start (OT-01); times in order and not in the future; operation note and
  anaesthesia record as signed, versioned clinical documents (R15-24, OT-03).
- Consumables and implants issued from a store to the surgery (FEFO or a chosen batch, implant serial numbers),
  charged on issue; returns (R15-25).
- Completion posts the confirmed OT charges: theatre, procedure (to the surgeon), anaesthesia (to the
  anaesthetist), package once with included services at zero up to the included quantity (R15-26).
- OT list by date and theatre, waiting list, OT register with CSV (R15-27).
- Web: OT set-up, Operation theatre (list, waiting, register), surgery page (booking, checklist and consent, times,
  notes, consumables, charges, history), Surgeries card on the visit and the inpatient chart.
- Permissions `ot:view`, `ot:configure`, `surgery:request`, `ot:schedule`, `ot:record`, `ot_supply:issue`; role
  template OT Coordinator (ROLE_PERMISSION_MATRIX §26).

### Changed
- Charges have a new origin `ot` (theatre, procedure, anaesthesia and package charges); a charge inside a package
  is posted at zero.

### Not built
- Consent wording (P15-4: the hospital's own signed form is recorded); a general (non-pharmacy) item master for
  consumables (15C); instrument sterilisation (CSSD, out of scope); anaesthesia monitor integration.

## 2026-12-13 – Phase 15A: Insurance and TPA (approved)

### Added
- Migration `0016_insurance`: payers, pre-authorizations with insert-only events, claims with insert-only events,
  claim bills and settlements, insurance documents; coverage `payer_id`; visit `payer_coverage_id`; bill payer TDS,
  moved and written-off amounts; entitlement `feature.module.insurance` enabled by default.
- Payer master (R15-1, R15-2): insurers, TPAs, corporates and government schemes; TPA link; a patient category as the
  payer's price list; credit days.
- Coverage linked to a payer (R15-3); payer on the visit with a reason, pricing new charges by the payer's price
  list (R15-4).
- Pre-authorizations (R15-5): draft, submit, query and answer, partial or full approval, rejection, enhancements,
  cancellation, documents, history.
- Approved cap on the bill's payer share (R15-6), exceeded only with `claim:manage` and an audited reason.
- Claims (R15-7) from the visit's issued bills; submission, query, refresh, cancellation, documents.
- Settlements (R15-8): received money as payer payments oldest bill first, TDS, disallowed amounts moved to the
  patient or written off with a reason; claim closes when nothing is outstanding.
- Reports (R15-9): pre-authorizations, claims, payer receivables ageing, settlements and deductions; CSV.
- Web: Payers, Insurance desk (pre-authorizations, claims, reports), pre-authorization and claim pages, settlement
  entry, Insurance card on the visit and the inpatient chart, payer on the coverage form, cap and override on the
  bill form; the inpatient "Issue bill" now opens the bill form (payer share, discount).
- Permissions `payer:manage`, `insurance:view`, `preauth:manage`, `claim:manage`, `claim:settle`; role template
  Insurance Executive (ROLE_PERMISSION_MATRIX §25).

### Changed
- Bill balances count payer TDS as settled and take moved and written-off amounts off the payer share.
- API responses carry `Cache-Control: no-store` (a composite view was served stale by browser revalidation).

### Not built
- Electronic claim exchange (NHCX, PM-JAY TMS, TPA portals) — Phase 16 (P15-3); accounting entries for TDS — Phase 16.

## 2026-12-13 – Phase 15 design

### Added
- `docs/phases/PHASE_15_HOSPITAL_OPERATIONS.md`: hospital operations in four parts (15A insurance and TPA; 15B
  operation theatre; 15C stores, assets and support services; 15D HR); open decisions P15-1 (statutory payroll),
  P15-2 (blood bank, not built), P15-3 (electronic claims), P15-4 (consent wording), P15-5 (plans).

## 2026-12-13 – Phase 14C: Emergency department and medical records (approved)

### Added
- Migration `0015_emergency_records`: triage categories, emergency cases, insert-only emergency events, record
  checklist items, record files, record deficiencies, record requests; encounter type and source `emergency`; ward
  kind `emergency`; beds hold an emergency case; admission source `emergency`; patient legal hold; entitlement
  `feature.module.emergency` enabled by default.
- Emergency registration (R14-40, ER-01): known or unknown patient with a temporary name and a regular UHID; an
  `emergency` visit outside the monthly visit gauge; never refused for limits, billing or a read-only subscription.
- Triage (R14-41): the hospital's own scale (colour, order, target minutes; none shipped); triage and re-triage with
  history.
- Emergency board (R14-42): open cases by triage and arrival with time since arrival and over-target flag; bays are
  beds of an emergency ward.
- Disposition (R14-43): admitted (creates the IPD admission from the emergency visit), referred, discharged, death,
  LAMA; cancellation of a case registered in error before care is recorded.
- Medico-legal cases (R14-44): mark and amend with a reason; details shown only with `mlc:access`, each view audited.
- Medical records (R14-45, MR-01): per-branch checklist, discharged-file review and completion, deficiencies against
  doctors with ageing, the doctor's own deficiency list, insert-once request and release log, legal hold.
- Web: Emergency board and case pages, Triage scale, Medical records (files, deficiencies, requests, checklist), file
  review page, My record deficiencies; ward kind on Ward set-up; legal hold on the patient record; an emergency visit
  links back to its case.
- Permissions `emergency:view`, `emergency:register`, `triage:record`, `emergency:dispose`, `mlc:access`,
  `mlc:record`, `triage:configure`, `mrd:view`, `mrd:manage`, `record:release`; role template Medical Records
  Officer (ROLE_PERMISSION_MATRIX §24).

### Changed
- OPD lists, worklists and actions exclude emergency visits as well as inpatient ones.
- A patient on legal hold cannot be merged.

### Not built
- Referral letter PDF (destination and note only), statutory MLC, death and LAMA forms (P14-1, P14-2, P14-3 open).

## 2026-12-13 – Phase 14B: Nursing and inpatient medication (approved)

### Added
- Migration `0014_nursing`: medication frequencies, medication orders, medication administrations, ward supplies
  with insert-only lines and returns, intake and output, nursing notes, insert-only ward handovers; stock movement
  kinds `ward_issue` and `ward_return`; charge origin `medicine` (charge for a medicine instead of a service);
  pharmacy clearance on admissions; trigger function `app.allow_once` for rows that may change once.
- Medication frequency master (code, name, times of day), edited by `master:edit`.
- Inpatient medication orders (R14-20): medicine from the master or free text, dose, route, frequency or
  as-needed with indication, start, end or duration, instructions; several in one go; change = stop + replacement;
  stop with a reason; active orders stop when the patient is discharged.
- Medication administration record (R14-21): due doses computed from the frequency in the hospital time
  zone; given (dose, batch), held, refused or omitted (reason); as-needed doses; late entries flagged after
  `nursing.lateEntryMinutes` (default 60); entries marked in error, never edited or deleted.
- Ward supply (R14-22): pharmacist queue, issue from a store first-expiry-first, numbered
  `numbering.ward_supply`, one medicine charge per line at MRP (tax inclusive) on the inpatient visit; returns while
  the charge is unbilled; pharmacy clearance.
- Nursing charting (R14-23, R14-24): intake and output with daily balance, nursing assessment, care plan and
  notes, ward shift handovers, nursing station board of doses due and samples to collect.
- Discharge clearances `nursing` and `pharmacy` (R14-25); `ipd.dischargeClearances` defaults to all four.
- Web: Medication orders and MAR, Ward medicines, Intake and output and Nursing notes cards on the inpatient chart;
  Nursing station and Ward supply pages; frequencies on Ward set-up.
- Permissions `medication_order:write`, `mar:record`, `nursing:chart`, `ward_supply:issue`; role template Nursing
  Supervisor (ROLE_PERMISSION_MATRIX §23).

### Changed
- Charges may name a medicine instead of a service; revenue share skips them.
- An admission with medicines ordered can no longer be cancelled.

## 2026-12-13 – Phase 14A: Wards, beds and IPD (in review)

### Added
- Migration `0013_ipd`: bed categories, wards, beds, admission requests, admissions, bed stays, insert-only
  admission events and bed-day charges; encounter type `ipd` and source `admission`; clinical document kinds
  `progress_note` and `discharge_summary`; charge origin `bed`; entitlement `feature.module.ipd` enabled by default.
- Wards and beds (R14-1 to R14-3): bed categories priced by a bed service, wards per branch with an optional
  department, beds with states (available, reserved, occupied, cleaning, blocked) and `limit.beds` checked at
  activation; bed board.
- Admissions (R14-4 to R14-6): a doctor advises admission on an OPD visit; the desk admits from the request or
  directly, numbered `numbering.admission`, one open admission per patient per hospital; the bed stays reserved until
  the ward receives the patient; bed, doctor and department transfers with history.
- Bed-day charges (R14-7): one per calendar day at the category held at the end of the day; the admission day always,
  the discharge day only after `ipd.checkoutTime` (default 12:00); hourly worker job, idempotent; posted before every
  inpatient bill.
- Progress notes by any doctor and a versioned discharge summary on the inpatient visit.
- Discharge (R14-9 to R14-12): types, clearances per `ipd.dischargeClearances` (discharge summary, billing), allowed
  due, completion with the final bed day, bed to cleaning; cancellation of an admission made in error.
- PDFs: admission form, 50 × 25 mm wristband with a Code 128 IP number, discharge summary.
- IPD reports with CSV: census, admissions and discharges, occupancy, length of stay.
- Web: Bed board, Admissions, inpatient chart, Ward set-up and IPD reports pages; progress notes, discharge summary
  and "Advise admission" on the visit page.
- Permissions `ward:manage`, `ipd:view`, `admission:request`, `admission:manage`, `bed:housekeeping`,
  `discharge:initiate`, `discharge:allow_due` (ROLE_PERMISSION_MATRIX §22).

### Changed
- OPD lists, the doctor worklist and the OPD actions exclude inpatient visits.
- Charges without a tariff: consultation and order charges are skipped as before; bed charges are refused.

## 2026-12-13 – Phase 14: design

### Added
- `docs/phases/PHASE_14_IPD_NURSING.md`: IPD, nursing and emergency in three parts (14A wards, beds and IPD; 14B
  nursing and inpatient medication; 14C emergency and medical records). Open decisions P14-1 (death records),
  P14-2 (medico-legal forms), P14-3 (consent and DAMA wording), P14-4 (trial plan and bed limit).

### Decided
- Phase 13B approved (2026-12-13); Phase 13 is complete. P13-1 and P13-2 stay open.

## 2026-12-13 – Phase 13B: Pharmacy, stock and purchase (approved)

### Added
- Migration `0012_pharmacy_stock`: stores, vendors, reorder levels, batches, insert-only stock movements, purchase
  orders, goods receipts, purchase returns, stock adjustments, prescription closures; pharmacy bills (kind,
  store, prescription, walk-in customer, prescriber) and medicine and batch on bill lines; entitlement
  `feature.module.pharmacy` enabled by default.
- Stock core (ADJ-10): batches with expiry, MRP and purchase rate; first-expiry-first-out; expired and blocked
  batches never sold; ledger per batch; alerts for expired, near-expiry (`pharmacy.nearExpiryDays`, default 90) and
  below-reorder stock; adjustments and write-offs with reasons.
- Procurement core: vendors, purchase orders with approval (`purchase.allowSelfApproval`, default on) and PDF, goods
  receipts with or without an order, returns to vendors.
- Dispensing (R13-23 to R13-27): queue of signed prescriptions, substitutes and excess quantities with reasons
  (PH-03), Schedule H/H1 checks (PH-02), Schedule X and narcotics refused (P11-1), closing a prescription with the
  rest not dispensed; counter sales to registered patients or walk-in customers (D-05); bills at MRP with tax
  included; returns within `pharmacy.returnDays` (default 30) through credit notes, damaged units written off.
- Stock reports with CSV: stock valuation, movements, expiry, reorder, sales, purchases, Schedule H1 register.
- Numbering formats `pharmacy_bill`, `purchase_order`, `goods_receipt`, `purchase_return`, `stock_adjustment`.
- Web: Pharmacy, Stock, Purchasing, Stock reports and Pharmacy setup pages; bills and bill prints show walk-in
  customers and the prescriber.
- Permissions `stock:view`, `pharmacy:dispense`, `stock:receive`, `stock:adjust`, `purchase:order`,
  `purchase:approve`, `store:manage`, held by the Pharmacist and Inventory Manager and by the new role templates
  Store Keeper and Purchase Officer (18 templates); the Pharmacist also gets `bill:discount` and `refund:pay`.

### Fixed
- A dialog opened straight after another closed (for example payment after dispensing) was closed again by the
  first dialog's late close event.
- The billing integration test failed between 18:30 and 24:00 UTC: revenue-share statements use the organization's
  time zone, which the test now sets.

## 2026-12-12 – Phase 13A: Billing completion (approved)

### Added
- Migration `0011_billing_completion`: discount approvals, credit notes and their lines, deposits, refunds, cash
  closings, revenue-share rules, accruals and payouts; discount, payer and credit/refund columns on bills; direct
  visits (`type`, `referring_doctor`) on encounters; attributed doctor on charges; entitlements
  `feature.billing.advanced` and `feature.revenue_share` enabled by default.
- Discounts (R13-1): percentage or amount, spread over lines before tax, within `billing.discountLimitPercent`
  (default 10%) or with an approval valid for the day; nobody approves their own request.
- Credit notes (R13-2, BL-03): full or per line, tax reversed in proportion, never more than is left; cancellable on
  the same day if nothing was refunded since. Issued bills are never edited; a bill with payments or credit notes
  can no longer be cancelled.
- Refunds (R13-4) of money kept beyond what is owed after credit notes, and of unused deposits.
- Deposits (R13-6): receipt, payment of bills from the balance, refund, same-day void of unused deposits.
- Payer share (R13-7): part of a bill charged to the patient's insurance or corporate coverage, collected separately.
- Direct visits (R13-8): tests or procedures without a staff doctor or token, with a referring doctor printed on
  reports; orders are advised by the staff user who placed them.
- Day-end closing (R13-9): each cashier's totals by mode, expected and counted cash; once closed, the cashier's
  money of that day can no longer be recorded or voided.
- Finance reports (R13-10): collection, bills, credit notes, refunds, outstanding, GST summary, deposits, with audited
  CSV export.
- Revenue share (R13-11): rules by doctor and service, category or all; accrual on bill issue, reversal on credit
  notes and cancellations; statements and payouts.
- PDFs for credit notes, deposit receipts and refund vouchers; the bill PDF shows discount, credit notes, refunds and
  the payer share. Numbering formats `credit_note`, `refund` and `deposit`.
- Web: issue-bill dialog (discount, approval, payer), credit note, refund and pay-from-deposit dialogs on the visit,
  Cash & deposits, Finance reports, Revenue share and My revenue share pages, direct visits on the Visits page.
- Permissions `bill:discount`, `discount:approve`, `credit_note:issue`, `refund:pay`, `deposit:receive`,
  `billing:close_day`, `finance_report:view`, `revenue_share:manage`, `revenue_share:view_own`.

### Fixed
- Two patient pickers on one page shared a radio group and unchecked each other.

### Decided
- Phase 13A approved (2026-12-12). P13-1 (GST formats) and P13-2 (drug registers) stay open; part 13B starts.

## 2026-12-12 – Phase 12: Laboratory & Radiology (approved)

### Added
- Migration `0010_laboratory_radiology`: investigation definitions (versioned, one draft and one published per
  service), modalities, lab specimens and their orders, versioned investigation results, acknowledgements of critical
  results, order attachments; processing columns and statuses on `app.service_orders`; module entitlements
  `feature.module.laboratory` and `feature.module.radiology` enabled by default.
- Definitions entered by the organization: lab parameters (number, text or choice) with unit, decimals, reference
  ranges by sex and age, critical and delta limits; radiology preparation, exam length and report sections. A test
  without a published definition takes one free-text result. No clinical content is shipped (D-08).
- Laboratory: collection per visit (one specimen per sample type, `numbering.specimen`), 50 × 25 mm label PDF with a
  Code 128 barcode, receipt, rejection with a reason (orders back to collection), send-out to an external laboratory,
  result entry with flags (low, high, critical, abnormal choice) and delta check, submit, verify and release
  (`lab.allowSelfVerification`), correction as a new version with a reason.
- Radiology: modalities per branch, booking with overlap refusal and an email to the patient with the preparation,
  exam start, report from the organization's sections with an impression and an https image link, finalize,
  correction.
- Critical results: email notice to the advising doctor with a link only (no PHI, `lab.criticalNotify`), list on
  "My patients", acknowledgement by a clinician.
- Reports: PDF per result ("replaced" and "corrected" banners) and a combined visit lab report, `report.footerNote`,
  email to the patient; order attachments stored as patient documents.
- Orders: due time from the service's turnaround hours (overdue on worklists); cancel only before receipt or exam
  start (`409 order_in_process`); ending a visit cancels only orders not started.
- Web: Laboratory and Radiology worklists, result entry with live flags, Investigations setup (definitions editor and
  modalities), Results card on the visit, Results tab on the patient record, order files, order status badges.
- Permissions `investigation_definition:edit`, `specimen:collect`, `lab:process`, `lab_result:verify`,
  `radiology:schedule`, `radiology:perform`, `radiology_report:write`, `result:view`; role templates Pathologist and
  Radiology Technician.

### Decided
- Phase 12 approved (2026-12-12). P12-1 (PCPNDT Form F) stays open as a legal item; the laboratory and radiology
  modules stay enabled by default until plan limits are set (D-11).
- Phase 11 approved (2026-12-12). Open: P12-1 (PCPNDT Form F for obstetric ultrasound, legal).

## 2026-12-12 – Phase 11: Diagnosis & Prescription (approved)

### Added
- Migration `0009_diagnosis_prescription`: clinical document kinds `diagnosis` and `prescription` (one current each
  per visit) with a prescription number; investigation and procedure orders (`app.service_orders`); doctors'
  personal sets (`app.doctor_sets`); charge origin `order`.
- Diagnosis: ICD-10 code from a published version (version stored), diagnosis-list term or free text; primary or
  secondary; provisional, confirmed or differential; one primary needed to sign; setting `diagnosis.codingRequired`.
- Prescription: lines from the medicine list or typed, advice and review date; record checks against the patient's
  allergies (blocking unless a reason is given, stored with the prescription), duplicate generics and unknown
  allergy status (warnings); Schedule X and narcotic medicines refused (P11-1); signing needs a prescriber with a
  registration number; number issued at the first signature and kept by amendments.
- Orders: lab, radiology and procedure services, numbered (`numbering.lab_order`, new `numbering.service_order`) and
  charged at the tariff ("not priced" without one); cancel with a reason cancels the unbilled charge; billed orders
  cannot be cancelled; a cancelled visit cancels its orders.
- PDFs rendered on the server and never stored: prescription (letterhead, doctor registration, patient, vitals,
  diagnoses, medicines, investigations, advice, signature line; "replaced" banner on superseded versions), bill and
  receipt. Settings `print.paperSize` (A4/A5), `print.footerNote`, `prescription.showDiagnosis`.
- Email sharing of the signed prescription with the PDF attached, queued through the notification service, refused
  without a recorded email or after an email opt-out.
- Web: Diagnosis and Prescription cards with alerts and the allergy-reason dialog, personal sets, Investigations card,
  Print / PDF and Email buttons, patient Prescriptions and Orders tabs, bill and receipt PDF buttons.
- Permissions `prescription:view`, `order:view`, `order:create`.

### Decided
- Phase 11 approved (2026-12-12); Schedule X and narcotic medicines stay refused on e-prescriptions.
- Phase 10 approved (2026-12-12). Open: P11-1 (legal rules for e-prescribing Schedule X and narcotic medicines).

## 2026-12-12 – Phase 10: EMR & Clinical Assessment (approved)

### Added
- Migration `0008_clinical_documents`: versioned clinical documents (vitals, consultation note, template note),
  insert-only addenda, visit link on patient documents.
- Vitals with physical-plausibility checks, calculated BMI and flags only from the organization's own ranges
  (`clinical.vitalRanges`, none shipped); temperature in °C or °F (`clinical.temperatureUnit`).
- Consultation note (complaints with duration, history of present illness, examination, assessment, plan,
  follow-up) and template notes from published templates: draft, sign (author, time, SHA-256), discard, amend into a
  new version with a reason, addenda, entered in error by a second person.
- Completing a visit with unsigned notes needs a reason; cancelling a visit discards its drafts; a visit entered in
  error takes its documents with it.
- Web: vitals, consultation note, template notes and attachments on the visit page; Clinical record tab on the
  patient (vitals over time, signed notes, version history); timeline labels.
- Permissions `clinical_document:view`, `vitals:record`, `clinical_document:write`, `clinical_document:void`.

### Decided
- Phase 09 approved (2026-12-12). R10-14: sensitive record categories and break-glass access deferred to Phase 16.

## 2026-12-12 – Phase 09: OPD & Consultation (approved)

### Added
- Migration `0007_opd_billing`: visits (`app.encounters`), charges, bills, bill lines, payments; queue tokens link to
  their visit and gain *transferred*, *referral* and *transfer*; feature `feature.queue_display` (on by default).
- Visits open at check-in and walk-in (visit type and reason), one open visit per patient, doctor and day; free
  follow-up within the visit type's `followUpDays`; consultation fee from the visit type's service and tariff.
- Consultation by the assigned doctor: start, hold with reason, resume, complete with a follow-up decision; the
  queue and appointment follow. Same-day referral opens a linked visit with its own token (D-07). The desk can cancel,
  mark entered in error, or move a waiting visit to another doctor. Day-end job closes unseen visits.
- Charges with price snapshots and GST per line, bills, payments (cash, card, UPI, bank transfer, other) with
  receipt numbers, cancel unpaid bills, void same-day payments; pay-before-consult setting.
- Waiting-room display board with token numbers and doctor names only.
- Monthly visit usage (`monthly_visits`) counted from visits.
- Web: Visits, My patients, visit workspace, Bills, bill and receipt print, display board, patient Visits tab.
- Permissions `encounter:view`, `encounter:manage`, `consultation:conduct`, `bill:view`, `charge:create`,
  `bill:create`, `payment:collect`, `bill:cancel`. Settings `opd.payBeforeConsult`, `opd.freeFollowUpScope`,
  `opd.closeUnseenVisits`.

### Changed
- Queue "Seen" is recorded when the doctor completes the visit.

### Decided
- Phase 08 approved (2026-12-12). D-07: a referral opens a new linked visit.

## 2026-12-12 – Phase 08: Appointment Management (approved)

### Added
- Migration `0006_appointments`: appointments, doctor leave and blocks, queue tokens, waitlist, notifications; doctor
  online-booking opt-in; patient communication opt-outs; feature `feature.online_booking` (on by default).
- Day schedule in the branch time zone from doctor availability, branch holidays, leave and blocks; slot capacity
  and overbooking with a reason and a per-session limit; concurrent bookings serialized per doctor and day.
- Booking by desk and phone, online requests and auto-confirmation, reschedule (new linked appointment), cancel with
  reason, check-in with token, no-show (manual and automatic after the session plus grace) and undo, link an online
  booking to a registered patient; final statuses protected by a database trigger.
- Tokens per doctor, branch and day; queue in arrival or appointments-first order with priority (reason required);
  call, seen, left, returned; walk-ins.
- Waitlist by doctor or department and date range, closed when booked.
- Notification service: email channel, built-in texts without clinical content, reminders, retries with back-off,
  opt-outs, `limit.email_monthly` quota (reminders stop, essential messages still go); SMS/WhatsApp recorded as
  skipped. Worker jobs: notification dispatch (every minute) and no-shows (every 15 minutes).
- Public booking page (`apps/booking`, port 5175): branches and opted-in doctors, free times only, 6-digit email code,
  booking, manage link to view or cancel; limits per contact; refused on read-only subscriptions.
- Web: Appointments day view (book, overbook, reschedule, cancel, check in, no-show, link patient, confirm/reject,
  online booking link), Queue, Waitlist, Doctor leave, Patient messages log; patient Appointments tab, timeline
  labels, email opt-out; doctor online-booking switch.
- Permissions `appointment:view`, `appointment:book`, `queue:manage`, `notification:view`.
- Settings: 13 keys under `appointments.*`, `queue.*`, `notifications.*`, `booking.*`.
- Tenant slugs `manage`, `api` and `assets` are reserved (booking page paths).

### Decided
- Phase 07 approved (2026-12-12). P8-1 / D-15: email now, SMS/WhatsApp later (product owner, 2026-12-12).

## 2026-12-11 – Phase 07: Patient Management (approved)

### Added
- Migration `0005_patients`: patients, identifiers, contacts, coverages, allergies, medications, histories, privacy
  notices, consents, documents, merges.
- Registration with UHID from `numbering.patient`, minimal required fields, age or birth date, unknown-patient
  registration and later identification; search by UHID, mobile, identifier or name.
- Duplicate detection (identifiers, mobile, similar name, birth year, sex) with an audited override; merge and unmerge
  with every moved row recorded; merged UHIDs find the surviving record.
- Patient clinical summary: allergy status, allergies, current medications, medical/surgical/family/social history;
  entries marked entered in error, never deleted.
- Documents service: one storage interface with an encrypted local-disk driver (default) and an S3-compatible driver;
  content-type sniffing, 10 MB limit, storage entitlement with a 90 % warning; downloads audited.
- Privacy notice per organization (versioned) and consent recording; declining never blocks care.
- Patient timeline from the audit log; every record and document view is audited.
- Web: Patients search, registration with live duplicate warning, patient record (overview, clinical summary,
  documents, privacy consent, timeline), merge dialog, Privacy notice editor.
- Permissions `patient:view`, `patient:create`, `patient:edit`, `patient_summary:edit`, `patient_document:create`,
  `patient:merge`, `privacy_notice:edit`.

### Decided
- Phase 06 approved; ADR-0017 accepted. P7-1 storage interface, P7-2 minimal fields + unknown patient, P7-3 detect +
  merge + unmerge, P7-4 organization notice + recorded answer (product owner, 2026-12-11).

## 2026-12-11 – Phase 06: Master Data Management (approved)

### Added
- Migration `0004_master_data`: platform code systems, versions and codes (no codes shipped); specialties, service
  categories, patient categories, tax codes, services, tariffs, visit types, medicines, diagnosis terms, doctor
  profiles, branch hours, holidays, doctor availability, clinical templates with versions.
- Generic organization-master API (`/api/v1/masters/{resource}`): create, search, edit, deactivate/reactivate; codes
  immutable and unique per organization.
- Tariffs with organization → hospital → branch overrides and patient-category prices; price changes close the
  previous row (MD-02, MD-03).
- Doctor profiles, weekly availability checked against branch hours and overlaps (MD-09); branch hours and holidays.
- Clinical template builder with immutable published versions and a preview of every field type.
- Terminology: platform import (CSV, batches), publish/supersede; tenant code search; diagnosis and medicine
  references store version and display text (MD-07).
- Document-number formats per document type (`numbering.<type>` settings) with organization, hospital or branch series
  and a preview; `DocumentNumberService` for Phases 07–14.
- CSV imports for services, medicines and prices, all or nothing with row errors.
- Web: Master data hub and lists, prices dialog, CSV import, Doctors, Clinical templates, branch hours and holidays,
  numbering in Settings, department kind and specialty. Admin: Terminology.
- Permissions `master:view`, `master:edit`, `tariff:edit`, `schedule:edit`, `clinical_template:edit`,
  `platform.terminology:edit`.

### Changed
- Departments gain kind, specialty and description; inactive specialties are refused.
- Changing a branch's type needs a reason and is audited as `branch.type_changed` (history kept).

### Decided
- Phase 05 approved. D-08: import terminology later; no ICD-10 or drug data shipped. Branch type may change with a
  reason. D-18: real patient data only on paid production hosting (product owner, 2026-12-11).

## 2026-12-11 – Phase 05: Subscription Management (approved)

### Added
- Migration `0003_subscriptions`: plans, immutable plan versions, entitlements, add-ons, append-only prices,
  subscriptions with agreed-price snapshot, overrides, usage counters, gap-free SaaS invoices, payments, platform
  settings.
- Subscription engine behind the Phase 03 entitlement interface (override → plan version + add-ons → default); usage
  registry fed by the owning modules.
- Trials on registration and self-service sign-up (`POST /api/v1/signup`, rate-limited); 30-day Professional trial
  configurable in platform settings.
- Plan conversion, prorated upgrades, scheduled downgrades with usage pre-check, add-ons, cancellation and undo,
  platform plan changes, trial extensions and overrides.
- Hourly lifecycle job: trial expiry, renewals, overdue grace → restricted → suspended, cancellation → archived after
  90 days. Data is never deleted.
- Read-only enforcement for expired, restricted, suspended and cancelled subscriptions (`subscription-restricted`
  problem type); subscription status in `/auth/me`.
- SaaS invoices with GST, manual payment recording, void; payment-gateway interface.
- Web: Subscription page, read-only banner, sign-up page. Admin: Plans, Add-ons, Invoices, Billing settings, tenant
  subscription panel.
- Permissions `subscription:view`, `subscription:manage` and six platform billing permissions.

### Changed
- `DefaultsEntitlementProvider` replaced by `SubscriptionEntitlementProvider`.
- Hospital administrators can view but not manage the subscription; accountants can view it.

### Decided
- Phase 04 approved. Payments: manual with gateway-ready interface. Trial: 30-day Professional without card. After
  exit: read-only and export for 90 days, then archived, never deleted (product owner, 2026-12-11).

## 2026-12-11 – Phase 04: Authentication & RBAC (approved)

### Added
- Migration `0002_identity_access`: global identities, credentials, MFA, sessions, refresh and action tokens, sign-in
  history, platform staff, departments, memberships, roles, scoped role assignments, invitations, support access,
  audit seals.
- Authentication: email + password (argon2id), TOTP MFA (mandatory for platform staff, optional per organization),
  10-minute access tokens, rotating refresh cookies with reuse detection, sessions, password reset/change,
  invitations, lockout and rate limits.
- Global staff identity with per-tenant memberships and workplace switching (D-03).
- RBAC: 14 system role templates, custom roles, organization/hospital/branch/department scopes, escalation prevention,
  owner protections; shared coverage rule in `@hms/permissions`.
- Support access: tenant-approved, time-boxed, read-only platform access.
- Audit viewer (tenant and platform) and hash-chain sealing with verification.
- Security headers, CORS allow-list, tenant-status cache, plain-language validation messages.
- Staff web app (`apps/web`), admin console (`apps/admin`), shared UI package (`packages/ui`).
- Browser tests (`e2e/`, Playwright + Mailpit) and CI job.
- Free-tier single-VM deployment (`infra/deploy`), role provisioning CLI, `create-super-admin` CLI.

### Changed
- Phase 03 bootstrap access removed; all endpoints use real authentication.
- Tenant registration now invites the first owner.
- ADR-0010 (AWS) superseded by ADR-0017 (free-tier hosting, proposed); ADR-0018 web authentication pattern.

### Decided
- Phase 03 approved; hosting: no AWS, use free tiers (product owner, 2026-12-11).

## 2026-12-11 – Phase 03: SaaS Foundation (in review)

### Added
- Monorepo (pnpm, Turborepo, TypeScript 6), shared packages `@hms/contracts` (Zod contracts, settings registry) and
  `@hms/permissions` (permission catalogue).
- API application (NestJS 12) with HTTP and worker processes.
- Migration `0001_foundation`: roles, schemas, forced RLS, composite tenant foreign keys, tenant registry, organization,
  hospitals, branches, settings, numbering counters, outbox, partitioned append-only audit, immutability trigger template.
- Platform API: tenant registration (organization + default hospital + default branch), list, view, edit, suspend,
  reactivate, deactivate.
- Tenant API: organization profile, hospitals, branches (clinics as branches), settings with inheritance.
- Platform services: tenant guard, permission guard, problem-details errors, optimistic locking (ETag/If-Match),
  idempotency keys, audit core, outbox relay, numbering, entitlement service with configurable defaults.
- Tests: 86 (unit, integration, cross-tenant isolation across all tables, schema lint, Drizzle drift, module boundaries).
- Spike S-01: PgBouncer transaction pooling validated (ADR-0016).
- CI workflow, API container image, generated OpenAPI 3.1 (`docs/openapi/openapi.json`).

### Changed
- ADR-0004: NestJS 12. ADR-0006: hand-written SQL migrations with drift test. Development standards updated.
- Departments and units moved to Phase 06 (department master).

### Decided
- D-14: hospitals within one organization may be separate legal entities with their own GSTIN and invoice series.
- Phase 03 implemented by Claude Code at the product owner's request (instead of Cursor).

## 2026-12-11 – Phase 02: Architecture Validation

### Decided
- Product owner's 16-phase roadmap adopted (replaces the Phase 01 proposal).
- D-02: patient history shared across an organization's hospitals, restrictable per hospital (ADR-0012).
- D-03: one global login for staff with per-tenant membership; patients per tenant (ADR-0008).
- D-04: no offline mode initially (ADR-0013).
- Cloud: AWS Mumbai with Hyderabad DR (ADR-0010).
- D-12: usage limit metric is monthly patient visits; emergency visits exempt.
- Technology stack, API standards, database conventions, folder structure, development standards and deployment
  strategy finalized (ADR-0001…0015).

### Added
- `ARCHITECTURE_DECISIONS.md`, `API_DOCUMENTATION.md`, `DATABASE_DESIGN.md`, `DEVELOPMENT_STANDARDS.md`,
  `DEPLOYMENT_STRATEGY.md`, `PHASE_02_VALIDATION.md`; root `AGENTS.md` and `CLAUDE.md`.

### Proposed (awaiting approval)
- Roadmap adjustments ADJ-01…ADJ-16 (dependency-order fixes, no new features).

### Changed
- Phase 01 documents updated to reflect the decisions above.

## 2026-12-11 – Phase 01: Product Discovery & System Architecture

### Added
- Documentation set: product requirements, customer category analysis, module catalog, patient workflow,
  role-permission matrix, subscription matrix, system architecture, database architecture, module dependencies,
  integration architecture, security & compliance, development roadmap, Phase 01 validation.
- Documentation index (`docs/README.md`), this changelog, implementation status tracker.

### Decisions proposed (awaiting approval)
- Modular monolith; PostgreSQL with Row-Level Security; hybrid tenancy (pooled + dedicated DB for Enterprise).
- TypeScript stack: React (Vite) + NestJS; Redis/BullMQ; S3; AWS India regions.
- Shared Encounter core, Order service, Charge service, Stock core and Scheduling service.
- Configurable subscription engine with versioned plans; entitlements separate from permissions.
