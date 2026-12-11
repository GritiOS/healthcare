# Phase 03 – SaaS Foundation: Implementation Instructions

Status: **Implemented, in review** · Approved for implementation 2026-12-11 · Implementer: Claude Code (product owner decision) · Review: [PHASE_03_REVIEW.md](PHASE_03_REVIEW.md)

## 1. Objective

Support multiple hospital tenants on one platform with independent data and configuration, enforced by the
database. Deliver the monorepo, the platform core shared services that every later phase depends on, tenant and
organization management APIs, and the CI pipeline.

## 2. Scope

### In scope

| # | Item | Roadmap source |
|---|---|---|
| 1 | Monorepo: pnpm workspaces, Turborepo, TypeScript, ESLint, Prettier, Docker Compose for local services | ADR-0011 |
| 2 | API application (NestJS) with HTTP and worker entry points | ADR-0001, 0004 |
| 3 | Database layer: roles, schemas, SQL migration runner, Drizzle typed access, tenant-context transactions, RLS | ADR-0005, 0006 |
| 4 | Tenant management (platform API): register, list, view, edit, suspend, reactivate, deactivate | Phase 03: tenant management, activation/deactivation |
| 5 | Organization registration: organization + first hospital + first branch provisioned in one transaction | Phase 03: organization/hospital/clinic registration |
| 6 | Organization profile (tenant API): view, edit | Phase 03: organization configuration |
| 7 | Hospitals: create, list, view, edit, activate, deactivate; own legal entity, GSTIN, registration (D-14) | Phase 03: hospital registration |
| 8 | Branches (clinics are branches of type `clinic`): create, list, view, edit, activate, deactivate | Phase 03: clinic registration, branch management |
| 9 | Settings service with organization → hospital → branch inheritance and a typed registry; settings API | Phase 03: organization configuration, hospital settings |
| 10 | Tenant isolation: forced RLS, composite foreign keys, fail-closed context, isolation test suite | Phase 03: tenant data isolation |
| 11 | Shared services: audit core (ADJ-03), outbox + relay, numbering, entitlement interface with configurable defaults (ADJ-04), problem-details errors, request IDs, optimistic locking, idempotency keys | ADJ-03, ADJ-04, ADR-0009 |
| 12 | Bootstrap access for local/dev only (ADJ-02) | ADJ-02 |
| 13 | CI pipeline (GitHub Actions), structured logging with PHI redaction, health checks, container image build, optional error tracking | ADJ-01 |
| 14 | Technical spikes S-01 (pooler), S-02 (schema lint), S-03 (boundary lint) | PHASE_02_VALIDATION.md §4 |

### Out of scope (with reason)

| Item | Where it goes |
|---|---|
| Login, users, roles, real permissions | Phase 04 |
| Self-service sign-up by a clinic owner (needs an owner account) | Phase 04/05; Phase 03 registration is performed by the platform |
| Subscription plans and real limits | Phase 05 (Phase 03 only reads configurable defaults) |
| Departments, specialties, units, working hours, holidays | Phase 06 master data (roadmap lists department master there) |
| Web and admin user interfaces | Phase 04, together with login; nothing can be used safely in a browser before authentication exists |
| Deploying to AWS dev/staging, Terraform apply, backups | Blocked until AWS accounts exist; pipeline builds and tests the image now |
| Audit viewer, access logs, audit hash-chain sealing | Phase 04 (ADJ-03) |

## 3. Dependencies

None in code (first implementation phase). Requires Docker for local PostgreSQL 17 and Redis 7.

## 4. Data model

Schemas and roles per [DATABASE_DESIGN.md](../DATABASE_DESIGN.md) §1. Tables in this phase:

| Table | Purpose | RLS |
|---|---|---|
| `platform.tenants` | Tenant registry: slug, name, category, status, database cluster | No (platform only) |
| `platform.entitlement_defaults` | Configurable default entitlement values until Phase 05 | No; read through function |
| `platform.outbox_events` | Transactional outbox (app role: insert only) | No; relay is platform role |
| `app.organizations` | One per tenant (`id = tenant_id`) | Forced |
| `app.hospitals` | Hospitals with legal entity, GSTIN, registration | Forced |
| `app.branches` | Physical sites; type `clinic`, `hospital`, `diagnostic_centre`, `pharmacy`, `day_care` | Forced |
| `app.settings` | Setting overrides per scope | Forced |
| `app.number_sequences` | Document numbering counters | Forced |
| `audit.events` | Append-only audit (partitioned by month; `tenant_id` null for platform-level events) | Forced; platform role may read all |

Functions: `platform.tenant_status(uuid)` and `platform.entitlement_value(uuid, text)` as `SECURITY DEFINER`,
executable by `app_user`. Trigger function `app.prevent_finalized_mutation()` (template for later phases).

## 5. API

Platform API (bootstrap-authenticated in this phase):

| Method | Path | Permission |
|---|---|---|
| POST | `/api/v1/platform/tenants` | `platform.tenant:create` |
| GET | `/api/v1/platform/tenants` | `platform.tenant:view` |
| GET | `/api/v1/platform/tenants/{tenantId}` | `platform.tenant:view` |
| PATCH | `/api/v1/platform/tenants/{tenantId}` | `platform.tenant:edit` |
| POST | `/api/v1/platform/tenants/{tenantId}/suspend` · `/reactivate` · `/deactivate` | `platform.tenant:status` |

Tenant API:

| Method | Path | Permission |
|---|---|---|
| GET / PATCH | `/api/v1/organization` | `organization:view` / `organization:edit` |
| GET / POST | `/api/v1/hospitals` | `hospital:view` / `hospital:create` |
| GET / PATCH | `/api/v1/hospitals/{id}` | `hospital:view` / `hospital:edit` |
| POST | `/api/v1/hospitals/{id}/activate` · `/deactivate` | `hospital:edit` |
| GET / POST | `/api/v1/branches` | `branch:view` / `branch:create` |
| GET / PATCH | `/api/v1/branches/{id}` | `branch:view` / `branch:edit` |
| POST | `/api/v1/branches/{id}/activate` · `/deactivate` | `branch:edit` |
| GET | `/api/v1/settings?scopeType=&scopeId=` | `settings:view` |
| PUT / DELETE | `/api/v1/settings/{key}` | `settings:edit` |

Health: `GET /health/live`, `GET /health/ready` (public). OpenAPI at `/api/docs` outside production.

## 6. Business rules

| ID | Rule |
|---|---|
| BR-01 | Registration creates tenant, organization, one default hospital and one default branch atomically; the tenant becomes `active`. |
| BR-02 | Tenant slug is unique, lowercase, 3–40 characters (`a-z`, `0-9`, `-`). |
| BR-03 | Tenant status transitions: `active → suspended`, `suspended → active` (reactivate), `active/suspended → deactivated`, `deactivated → active` (reactivate). Reason mandatory. Other transitions return `invalid-state-transition`. |
| BR-04 | Any tenant API call for a tenant that is not `active` is refused (`tenant-inactive`). Data is never deleted. |
| BR-05 | Hospital and branch codes are unique within the tenant (case-insensitive), 2–20 characters (`A-Z`, `0-9`, `-`). |
| BR-06 | GSTIN, when given, must match the 15-character GSTIN format. Validity with the tax authority is not checked. |
| BR-07 | Creating or activating a hospital or branch checks the `limit.hospitals` / `limit.branches` entitlement against active count, under a tenant lock (race-safe). Defaults come from `platform.entitlement_defaults`; nothing hard-coded. |
| BR-08 | A branch cannot move to another hospital. A branch cannot be activated while its hospital is inactive. |
| BR-09 | The last active hospital and the last active branch of a tenant cannot be deactivated. A hospital with active branches cannot be deactivated. |
| BR-10 | Hospitals and branches are never deleted. |
| BR-11 | Updates require `If-Match` with the current version (412 on mismatch, 428 if missing). |
| BR-12 | Settings are validated against a typed registry; a key may only be set at its allowed scopes; effective value resolves branch → hospital → organization → registry default and reports its source. |
| BR-13 | Every create, update and status change writes an audit event and an outbox event in the same transaction. |
| BR-14 | Bootstrap access works only when `AUTH_MODE=bootstrap` and `APP_ENV` is `local`, `test` or `dev`; the API refuses to start with bootstrap mode in staging or production. In bootstrap mode only, tenant API calls name the tenant in `X-Tenant-Id` (replaced by the token claim in Phase 04). |

Initial setting keys: `general.timeZone`, `general.locale`, `general.dateFormat`, `general.currency` (organization
only), `finance.financialYearStartMonth` (organization, hospital), `patients.historyVisibility` (organization
only; ADR-0012).

## 7. Tests and acceptance criteria

| # | Acceptance criterion |
|---|---|
| AC-01 | A tenant can be registered, listed, viewed, edited, suspended, reactivated and deactivated through the API; illegal transitions are refused. |
| AC-02 | Organization, hospitals and branches can be managed per BR-05…BR-11. |
| AC-03 | Settings inherit and override correctly at each scope; invalid values and scopes are refused. |
| AC-04 | Isolation: for every tenant table and endpoint, tenant B cannot read, update or reference tenant A's data; queries without tenant context return no rows. |
| AC-05 | Schema lint fails for a deliberately non-compliant table (S-02). |
| AC-06 | Boundary lint fails for a deliberately illegal import (S-03). |
| AC-07 | Spike S-01: ≥10,000 interleaved transactions over 50 tenants through PgBouncer (transaction mode) show zero cross-tenant rows. |
| AC-08 | Audit and outbox rows are written for every change; the worker relays outbox events. |
| AC-09 | Limits read from configuration are enforced and race-safe. |
| AC-10 | Lint, type-check and all tests pass in CI; OpenAPI is generated and committed. |
