# Implementation Status

Last updated: 2026-12-11 · Current phase: **07 – Patient management (in review, awaiting approval)**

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
| 07 | Patient management | In review | Awaiting approval |
| 08 | Appointment management | Not started | — |
| 09 | OPD & consultation | Not started | — |
| 10 | EMR & clinical assessment | Not started | — |
| 11 | Diagnosis & prescription | Not started | — |
| 12 | Laboratory & radiology | Not started | — |
| 13 | Billing & pharmacy | Not started | — |
| 14 | IPD & nursing | Not started | — |
| 15 | Hospital operations | Not started | — |
| 16 | Analytics, enterprise, integrations & production readiness | Not started | — |

## Modules and shared services

| Area | Status | Notes |
|---|---|---|
| Monorepo, CI pipeline, container image | Done (Phase 03) | Runs on GitHub once a pull request is opened |
| Tenancy context, RLS, roles, migrations | Done (Phase 03) | ADR-0005, ADR-0016 |
| Audit | Done (Phases 03–04) | Write, viewer, hash-chain sealing and verification; PHI read logging for patient records and documents (Phase 07) |
| Outbox + relay, event handler registry | Done (Phase 03) | |
| Numbering service | Done (Phases 03, 06) | `numbering.<type>` formats per document type (branch → hospital → organization), series per organization, hospital or branch |
| Settings service and API | Done (Phases 03, 06) | 15 keys (8 numbering formats added in Phase 06) |
| Entitlement and usage engine | Done (Phase 05) | Override → plan version + add-ons → default; usage gauges registered by owning modules |
| Subscription lifecycle, SaaS invoices, manual payments | Done (Phase 05) | Hourly worker job; payment-gateway interface ready, online gateway not chosen |
| A SaaS Administration – tenant directory, platform staff, support access, plans, subscriptions, billing | Done (Phases 03–05) | Prices to be entered (D-11) |
| B Organization Management – organization, hospitals, branches, departments | Done (Phases 03–06) | Department kind and specialty, branch hours and holidays (Phase 06); wards and beds: Phase 14 |
| C User & Access Management – authentication, MFA, sessions, users, roles, scoped access | Done (Phase 04) | SSO: Phase 16; patient login: Phase 07/08 |
| AA Master data – specialties, services, tariffs, tax codes, patient categories, visit types, medicines, diagnosis terms, doctors, availability, clinical templates, terminology, imports | Done (Phase 06) | No clinical or terminology data shipped (D-08, MD-11) |
| D Patient Management – registration, UHID, search, duplicates, merge/unmerge, demographics, identifiers, contacts, coverage, clinical summary, consent, timeline | In review (Phase 07) | Aadhaar not stored; patient login: Phase 08 |
| Documents service and file storage | In review (Phase 07) | Encrypted local disk (default) or S3-compatible driver; storage entitlement |
| Staff web app and admin console | Done (Phases 04–06) | Screens for Phases 03–06 features, self-service sign-up |
| Hosting | Accepted (ADR-0017, 2026-12-11) | Free-tier single-VM deployment verified locally; D-18 accepted 2026-12-11: no real patient data on free tiers; production hosting plan still to choose |
| All other modules | Not started | See roadmap |
