# Implementation Status

Last updated: 2026-12-19 · Current phase: **16 – Analytics, enterprise, integrations & production readiness (design approved 2026-12-18; 16A, 16B and 16C done 2026-12-19, 16D next)**

Status values: Not started · Designing · In progress · In review · Done · Deferred

## Phases

| Phase | Name | Status | Approval |
|---|---|---|---|
| 00 | Initial master instruction | Done | 2026-12-11 |
| 01 | Product discovery & architecture | Done | Accepted 2026-12-11 (product owner instructed to proceed) |
| 02 | Architecture validation | Done | Approved 2026-12-11 (incl. ADJ-01…16) |
| 03 | SaaS foundation | Done | Approved 2026-12-11 |
| 04 | Authentication & RBAC | Done | Approved 2026-12-11 |
| 05 | Subscription management | Done | Approved 2026-12-11 |
| 06 | Master data management | Done | Approved 2026-12-11 |
| 07 | Patient management | Done | Approved 2026-12-12 |
| 08 | Appointment management | Done | Approved 2026-12-12 |
| 09 | OPD & consultation | Done | Approved 2026-12-12 |
| 10 | EMR & clinical assessment | Done | Approved 2026-12-12 |
| 11 | Diagnosis & prescription | Done | Approved 2026-12-12 |
| 12 | Laboratory & radiology | Done | Approved 2026-12-12 |
| 13 | Billing & pharmacy | Done | Approved 2026-12-13 · [13A review](phases/PHASE_13A_REVIEW.md) · [13B review](phases/PHASE_13B_REVIEW.md) |
| 14 | IPD, nursing & emergency | Done | Approved 2026-12-13 · [design](phases/PHASE_14_IPD_NURSING.md) · [14A review](phases/PHASE_14A_REVIEW.md) · [14B review](phases/PHASE_14B_REVIEW.md) · [14C review](phases/PHASE_14C_REVIEW.md) |
| 15 | Hospital operations | Done | Approved: 15A 2026-12-13, 15B 2026-12-15, 15C and 15D 2026-12-18 (product owner's standing approval to complete the roadmap) · [design](phases/PHASE_15_HOSPITAL_OPERATIONS.md) · [15A review](phases/PHASE_15A_REVIEW.md) · [15B review](phases/PHASE_15B_REVIEW.md) · [15C review](phases/PHASE_15C_REVIEW.md) · [15D review](phases/PHASE_15D_REVIEW.md) |
| 16 | Analytics, enterprise, integrations & production readiness | In progress (design approved 2026-12-18; 16A–16C done 2026-12-19 – reviews [16A](phases/PHASE_16A_REVIEW.md), [16B](phases/PHASE_16B_REVIEW.md), [16C](phases/PHASE_16C_REVIEW.md); 16D next) | [design](phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md) |

## Modules and shared services

| Area | Status | Notes |
|---|---|---|
| Monorepo, CI pipeline, container image | Done (Phase 03) | Runs on GitHub once a pull request is opened |
| Tenancy context, RLS, roles, migrations | Done (Phase 03) | ADR-0005, ADR-0016 |
| Audit | Done (Phases 03–04) | Write, viewer, hash-chain sealing and verification; PHI read logging for patient records and documents (Phase 07) |
| Outbox + relay, event handler registry | Done (Phase 03) | |
| Numbering service | Done (Phases 03, 06) | `numbering.<type>` formats per document type (branch → hospital → organization), series per organization, hospital or branch |
| Settings service and API | Done (Phases 03, 06, 08, 09, 10, 11, 12, 13A, 13B, 14A, 14B, 15A–15D, 16B) | 75 keys (3 retention periods in Phase 16B; 2 numbering formats and 3 HR and payroll keys in Phase 15D, 9 in Phases 15A–15C; 8 numbering formats in Phase 06; 13 appointment, queue, notification and booking keys in Phase 08; 3 OPD keys in Phase 09; 2 clinical keys in Phase 10; 1 numbering format and 4 diagnosis, prescription and print keys in Phase 11; 1 numbering format and 3 laboratory and report keys in Phase 12; 3 numbering formats and the discount limit in Phase 13A; 5 numbering formats and 3 pharmacy and purchase keys in Phase 13B; check-out time and discharge clearances in Phase 14A; 1 numbering format and the late-entry window in Phase 14B) |
| Entitlement and usage engine | Done (Phase 05) | Override → plan version + add-ons → default; usage gauges registered by owning modules |
| Subscription lifecycle, SaaS invoices, manual payments | Done (Phase 05) | Hourly worker job; payment-gateway interface ready, online gateway not chosen |
| A SaaS Administration – tenant directory, platform staff, support access, plans, subscriptions, billing | Done (Phases 03–05) | Prices to be entered (D-11) |
| B Organization Management – organization, hospitals, branches, departments | Done (Phases 03–06) | Department kind and specialty, branch hours and holidays (Phase 06); wards and beds in Phase 14A |
| C User & Access Management – authentication, MFA, sessions, users, roles, scoped access | Done (Phase 04) | Single sign-on (OpenID Connect) with an SSO-only policy: Phase 16B; patient login: not scheduled (patient portal, roadmap §6) |
| AA Master data – specialties, services, tariffs, tax codes, patient categories, visit types, medicines, diagnosis terms, doctors, availability, clinical templates, terminology, imports | Done (Phase 06) | No clinical or terminology data shipped (D-08, MD-11) |
| D Patient Management – registration, UHID, search, duplicates, merge/unmerge, demographics, identifiers, contacts, coverage, clinical summary, consent, timeline | Done (Phase 07) | Aadhaar not stored; email opt-out added in Phase 08; no patient login (online booking uses an email code, ADJ-07) |
| Documents service and file storage | Done (Phase 07) | Encrypted local disk (default) or S3-compatible driver; storage entitlement |
| E Appointments – slots, desk/phone/online booking, reschedule, cancel, check-in, no-show, doctor leave and blocks, waitlist | Done (Phase 08) | Scheduling in the branch time zone; overbooking with a reason |
| F (part) Tokens and queue | Done (Phase 08) | Per doctor, branch and day; display board in Phase 09 |
| F OPD – visits from check-in, walk-in and referral, doctor worklist, consultation status, hold, follow-up, completion, reassignment, cancel/entered-in-error, day-end closing, display board | Done (Phase 09) | Encounter core shared with IPD later; clinical notes and vitals in Phase 10 |
| G Clinical assessment – vitals (BMI, flags from organization ranges), consultation note (complaints, HPI, examination, assessment, plan, follow-up), template notes from published templates, attachments | Done (Phase 10) | Histories, allergies and medications stay in the Phase 07 clinical summary (R10-2); diagnoses and prescriptions in Phase 11 |
| H EMR – clinical documents with draft/sign/amend versions, addenda, entered in error, patient chart | Done (Phase 10) | E-sign = author finalization with SHA-256 (R10-5); sensitive records with break-glass access and the privacy review: Phase 16B (R10-14) |
| Charge service, basic OPD bill, payment and receipt (ADJ-05) | Done (Phase 09) | Consultation fee from the visit type's tariff, manual charges, GST per line, bill cancel, same-day payment void; HTML print and PDF (Phase 11); order charges (Phase 11); discounts, credit notes, refunds, deposits, payer share, day-end closing and reports in Phase 13A |
| I Diagnosis – ICD-10 code (version stored), diagnosis-list term or free text; primary/secondary; provisional/confirmed/differential; notes | Done (Phase 11) | One primary to sign; `diagnosis.codingRequired`; no codes shipped (D-08) |
| J Prescription – lines (generic/brand, strength, dose, frequency, timing, duration, quantity, instructions), advice, review date, allergy/duplicate checks, numbering, PDF, email; doctors' personal sets | Done (Phase 11) | Schedule X and narcotic medicines refused until P11-1 is decided; English print (R11-11) |
| Order service – lab, radiology and procedure orders, numbered and charged to the visit (ADJ-09) | Done (Phase 11) | Processing statuses, due time and cancel rules from Phase 12 |
| K Laboratory – definitions (parameters, ranges by sex and age, critical and delta limits), specimens with Code 128 labels, receipt and rejection, send-out, result entry with flags, verification, correction by new version, critical notice and acknowledgement, order and visit report PDFs, email | Done (Phase 12) | No clinical content shipped (D-08); analyzer and HL7 interfaces in Phase 16; walk-in lab patients use direct visits (Phase 13A) |
| L Radiology – modalities, booking with overlap check and patient email, exam start, report from the organization's sections, finalize, correction, image link, attachments | Done (Phase 12) | PCPNDT Form F not built (P12-1); DICOM/PACS in Phase 16 |
| Billing completion – discounts with approval, credit notes, refunds, deposits, payer share, direct visits, cashier day-end, finance reports with CSV, doctor revenue share | Done (Phase 13A) | GST invoice format, HSN/SAC and e-invoicing pending (P13-1); insurance claims built in Phase 15A (ADJ-11) |
| M Pharmacy – stores, vendors, batches with expiry, FEFO, ledger, alerts, adjustments, purchase orders with approval, goods receipts, purchase returns, dispensing with substitutes, counter sales and walk-in customers, returns, stock reports with CSV and Schedule H1 register | Done (Phase 13B) | Statutory drug registers beyond H1 pending (P13-2); Schedule X and narcotics refused (P11-1); general stores, transfers and rate contracts in Phase 15 (ADJ-10); barcode scanning in Phase 16 |
| P IPD – bed categories, wards, beds and bed board, admission requests, admissions with IP number, bed/doctor/department transfers, daily bed charges, interim and final bills, progress notes, discharge summary, discharge with clearances and allowed due, admission form, wristband and discharge-summary PDFs, census, movement, occupancy and length-of-stay reports with CSV | Done (Phase 14A) | Nursing (Q) in 14B; emergency and MRD in 14C; trial bed limit pending (P14-4); death and DAMA forms pending (P14-1, P14-3) |
| Q Nursing – medication frequencies, inpatient medication orders, medication administration record with late flags, ward medicine supply with returns and medicine charges, pharmacy and nursing clearances, intake and output with balance, nursing assessment, care plan and notes, ward handovers, nursing station | Done (Phase 14B) | Vitals charting reuses Phase 10 vitals (no separate inpatient vitals chart yet); assessment and care plan are free-text nursing notes, not templates |
| AC Emergency – registration of known and unknown patients, hospital triage scale, emergency board with bays, doctor, medico-legal flag with audited access, dispositions (admit into IPD, refer, discharge, death, LAMA), cancellation | Done (Phase 14C) | Referral letter PDF not built; statutory MLC, death and LAMA forms pending (P14-1, P14-2, P14-3) |
| AF Medical records – discharged-file checklist and review, deficiencies with ageing, request and release log, legal hold | Done (Phase 14C) | Retention periods, archiving and archived-record access: Phase 16B |
| O Insurance & TPA – payer master with TPA and price list, coverage linked to a payer, payer on the visit, pre-authorizations with enhancements, approved cap on the payer share, claims, settlements with TDS and deductions moved to the patient or written off, reports with CSV | Done (Phase 15A) | Electronic claims (NHCX, PM-JAY, TPA portals) in Phase 16 (P15-3); TDS accounting entries in Phase 16 |
| S Operation theatre – theatres, anaesthesia types, surgical safety checklist items, surgery packages with included services, surgery requests from an open visit, booking with theatre, surgeon and anaesthetist clash and leave checks, consent and checklist gate before start, times, operation note and anaesthesia record (draft, sign, amend), consumables and implants issued from a store with returns, package and procedure charges on completion, OT list and register with CSV | Done (Phase 15B) | Consent wording is the hospital's own (P15-4); consumables use the pharmacy item master (general items are not issued to surgeries); no instrument sterilisation tracking; anaesthesia monitoring devices not integrated |
| T Inventory & purchase (general stores) – general items, central and department stores, purchase and receipt of items, indents with issues and consumption by department, transfers between stores with shortages recorded | Done (Phase 15C) | Rate contracts and vendor quotations not built; barcode scanning in Phase 16 |
| BE Housekeeping & biomedical – asset register, preventive and calibration schedules, breakdown tickets, work records, housekeeping tasks from bed cleaning and by hand with turnaround | Done (Phase 15C) | No laundry or linen tracking; no AMC contract documents |
| BD Ambulance – vehicles as assets, trips with odometer, optional charge on the visit | Done (Phase 15C) | No GPS or dispatch integration |
| U HR & payroll – employees on the one person record with credentials and expiry alerts, shifts and rosters, attendance by hand and by biometric CSV import with late and overtime minutes, leave types with carry-forward and proration, requests approved by leave approvers or reporting managers, balances, pay components and structures, monthly payroll runs with loss of pay, arrears and maker-checker approval after the month, payslip PDFs, staff self-service (My HR) | Done (Phase 15D) | No statutory payroll (P15-1); biometric devices beyond CSV import and bank payment files in Phase 16; bug register in [BUG_REGISTER.md](BUG_REGISTER.md) |
| Y Reports & analytics – management dashboard per organization, hospital or branch (activity, clinical services, money and staff figures against the period before, trend, comparison, billing by department and payer, CSV), report library, scheduled email reports with a send log | Done (Phase 16A) | Aggregates only; a reporting replica is configuration (Phase 16F); custom report builder not built |
| Enterprise – organization data export (CSV files in a ZIP, 24 hours), configuration copied between hospitals and branches with preview and log | Done (Phase 16B) | Owner-only export; services, templates, leave types and pay components are organization-wide already |
| Z Integrations – credentials vault (encrypted, write-only, connection test), API clients with scoped keys and the external API `/api/ext/v1`, webhooks with signed deliveries, retries and a log, Razorpay payment links with signed callbacks, SMS and WhatsApp senders | Done (Phase 16C) | Built and tested against local stand-ins of each provider's published interface; each provider needs a sandbox check with real keys (P16-1, P16-2); SaaS invoice payment links not built |
| PDF rendering (ADJ-08) | Done (Phase 11) | Server-side, never stored; prescription, bill and receipt; A4/A5 and footer note settings; lab and radiology reports and 50 × 25 mm specimen labels with Code 128 barcodes (Phase 12) |
| Notification service | Done (Phases 08, 16C) | Email channel (attachments from Phase 11); SMS through MSG91 and WhatsApp through the Cloud API when the organization saves its credentials and maps its templates (Phase 16C), with delivery receipts; otherwise recorded as skipped; quota per plan |
| Public booking page (`apps/booking`) | Done (Phase 08) | Email code, no patient account (ADJ-07) |
| Staff web app and admin console | Done (Phases 04–06) | Screens for Phases 03–06 features, self-service sign-up |
| Hosting | Accepted (ADR-0017, 2026-12-11) | Free-tier single-VM deployment verified locally; D-18 accepted 2026-12-11: no real patient data on free tiers; production hosting plan still to choose |
| All other modules | Not started | See roadmap |
