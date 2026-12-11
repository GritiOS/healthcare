# Phase 03 – SaaS Foundation: Review Report (Steps 4–6)

Date: 2026-12-11 · Reviewer: Claude · Scope: [PHASE_03_SAAS_FOUNDATION.md](PHASE_03_SAAS_FOUNDATION.md)

## 1. Result

**Ready for product-owner approval**, with the follow-ups in §5 carried into Phase 04. All acceptance criteria are
met except deployment to AWS, which is blocked on accounts (out of scope by agreement).

| Check | Result |
|---|---|
| Build (3 packages) | Pass |
| Type-check (strict) | Pass |
| ESLint | Pass |
| Module boundaries (dependency-cruiser, 113 modules) | Pass, 0 violations |
| Tests | **86 passed** (API 71, contracts 13, permissions 2) |
| OpenAPI 3.1 generated and committed | 18 paths, every operation has `x-permission` |
| Container image | Builds; API, worker and production start-up guard verified by running the image |
| Spike S-01 (pooler) | Pass, see §3 |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-01 | Tenant register, list, view, edit, suspend, reactivate, deactivate; illegal transitions refused | `test/integration/tenants.e2e.test.ts`, `tenant-status.test.ts` | Pass |
| AC-02 | Organization, hospitals, branches per BR-05…BR-11 | `organization.e2e.test.ts` | Pass |
| AC-03 | Settings inheritance, scope and value validation | `settings.e2e.test.ts`, `resolution.test.ts` | Pass |
| AC-04 | Isolation for every tenant table and endpoint; fail closed without context | `isolation.test.ts` (iterates all tables in `app` and `audit`) | Pass |
| AC-05 | Schema lint detects a non-compliant table (S-02) | `schema.test.ts` | Pass |
| AC-06 | Boundary lint detects an illegal import (S-03) | `architecture.test.ts` with fixture | Pass |
| AC-07 | ≥10,000 interleaved operations over 50 tenants through PgBouncer, zero cross-tenant rows | `test/spikes/s01-pooler.spike.ts` | Pass |
| AC-08 | Audit + outbox for every change; worker relays | `platform-services.test.ts`, image smoke test | Pass |
| AC-09 | Configurable, race-safe limits | `platform-services.test.ts` (8 concurrent creates, limit honoured) | Pass |
| AC-10 | Lint, type-check, tests in CI; OpenAPI committed | `.github/workflows/ci.yml` (not yet run on GitHub, see §5) | Pass locally |

## 3. Spike S-01 result

PgBouncer 1.x, transaction pooling, 20 server connections, 60 clients, 50 tenants:

```json
{ "operations": 10000, "tenantTransactionsOk": 9000, "leakChecks": 1000, "crossTenantRowsOrLeaks": 0, "durationMs": 1944 }
```

Recorded as ADR-0016. RDS Proxy is not approved until the same spike passes on AWS.

## 4. Issues found during review and fixed (Step 5)

| # | Severity | Issue | Fix |
|---|---|---|---|
| F-01 | High | The boundary test passed vacuously: dependency-cruiser's API applies rules only with `validate: true`, so no rule was evaluated. | Enabled validation; added a fixture with deliberate violations that the test must detect. Real source re-checked: 0 violations. |
| F-02 | Medium | Update requests silently ignored unknown fields (for example an attempt to move a branch to another hospital). | Update contracts are strict objects; unknown fields return 422. |
| F-03 | Medium | `current_setting('app.tenant_id')` returns an empty string, not null, after a context was used earlier on the same connection, which would make `::uuid` casts fail. | All policies use `app.current_tenant_id()` mapping empty to null; test proves no leak to the next transaction. |
| F-04 | Low | Start-up configuration errors surfaced as unhandled-rejection stack traces. | Clean message and exit code 1. |
| F-05 | Low | Shared packages had no tests (CI would fail on "no test files"). | Added contract and permission-catalogue tests, including a check that every setting default passes its own schema. |
| F-06 | Low | Docker build could not run behind a TLS-inspecting proxy. | Optional `extra_ca` build secret (unused in CI). |

## 5. Open items and follow-ups

| # | Item | Proposed handling |
|---|---|---|
| O-01 | Code is committed locally but **not pushed**: GitHub access for the Claude GitHub App is missing, so CI has never run on GitHub. | Product owner to connect GitHub; push and confirm the first CI run. |
| O-02 | AWS deployment (dev/staging), Terraform, backups and monitoring are not built. | Blocked on AWS accounts (ADJ-01 partially delivered: pipeline, image, logging, health checks). |
| O-03 | Bootstrap access (shared token, `X-Tenant-Id`) is the only authentication. | Replaced in Phase 04; never deployable outside local/test/dev (enforced and tested). |
| O-04 | Tenant status is checked with a database round trip on every tenant request. | Cache with event-based invalidation in Phase 04 when tokens carry the tenant. |
| O-05 | Rate limiting, CORS and security headers are not yet configured (no browser client exists). | Phase 04, together with login endpoints and the first UI. |
| O-06 | Idempotency records live only in Redis; a Redis flush within 24 hours loses replay protection. | Acceptable for platform administration; revisit before payment endpoints (Phase 09). |
| O-07 | Audit hash-chain sealing and the audit viewer are not built. | Phase 04 (ADJ-03). Content hashes are already stored per event. |
| O-08 | If the worker is down for more than three months, audit rows land in the default partition and later partition creation for that month fails. | Alert on worker health and on rows in `audit.events_default` (monitoring work when AWS exists). |
| O-09 | `platform.tenants.display_name` and `app.organizations.display_name` can differ. | Intentional: the platform registry must not read tenant data. Platform name is the platform's label; organization name is the tenant's. Documented here. |
| O-10 | A branch's type (clinic, hospital, …) can be changed after creation. | Business question: confirm whether type changes should be allowed once encounters exist (relevant from Phase 09). |

## 6. Deviations from the Phase 03 instructions

| Deviation | Reason | Recorded in |
|---|---|---|
| NestJS 12 instead of 11 | NestJS 12 is the current major; 11 would start the product on an older line | ADR-0004 (amended) |
| Hand-written SQL migrations instead of generated ones | Isolation features (RLS, composite FKs, triggers, partitioning) are not expressible in the generator; drift test added | ADR-0006 (amended) |
| Disposable database per test run instead of Testcontainers | Same isolation, simpler in CI with service containers | DEVELOPMENT_STANDARDS.md |
| Departments and units not built | Roadmap places the department master in Phase 06 | Instructions §2, DATABASE_DESIGN.md |
