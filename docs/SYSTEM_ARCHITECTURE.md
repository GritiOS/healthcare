# System Architecture

Phase 01 · Status: **Finalized in Phase 02** — binding decisions are recorded in [ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md); where this document and an ADR differ, the ADR wins · Last updated: 2026-12-11

## 1. Architecture drivers

| Driver | Consequence for architecture |
|---|---|
| Strong relational integrity (patients, encounters, orders, invoices) | Relational database with transactions and foreign keys |
| Strict tenant isolation | Isolation enforced in the database, not only in application code |
| Many modules, small early team | One deployable unit with strict internal module boundaries |
| Clinical record immutability and audit | Append-only versioning, audit pipeline, event history |
| Configurable per tenant | Settings/entitlement services with caching |
| India data residency and DPDP | Indian cloud regions; encryption and access logging |
| Integrations (ABDM, devices, gateways) that are slow or unreliable | Asynchronous jobs, outbox, retries, idempotency |
| Commercial growth to enterprise | Path to dedicated databases and extracted services without rewrite |
| Development by Claude + Cursor | Mainstream, well-typed, convention-heavy stack; one language across tiers |

## 2. Modular monolith vs microservices

| Criterion | Modular monolith | Microservices |
|---|---|---|
| Time to first release | Fast | Slow (platform work first) |
| Transactions across patient, encounter, billing | Simple local transactions | Distributed sagas, eventual consistency |
| Operational cost | One service, one DB cluster | Many services, service mesh, more on-call |
| Team size needed | Small (3–10) | Larger, per-service ownership |
| Independent scaling | Coarse (scale whole app) | Fine-grained |
| Fault isolation | Lower | Higher |
| Refactoring module boundaries | Cheap | Expensive (contracts across services) |
| Risk of becoming a "big ball of mud" | High **unless boundaries are enforced** | Lower, but risk of distributed monolith |

**Recommendation (PROPOSED): start as a modular monolith with enforced boundaries; extract services only
when a measured need appears.**

Boundary rules (enforced by lint rules / architecture tests in CI):

1. Each module owns its tables. No module reads or writes another module's tables directly.
2. Modules call each other only through a published module interface (in-process) or domain events.
3. Cross-module side effects go through **domain events** written to a transactional outbox.
4. Shared services (tenancy, identity, authorization, entitlement, audit, numbering, documents, notifications,
   charges, orders, scheduling, stock) are modules themselves with public interfaces.
5. No circular module dependencies (see MODULE_DEPENDENCIES.md).

**Evolution path**

| Stage | Trigger | Change |
|---|---|---|
| 1 | Launch | Monolith API + worker process (same codebase, different entry points) |
| 2 | Heavy async load | Scale workers separately; separate queues per workload |
| 3 | Reporting load | Read replica, then analytics store fed by events/CDC |
| 4 | Integration volume, separate release cadence | Extract integration gateway (ABDM, devices, messaging) |
| 5 | Large enterprise tenants | Dedicated database per tenant (same code), optionally dedicated deployment |
| 6 | Proven independent domain | Extract a service (candidates: notifications, integration gateway, reporting, document rendering, FHIR facade) |

## 3. Technology evaluation and recommendation

### 3.1 Frontend

| Option | Strengths | Weaknesses |
|---|---|---|
| **React + TypeScript (Vite SPA)** | Largest ecosystem; rich component libraries; ideal for authenticated, data-dense apps; simple static hosting | No server rendering (not needed behind login) |
| Next.js (React) | SSR/SEO, routing conventions | Server runtime adds complexity for an authenticated app; SEO irrelevant for staff UI |
| Angular | Opinionated, strong forms | Smaller hiring pool in startups; heavier |
| Vue | Simple | Smaller enterprise component ecosystem |
| Flutter (web + mobile) | One codebase for mobile | Web data grids and accessibility weaker |

**Recommended:** React 19 + TypeScript + Vite; TanStack Query (server state); TanStack Router or React Router;
React Hook Form + Zod (forms and validation shared with backend schemas); Tailwind CSS + accessible primitives
(Radix / shadcn-style design system owned in repo); TanStack Table for data grids. Delivered as a **PWA** for
tablets. Marketing site (if needed) is separate and can be static. Native mobile apps (patient/doctor) deferred;
React Native when justified.

### 3.2 Backend

| Option | Strengths | Weaknesses |
|---|---|---|
| **Node.js + TypeScript (NestJS)** | One language end-to-end; shared types and validation; module system maps to modular monolith; big talent pool in India; strong AI-tooling support | Single-threaded CPU limits (mitigated with workers); fewer healthcare libraries than Java |
| Java + Spring Boot | Mature, HAPI FHIR library, strong for enterprise | Slower iteration; two languages across stack |
| .NET | Excellent performance and tooling | Smaller healthcare-startup ecosystem in India |
| Python (Django/FastAPI) | Fast to build, good admin | Typing and performance weaker for large domain models |
| Go | Performance, simplicity | Verbose for rich domain logic; smaller ORM ecosystem |

**Recommended:** Node.js LTS + TypeScript + **NestJS** (modules, guards, interceptors fit tenancy/RBAC/audit).
FHIR handled with typed FHIR R4 models and an internal mapping layer; if deep FHIR server capability is needed
later, run HAPI FHIR as a separate component behind the integration gateway.

**Data access:** SQL-first, type-safe query layer — **Drizzle ORM** (or Kysely) with versioned SQL migrations.
Rationale: explicit control of transactions needed to set the tenant context for Row-Level Security, and of
complex reporting queries. (Prisma is a viable alternative; trade-off to confirm in Phase 02.)

### 3.3 Database

| Option | Verdict |
|---|---|
| **PostgreSQL 16+** | **Recommended.** ACID, foreign keys, Row-Level Security for tenant isolation, JSONB for configurable templates, partitioning, full-text and trigram search, mature managed offerings in India regions |
| MySQL | No RLS; weaker JSON and partitioning features for this use |
| MongoDB | Poor fit for relational, transactional clinical-financial data |
| Separate FHIR-native store | Unnecessary as primary store; FHIR is an interchange format here |

Search: PostgreSQL `pg_trgm` + full-text for patient/drug/ICD search. Dedicated search engine only if measured
need. Analytics: read replica first; columnar warehouse later.

### 3.4 Authentication and identity

| Option | Strengths | Weaknesses |
|---|---|---|
| **In-house auth module on proven libraries** | Full control of tenant memberships, patient OTP flows, shared-workstation flows; data stays in our DB/region | Security-critical code to build and test carefully |
| Keycloak (self-hosted) | OIDC/SAML, MFA, SSO out of the box | Extra Java service to run; customizing patient OTP and tenant flows is heavy |
| AWS Cognito | Managed, India region | Limited customization; migration out is hard |
| Auth0 / Clerk | Excellent DX | Cost at scale; data residency must be verified |

**Recommended:** in-house authentication module: argon2id password hashing, TOTP MFA (mandatory for
admin/clinical roles by policy), short-lived JWT access tokens (≈10–15 min) + rotating refresh tokens stored
server-side (revocable), OTP login for patients, re-authentication PIN for shared workstations. Enterprise SSO
via OIDC/SAML libraries added in the Enterprise phase. **Authorization is always in-app** (roles, scopes, record
policies are tenant domain data). Re-evaluate Keycloak if SSO demand comes early.

### 3.5 API architecture

| Option | Verdict |
|---|---|
| **REST + OpenAPI 3.1** | **Recommended** for the application API: cacheable, easy for integrators, generated docs and typed clients |
| GraphQL | Flexible reads but harder authorization per field, caching and rate limiting; not needed |
| gRPC | Internal service-to-service later if services are extracted |
| **FHIR R4 REST** | Separate **interoperability API** (facade) for ABDM and external health apps |
| **Webhooks** | Outbound events for Enterprise integrations |

Conventions (detailed in Phase 02 `API_DOCUMENTATION.md`): `/api/v1/...`; tenant resolved from the
authenticated session (never from a client-supplied header alone); idempotency keys for create/payment calls;
cursor pagination; problem+json errors; optimistic concurrency with version numbers (`If-Match`).

### 3.6 Background jobs and events

**Recommended:** BullMQ on Redis for jobs (notifications, PDF generation, integrations, scheduled lifecycle jobs,
usage aggregation) + **transactional outbox** table in PostgreSQL so events are never lost. Alternatives
(RabbitMQ, Kafka, SQS) are unnecessary at launch; Kafka/managed streaming considered only for analytics/CDC
scale.

### 3.7 Cache

Redis (managed): sessions/refresh-token index, entitlement and permission caches (short TTL, event-invalidated),
rate limiting, queue backing. No PHI in cache beyond short-lived request data, and Redis encrypted in transit and
at rest.

### 3.8 File storage

S3-compatible object storage in India region with server-side encryption (KMS), per-tenant key prefix, private
buckets only, pre-signed short-lived URLs, antivirus scanning on upload, object lock/versioning for issued
clinical documents. PDF generation via server-side HTML-to-PDF rendering in the worker.

### 3.9 Notifications

Provider-agnostic notification module (see INTEGRATION_ARCHITECTURE.md): email (Amazon SES or equivalent),
SMS (DLT-compliant Indian provider), WhatsApp (Meta Cloud API or BSP), push (Firebase Cloud Messaging), in-app
(WebSocket / Server-Sent Events).

### 3.10 Cloud infrastructure

| Option | Notes |
|---|---|
| **AWS (Mumbai ap-south-1 primary, Hyderabad ap-south-2 DR)** | **Recommended.** Two Indian regions, mature managed PostgreSQL/Redis, KMS, broad compliance programme; common hospital IT expectation |
| Azure (Central/South India) | Strong alternative, especially if Enterprise customers are Microsoft-centric |
| GCP (Mumbai, Delhi) | Good, smaller healthcare footprint in India |
| Indian providers / on-prem | Consider only for specific government/enterprise contracts |

Compute: containers on **AWS ECS Fargate** at launch (less ops than Kubernetes); move to EKS only if needed.
Database: Amazon RDS / Aurora PostgreSQL Multi-AZ. Cache/queue: ElastiCache Redis. CDN + WAF: CloudFront + AWS
WAF. Secrets: Secrets Manager + KMS. Infrastructure as code: **Terraform**. (AWS confirmed by product owner, ADR-0010.)

### 3.11 Monitoring and observability

OpenTelemetry instrumentation → traces/metrics/logs into a managed backend (CloudWatch + Grafana, or Grafana
Cloud/Datadog — choose by cost in Phase 02); Sentry (or equivalent) for error tracking with **PHI scrubbing**;
uptime checks; per-tenant SLO dashboards; alerting to on-call. Logs never contain clinical content or full
identifiers; structured logs with tenant ID and request ID. Log retention in India region, 180 days minimum
(CERT-In direction).

### 3.12 CI/CD

GitHub (repository already hosted) + **GitHub Actions**: lint, type-check, unit/integration tests (Testcontainers
PostgreSQL), architecture-boundary tests, dependency and secret scanning, SAST, container image scan, build →
deploy to dev automatically, staging on merge to main, production on approved release tag with database
migration step (expand/contract migrations, no destructive change in the same release as code that stops using
a column). Feature flags for staged rollouts by tenant.

## 4. Recommended stack summary

| Layer | Choice |
|---|---|
| Web app | React + TypeScript + Vite (PWA), TanStack Query/Table, React Hook Form + Zod, Tailwind + accessible component primitives |
| API | Node.js LTS + TypeScript + NestJS, REST + OpenAPI 3.1 |
| Interop | FHIR R4 facade (ABDM/NRCeS profiles), webhooks |
| Data access | Drizzle ORM (SQL-first) + versioned migrations |
| Database | PostgreSQL 16+ (RDS/Aurora Multi-AZ) with RLS |
| Cache/queue | Redis + BullMQ, transactional outbox |
| Files | S3 (SSE-KMS), pre-signed URLs, AV scan |
| Auth | In-house module: argon2id, TOTP MFA, JWT + rotating refresh, patient OTP; OIDC/SAML for Enterprise |
| Infra | AWS Mumbai + Hyderabad DR, ECS Fargate, Terraform, CloudFront + WAF |
| Observability | OpenTelemetry, managed metrics/logs, Sentry with PHI scrubbing |
| CI/CD | GitHub Actions, Docker, expand/contract migrations, feature flags |
| Repo | Monorepo (pnpm workspaces + Turborepo): `apps/web`, `apps/api`, `apps/worker`, `packages/shared` (types, Zod schemas, permission catalogue), `packages/ui`, `infra/` |

## 5. Logical architecture

```mermaid
flowchart TB
    subgraph Clients
        WEB[Staff web app / PWA]
        PORTAL[Patient portal]
        DISP[Queue display / kiosk]
        EXT[External systems<br/>API clients, FHIR apps]
        AGENT[On-premise connector<br/>lab devices, printers]
    end

    subgraph Edge
        CDN[CDN + WAF]
        GW[API ingress / rate limiting]
    end

    subgraph App["Application (modular monolith)"]
        direction TB
        CORE["Platform core<br/>tenancy · identity · authorization · entitlements<br/>audit · config · numbering · documents · notifications"]
        DOMAIN["Domain modules<br/>patient · scheduling · encounter · clinical · orders<br/>lab · radiology · pharmacy · stock · billing · insurance<br/>IPD · nursing · OT · HR · portal · telemedicine · reports"]
        INTEROP["Interop layer<br/>FHIR facade · ABDM · webhooks · integration adapters"]
        WORKER["Workers<br/>jobs · outbox relay · schedulers · PDF"]
    end

    subgraph Data
        PG[(PostgreSQL<br/>primary + replica)]
        RD[(Redis)]
        S3[(Object storage)]
    end

    subgraph Third["Third-party services"]
        PAY[Payment gateways]
        MSG[SMS · WhatsApp · Email · FCM]
        ABDM[ABDM gateway]
        VID[Video provider]
        PACS[PACS]
    end

    WEB & PORTAL & DISP --> CDN --> GW --> CORE
    EXT --> GW --> INTEROP
    AGENT --> GW
    CORE --- DOMAIN --- INTEROP
    DOMAIN --> PG
    CORE --> RD
    DOMAIN --> S3
    WORKER --> PG & RD & S3
    INTEROP --> ABDM & PAY & PACS
    WORKER --> MSG & PAY & ABDM
    DOMAIN --> VID
```

## 6. Deployment architecture

```mermaid
flowchart LR
    subgraph Mumbai["AWS ap-south-1 (primary)"]
        subgraph VPC
            ALB[Load balancer] --> API1[API tasks x N]
            ALB --> API2[API tasks]
            WK[Worker tasks x N]
            API1 & API2 & WK --> RDS[(PostgreSQL Multi-AZ)]
            API1 & API2 & WK --> EC[(Redis)]
            RDS --> RR[(Read replica)]
        end
        S3P[(S3 + KMS)]
    end
    subgraph Hyderabad["AWS ap-south-2 (DR)"]
        SNAP[(Cross-region backups<br/>snapshots + S3 replication)]
        STANDBY[Infra defined in Terraform,<br/>restorable on demand]
    end
    RDS -. snapshot copy / replica .-> SNAP
    S3P -. replication .-> SNAP
```

Environments: `dev` (shared, synthetic data), `staging` (production-like, synthetic data only), `production`.
**Real patient data never leaves production.** Optional per-Enterprise `uat` tenant on staging.

## 7. Cross-cutting design decisions

| Topic | Decision |
|---|---|
| Identifiers | UUIDv7 primary keys; human-readable numbers (UHID, invoice no) from the Numbering service per tenant/branch |
| Time | Store UTC; display in tenant/branch time zone (IST default) |
| Money | Integer minor units (paise) with currency code; never floating point |
| Concurrency | Optimistic locking with version column on editable records |
| Idempotency | Required on creates from clients and on all payment/integration callbacks |
| Validation | Zod schemas shared between frontend and backend; domain rules in backend only |
| Printing | Server-generated PDFs (immutable copy stored) + browser print for thermal tokens/labels; label/barcode printers through browser or on-prem connector |
| Localization | i18n framework from day one (English); content and print templates per language later (**OPEN D-09**) |
| Offline | No offline mode in initial releases; resilient UI with retry and draft autosave (ADR-0013) |
| Feature flags | Separate from entitlements; used for rollout and kill switches only |
| Clinical content | Product ships empty/neutral templates; no embedded clinical protocols |

## 8. Architecture decision records

Significant decisions are recorded as ADRs under `docs/adr/` from Phase 02 onwards (context, decision,
alternatives, consequences). The proposals in this document become ADR-0001…ADR-0012 once approved.
