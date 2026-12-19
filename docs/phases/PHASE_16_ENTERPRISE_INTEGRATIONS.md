# Phase 16 – Analytics, Enterprise, Integrations & Production Readiness

Status: **Approved 2026-12-18** (product owner's standing approval to complete the roadmap; routine choices follow the
recommended option); **16A–16F done 2026-12-19 (phase complete)** · Roadmap row 16 · Modules: Y (Reports & analytics), Z (Integrations & system configuration), AE
(ABDM), the compliance parts of AD (break-glass, retention), the enterprise parts of B and C, and the items earlier
phases deferred to Phase 16

## 1. Objective

Give owners and managers the figures to run one hospital or a network of them, let the platform exchange data with
the systems around a hospital (payments, messages, national health records, laboratory machines, image archives,
insurers, accounts, banks), and make the platform ready for real patients: measured under load, hardened, backed up,
monitored and released by checklist.

As in every phase, no clinical, statutory or provider content is invented. External connections are built against
the provider's published interface and its sandbox, and stay switched off until the organization (or the platform)
saves its own credentials; production use of national systems waits for their certification.

## 2. Delivery

Six parts, each with its own review report:

| Part | Content | Review |
|---|---|---|
| **16A Analytics and reports** | Management dashboard per organization, hospital or branch: activity, clinical service, money and staff figures with trends and a cross-branch comparison; report library; scheduled email reports | `PHASE_16A_REVIEW.md` |
| **16B Enterprise and security** | Single sign-on (OIDC); copying configuration between hospitals; sensitive record categories and break-glass access (R10-14); retention schedules, archiving and legal hold; organization data export | `PHASE_16B_REVIEW.md` |
| **16C Integration platform** | Integration credentials (encrypted, write-only); API clients with keys, scopes and rate limits; webhooks with signed deliveries and retries; integration log; online payment of bills and SaaS invoices through a gateway adapter; SMS and WhatsApp adapters for the notification service | `PHASE_16C_REVIEW.md` |
| **16D Interoperability** | FHIR R4 mapping and read API; ABDM (ABHA verification and linking, HIP care contexts and consented sharing, HIU requests) against the sandbox; HL7 v2 laboratory interface; DICOMweb image links; NHCX claim bundles | `PHASE_16D_REVIEW.md` |
| **16E Operations integrations** | Accounting export with TDS entries; bank payment files for payroll and vendors; biometric device push; barcode scanning in pharmacy, stores and wards; discharge summary sharing | `PHASE_16E_REVIEW.md` |
| **16F Production readiness** | Load and performance tests, security hardening, VAPT readiness, backup and restore with a DR drill, monitoring and alerting, release checklist, production hosting plan | `PHASE_16F_REVIEW.md` |

## 3. Decisions

| # | Decision |
|---|---|
| — | Phase 15 approved 2026-12-18. Routine choices follow the recommended option (product-owner instruction of 2026-12-18). |
| P16-1 | **Open (commercial):** payment gateway provider. Recommended and built: the gateway interface of Phase 05 with Razorpay as the first adapter, switched off until keys are saved. |
| P16-2 | **Open (commercial, D-15):** SMS and WhatsApp providers. Recommended and built: SMS through a generic HTTP gateway adapter (MSG91 settings as the first profile) and WhatsApp through approved templates of the Meta Cloud API; platform-owned sender by default, an organization's own sender for Hospital and Enterprise plans; switched off until configured. |
| P16-3 | **Open (regulatory, D-06):** ABDM sandbox registration and NHA certification (milestones M1 to M3). Built against the ABDM sandbox; switched off in production until certified. |
| P16-4 | **Open (regulatory, P15-3):** NHCX and PM-JAY onboarding. Built: FHIR claim bundles and a submission adapter; production needs onboarding. |
| P16-5 | **Open (cost, D-18):** production hosting plan. Recommended: a paid plan in Mumbai with managed PostgreSQL (high availability, automated backups, point-in-time recovery), extending the infrastructure code of ADR-0017. |
| P16-6 | **Open:** an independent VAPT before the first real patient data (vendor and date). |
| P16-7 | **Open (scope):** patient portal (V), telemedicine (W), dietary (BB), CSSD (BC), feedback (BF), day-care scheduling and blood bank (P15-2) are not in Phase 16; they are candidates for a later phase (roadmap §6). |
| P16-8 | **Open:** bank file formats. Recommended and built: a generic bulk-payment CSV accepted by most corporate banking portals; bank-specific formats when a bank is chosen. |

## 4. Part A – routine choices (recommended options taken)

| # | Choice |
|---|---|
| R16-1 | **Dashboard scope**: the organization, one hospital or one branch, as far as the viewer's `analytics:view` reaches; a date range of up to 366 days (default this month) compared with the range just before it. |
| R16-2 | **Activity**: patients registered; OPD visits; emergency arrivals; admissions and discharges; average length of stay of the discharges; bed occupancy (bed-days used over bed-days available); surgeries completed. |
| R16-3 | **Clinical services**: laboratory orders completed and their median turnaround (order to verified result); radiology reports finalized; prescriptions signed. |
| R16-4 | **Money** (in the organization's currency, from issued documents only): billed (net of cancellations and credit notes), collected (payments less refunds), patient dues outstanding, payer share outstanding, pharmacy sales; by department and by payer category. |
| R16-5 | **Staff**: employees working, attendance rate of the range (present and half days over marked working days), leave days taken, payroll cost of approved runs. Pay figures only with `payroll:view` (HR-03). |
| R16-6 | **Trends**: daily series (weekly beyond 92 days) for visits, admissions and collections. |
| R16-7 | **Comparison**: one row per hospital (organization scope) or branch (hospital scope) with the main figures. |
| R16-8 | **Report library**: one screen listing the reports of every module the viewer may open (finance, stock, IPD, insurance, OT, HR, attendance) with their CSV exports, plus the dashboard figures as CSV. |
| R16-9 | **Scheduled reports**: the dashboard of a scope sent by email daily, weekly (Monday) or monthly (1st) to listed addresses, as a summary with a CSV attachment; paused and resumed; every send logged. |
| R16-10 | Aggregates only: no patient-identifiable data on the dashboard or in scheduled reports. Queries run in read-only transactions; a reporting replica is configuration (16F). |
| R16-11 | Permission `analytics:view` (Hospital Owner, Hospital Admin, Branch Admin) and `report_schedule:manage` (Owner, Admin). Entitlement `feature.module.analytics`, enabled by default; plans can turn it off (D-11). |

## 5. Part A – rules and acceptance criteria

| # | Rule |
|---|---|
| AN-01 | Every figure is computed from the records of the scope the viewer covers; another organization's records never count. |
| AN-02 | Money figures use issued documents (bills, credit notes, payments, refunds, approved payroll runs), never drafts. |
| AN-03 | Scheduled reports go only to addresses saved by a holder of `report_schedule:manage` and carry no patient-identifiable data. |

AC-A1 dashboard figures per scope and range with the previous range · AC-A2 trends and comparison · AC-A3 report library
· AC-A4 scheduled reports sent and logged · AC-A5 permissions, isolation, entitlement · AC-A6 browser test: activity
recorded → dashboard figures → comparison → scheduled report.

### Part A – implementation notes

- Module `apps/api/src/modules/analytics`; migration `0021_analytics` (scheduled reports and their send log only, the
  dashboard stores nothing); screens Analytics, Report library and Scheduled reports in the staff app.
- **Collected** counts payments (except those paid from a deposit), advance deposits and payer settlements, less
  refunds, matching the finance collection report. **Billed** is issued bills less credit notes issued in the range;
  the department and payer splits count a credit note against the bill it reduces, so they add up to billed.
- **Dues** are the current balances of the bills issued in the range, by the bill's own rules (`billBalances`).
  Checking them against the finance reports found bug F-1 in the *Outstanding bills* report ([register](../BUG_REGISTER.md)).
- **Bed occupancy** is the bed-days of stays over active beds × the days of the range up to now; **attendance rate**
  is present plus half of half days over present, half and absent days marked; **leave days** prorate approved leave
  overlapping the range; **payroll cost** is the gross of approved runs of the months the range touches.
- **Scope**: `analytics:view` must be held at the scope or above (it does not reach up like other view permissions).
  Figures use the scope's time zone setting.
- **Scheduled reports** run every 15 minutes in the worker; a test send ("Send now") sends the last whole period
  without moving the schedule. Emails carry the figures as text and the CSV; never pay figures.

## 6. Part B – routine choices, rules and acceptance criteria

| # | Choice |
|---|---|
| R16-20 | **Single sign-on**: OpenID Connect (authorization code with PKCE) per organization: issuer, client ID and secret (encrypted), allowed email domains; staff sign in with their organization's identity provider and are matched to their membership by email; MFA is left to the identity provider when SSO is used; password sign-in can be turned off for the organization except for owners. SAML is a later option. Enterprise entitlement `feature.sso`. |
| R16-21 | **Configuration copy**: settings, service and tariff lists, templates and leave and pay set-ups copied from one hospital or branch to another of the organization, previewed first and logged. |
| R16-22 | **Sensitive categories** (R10-14): an organization marks document categories and diagnoses as sensitive (for example psychiatry, HIV); such records are hidden from staff outside the treating team unless they declare a reason (break-glass); every break-glass access is audited and listed for review by the privacy officer. |
| R16-23 | **Retention**: retention periods per record kind set by the organization (no statutory periods shipped); records past their period are listed for archiving; legal hold (Phase 14C) stops archiving; archived records stay readable by audited request. |
| R16-24 | **Organization export**: an owner exports the organization's data (patients, visits, documents index, bills, payments) as CSV files in a ZIP, audited, link valid 24 hours (D-10 read-only window). |

Rules: EN-01 SSO never creates an organization or grants roles; an unknown email is refused. EN-02 break-glass needs a
reason and is always audited. EN-03 nothing is deleted by retention; archiving moves records out of everyday lists.
AC-B1 SSO sign-in and policy · AC-B2 configuration copy · AC-B3 sensitive categories and break-glass · AC-B4 retention
and archiving · AC-B5 organization export · AC-B6 permissions, isolation, entitlement · AC-B7 browser test.

### Part B – implementation notes

- **SSO** lives with authentication (`modules/access`): `platform.sso_connections` is read by email domain before
  sign-in; the ID token is verified with Node's own crypto against the provider's keys (RS256/384/512, ES256/384).
  An issuer must use https except on this machine. A domain belongs to one organization so sign-in never sends staff
  to another organization's provider. With password sign-in off, the check happens when a workplace is chosen;
  owners are exempt, and the policy lifts while the plan has SSO off.
- **Sensitive records** live with the clinical record: a visit is sensitive by department or by a signed diagnosis
  code; a document also by its template. The treating team is the visit's doctor, the author and staff assigned at
  the visit's department. Restriction covers the visit documents, the patient chart, prescription lists, PDFs and
  shares, amendments, addenda and entered-in-error; dispensing pharmacists keep reading prescriptions.
- **Retention** works per patient from their last visit; the kinds are outpatient, inpatient (any admission) and
  medico-legal (an MLC case), the longest that applies winning and 0 meaning no limit. Archived patients leave
  patient search and open only with archived-record access.
- **Export and configuration copy** are the `enterprise` module. The ZIP is built with Node's zlib (no new
  dependency). Configuration copy treats tariffs as new tariffs do (the current one ends now).

## 7. Part C – routine choices, rules and acceptance criteria

| # | Choice |
|---|---|
| R16-30 | **Credentials vault**: per organization and provider, encrypted, write-only in the interface, with a test-connection action; platform-level credentials for the platform-owned sender (D-15). |
| R16-31 | **API clients**: named clients with scopes (read patients, appointments, visits, bills; write appointments), a key shown once (hashed at rest), expiry, rate limit by plan, last-used time; revocable. `/api/ext/v1` mirrors a small, versioned subset of the internal API. |
| R16-32 | **Webhooks**: subscriptions to domain events (patient registered, appointment booked or cancelled, visit completed, bill issued, payment received, lab report verified, discharge) with HMAC-SHA256 signatures, delivered from the outbox with exponential retries for 24 hours, a delivery log and manual redelivery. |
| R16-33 | **Online payments** (P16-1): payment links for issued bills and SaaS invoices; the gateway's signed callback records the payment (13A payments, Phase 05 SaaS payments); refunds stay manual. |
| R16-34 | **SMS and WhatsApp** (P16-2): the notification service's skipped channels become real when a provider is configured; approved WhatsApp templates are mapped to notification templates; delivery receipts update the notification status. |
| R16-35 | Permission `integration:manage` (Owner, Admin). Entitlements `feature.api` (Hospital option, Enterprise) and `feature.webhooks`. |

Rules: IN-10 secrets never leave the vault in a response or log. IN-11 webhook payloads carry identifiers and no
clinical text. IN-12 a payment callback is accepted only with a valid signature and only once.
AC-C1 credentials vault · AC-C2 API clients and the external API · AC-C3 webhooks and deliveries · AC-C4 online
payments · AC-C5 SMS and WhatsApp · AC-C6 permissions, isolation, entitlement · AC-C7 browser test.

### Part C – implementation notes

- **Events for webhooks** come from the audit of their actions: the audit service adds an outbox event when it
  records `patient.registered`, `appointment.booked`, `appointment.cancelled`, `encounter.finished`, `bill.issued`,
  `payment.received`, `result.released` or `admission.discharged`, in the same transaction. One handler fans each
  event out to the matching subscriptions; a worker job delivers due attempts every 30 seconds.
- The catalog's one feature `feature.module.api` ("Public API and webhooks") stands for the design's `feature.api`
  and `feature.webhooks`.
- **External API keys** are matched by a 12-character prefix in `platform.api_clients` and compared by SHA-256 hash;
  the client acts with the permissions its scopes stand for, so the booking rules and audit of the desk apply.
- **Payment callbacks and receipts** are addressed by organization id and a random token in the URL; Razorpay and
  WhatsApp callbacks are also signed and checked against the raw body. Gateway payments use the payment mode `online`;
  a payment larger than the balance (paid at the desk meanwhile) is kept and shows as a refund due.
- Provider addresses are configuration (`INTEGRATION_*_URL`) so tests point them at a local stand-in; webhooks to
  http or private addresses are allowed only with `WEBHOOKS_ALLOW_PRIVATE` in local, test and dev.

## 8. Part D – routine choices, rules and acceptance criteria

| # | Choice |
|---|---|
| R16-40 | **FHIR R4**: read API and bundle export for Patient, Practitioner, Organization, Encounter, Condition, AllergyIntolerance, Observation (vitals, lab results), DiagnosticReport, MedicationRequest, DocumentReference and Claim, with the NRCeS (India) profiles where they exist; scoped like the internal API. |
| R16-41 | **ABDM** (P16-3, sandbox): ABHA number and address verification and linking on the patient; HIP: care contexts linked per visit and admission, consent notifications, records shared as FHIR bundles encrypted as ABDM requires; HIU: consent requests and fetched records shown read-only. |
| R16-42 | **Laboratory machines**: HL7 v2 ORU^R01 results received per analyzer (MLLP listener or HTTPS upload), matched to specimens by barcode and to parameters by code mapping, entered as unverified results for verification (Phase 12); ORM^O01 work lists sent. |
| R16-43 | **Image archives**: DICOMweb (QIDO-RS/WADO-RS) per organization; radiology exams link to their study by accession number; a viewer link replaces the free image link of Phase 12. |
| R16-44 | **Insurance exchange** (P16-4): NHCX FHIR claim and pre-authorization bundles from 15A records; submission and status through the adapter when onboarded. |

Rules: IO-01 nothing is shared with ABDM without a valid consent artefact; every share is logged. IO-02 machine results
are never verified automatically. AC-D1 FHIR read and export · AC-D2 ABDM linking and sharing in the sandbox · AC-D3
laboratory interface · AC-D4 image links · AC-D5 claim bundles · AC-D6 permissions, isolation, entitlement · AC-D7
browser test.

### Part D – implementation notes

- **ABHA** numbers and addresses stay patient identifiers (Phase 05); 16D records how each was verified (card seen by
  staff, or an ABDM OTP with the profile's differences shown).
- **Care contexts** are visits with signed records of a patient with a verified ABHA; the reference is the visit
  number. They are linked when staff ask or when a visit finishes (outbox handler `abdm`).
- **IO-01**: the consent artefact is the authority for sharing; staff permissions and the sensitive-record policy
  govern staff access, not the patient's consented share. Each visit is shared as one NRCeS document per HI type
  consented and held, in the consent's dates, encrypted with the ABDM (Fidelius) scheme.
- **Gateway paths** (HIE-CM v3, ABHA v3, NHCX) are kept together in `modules/interop/domain/gateways.ts` for sandbox
  certification; callbacks arrive at the facility's bridge address (organization id and a random token).
- **IO-02**: analyzer results are entered for verification; results posted by middleware with an API key stay drafts
  because an entered result needs a member of staff.
- **FHIR** maps records as they are: the organization's own codes for services and lab parameters, LOINC only for the
  vital signs the platform records.

## 9. Part E – routine choices, rules and acceptance criteria

| # | Choice |
|---|---|
| R16-50 | **Accounting export**: day books of bills, credit notes, payments, refunds, deposits, payer settlements with TDS, purchases and payroll as vouchers in Tally XML and as CSV journals, with a ledger mapping set by the organization; exported periods are marked and can be exported again. |
| R16-51 | **Bank files** (P16-8): approved payroll runs and vendor payments as a bulk-payment CSV (account, IFSC, amount, reference); bank accounts are decrypted only into the file, and the export is audited. |
| R16-52 | **Biometric devices**: devices push punches to a device endpoint with a per-device key; punches become attendance in the same way as the CSV import (first in, last out). |
| R16-53 | **Barcode scanning**: scanner input (keyboard wedge) in pharmacy dispensing and sales, goods receipt and indent issue (batch barcodes), and wristband scanning in medication administration. |
| R16-54 | **Discharge summary sharing**: the signed discharge summary sent to the patient by email (and WhatsApp when configured), and to ABDM as a care context record. |

Rules: OP-01 exports never change the records they export. OP-02 a device punch outside employment is refused and
logged. AC-E1 accounting export · AC-E2 bank files · AC-E3 biometric devices · AC-E4 barcode scanning · AC-E5 discharge
summary sharing · AC-E6 permissions, isolation, entitlement · AC-E7 browser test.

### Part E – implementation notes

- **Vouchers** are built from the day books on the organization's local dates: a bill is a Sales voucher (patient or
  payer receivable against income and output tax), a payment a Receipt (a payment from the deposit is a Journal
  against advances), a payer settlement a Receipt with TDS and write-off lines, a goods receipt a Purchase and an
  approved payroll run a Journal. Cancelled bills are left out. The export refuses to produce an unbalanced voucher.
- **OP-01**: the export only reads; the log records what was exported and the preview flags a period exported before,
  so a second import into the accounting software is a conscious choice.
- **Bank files**: one CSV layout (name, account, IFSC, amount, reference) that bank portals accept for bulk upload;
  vendor payments are one payee per vendor for the goods receipts chosen. Making the file does not mark anything paid.
- **Devices** send the employee number enrolled on the device. Punches become attendance like the CSV import (first
  in, last out; an out time only with a second punch); a manual absence, leave or half day is not overwritten.
- **Barcodes**: a medicine's pack barcode is recorded on the medicine; a batch is found by its batch number. The
  wristband carries the admission number; the check warns and does not block (the nurse decides).
- **Discharge summary**: sent only once signed; email carries the PDF, WhatsApp a notice; ABDM linking reuses 16D.

## 10. Part F – routine choices and acceptance criteria

| # | Choice |
|---|---|
| R16-60 | **Load and performance**: k6 scenarios for a 300-bed hospital (sign-in, registration, appointments, visits, billing, pharmacy, lab) with response-time budgets (p95 under 500 ms for reads and 1 s for writes at the target rate); results recorded per release. |
| R16-61 | **Hardening**: security headers and CSP for the web apps, rate limits reviewed per endpoint group, dependency and image scanning in CI, secrets only from the environment, database roles least-privilege (verified by test). |
| R16-62 | **VAPT readiness** (P16-6): OWASP ASVS level 2 checklist with evidence, threat model update, findings tracker. |
| R16-63 | **Backup and DR**: nightly logical backups and continuous WAL archiving where the plan allows; restore script and a timed DR drill to a fresh environment; RPO 15 minutes and RTO 4 hours as targets. |
| R16-64 | **Monitoring**: health and metrics endpoints, structured logs with request IDs, alerts on error rate, latency, queue backlog, failed jobs, disk and backup age. |
| R16-65 | **Release checklist**: migration rehearsal on a copy of production, smoke tests, rollback plan, sign-off record. |

AC-F1 load test results within budget · AC-F2 hardening checks in CI · AC-F3 ASVS checklist complete · AC-F4 restore
and DR drill timed · AC-F5 monitoring and alerts · AC-F6 release checklist used for the release candidate.

### Part F – implementation notes

- **Request budgets** are a global guard after authentication: per user for signed-in calls, per address for public
  pages and provider callbacks; API clients and devices keep their own per-key limits. Defaults in
  SECURITY_COMPLIANCE.md §5; tests and browser tests raise them through settings.
- **Metrics** are kept in memory per API process and read by Prometheus; the route label is the matched template, so
  ids never become labels. Queue counts come from BullMQ for every queue found in Redis.
- **CSP** lives in one function shared by the three apps' Vite configs; the browser test runs the production build of
  the staff app under it, so a change that needs a looser policy fails CI.
- **Backups** stay on the single VM's compose stack: a nightly script rather than a managed service, WAL archiving as an
  overlay, rclone for the off-server copy. The drill and the migration rehearsal reuse the restore script.
- **Load model**: about 15 requests a second at the peak hour of a 300-bed hospital (×1); runs at ×2 and ×4 show the
  margin. Results are recorded per release in docs/performance/LOAD_TEST_RESULTS.md.
- **ASVS** is assessed per section of ASVS 4.0.3 Level 2 with evidence; gaps are findings with owners, so the VAPT
  starts from a known list.

## 11. Out of scope

Patient portal, telemedicine, dietary, CSSD, feedback, day-care scheduling and blood bank (P16-7); statutory payroll
(P15-1); statutory drug registers beyond H1 (P13-2); PCPNDT Form F (P12-1); statutory death, MLC and LAMA forms
(P14-1 to P14-3).
