# Changelog

All notable changes to product behaviour, architecture or documentation. Newest first.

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
