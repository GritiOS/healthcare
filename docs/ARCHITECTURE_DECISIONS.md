# Architecture Decision Records

Finalized in Phase 02 (Architecture Validation) · Last updated: 2026-12-11

Each decision is binding for Claude and Cursor. Changing one requires a new ADR that supersedes it, approved by
the product owner. Status values: **Accepted**, **Superseded by ADR-NNNN**.

| ADR | Decision | Status |
|---|---|---|
| 0001 | Modular monolith with enforced module boundaries | Accepted |
| 0002 | TypeScript across frontend, backend and shared packages | Accepted |
| 0003 | React + Vite single-page applications | Accepted |
| 0004 | NestJS backend | Accepted |
| 0005 | PostgreSQL with Row-Level Security; hybrid tenancy | Accepted |
| 0006 | Drizzle ORM and SQL migrations | Accepted |
| 0007 | REST + OpenAPI as application API; FHIR R4 as interoperability API | Accepted |
| 0008 | In-house authentication; global staff identity, per-tenant patient identity | Accepted |
| 0009 | Redis + BullMQ jobs with transactional outbox | Accepted |
| 0010 | AWS Mumbai (primary) and Hyderabad (DR); ECS Fargate; Terraform | Superseded by ADR-0017 |
| 0011 | pnpm + Turborepo monorepo | Accepted |
| 0012 | Patient record shared across an organization's hospitals, restrictable | Accepted |
| 0013 | Online-only application with resilient drafts (no offline mode initially) | Accepted |
| 0014 | Clinical and financial records are immutable once finalized | Accepted |
| 0015 | Shared services own cross-cutting capabilities (encounter, orders, charges, stock, scheduling, notifications, documents) | Accepted |
| 0016 | Transaction-mode connection pooling with transaction-local tenant context | Accepted (Phase 03) |
| 0017 | Free-tier hosting: single always-free VM in India + static web hosting | Accepted 2026-12-11 |
| 0018 | Web authentication: in-memory access token, HttpOnly refresh cookie, CSRF header | Accepted (Phase 04) |

---

## ADR-0001 Modular monolith

**Context.** Many modules, small team, strong transactional coupling between patient, encounter, orders and
billing; need for independent scaling is not yet proven.

**Decision.** One backend codebase deployed as an HTTP process and a worker process. Code is divided into
modules with private internals and a public interface. Modules communicate by in-process interface calls or
domain events through the outbox. Boundaries are enforced by lint rules in CI.

**Alternatives.** Microservices: rejected for now (distributed transactions, operational cost, slower delivery).
Comparison in [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) §2.

**Consequences.** Fast delivery and simple transactions. Discipline is required to keep boundaries; extraction
candidates (integration gateway, notifications, reporting, FHIR facade) are designed with clean interfaces so
they can move out later.

## ADR-0002 TypeScript everywhere

**Decision.** TypeScript in strict mode for web apps, API, worker and shared packages. Validation schemas
(Zod) and the permission catalogue are shared between frontend and backend.

**Consequences.** One language for the team and for AI tooling; fewer contract mismatches. CPU-heavy work runs
in workers.

## ADR-0003 React + Vite

**Decision.** React 19 + Vite SPAs: `web` (staff), `admin` (platform console), `booking` (public booking,
later patient portal). TanStack Query, TanStack Router, TanStack Table, React Hook Form + Zod, Tailwind CSS with
an in-repo accessible component library built on Radix primitives. PWA support for tablets.

**Alternatives.** Next.js (server runtime not needed behind login), Angular, Flutter web.

**Consequences.** Static hosting on S3 + CloudFront; all data through the API.

## ADR-0004 NestJS

**Decision.** Node.js 24 LTS + NestJS 12 (amended in Phase 03: NestJS 12 became the current major after Phase 02).
Guards for authentication, tenant context, permissions and entitlements; interceptors for idempotency and ETags;
one Nest module per domain module. NestJS 12 ships as ES modules; the API compiles to CommonJS with TypeScript 6
(`module: nodenext`) and loads them through Node's `require(esm)` support (Node ≥ 22.12).

**Alternatives.** Spring Boot, .NET, Django/FastAPI, Go.

## ADR-0005 PostgreSQL, RLS, hybrid tenancy

**Decision.** PostgreSQL 17 (Amazon RDS, Multi-AZ). Shared schema with `tenant_id` and forced RLS for all
tenants by default; Enterprise tenants can be placed on a dedicated database with the same schema, routed through
the tenant registry. Details: [DATABASE_ARCHITECTURE.md](DATABASE_ARCHITECTURE.md),
[DATABASE_DESIGN.md](DATABASE_DESIGN.md).

**Consequences.** Database-enforced isolation; a connection pooler compatible with per-transaction settings is
required. Phase 03 includes a technical spike to confirm pooler behaviour (RDS Proxy vs PgBouncer in transaction
mode) with `set_config(..., true)`.

## ADR-0006 Drizzle ORM

**Decision** (amended in Phase 03). Drizzle ORM for typed queries only. Migrations are **hand-written, reviewed
SQL files** (`apps/api/migrations/NNNN_name.sql`) applied by an in-repo runner with checksums and an advisory lock,
because tenant isolation (RLS policies, composite foreign keys, grants, triggers, partitioning) is mostly outside
what generators express. A test fails if a Drizzle table definition drifts from the migrated schema.

**Alternatives.** Prisma (heavier abstraction over transactions and session settings), Kysely (no schema
management), TypeORM (weaker typing).

**Consequences.** Developers write explicit SQL-shaped queries. Every migration is reviewed; applied migrations are never edited (checksum check).

## ADR-0007 REST + OpenAPI; FHIR R4 for interoperability

**Decision.** Application API is REST with OpenAPI 3.1 generated from code. Standards in
[API_DOCUMENTATION.md](API_DOCUMENTATION.md). FHIR R4 (NRCeS/ABDM profiles) is a separate mapping layer and API
introduced with ABDM and external integrations (Phase 16). The internal domain model is not FHIR-shaped.

## ADR-0008 Authentication and identity

**Decision.**

- In-house authentication module: argon2id passwords, TOTP MFA, OTP via SMS/email where required, short-lived
  JWT access tokens and rotating, server-stored, revocable refresh tokens.
- **Staff identity is global** (product owner decision D-03): one login per person; a membership per tenant;
  after login the user selects a workplace (tenant); every access token is scoped to exactly one tenant.
  Switching workplace issues a new token. Data remains isolated per tenant.
- **Patient identity is per tenant** (patient realm) using mobile OTP; patients are not global users in the
  initial releases.
- Enterprise SSO (OIDC/SAML) in Phase 16. Authorization always in-app.

**Consequences.** Identity tables are outside tenant RLS and protected by narrow, audited access paths. A tenant
can enforce stricter policies (MFA, IP ranges) that are checked when a user enters that tenant.

## ADR-0009 Jobs and events

**Decision.** Redis (ElastiCache) + BullMQ for background jobs; transactional outbox table for domain events;
outbox relay publishes to queues. All job handlers idempotent and tenant-scoped.

## ADR-0010 AWS India — superseded by ADR-0017 (product owner instruction 2026-12-11: use free tiers instead of AWS)

**Decision.** AWS ap-south-1 (Mumbai) primary; ap-south-2 (Hyderabad) for backups and disaster recovery
(product owner decision). ECS Fargate for API and worker; S3 + CloudFront for web apps; RDS PostgreSQL; ElastiCache;
S3 with KMS for documents; Secrets Manager; WAF; Terraform for all infrastructure; separate AWS accounts for
production and non-production. Details: [DEPLOYMENT_STRATEGY.md](DEPLOYMENT_STRATEGY.md).

## ADR-0011 Monorepo

**Decision.** Single repository with pnpm workspaces and Turborepo. Layout in
[DEVELOPMENT_STANDARDS.md](DEVELOPMENT_STANDARDS.md) §2.

## ADR-0012 Patient sharing across hospitals

**Decision** (product owner decision D-02). A patient record belongs to the organization. A clinical user
authorized at any branch can view the patient's organization-wide history; operational work (check-in, billing,
dispensing) stays limited to the user's own branches. Organization admins can set the policy
`patient_history_visibility` to `hospital`, in which case history from other hospitals is visible only through
explicit sharing. Default: `organization`. Record-level restrictions (sensitive records, break-glass) apply on top.

## ADR-0013 Online-only with resilient drafts

**Decision** (product owner decision D-04). No offline mode in initial releases. The web app auto-saves drafts
(server-side drafts, plus local recovery of unsaved form state), retries idempotent requests and shows
connection status. Revisit after pilot customers.

## ADR-0014 Immutability of finalized records

**Decision.** Finalized clinical documents, results, prescriptions, invoices, receipts and credit notes are never
updated or deleted. Corrections create a new version (amendment with reason) or a reversing document (credit
note, cancellation). Enforced in the domain layer **and** by database triggers.

## ADR-0015 Shared services

**Decision.** One implementation each of: Encounter core, Order service, Charge service, Stock core,
procurement core, Scheduling service, Notification service, Documents service, Numbering, Template engine,
Audit, Entitlements. Modules must use them. See [MODULE_DEPENDENCIES.md](MODULE_DEPENDENCIES.md) §4–5.

## ADR-0016 Connection pooling and tenant context

**Context.** Phase 02 spike S-01: confirm Row-Level Security tenant context survives transaction-mode pooling.

**Decision.** The tenant context is set only with `set_config('app.tenant_id', <id>, true)` inside an explicit
transaction (transaction-local). Session-level `SET` is forbidden. Production uses a transaction-mode pooler:
PgBouncer is validated (S-01: 9,000 tenant transactions and 1,000 context-free queries interleaved across 50 tenants
and 60 clients sharing 20 server connections, zero cross-tenant rows). Amazon RDS Proxy may be used instead only
after the same spike passes on AWS without connection pinning.

**Consequences.** All data access goes through `DatabaseService.tenantTransaction` / `platformTransaction`.

## ADR-0017 Free-tier hosting (ACCEPTED 2026-12-11)

**Context.** Product owner instruction (2026-12-11): do not use AWS; use free tiers. Requirements that still apply:
production data stays in India (A-02), the worker must run continuously (outbox, audit sealing), Redis is used by
BullMQ (many commands), and real patient data needs backups and disaster recovery (SECURITY_COMPLIANCE.md §9).

**Options evaluated** (free-tier terms change often; verify before signing up):

| Option | Components | India region | Fit |
|---|---|---|---|
| **A. One always-free VM (recommended)** | Oracle Cloud Always Free Ampere VM (Mumbai or Hyderabad) running the API, worker, PostgreSQL, Redis and Caddy with Docker Compose (`infra/deploy`); web apps on Cloudflare Pages; email through a free SMTP tier (e.g. Brevo or Resend) | Yes | Runs everything continuously, data in India, no sleeping; self-managed database and backups; single machine |
| B. Managed free services | Supabase free Postgres (Mumbai), Upstash free Redis, a free container host (Render/Koyeb), Cloudflare Pages | Partly (container hosts lack India regions) | Free containers sleep and give no background worker; BullMQ can exceed the free Redis command quota; databases pause when idle |
| C. Google Cloud Run free tier + managed DB | Cloud Run (asia-south1) + external free Postgres | Partly | Scale-to-zero breaks the always-on worker; still needs a free database elsewhere |

**Decision** (approved by the product owner 2026-12-11). Option A for development, staging, demonstrations and pilots with **synthetic data**.
Frontends as static sites (Cloudflare Pages or similar). The container image and code stay cloud-neutral, so moving
to paid hosting later needs no code change.

**Consequences and limits (D-18 — accepted by the product owner 2026-12-11: real patients only on paid production
hosting; free tiers for development, demonstrations and pilots with test data).**
- Free tiers carry no SLA; providers may reclaim idle resources and change terms. NFR-01…NFR-04 (availability,
  RPO 15 min, RTO 4 h) **cannot be met** on a single free VM.
- Backups: nightly `pg_dump` on the VM (14 days) is included; off-VM copies (free object storage in the same
  region) must be set up before any real data is stored.
- **Real patient data must not be stored on free tiers** until the product owner approves a production hosting
  plan with managed backups, encryption-at-rest evidence, monitoring and DR (Phase 16 production readiness).
- Single-VM scale replaces PgBouncer with the API's connection pools; ADR-0016 applies again when a pooler is added.

## ADR-0018 Web authentication pattern

**Decision.** The web apps keep the access token only in memory and restore sessions through the refresh cookie
(`HttpOnly`, `Secure`, `SameSite=Strict` by default, path `/api/v1/auth`). Cookie-authenticated endpoints (refresh,
logout) require the `X-HMS-CSRF: 1` header and an allowed `Origin`. When the web apps and API cannot share a
registrable domain (some free hosts), `COOKIE_SAMESITE=none` is allowed only with `Secure` cookies.

**Consequences.** No token in `localStorage`; a page reload costs one refresh call. Same-site domains are recommended
(e.g. `app.example.in`, `admin.example.in`, `api.example.in`).
