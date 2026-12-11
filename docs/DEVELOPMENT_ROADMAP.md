# Development Roadmap

Phase 01 · Status: **PROPOSED** · Last updated: 2026-12-11

## 1. Delivery approach

- One phase at a time. Each phase follows the 11-step method (requirements → dependencies → plan → DB/API changes
  → UI/UX → implement → integrate → test → fix → document → approval).
- No phase starts until the previous one is approved.
- Phases are grouped into **releases**; each release is sellable to a customer category.
- Security, tenancy and audit are foundations, not later add-ons.

## 2. Releases

| Release | Sellable to | Scope summary |
|---|---|---|
| **R1 – Clinic OPD** | Category A, B (Starter) | Platform core, subscription engine, organization setup, users/roles, patient, appointments, queue, OPD encounter, assessment, diagnosis, prescription, OPD billing, notifications, basic reports |
| **R2 – Professional** | Category C (Professional) | Laboratory, Stock core + Pharmacy, departments & specialty templates, patient portal, ABDM M1, standard reports, revenue share |
| **R3 – Hospital** | Category D (Hospital) | Radiology, Emergency, IPD, Ward & Bed, Nursing/MAR, advanced billing (deposits, packages, interim/final), Insurance & TPA, Inventory & Purchase, MRD, ABDM M2, lab device connector |
| **R4 – Enterprise** | Category E (Enterprise) | OT, HR & Payroll, multi-hospital central administration, SSO, public API & webhooks, advanced analytics, dedicated database, telemedicine, ABDM M3, NHCX |

## 3. Phase plan

| Phase | Name | Key outputs | Depends on |
|---|---|---|---|
| 01 | Product Discovery & System Architecture | This documentation set | — |
| 02 | Detailed Technical & UX Foundation Design | Approved ADRs; `DATABASE_DESIGN.md` for platform core, org, identity, subscription; `API_DOCUMENTATION.md` conventions; threat model; UX information architecture, design system principles, navigation per role; repository structure; coding standards; test strategy | 01 approved, open decisions D-01…D-05 answered |
| 03 | Platform Core Implementation | Monorepo, CI/CD, environments (IaC), tenancy + RLS, identity/auth, authorization framework, entitlement service, audit, config, numbering, documents, notification skeleton, outbox/jobs | 02 |
| 04 | SaaS Administration & Subscription Engine | Plans/versions, price books, add-ons, subscriptions, trials, lifecycle jobs, SaaS invoices, gateway integration, usage metering, Super Admin console | 03 |
| 05 | Organization Setup, Users & Onboarding | Sign-up, onboarding wizard, hospitals/branches/departments/units, workflow policies, user invitation, roles, MFA | 04 |
| 06 | Master Data & Terminology | ICD-10 load, drug reference/formulary, services and tariffs, template engine, import tools | 05, D-08 |
| 07 | Patient Management | Registration, UHID, search, duplicates/merge, alerts, allergies, consents, documents | 06 |
| 08 | Scheduling, Appointments & Queue | Schedules, slots, booking, check-in, walk-in tokens, queue boards, reminders | 07 |
| 09 | OPD Encounter & Clinical Documentation | Encounter core, vitals, consultation workspace, assessment templates, EMR timeline, finalization/amendment | 08 |
| 10 | Diagnosis, Orders & Prescription | ICD-10 diagnosis, Order service (outsourced/basic investigations), prescription pad, print/share, alerts | 09 |
| 11 | Charge Service, OPD Billing & Payments | Charge posting, invoices, receipts, refunds, credit notes, discounts, payment links, day-end closing | 10 |
| 12 | Reports (basic) & R1 Hardening | Basic reports, performance, security testing, VAPT, pilot onboarding → **R1** | 11 |
| 13 | Laboratory | LIS full scope (without devices) | R1 |
| 14 | Stock Core & Pharmacy | Stock ledger, batches, dispensing, OTC, returns, registers | 13 (or parallel-ready after R1) |
| 15 | Departments, Specialty Templates & Revenue Share | Department queues, specialty templates, referral, revenue share | 14 |
| 16 | Patient Portal & ABDM M1 | Portal, online booking/payment, ABHA, HFR/HPR, Scan & Share → **R2** | 15 |
| 17 | Radiology | RIS, PCPNDT, PACS link | R2 |
| 18 | Emergency | ER registration, triage, ER board, disposition | 17 |
| 19 | IPD, Ward & Bed | Admission, bed board, transfers, discharge workflow, discharge summary | 18 |
| 20 | Nursing & MAR | Nursing station, MAR, care plans, handover | 19 |
| 21 | Advanced Billing & Insurance/TPA | Deposits, packages, interim/final bills, payer splits, pre-auth, claims | 20 |
| 22 | Inventory & Purchase, MRD | Purchase cycle, stores, transfers; MRD | 21 |
| 23 | ABDM M2 & Lab Device Connector, R3 Hardening | HIP sharing, on-prem connector, VAPT → **R3** | 22 |
| 24 | Operation Theatre | OT scheduling and records | R3 |
| 25 | HR & Payroll | Employees, rosters, attendance, payroll | 24 |
| 26 | Enterprise Platform | Multi-hospital admin, central masters, SSO, dedicated DB routing, API & webhooks | 25 |
| 27 | Analytics, Telemedicine, ABDM M3, NHCX, R4 Hardening | → **R4** | 26 |

Specialty modules (blood bank, dietary, CSSD, ambulance, housekeeping, CRM, dialysis/physiotherapy scheduling)
are scheduled after R4 based on customer demand.

## 4. Phase exit criteria (applies to every implementation phase)

1. Scope delivered as approved; deviations documented.
2. Unit, integration and cross-tenant isolation tests pass; critical workflows have end-to-end tests.
3. Permissions and entitlements enforced on all new endpoints, with tests.
4. Audit events emitted for all new clinical/financial actions.
5. API documentation (OpenAPI) and module documents updated; `CHANGELOG.md` and `IMPLEMENTATION_STATUS.md` updated.
6. No open critical/high security findings.
7. Demo of the workflow with synthetic data; product-owner approval recorded.

## 5. Team and tooling assumptions

- Claude: planning, architecture, reviews, test cases, documentation per phase.
- Cursor: implementation, refactoring, debugging, tests.
- Human ownership required for: product decisions, clinical content validation (a clinical advisor), legal/tax
  validation, security assessment, release approval (**ASSUMPTION A-10**).

## 6. Timeline

Durations are not estimated in Phase 01 because team size and availability are unknown (**OPEN D-16**). Phase 02
will produce an estimate for R1 once the team composition is known.
