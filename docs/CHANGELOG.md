# Changelog

All notable changes to product behaviour, architecture or documentation. Newest first.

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
