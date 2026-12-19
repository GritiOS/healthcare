# Development Roadmap

Status: **DECIDED** (product owner's 16-phase roadmap, adopted 2026-12-11) · Phase 02 adjustments: **PROPOSED**
Last updated: 2026-12-11

This roadmap follows the product owner's phase structure (Phase 00–16). Phase 02 validated it against the
architecture; the adjustments in §4 resolve dependency-order problems without adding features. They need
approval.

## 1. Working method for every phase

| Step | Owner | Output |
|---|---|---|
| 1. Implementation instructions | Claude | `docs/phases/PHASE_XX_<NAME>.md`: scope, dependencies, DB changes, API changes, UI/UX requirements, permissions, entitlements, test cases, acceptance criteria |
| 2. Inspect existing code | Cursor | Confirms what exists and reuses it; reports conflicts before coding |
| 3. Implement approved requirements | Cursor | Code, migrations, tests on a feature branch |
| 4. Review implementation | Claude | Review against instructions, architecture and standards; list of issues |
| 5. Fix identified issues | Cursor | Fixes with tests |
| 6. Integration testing | Cursor + Claude | Workflow tests across modules, cross-tenant isolation tests |
| 7. Update documentation | Claude + Cursor | Module docs, API docs, DB design, `CHANGELOG.md`, `IMPLEMENTATION_STATUS.md` |
| 8. Approval | Product owner | Recorded in `IMPLEMENTATION_STATUS.md` |
| 9. Next phase | — | Only after approval |

Rules: [DEVELOPMENT_STANDARDS.md](DEVELOPMENT_STANDARDS.md). Definition of done: §5 below.

## 2. Phase overview

| Phase | Name | Type | Status |
|---|---|---|---|
| 00 | Initial master instruction | Governance | Done |
| 01 | Product discovery & architecture | Documentation | Done (accepted 2026-12-11) |
| 02 | Architecture validation | Documentation | Done (approved 2026-12-11) |
| 03 | SaaS foundation | Implementation | Done (approved 2026-12-11) |
| 04 | Authentication & RBAC | Implementation | Done (approved 2026-12-11) |
| 05 | Subscription management | Implementation | Done (approved 2026-12-11) |
| 06 | Master data management | Implementation | Done (approved 2026-12-11) |
| 07 | Patient management | Implementation | Done (approved 2026-12-12) |
| 08 | Appointment management | Implementation | Done (approved 2026-12-12) |
| 09 | OPD & consultation | Implementation | Done (approved 2026-12-12) |
| 10 | EMR & clinical assessment | Implementation | Done (approved 2026-12-12) |
| 11 | Diagnosis & prescription | Implementation | Done (approved 2026-12-12) |
| 12 | Laboratory & radiology | Implementation | Done (approved 2026-12-12) |
| 13 | Billing & pharmacy | Implementation | Done (approved 2026-12-13) |
| 14 | IPD & nursing | Implementation | Done (approved 2026-12-13) |
| 15 | Hospital operations | Implementation | Done (15A approved 2026-12-13, 15B 2026-12-15, 15C and 15D 2026-12-18) |
| 16 | Analytics, enterprise, integrations & production readiness | Implementation | In progress (design approved 2026-12-18: [PHASE_16](phases/PHASE_16_ENTERPRISE_INTEGRATIONS.md); 16A and 16B done 2026-12-19) |

## 3. Phase scope, modules and shared services

Module codes refer to [COMPLETE_MODULE_CATALOG.md](COMPLETE_MODULE_CATALOG.md); shared services to
[MODULE_DEPENDENCIES.md](MODULE_DEPENDENCIES.md).

| Phase | Scope (product owner) | Catalog modules | Shared services built or extended |
|---|---|---|---|
| 03 | Tenant management; organization, hospital, clinic, branch registration and configuration; tenant isolation; activation/deactivation; hospital settings | B, part of A (tenant directory) | Tenancy context + RLS, Config & policies, Audit core¹, Numbering, Events/outbox, Entitlement interface¹, CI/CD & environments¹ |
| 04 | Login/logout, password reset, OTP, users, roles, permissions, department/branch access, sessions, tokens, audit logs | C, AD (audit viewer) | Identity (global staff identity, patient realm), Authorization, session/token service |
| 05 | Plans, pricing, monthly/annual, trials, module activation, add-ons, limits, usage, payments, renewals, upgrade/downgrade, expiry, grace | A (subscription parts) | Entitlement & usage engine (replaces Phase 03 interface implementation), SaaS payment gateway adapter |
| 06 | Department, specialty, doctor, service, consultation/appointment types, medicine, diagnosis (ICD-10), investigation, billing categories, working hours, holidays, tax, clinical templates, settings | AA | Master data & terminology, template engine, tariff resolution (org → hospital → branch) |
| 07 | Registration, UHID, search, duplicates, demographics, contacts, history, allergies, current medications, family history, insurance info, documents, timeline | D | Documents service¹, patient-level clinical summary (allergies, problems, medications, histories) |
| 08 | Availability, booking (online, reception, walk-in), calendar, reschedule, cancel, tokens, queue, waitlist, reminders, leaves, holidays, status | E, part of F (queue) | Scheduling service, Notification service + first channel adapters¹, public booking page¹ |
| 09 | Check-in, visit ID, walk-in and appointment-linked visits, tokens, doctor queue, consultation workspace, status tracking, doctor assignment, follow-up, completion | F | Encounter core, **Charge service + basic OPD bill/receipt¹** |
| 10 | Complaints, HPI, histories, allergy assessment, medications, vitals, examinations, notes, assessment, treatment plan, follow-up notes, attachments, sign and amend | G, H | Clinical document versioning (draft/final/amend), e-sign (finalization) |
| 11 | Diagnosis (ICD-10, primary/secondary, provisional/confirmed/differential, notes); prescription (generic/brand, dose, frequency, duration, route, instructions, templates, authorization, PDF, print, share); treatment plan, referral | I, J | Order service (investigation orders)¹, PDF rendering, patient sharing via notifications |
| 12 | Lab: test master to report publication; Radiology: orders, modalities, scheduling, reporting, attachments, publication; external integrations; report authorization | K, L | Order service extended; result versioning; charge posting |
| 13 | Billing: charges, invoices, discounts, taxes, payments, refunds, receipts, outstanding, insurance billing, reports. Pharmacy: inventory, purchase, suppliers, batches, expiry, verification, dispensing, billing, returns, adjustments, alerts, reports | N, M, AG² | Stock core, procurement core (vendors, PO, GRN)¹, payer split on invoices¹ |
| 14 | IPD admission → discharge; nursing assessment, vitals, notes, MAR, monitoring, I/O, tasks, transfers, handover; ward & bed master, availability, occupancy, cleaning, isolation | P, Q, R, AF², **AC Emergency¹** | Encounter core (inpatient), Charge service (bed charges), Order service (IPD orders) |
| 15 | OT; inventory (stock, POs, vendors, GRN, transfers, expiry, assets); HR (employees, attendance, leave, shifts, payroll, departments); insurance (providers, TPA, pre-auth, claims, settlement); ambulance, housekeeping, maintenance, equipment, blood bank | S, T, U, O, BA, BD, BE | Extends Stock and procurement cores; asset register; Scheduling (OT, rosters) |
| 16 | Analytics; enterprise (multi-hospital dashboard, central configuration, enterprise users, cross-branch visibility); integrations (payments, SMS, WhatsApp, email, push, ABDM, FHIR, external lab, radiology, third-party APIs); production readiness | Y, Z, AE, enterprise parts of B/C | Read models/replica, FHIR mapping, integration gateway, public API & webhooks, SSO |

¹ Phase 02 adjustment, see §4. ² Catalog module not named in the roadmap, proposed placement (see §4).

## 4. Phase 02 adjustments (PROPOSED – need approval)

These resolve places where a phase needs something the roadmap builds later. None adds a new feature; each
moves a minimal foundation earlier or assigns an unplaced item.

| # | Finding | Adjustment |
|---|---|---|
| ADJ-01 | CI/CD, environments, logging, monitoring and backups are listed in Phase 16, but every phase needs them to test and deploy safely. | Build the CI/CD pipeline, dev/staging environments, structured logging, error tracking and backups in **Phase 03**. Phase 16 keeps load/performance testing, hardening, DR drill and the production release checklist. |
| ADJ-02 | Phase 03 creates tenant administration APIs before authentication exists (Phase 04). | Phase 03 runs only in local/dev environments behind a seeded platform-admin bootstrap guard. Nothing is exposed publicly until Phase 04 is complete. |
| ADJ-03 | Audit logs are in Phase 04, but Phase 03 tenant changes must already be audited. | Audit **core** (event writing) in Phase 03; audit **viewer** and access logs in Phase 04. |
| ADJ-04 | Phase 03 needs branch limits and Phase 04 needs user limits before the subscription engine (Phase 05). | Phase 03 defines the Entitlement service **interface** with a configurable default (no hard-coded limits); Phase 05 supplies the real engine behind the same interface. |
| ADJ-05 | OPD workflow (Phase 09) and prescription integration (Phase 11) include billing and payment, but billing is built in Phase 13. | **Charge service + basic OPD bill, payment and receipt** in Phase 09 (consultation charges only). Phase 11–12 post charges to it. Phase 13 completes billing (discounts, taxes, refunds, outstanding, reports, insurance billing). |
| ADJ-06 | Appointment reminders (Phase 08) need SMS/WhatsApp/email, which are listed in Phase 16. | **Notification service** in Phase 08 with email and one SMS/WhatsApp provider adapter. Phase 16 adds remaining providers and push. *Updated by D-15 (2026-12-12): Phase 08 ships email only; SMS/WhatsApp messages are recorded as skipped until a provider is chosen.* |
| ADJ-07 | Online booking (Phase 08) needs a patient-facing channel; the patient portal is not in the roadmap. | Phase 08 delivers a minimal public booking page with OTP verification only. A full patient portal is unscheduled (§6). |
| ADJ-08 | Patient documents (Phase 07), attachments (Phase 10) and prescription PDFs (Phase 11) need file storage and PDF rendering. | Documents service in Phase 07; PDF rendering added in Phase 11. |
| ADJ-09 | Investigation orders are placed in Phase 11 but laboratory/radiology arrive in Phase 12. | Order service in Phase 11 (orders recorded, printed, charged); Phase 12 adds departmental processing. |
| ADJ-10 | Pharmacy purchase and supplier management (Phase 13) overlap inventory purchase and vendors (Phase 15). | Phase 13 builds the shared **Stock core** and **procurement core** (vendors, purchase orders, goods receipt) used by pharmacy. Phase 15 extends the same cores to general stores, inter-store transfers and assets. No second purchase system. |
| ADJ-11 | "Insurance billing" (Phase 13) overlaps the insurance module (Phase 15). | Phase 13 adds payer/patient responsibility split on invoices. Phase 15 adds payer masters, pre-authorization and claims on top of it. |
| ADJ-12 | Emergency workflow is defined (Phase 01) but no phase builds it. | Build Emergency (AC) in **Phase 14**, after IPD admission exists (ER disposition admits to IPD). |
| ADJ-13 | Nursing vital signs (Phase 14) and HR employees (Phase 15) could duplicate Phase 10 vitals and Phase 04 users. | Reuse: nursing charting uses the Phase 10 vitals model; HR extends the Phase 04 staff profile. |
| ADJ-14 | Asset, equipment and maintenance management (Phase 15) are three overlapping items. | One asset register with maintenance records, used by equipment and biomedical maintenance. |
| ADJ-15 | Medical Records Department (AF) and Doctor Revenue Share (AG) are not placed. | AF in Phase 14 (discharge file completeness); AG in Phase 13 (built on billing). Both optional by plan. |
| ADJ-16 | Hospital Owner role (Phase 01 matrix) is missing from the Phase 04 role list. | Keep Hospital Owner as a role template in Phase 04 (needed for the last-owner and subscription purchase rules). |
| ADJ-17 | Department-based access (Phase 04) needs departments, which the roadmap builds in Phase 06. | Minimal department entity in Phase 04; Phase 06 extends the same table as the department master. |

## 5. Definition of done (every implementation phase)

1. Approved scope delivered; deviations documented and approved.
2. Backend enforces permissions **and** entitlements on every new endpoint, with tests.
3. Cross-tenant isolation tests pass for every new table and endpoint.
4. Unit and integration tests pass; each workflow in scope has an end-to-end test.
5. Audit events emitted for all create/update/finalize/cancel/export actions on clinical, financial and
   configuration data.
6. No silent overwrite of finalized records (verified by tests).
7. OpenAPI specification regenerated; `API_DOCUMENTATION.md`, `DATABASE_DESIGN.md`, module docs updated.
8. `CHANGELOG.md` and `IMPLEMENTATION_STATUS.md` updated.
9. No open critical or high security findings; dependency scan clean.
10. Claude review issues resolved; product owner approval recorded.

## 6. Items not scheduled in the roadmap (need a decision)

| Item | Note |
|---|---|
| Patient portal (V) | Only the minimal booking page is scheduled (ADJ-07). Recommend after Phase 13 or within Phase 16. |
| Telemedicine (W) | Not in roadmap. Recommend after Phase 16 if commercially needed. |
| Dietary, CSSD, CRM/feedback, day-care session scheduling | Catalogued; schedule after Phase 16 on customer demand. |
| Early pilot release | **D-17:** release to pilot clinics after Phase 11 (Starter scope) instead of waiting for Phase 16? Requires the security subset of Phase 16 (VAPT, DR test, monitoring) to be done first. Recommended. |

## 7. Commercial readiness by phase

| After phase | Customer category that can be served | Plan |
|---|---|---|
| 11 (+ security subset of 16) | A individual doctor, B small clinic | Starter |
| 13 | C multi-doctor / multispecialty clinic | Professional |
| 14 | D small and medium hospital (with Phase 15 insurance/inventory for full fit) | Hospital |
| 16 | E enterprise hospitals and networks | Enterprise |
