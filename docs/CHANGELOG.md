# Changelog

All notable changes to product behaviour, architecture or documentation. Newest first.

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
