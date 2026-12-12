# Phase 02 – Architecture Validation Report

Status: **APPROVED 2026-12-11** · Date: 2026-12-11

## 1. Inputs

- Phase 01 documentation set (accepted by product owner on 2026-12-11).
- Product owner's 16-phase roadmap (adopted as [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md)).
- Product owner decisions on 2026-12-11:

| Decision | Answer |
|---|---|
| D-02 Patient history across an organization's hospitals | Shared by default, restrictable per hospital → ADR-0012 |
| D-03 One login for a doctor working at several tenants | Yes: global staff identity, per-tenant membership → ADR-0008 |
| D-04 Offline operation | Not initially; resilient online app → ADR-0013 |
| A-03 / cloud | AWS Mumbai + Hyderabad → ADR-0010 |

## 2. Validation results

| # | Area | Result | Findings and resolution |
|---|---|---|---|
| 1 | Product requirements | **Valid** with corrections | Roadmap Phase 05 names the limit "patient visit limits"; Phase 01 used "monthly patients". Metric set to **monthly patient visits (encounters)**, emergency visits exempt → resolves D-12; SUBSCRIPTION_MATRIX.md updated. |
| 2 | Module dependencies | **Valid** after adjustments | 16 ordering/duplication issues between roadmap phases and dependencies; resolved by ADJ-01…ADJ-16 (DEVELOPMENT_ROADMAP.md §4). Most important: billing needed in Phase 09 but built in Phase 13 (ADJ-05); CI/CD and monitoring needed from Phase 03, not Phase 16 (ADJ-01); pharmacy vs inventory purchasing duplication (ADJ-10); emergency module unscheduled (ADJ-12). |
| 3 | Patient workflows | **Valid** | Roadmap OPD flow places "Initial Assessment → Doctor Queue" before consultation; matches encounter status `triaged`. Patient-level history (allergies, past/family history, current medications) captured in Phase 07 and edited from Phase 10: **one patient-level store owned by Patient module**, visit-level notes reference it (no duplication). Treatment plan "lifestyle/diet instructions" are doctor-entered text or doctor-owned templates, never product-generated advice. |
| 4 | Database architecture | **Valid** | Foundation tables designed in DATABASE_DESIGN.md §6. Global identity (D-03) requires `identity` schema outside RLS with narrow security-definer functions. |
| 5 | Multi-tenancy | **Valid** with one spike | Pooled RLS + dedicated DB option confirmed. Connection-pooler compatibility with per-transaction tenant context must be proven in Phase 03 (spike S-01) before building further. |
| 6 | Subscription architecture | **Valid** with interim design | Phases 03–04 need entitlements before Phase 05: interface first, configurable default implementation, no hard-coded limits (ADJ-04). Roadmap rule "never delete historical patient records on expiry" already in SUBSCRIPTION_MATRIX.md principles. |
| 7 | API design | **Finalized** | API_DOCUMENTATION.md: REST + OpenAPI 3.1, action endpoints for state transitions, problem details, idempotency, ETags, tenant only from token, branch via header. |
| 8 | Security | **Valid** with added controls for global identity | A compromised global staff account could reach several tenants. Controls: MFA mandatory if **any** of the user's tenants requires it; per-tenant session scoping (one tenant per token); tenant admins see only their own membership of a user; membership removal revokes that tenant's sessions immediately; login history visible to the user. |
| 9 | Technology stack | **Finalized** | ADR-0001…0011. Versions: Node.js 24 LTS, NestJS 11, React 19, PostgreSQL 17, TypeScript strict. |

## 3. Finalized blueprint (summary)

| Item | Decision | Document |
|---|---|---|
| Architecture | Modular monolith (HTTP + worker processes), enforced boundaries, outbox events | ADR-0001 |
| Frontend | React 19 + Vite SPAs (`web`, `admin`, `booking`), TanStack, React Hook Form + Zod, Tailwind + Radix-based design system | ADR-0003 |
| Backend | Node.js 24 LTS + NestJS 11 + Drizzle ORM | ADR-0004, 0006 |
| Database | PostgreSQL 17, schemas `platform` / `identity` / `app` / `audit`, forced RLS | ADR-0005, DATABASE_DESIGN.md |
| API standards | REST + OpenAPI 3.1; FHIR R4 later | API_DOCUMENTATION.md |
| Authentication | In-house; argon2id, TOTP MFA, OTP; JWT access + rotating refresh; global staff identity; patient realm per tenant | ADR-0008 |
| Cloud | AWS ap-south-1 + ap-south-2 DR; ECS Fargate; RDS; ElastiCache; S3; Terraform | ADR-0010, DEPLOYMENT_STRATEGY.md |
| Folder structure | pnpm + Turborepo monorepo | DEVELOPMENT_STANDARDS.md §2 |
| Development standards | Coding, boundary, testing, git, review, Claude↔Cursor handoff | DEVELOPMENT_STANDARDS.md |
| Deployment | Dev → staging → production promotion, expand/contract migrations, zero-downtime rolling deploys | DEPLOYMENT_STRATEGY.md |

## 4. Technical spikes for Phase 03 (must pass before feature work continues)

| ID | Spike | Pass criterion |
|---|---|---|
| S-01 | RLS tenant context through the chosen connection pooler under concurrency | 10,000 interleaved requests across 50 tenants with zero cross-tenant rows; context never leaks between pooled connections |
| S-02 | Drizzle + migration helper applying RLS, composite FKs and immutability triggers | Schema lint detects a deliberately non-compliant table |
| S-03 | Module boundary enforcement in CI | A deliberate cross-module internal import fails the build |

## 5. Decision status

| ID | Decision | Status |
|---|---|---|
| D-01 | Launch segment | **Resolved by roadmap**: foundation first, sequential phases; first sellable scope Starter after Phase 11 (see D-17) |
| D-02 | Patient sharing across hospitals | **Decided** (shared, restrictable) |
| D-03 | Global staff identity | **Decided** (yes) |
| D-04 | Offline | **Decided** (not initially) |
| D-05 | Pharmacy OTC retail sales | Open – needed by Phase 13 |
| D-06 | ABDM plans and timing | Open – roadmap places ABDM in Phase 16; confirm whether earlier ABHA linking is wanted in Phase 07 |
| D-07 | Same-day cross-referral model | Decided 2026-12-12: a referral opens a new visit linked to the referring one, with its own token and fee (recommended option, taken under the product owner's standing instruction; Phase 09) |
| D-08 | Drug database and terminology licensing | **Decided 2026-12-11:** import later. Phase 06 ships code systems and a CSV importer but no ICD-10 or drug data; the platform team imports a licensed list when the licence is settled |
| D-09 | Languages | **Technical part decided**: i18n framework from Phase 03, English first. Which additional languages: open, needed by Phase 11 (prescription printing) |
| D-10 | Data after cancellation | Open – needed by Phase 05 |
| D-11 | Pricing and limit values | Open – needed by Phase 05 (values are configuration; engine can be built before final numbers) |
| D-12 | Usage metric definition | **Decided**: monthly patient visits |
| D-13 | Trial plan and duration | Open – needed by Phase 05 |
| D-14 | Separate legal entities per hospital | **Decided 2026-12-11**: yes, per hospital |
| D-15 | SMS/WhatsApp sender model | Decided 2026-12-12: email now; SMS/WhatsApp later, when a provider is chosen (Phase 08 P8-1) |
| D-16 | Team size and skills | Open – does not block Phase 03; needed for estimates |
| D-17 | Early pilot release after Phase 11 | Open – new, see DEVELOPMENT_ROADMAP.md §6 |

## 6. Updated risks

| ID | Change |
|---|---|
| R-01 cross-tenant leak | Mitigation strengthened by spike S-01 and mandatory isolation suite in CI from Phase 03 |
| R-15 (new) | Global identity concentrates risk on staff accounts → controls in §2 row 8 |
| R-16 (new) | Roadmap places production readiness last; without ADJ-01 the first deployable build would arrive late and untested → ADJ-01 |
| R-12 AI-tool inconsistency | Mitigated by AGENTS.md/CLAUDE.md, phase instruction documents and boundary lint |

## 7. Phase 03 readiness checklist

| # | Item | Status |
|---|---|---|
| 1 | Phase 02 documents approved | ☐ Pending |
| 2 | Roadmap adjustments ADJ-01…ADJ-16 approved | ☐ Pending |
| 3 | GitHub access for the Claude GitHub App so documentation can be pushed | ☐ Pending |
| 4 | AWS accounts (production and non-production) created or planned | ☐ Pending (needed before deploying to dev in Phase 03) |
| 5 | Domain name for the platform chosen (for API, web, admin, booking hosts) | ☐ Pending |
| 6 | D-14 confirmed | ☐ Pending |

Not needed to start Phase 03: D-05 to D-11, D-13, D-15 to D-17.
