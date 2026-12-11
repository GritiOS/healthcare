# Complete Module Catalog

Phase 01 · Status: **PROPOSED** · Last updated: 2026-12-11

## How to read this catalog

- **Plans:** S = Starter, P = Professional, H = Hospital, E = Enterprise.
  ✓ included · ○ paid add-on · — not available · *P* = platform staff only.
  Availability is the proposed **default configuration** of the subscription engine, not code.
- **Dependencies:** *hard* = cannot function without; *soft* = integrates when present, degrades gracefully when absent.
- **Screens** are logical screens for planning, not UI designs.
- Shared services referenced here (Charge, Order, Document, Numbering, Notification, Consent, Audit,
  Scheduling, Stock) are defined in [MODULE_DEPENDENCIES.md](MODULE_DEPENDENCIES.md). Modules **must** use
  them rather than re-implement them.

## Module index

| Code | Module | S | P | H | E |
|---|---|---|---|---|---|
| A | SaaS Administration | *P* | *P* | *P* | *P* |
| B | Organization Management | ✓ | ✓ | ✓ | ✓ |
| C | User & Access Management | ✓ | ✓ | ✓ | ✓ |
| D | Patient Management | ✓ | ✓ | ✓ | ✓ |
| E | Appointment Management | ✓ | ✓ | ✓ | ✓ |
| F | OPD Management | ✓ | ✓ | ✓ | ✓ |
| G | Clinical Assessment | ✓ | ✓ | ✓ | ✓ |
| H | EMR | ✓ | ✓ | ✓ | ✓ |
| I | Diagnosis Management | ✓ | ✓ | ✓ | ✓ |
| J | Prescription Management | ✓ | ✓ | ✓ | ✓ |
| K | Laboratory (LIS) | ○ | ○ | ✓ | ✓ |
| L | Radiology (RIS) | — | ○ | ✓ | ✓ |
| M | Pharmacy | ○ | ○ | ✓ | ✓ |
| N | Billing & Payments | ✓ basic | ✓ | ✓ advanced | ✓ advanced |
| O | Insurance & TPA | — | ○ | ✓ | ✓ |
| P | IPD | — | ○ day care | ✓ | ✓ |
| Q | Nursing | — | ○ with P | ✓ | ✓ |
| R | Ward & Bed Management | — | ○ with P | ✓ | ✓ |
| S | Operation Theatre | — | — | ○ | ✓ |
| T | Inventory & Purchase | — | ○ | ✓ | ✓ central |
| U | HR & Payroll | — | — | ○ | ✓ |
| V | Patient Portal | ○ | ○ | ○ | ✓ |
| W | Telemedicine | ○ | ○ | ○ | ○ |
| X | Notifications | ✓ quota | ✓ quota | ✓ quota | ✓ quota |
| Y | Reports & Analytics | ✓ basic | ✓ standard | ✓ standard, ○ advanced | ✓ advanced |
| Z | Integrations & System Configuration | ✓ config | ✓ config | ✓ config, ○ API | ✓ config, API, SSO |
| **Additional modules identified as essential** |||||
| AA | Master Data & Clinical Terminology | ✓ | ✓ | ✓ | ✓ |
| AB | Document & Consent Management | ✓ | ✓ | ✓ | ✓ |
| AC | Emergency (ER) | — | — | ✓ | ✓ |
| AD | Audit & Compliance | ✓ | ✓ | ✓ | ✓ |
| AE | ABDM Integration | ○ | ○ | ✓ | ✓ |
| AF | Medical Records Department (MRD) | — | ○ | ✓ | ✓ |
| AG | Doctor Revenue Share & Payouts | — | ○ | ✓ | ✓ |
| **Later / specialty modules (catalogued, not in first releases)** |||||
| BA | Blood Bank | — | — | ○ | ○ |
| BB | Dietary & Kitchen | — | — | ○ | ○ |
| BC | CSSD (sterilization) | — | — | ○ | ○ |
| BD | Ambulance & Transport | — | — | ○ | ○ |
| BE | Housekeeping & Biomedical Maintenance | — | — | ○ | ○ |
| BF | Patient Feedback & CRM | ○ | ○ | ○ | ○ |
| BG | Day Care / Dialysis / Physiotherapy session scheduling | — | ○ | ○ | ○ |

---

## A. SaaS Administration

| Attribute | Detail |
|---|---|
| Purpose | Run the SaaS business: tenants, plans, subscriptions, platform health and support. |
| Users | Super Admin, SaaS Support Admin, (future) Finance and Sales roles of the platform company |
| Functions | Tenant directory and lifecycle (create, suspend, reactivate, offboard); plan, module, add-on and price configuration; subscription management; SaaS invoices and payment reconciliation; usage dashboards; feature flags for staged rollout; announcements; support tickets; support-access requests; platform reference data (ICD-10 releases, drug reference) publishing; platform audit |
| Screens | Platform dashboard; Tenants list / tenant detail; Plans & modules editor; Add-ons; Price books; Subscriptions; SaaS invoices & payments; Usage & limits; Support access requests; Announcements; Reference-data releases; Platform audit log |
| Dependencies | Hard: platform core (identity, audit, numbering). Soft: X Notifications, payment gateway |
| Business rules | Platform staff have **no default access to tenant PHI**; support access is requested, approved by the tenant owner/admin, time-bound and audited. Plan versions are immutable once a subscription uses them. Tenant deletion only after export and legal retention period (**OPEN D-10**). |
| Subscription | Platform only |
| Integrations | Payment gateway (SaaS billing), email, accounting export, CRM (optional) |

## B. Organization Management

| Attribute | Detail |
|---|---|
| Purpose | Model the customer's structure and settings. |
| Users | Hospital Owner, Hospital Admin, Branch Admin |
| Functions | Organization profile and legal details (registration, GSTIN, licences); hospitals; branches (address, timings, holidays, registration numbers, HFR ID); departments and specialties; units (OPD rooms, wards, labs, stores, counters, OT); workflow policy settings per branch; branding (logo, print headers); financial year and numbering formats; onboarding wizard |
| Screens | Onboarding wizard; Organization profile; Hospitals & branches; Departments; Units & rooms; Workflow policies; Print & branding; Numbering formats |
| Dependencies | Hard: platform core, A (entitlements for branch limits) |
| Business rules | Single-doctor tenants get one hospital, branch and default department created automatically and hidden. Branch count limited by entitlement. A branch with history can be deactivated, never deleted. |
| Subscription | All plans; branch limits by plan; multi-hospital only Enterprise |
| Integrations | ABDM Health Facility Registry (HFR) via AE |

## C. User & Access Management

| Attribute | Detail |
|---|---|
| Purpose | Identities, staff profiles, roles, permissions and scopes. |
| Users | Hospital Owner, Hospital Admin, Branch Admin, HR Manager (staff profile), every user (own profile) |
| Functions | Invite and onboard users; staff profile (qualification, registration number, specialties, signature image, HPR ID); role templates and custom roles; scoped role assignment (organization / hospital / branch / department); MFA; password and session policy; device/session management; doctor profile (consult fees, schedule link); user deactivation; login history |
| Screens | Users list; User detail & role assignments; Roles & permissions editor; Doctor profile; Security policies; My profile & security; Active sessions |
| Dependencies | Hard: platform core identity, B. Soft: U (HR extends staff profile), AE (HPR) |
| Business rules | Users counted against doctor/staff limits when active. A user cannot grant permissions they do not hold. Owner role cannot be removed from the last owner. Custom roles available from Professional. Deactivation preserves authored records. |
| Subscription | All plans; custom roles P+; SSO E |
| Integrations | SSO (OIDC/SAML) for Enterprise; ABDM HPR |

## D. Patient Management

| Attribute | Detail |
|---|---|
| Purpose | One trustworthy patient identity per organization. |
| Users | Receptionist, Doctor, Nurse, Billing, Patient (own record via portal) |
| Functions | Quick registration (name, sex, age/DOB, mobile) and full registration; UHID generation; duplicate detection and merge (with audit and unmerge); family linking (guardian, dependants); photo and ID documents; ABHA creation/linking; patient category (general, staff, corporate, scheme); alerts (allergy, infection control, VIP, MLC); communication preferences and consents; patient search by name, mobile, UHID, ABHA |
| Screens | Patient search; Quick register; Full registration; Patient profile (summary banner used everywhere); Merge duplicates; Patient documents |
| Dependencies | Hard: B, C, platform core. Soft: AE (ABHA), AB (consent, documents) |
| Business rules | Patient identity is organization-wide; history shared across the organization's hospitals by default, restrictable per hospital (ADR-0012). Mobile number is not unique (families share phones). Merging never deletes the losing record; it is marked merged and redirects. Unknown/unidentified emergency patients can be registered with a temporary identity and updated later. Aadhaar number is not stored (see SECURITY_COMPLIANCE.md §8). |
| Subscription | All plans; monthly patient limits per plan |
| Integrations | ABDM (ABHA, Scan & Share), SMS/WhatsApp for OTP verification |

## E. Appointment Management

| Attribute | Detail |
|---|---|
| Purpose | Book, change and track appointments against doctor and resource schedules. |
| Users | Receptionist, Doctor, Patient (portal), call-centre users (Enterprise) |
| Functions | Doctor schedule templates (sessions, slot length, capacity, overbooking); leaves and blocks; appointment booking, rescheduling, cancellation; online booking (portal/link); reminders; waitlist; recurring/follow-up appointments; appointment types (new, follow-up, procedure, tele) |
| Screens | Scheduler (day/week by doctor/department); Book appointment; Doctor schedule setup; Leave management; Online booking settings |
| Dependencies | Hard: D, C (doctor), B, Scheduling shared service. Soft: X, V, W, N (advance payment) |
| Business rules | No double-booking beyond configured overbook capacity. Cancellation reasons mandatory. Doctor leave affects existing bookings: system lists them for rescheduling and notification, never silently cancels. |
| Subscription | All plans; online booking via portal per V |
| Integrations | SMS/WhatsApp/email reminders, payment link, calendar export (optional) |

## F. OPD Management

| Attribute | Detail |
|---|---|
| Purpose | Run the outpatient visit from arrival to completion. |
| Users | Receptionist, Nurse, Doctor, Billing Executive |
| Functions | Check-in from appointment; walk-in registration with token; encounter (visit) creation; queue per doctor/department/service point; priority handling (elderly, emergency, VIP — configurable); queue display boards; doctor worklist; transfer/referral to another doctor; visit completion and follow-up scheduling; free follow-up window policy |
| Screens | Front-desk console; Queue board (TV display); Doctor worklist; Visit overview; Day-end visit closure |
| Dependencies | Hard: D, E, Encounter core, B. Soft: N (pay-before-consult), G–J |
| Business rules | Every OPD visit is an **Encounter** of type OPD (same entity used by IPD, ER, tele). Token numbers reset per configured period per service point. Open encounters at day end follow policy: auto-close with status "left without completion" or carry forward. |
| Subscription | All plans; queue display boards P+ |
| Integrations | Display screens (browser-based), kiosk (future), ABDM Scan & Share token |

## G. Clinical Assessment

| Attribute | Detail |
|---|---|
| Purpose | Capture structured clinical findings for an encounter. |
| Users | Doctor, Nurse (vitals, nursing assessment) |
| Functions | Vitals with configurable units and normal ranges (supplied by tenant); chief complaints; history (present, past, family, social, obstetric); examination; specialty templates (form builder); scores/scales only if supplied by tenant; clinical notes; attachments and drawings |
| Screens | Consultation workspace (single screen); Vitals entry; Template builder (admin) |
| Dependencies | Hard: Encounter core, D, AA (templates). Soft: H |
| Business rules | Draft → Final (signed). After finalization: addendum or amendment creating a new version with reason. The product ships neutral templates only; specialty clinical content is configured by the tenant or licensed. |
| Subscription | All plans; template builder P+ (Starter uses library templates) |
| Integrations | Bluetooth/USB vitals devices (future, optional) |

## H. EMR (Electronic Medical Record)

| Attribute | Detail |
|---|---|
| Purpose | The longitudinal, read-optimized view of the patient's clinical record. |
| Users | Doctor, Nurse, Department users (read), Patient (own records via portal) |
| Functions | Patient timeline across encounters; problem list; allergy list; medication history; investigation results trends; documents and scanned records; external records received via ABDM; print/share records; record access log view for patient (portal) |
| Screens | Patient chart (timeline, summary, problems, allergies, meds, results, documents) |
| Dependencies | Hard: D, Encounter core, G, I, J. Soft: K, L, M, P, AE |
| Business rules | EMR **does not own clinical data**; it reads from the modules that own it. Sensitive record categories (for example psychiatry, HIV) can be restricted; access requires care relationship or break-glass. |
| Subscription | All plans |
| Integrations | FHIR export, ABDM HIP (share), HIU (fetch) |

## I. Diagnosis Management

| Attribute | Detail |
|---|---|
| Purpose | Record coded diagnoses for encounters and the problem list. |
| Users | Doctor |
| Functions | ICD-10 search with favourites and synonyms; provisional, differential and final diagnosis; primary/secondary; free text with mandatory coding policy option; carry diagnosis to problem list; diagnosis on discharge summary and claims |
| Screens | Diagnosis picker (inside consultation workspace); Favourites management |
| Dependencies | Hard: Encounter core, AA (ICD-10). Soft: H, O (claims), Y (morbidity reports) |
| Business rules | Final diagnoses on finalized encounters follow amendment rules. ICD-10 version is recorded with the code. |
| Subscription | All plans |
| Integrations | ICD-10 reference data (licensing to be validated), SNOMED CT (future) |

## J. Prescription Management

| Attribute | Detail |
|---|---|
| Purpose | Create, authorize and issue prescriptions. |
| Users | Doctor (author), Pharmacist (read/dispense), Nurse (IPD medication orders), Patient (read) |
| Functions | Drug search (tenant formulary over reference master); dose, route, frequency, duration, instructions; favourites and prescription sets created by the doctor; allergy and duplicate-drug alerts; non-drug advice, follow-up date; print/PDF/WhatsApp share in tenant layout with doctor signature and registration number; prescription repeat; IPD medication orders feed MAR |
| Screens | Prescription pad (inside consultation workspace); Prescription sets; Print layout editor |
| Dependencies | Hard: Encounter core, C (doctor registration details), AA (drug master). Soft: M (dispensing), Q (MAR), N (pharmacy charges), X |
| Business rules | Only users with prescribing permission and a registration number can sign. Signed prescription is immutable; changes create a new version that references the old. Controlled-drug prescriptions follow tenant-configured rules and require legal validation (NDPS / Schedule X). Product does **not** recommend drugs or doses. |
| Subscription | All plans |
| Integrations | Drug reference database (licensed, **OPEN D-08**), ABDM (prescription record share), e-pharmacy (future) |

## K. Laboratory (LIS)

| Attribute | Detail |
|---|---|
| Purpose | Manage pathology from order to verified report. |
| Users | Doctor (order, view), Lab Technician, Pathologist/Lab Head (verify), Receptionist (collect), Billing |
| Functions | Test and panel master with sample type, method, units and reference ranges (configured by lab); orders from OPD/IPD/ER or direct (walk-in lab patients); sample collection and barcode labels; sample receipt and rejection; worklists; result entry (manual and device); delta checks and critical-value flagging using tenant-configured thresholds; verification/authorization; report print/share; outsourced tests; quality control logs (later) |
| Screens | Lab orders queue; Sample collection; Accession/receipt; Worklist & result entry; Verification; Report designer; Test master |
| Dependencies | Hard: D, Order service, AA. Soft: Encounter core, N (Charge service), X, device integration |
| Business rules | Results are released only after authorization by permitted user. Authorized results are amended with reason, not overwritten; previous values remain visible. Critical values notify the ordering doctor. Starter add-on is limited to ordering outsourced tests and attaching external reports. |
| Subscription | S/P ○ (basic or full), H/E ✓ |
| Integrations | Analyzers via ASTM/HL7 through an on-premise connector; external labs; ABDM diagnostic report share |

## L. Radiology (RIS)

| Attribute | Detail |
|---|---|
| Purpose | Manage imaging orders, scheduling and reporting. |
| Users | Doctor, Radiologist, Radiology Technician, Receptionist |
| Functions | Modality and procedure master; orders; scheduling of modality slots; patient preparation instructions; modality worklist; reporting with templates; report verification; image viewer link (from PACS); PCPNDT Form F capture for ultrasound where applicable |
| Screens | Radiology orders; Modality schedule; Reporting workspace; Report templates; PCPNDT register |
| Dependencies | Hard: D, Order service, Scheduling service. Soft: N, PACS integration |
| Business rules | Report finalization by radiologist only. PCPNDT requirements need legal validation before release. |
| Subscription | P ○, H/E ✓ |
| Integrations | PACS (DICOM Modality Worklist, HL7, DICOMweb viewer links) — third-party, not built |

## M. Pharmacy

| Attribute | Detail |
|---|---|
| Purpose | Dispense and sell medicines against prescriptions and over the counter. |
| Users | Pharmacist, Billing, Inventory Manager, Nurse (ward indents) |
| Functions | Prescription queue; dispensing with batch/expiry selection (FEFO); substitution with record; partial dispensing; OTC sales (**OPEN D-05**); returns; IPD ward indents and issues; Schedule H/H1/X registers; price and GST per item; stock view |
| Screens | Dispensing queue; Counter sale; Returns; Ward indents; Drug registers; Stock lookup |
| Dependencies | Hard: Stock core, AA (drug/item master). Soft: J, N (Charge service), T, Encounter core |
| Business rules | Cannot dispense expired or recalled batches. Controlled-drug registers require legal validation. Pharmacy uses the **shared Stock core**; it does not keep its own stock tables. |
| Subscription | S/P ○, H/E ✓ |
| Integrations | Barcode scanners, label printers, distributor price files (optional) |

## N. Billing & Payments

| Attribute | Detail |
|---|---|
| Purpose | One patient account that every department charges into; invoices, payments, refunds. |
| Users | Billing Executive, Receptionist, Accountant, Hospital Admin, Patient (pay online) |
| Functions | Service and tariff master (by branch, patient category, payer); charge capture via Charge service; OPD bill; IPD interim and final bill; advances/deposits; packages; discounts with approval rules; split payments; payment modes (cash, card, UPI, link, insurance, corporate credit); receipts; refunds and credit notes; cancellations with reason; day-end closing; outstanding and collection reports; GST per item (configuration) |
| Screens | Billing counter; Patient account; Invoice; Payments & receipts; Refunds/credit notes; Tariff master; Packages; Discount approvals; Day-end closing |
| Dependencies | Hard: D, Charge service, Numbering, AA (services). Soft: O, payment gateway, AG |
| Business rules | A finalized invoice is never edited or deleted; corrections use cancellation and credit notes. Invoice numbering is gap-free per branch per financial year (validate with tax professional). Discounts above a user's limit need approval. Price at time of charge is stored on the charge. |
| Subscription | S basic (OPD bills, receipts); P standard; H/E advanced (deposits, IPD, packages, credit) |
| Integrations | Payment gateways, POS/UPI terminals, accounting export (Tally), GST e-invoicing only if applicable |

## O. Insurance & TPA

| Attribute | Detail |
|---|---|
| Purpose | Manage cashless and reimbursement insurance, TPA and scheme business. |
| Users | Insurance desk / Billing Executive, Doctor (clinical justification), Accountant |
| Functions | Payer, TPA, corporate and scheme masters with tariffs; patient policy details; pre-authorization request, query, enhancement, approval tracking; claim preparation with documents; submission, query, settlement, deduction and denial tracking; co-pay and payer split on invoices; ageing reports |
| Screens | Payer masters; Pre-auth tracker; Claim workbench; Settlement entry; Receivables ageing |
| Dependencies | Hard: N, D. Soft: P, AB (documents), I (diagnosis codes) |
| Business rules | Patient payable and payer payable are separated on the account. Approved amounts cap payer liability. |
| Subscription | P ○, H/E ✓ |
| Integrations | NHCX (National Health Claims Exchange), TPA portals (manual at first), PM-JAY TMS (manual at first) |

## P. IPD (Inpatient)

| Attribute | Detail |
|---|---|
| Purpose | Manage the admitted patient from admission to discharge. |
| Users | Admission desk, Doctor, Nurse, Billing, Insurance desk |
| Functions | Admission request (from OPD/ER/direct); admission with consent, deposit and attendant details; treating and admitting doctors; daily progress notes and rounds; orders (lab, radiology, medication, procedures, diet); transfers (bed, ward, doctor, department); discharge planning; discharge summary; discharge types (normal, DAMA/LAMA, referral, death, absconded); day-care admissions |
| Screens | Admission desk; Inpatient list / census; Inpatient chart; Rounds; Transfer; Discharge workflow; Discharge summary editor |
| Dependencies | Hard: D, Encounter core, R, N. Soft: Q, K, L, M, O, S, AB |
| Business rules | One active inpatient encounter per patient per hospital. Discharge requires configured clearances (pharmacy returns, pending orders, billing). Death and MLC records follow restricted-amendment rules. |
| Subscription | P ○ (day care, small bed counts), H/E ✓; bed limits by plan |
| Integrations | ABDM (discharge summary share), insurance |

## Q. Nursing

| Attribute | Detail |
|---|---|
| Purpose | Nursing care documentation and task execution. |
| Users | Nurse, Nursing Supervisor, Doctor (read) |
| Functions | Nursing station dashboard; nursing assessment; care plans; vitals charting and intake/output; medication administration record (MAR) driven by medication orders; task lists from orders; shift handover notes; incident reporting; nursing rosters (with U) |
| Screens | Nursing station board; Patient nursing chart; MAR; Handover; Task list |
| Dependencies | Hard: P, R, Encounter core. Soft: J (medication orders), M (ward stock), U (rosters) |
| Business rules | Medication administration records who, when, dose, and reasons for omission. Documentation is time-stamped at entry; late entries are flagged as such. |
| Subscription | With P (○ for Professional), H/E ✓ |
| Integrations | Barcode wristband scanning (later) |

## R. Ward & Bed Management

| Attribute | Detail |
|---|---|
| Purpose | Bed inventory, availability and occupancy. |
| Users | Admission desk, Nursing Supervisor, Housekeeping, Hospital Admin |
| Functions | Wards, rooms, beds, bed categories and tariffs; bed board (available, occupied, reserved, blocked, under cleaning); reservation; allocation and transfer; housekeeping status; occupancy reports |
| Screens | Bed board; Ward setup; Bed transfer; Occupancy dashboard |
| Dependencies | Hard: B. Soft: P (occupancy), N (bed charges via Charge service) |
| Business rules | A bed holds one patient (configurable exceptions such as mother-baby). Bed charges accrue per configured rule (calendar day, 24-hour, with check-out time). Bed count limited by plan. |
| Subscription | With P |
| Integrations | — |

## S. Operation Theatre

| Attribute | Detail |
|---|---|
| Purpose | Plan, run and document surgeries. |
| Users | Surgeon, Anaesthetist, OT Nurse, OT Coordinator, Billing |
| Functions | OT and equipment master; surgery request and scheduling; pre-operative checklist and consent (content configured by hospital); anaesthesia record; intra-operative notes; consumables and implants capture; post-operative notes; OT charges and packages |
| Screens | OT schedule; Surgery request; Pre-op checklist; Intra-op record; OT consumables; OT register |
| Dependencies | Hard: P, Scheduling service, Encounter core. Soft: Stock core, N, AB |
| Business rules | Surgery cannot start without recorded consent and completed mandatory checklist items (items configured by hospital). |
| Subscription | H ○, E ✓ |
| Integrations | — |

## T. Inventory & Purchase

| Attribute | Detail |
|---|---|
| Purpose | Procure, store and distribute items across stores and branches. |
| Users | Inventory Manager, Store Keeper, Purchase Officer, Department users (indents), Accountant |
| Functions | Item master, vendors, rate contracts; purchase requisition, purchase order, approval; goods receipt with batch/expiry; stores (central, branch, department, pharmacy); indents and issues; inter-store and inter-branch transfers; stock adjustments with approval; reorder levels; expiry and dead-stock reports; consumption by department |
| Screens | Item master; Vendors; Purchase requisitions; Purchase orders; GRN; Indents; Transfers; Stock ledger; Reorder dashboard |
| Dependencies | Hard: Stock core, B, AA. Soft: M, S, accounting export |
| Business rules | Stock changes only through ledger transactions (no direct quantity edits). Approvals by value thresholds. |
| Subscription | P ○, H ✓, E ✓ with central purchase and inter-branch transfer |
| Integrations | Accounting export, vendor email of POs |

## U. HR & Payroll

| Attribute | Detail |
|---|---|
| Purpose | Employee administration beyond system access. |
| Users | HR Manager, Department Heads, Accountant, Employees (self-service) |
| Functions | Employee record extending the staff profile in C; employment details; duty rosters and shifts; attendance (manual, biometric import); leave; payroll (components, statutory deductions configured), payslips; credential/licence expiry tracking for clinicians |
| Screens | Employees; Rosters; Attendance; Leave; Payroll runs; Payslips; Self-service |
| Dependencies | Hard: C, B. Soft: Q (nursing rosters), Y |
| Business rules | **Does not create a second person record**: extends the user/staff record. Statutory payroll rules (PF, ESI, PT, TDS) are configuration and require professional validation. |
| Subscription | H ○, E ✓ (or integrate external HRMS) |
| Integrations | Biometric devices, bank payment files, external HRMS |

## V. Patient Portal

| Attribute | Detail |
|---|---|
| Purpose | Patient self-service. |
| Users | Patients and authorized family members |
| Functions | OTP login; book/reschedule/cancel appointments; pay bills; view prescriptions, reports, invoices; download documents; family profiles; consents and communication preferences; join tele-consultation; access log of own record (later) |
| Screens | Mobile web: Home, Appointments, Records, Bills, Family, Profile |
| Dependencies | Hard: D, E, platform identity (patient realm). Soft: N, H, W, AE |
| Business rules | A patient sees only records the tenant has released to the portal (configurable per record type). Patient identity is per tenant (ADR-0008). |
| Subscription | S/P/H ○, E ✓ |
| Integrations | Payment gateway, SMS/WhatsApp OTP, ABDM PHR apps |

## W. Telemedicine

| Attribute | Detail |
|---|---|
| Purpose | Remote consultations. |
| Users | Doctor, Patient, Receptionist |
| Functions | Tele-appointment type; payment before consult; video/audio session; in-call EMR and prescription; e-prescription delivery; recording off by default |
| Screens | Tele-consult room (doctor); Join page (patient) |
| Dependencies | Hard: E, Encounter core, J. Soft: V, N |
| Business rules | Must follow the Telemedicine Practice Guidelines (India); applicability of guideline details to product flows requires legal validation. |
| Subscription | ○ all plans |
| Integrations | Video provider (WebRTC SaaS), payment gateway |

## X. Notifications

| Attribute | Detail |
|---|---|
| Purpose | Deliver messages through any channel from any module. |
| Users | All modules (as callers); admins (templates, settings); patients and staff (recipients) |
| Functions | Channels: in-app, email, SMS, WhatsApp, push; templates with variables and language; event-to-template rules; scheduling (reminders); quotas per plan; delivery status; opt-out handling; per-tenant sender settings |
| Screens | Notification templates; Rules; Delivery log; Usage/quota |
| Dependencies | Hard: platform core. Soft: provider integrations |
| Business rules | Modules publish events; they do not call SMS or email APIs directly. Clinical content in messages is minimized (link to portal instead of results in SMS). SMS templates must be DLT-registered. |
| Subscription | All plans with quotas; overage or top-up packs |
| Integrations | SMS (DLT-compliant provider), WhatsApp Business, email, FCM |

## Y. Reports & Analytics

| Attribute | Detail |
|---|---|
| Purpose | Operational, clinical, financial and management reporting. |
| Users | Owner, Admins, Department Heads, Accountant, Super Admin (platform analytics) |
| Functions | Standard report library per module; filters by hospital/branch/department/date; exports (CSV, Excel, PDF) under export permission; scheduled reports; dashboards; advanced analytics (cohorts, trends, cross-branch) |
| Screens | Report library; Report viewer; Dashboards; Scheduled reports |
| Dependencies | Soft: all modules (read-only) |
| Business rules | Reports respect the viewer's scope and permissions. Exports of patient-identifiable data are audited. Reports run on a read replica to protect transactional performance. |
| Subscription | S basic; P/H standard; advanced analytics H ○, E ✓ |
| Integrations | Data warehouse export (Enterprise) |

## Z. Integrations & System Configuration

| Attribute | Detail |
|---|---|
| Purpose | Tenant-level settings and integration management. |
| Users | Hospital Admin, IT admin (Enterprise) |
| Functions | General settings; integration credentials (encrypted); API clients and keys; webhooks; SSO configuration; integration logs; data import tools (patients, masters) for onboarding; data export |
| Screens | Settings; Integrations; API clients; Webhooks; SSO; Import/Export |
| Dependencies | Hard: platform core |
| Business rules | Secrets are write-only in UI. API clients are scoped and rate-limited by plan. |
| Subscription | Config all; API and webhooks H ○, E ✓; SSO E |
| Integrations | All external systems |

---

## Additional essential modules

### AA. Master Data & Clinical Terminology

| Attribute | Detail |
|---|---|
| Purpose | One place for reference data, avoiding a separate master inside every module. |
| Functions | Platform reference sets (ICD-10, drug reference, units, countries/states, LOINC later); tenant masters (services, test catalogue, item master, formulary, templates); version management; import/export; tenant overrides of platform data |
| Users | Super Admin (platform sets), Hospital Admin, department heads (their masters) |
| Dependencies | Platform core |
| Business rules | Reference data is versioned; records store the code **and** the version/display at time of use. |
| Subscription | All plans |
| Integrations | Licensed terminology sources (**OPEN D-08**) |

### AB. Document & Consent Management

| Attribute | Detail |
|---|---|
| Purpose | Shared storage for files, generated documents and consent records. |
| Functions | Upload/scan; document types; generated PDFs (prescription, bill, report, summary) stored as immutable copies; consent templates (content supplied by tenant) and signed consent capture (signature pad, OTP, scanned paper); data-processing and communication consents; retention class per document |
| Dependencies | Platform core, object storage |
| Business rules | Issued documents are immutable; reprints are logged. Consent withdrawal recorded, not deleted. |
| Subscription | All plans; storage quota by plan |

### AC. Emergency (ER)

| Attribute | Detail |
|---|---|
| Purpose | Emergency registration, triage, treatment and disposition. |
| Functions | Rapid/unknown registration; triage using tenant-configured categories; ER bed/bay board; treatment notes and orders; MLC flagging and police intimation record; disposition (admit, refer, discharge, death, LAMA) |
| Users | ER Doctor, ER Nurse, Receptionist |
| Dependencies | D, Encounter core, Order service, N. Soft: P, R |
| Business rules | Registration and treatment must **never be blocked** by billing, subscription limits or incomplete demographics. |
| Subscription | H/E ✓ |

### AD. Audit & Compliance

| Attribute | Detail |
|---|---|
| Purpose | Tamper-evident audit of access and change; compliance tooling. |
| Functions | Audit log of create/update/finalize/cancel/print/export/view of PHI; per-patient access report; break-glass review; data-subject requests (access, correction) tracking; retention and legal hold flags |
| Users | Hospital Admin, privacy/compliance officer, Super Admin (platform events only) |
| Dependencies | Platform core |
| Subscription | All plans (retention period of audit logs may vary by plan, never below legal minimum) |

### AE. ABDM Integration

| Attribute | Detail |
|---|---|
| Purpose | Participate in the Ayushman Bharat Digital Mission. |
| Functions | ABHA creation/verification/linking; HFR facility and HPR professional linking; Scan & Share registration; HIP: care-context linking and health-record sharing on consent; HIU: consent requests and record fetch; FHIR bundles per NRCeS profiles |
| Dependencies | D, B, C, H, FHIR mapping layer |
| Business rules | Certification milestones with NHA required before production use. |
| Subscription | S/P ○, H/E ✓ (**OPEN D-06**) |

### AF. Medical Records Department (MRD)

| Attribute | Detail |
|---|---|
| Purpose | Record completeness, coding, release of information and retention for hospitals. |
| Functions | Discharge file completeness checklist; deficiency tracking per doctor; final coding; record requests and release-of-information log; physical file tracking; retention and legal hold |
| Dependencies | P, H, AD |
| Subscription | P ○, H/E ✓ |

### AG. Doctor Revenue Share & Payouts

| Attribute | Detail |
|---|---|
| Purpose | Calculate doctor/consultant shares (common in Indian clinics and hospitals). |
| Functions | Share rules (per service, percentage/fixed, by payer); accrual from billed/collected amounts; statements; payout records |
| Dependencies | N, C |
| Subscription | P ○, H/E ✓ |

---

## Modules deliberately **not** separate (to avoid duplication)

| Often built separately | Where it lives here | Reason |
|---|---|---|
| Visit / IPD episode / ER case tables | One **Encounter core** with type | One history, one billing link, one FHIR mapping |
| Lab orders, radiology orders, procedure orders | One **Order service** with order types | One ordering UX, one status model, one charge trigger |
| Pharmacy stock and inventory stock | One **Stock core** (ledger) | Prevents two stock balances for the same item |
| Department-specific invoices | One **patient account** via Charge service | One bill, one outstanding balance |
| Staff in HR and users in access management | One person record; HR extends it | No duplicate staff data |
| Scheduling in appointments, OT, radiology, telemedicine | One **Scheduling service** | Same slot and conflict logic |
| Templates per module | Template engine in AA/G | One form builder |
