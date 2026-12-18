# Project Documentation Index

This folder is the single source of truth for the Multi-Tenant Hospital Management SaaS Platform.
Claude (planning, architecture, review) and Cursor (implementation) both work from these documents.
If code and documentation disagree, the disagreement is a defect: fix one of them in the same change.

## Status legend

| Tag | Meaning |
|---|---|
| **DECIDED** | Agreed architecture decision. Change only through a documented decision update. |
| **PROPOSED** | Recommended by Phase 01, awaiting product-owner approval. |
| **ASSUMPTION** | Working assumption, listed in `PHASE_01_VALIDATION.md`. Must be confirmed or replaced. |
| **OPEN** | Unresolved business decision. Blocks the phases listed against it. |

## Phase 01 deliverables (Product Discovery & System Architecture)

| # | Document | Purpose |
|---|---|---|
| 1 | [PRODUCT_REQUIREMENTS.md](PRODUCT_REQUIREMENTS.md) | Vision, customers, requirement catalogue, single-platform strategy |
| 2 | [CUSTOMER_CATEGORY_ANALYSIS.md](CUSTOMER_CATEGORY_ANALYSIS.md) | Categories A–E: mandatory/optional modules, operational differences |
| 3 | [COMPLETE_MODULE_CATALOG.md](COMPLETE_MODULE_CATALOG.md) | Every module: purpose, users, functions, screens, dependencies, rules, plans, integrations |
| 4 | [PATIENT_WORKFLOW.md](PATIENT_WORKFLOW.md) | OPD, walk-in, IPD, emergency journeys; statuses, transitions, exceptions |
| 5 | [ROLE_PERMISSION_MATRIX.md](ROLE_PERMISSION_MATRIX.md) | Roles, actions, scopes, record-level restrictions |
| 6 | [SUBSCRIPTION_MATRIX.md](SUBSCRIPTION_MATRIX.md) | Plans, limits, add-ons, subscription lifecycle, entitlement engine |
| 7 | [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) | Technology evaluation, recommended stack, modular monolith design |
| 8 | [DATABASE_ARCHITECTURE.md](DATABASE_ARCHITECTURE.md) | Tenant hierarchy, isolation strategy, core data domains |
| 9 | [MODULE_DEPENDENCIES.md](MODULE_DEPENDENCIES.md) | Dependency map, shared services, duplication guards |
| 10 | [INTEGRATION_ARCHITECTURE.md](INTEGRATION_ARCHITECTURE.md) | External integrations: core vs optional, patterns |
| 11 | [SECURITY_COMPLIANCE.md](SECURITY_COMPLIANCE.md) | Security architecture, Indian regulatory landscape, validation needs |
| 12 | [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md) | Replaced in Phase 02 by the product owner's 16-phase roadmap |
| — | [PHASE_01_VALIDATION.md](PHASE_01_VALIDATION.md) | Final validation, assumptions, open decisions, risks, Phase 02 readiness |

## Phase 02 deliverables (Architecture Validation)

| Document | Purpose |
|---|---|
| [PHASE_02_VALIDATION.md](PHASE_02_VALIDATION.md) | Validation results, finalized blueprint, spikes, decision status, Phase 03 readiness |
| [ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md) | Binding architecture decision records (ADR-0001…0015) |
| [API_DOCUMENTATION.md](API_DOCUMENTATION.md) | API standards; endpoint reference added per phase |
| [DATABASE_DESIGN.md](DATABASE_DESIGN.md) | Schemas, conventions, RLS and immutability templates, foundation tables |
| [DEVELOPMENT_STANDARDS.md](DEVELOPMENT_STANDARDS.md) | Folder structure, coding, testing, git, review, Claude↔Cursor handoff |
| [DEPLOYMENT_STRATEGY.md](DEPLOYMENT_STRATEGY.md) | Environments, AWS topology, CI/CD, migrations, release, monitoring |
| [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md) | Product owner's 16-phase roadmap with Phase 02 adjustments |

Repository-root rules for AI assistants: [`AGENTS.md`](../AGENTS.md) and [`CLAUDE.md`](../CLAUDE.md).

## Living documents

| Document | Notes |
|---|---|
| [CHANGELOG.md](CHANGELOG.md) | Every documentation or code change that alters behaviour |
| [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) | Phase and module status, approvals |
| [BUG_REGISTER.md](BUG_REGISTER.md) | Every bug found in reviews since Phase 15D, with its status |
| [API_DOCUMENTATION.md](API_DOCUMENTATION.md) / [DATABASE_DESIGN.md](DATABASE_DESIGN.md) | Extended in every implementation phase |
| `phases/` | Per-phase implementation instructions and review reports (from Phase 03) |

## Rules for every change

1. Read the relevant documents before changing code.
2. A change that alters a workflow, permission, entitlement, table or API updates the matching document in the same commit.
3. Record the change in `CHANGELOG.md` and the module state in `IMPLEMENTATION_STATUS.md`.
4. Do not invent clinical protocols. Clinical content (triage scales, templates, drug data) is configuration supplied by the customer or a licensed source.
