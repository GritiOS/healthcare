# Implementation Status

Last updated: 2026-12-11 · Current phase: **04 – Authentication & RBAC (in review, awaiting approval)**

Status values: Not started · Designing · In progress · In review · Done · Deferred

## Phases

| Phase | Name | Status | Approval |
|---|---|---|---|
| 00 | Initial master instruction | Done | 2026-12-11 |
| 01 | Product discovery & architecture | Done | Accepted 2026-12-11 (product owner instructed to proceed) |
| 02 | Architecture validation | Done | Approved 2026-12-11 (incl. ADJ-01…16) |
| 03 | SaaS foundation | Done | Approved 2026-12-11 |
| 04 | Authentication & RBAC | In review | Pending — see phases/PHASE_04_REVIEW.md |
| 05 | Subscription management | Not started | — |
| 06 | Master data management | Not started | — |
| 07 | Patient management | Not started | — |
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
| Monorepo, CI pipeline, container image | Done (Phase 03) | CI not yet run on GitHub (push blocked) |
| Tenancy context, RLS, roles, migrations | Done (Phase 03) | ADR-0005, ADR-0016 |
| Audit | Done (Phases 03–04) | Write, viewer, hash-chain sealing and verification; PHI read logging arrives with patient data (Phase 07) |
| Outbox + relay, event handler registry | Done (Phase 03) | |
| Numbering service | Done (Phase 03) | Formats configured per document type from Phase 06 |
| Settings service and API | Done (Phase 03) | 6 keys |
| Entitlement service (configurable defaults) | Done (Phase 03) | Subscription engine behind same interface: Phase 05 |
| A SaaS Administration – tenant directory, platform staff, support access | Done (Phases 03–04) | Plans/subscriptions: Phase 05 |
| B Organization Management – organization, hospitals, branches, departments (minimal) | Done (Phases 03–04) | Department master, units: Phase 06 |
| C User & Access Management – authentication, MFA, sessions, users, roles, scoped access | Done (Phase 04) | SSO: Phase 16; patient login: Phase 07/08 |
| Staff web app and admin console | Done (Phase 04) | Screens for Phases 03–04 features |
| Hosting | Proposed (ADR-0017) | Free-tier single-VM deployment verified locally; production hosting undecided (D-18) |
| All other modules | Not started | See roadmap |
