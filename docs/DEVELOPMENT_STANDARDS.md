# Development Standards

Status: **DECIDED in Phase 02** · Last updated: 2026-12-11

Applies to all code written by Cursor, Claude or people. Reviews check against this document.

## 1. Toolchain

| Tool | Version policy |
|---|---|
| Node.js | 24 LTS in CI and images (`.nvmrc`); `engines` allows ≥ 22.12 for local development |
| Package manager | pnpm (pinned via `packageManager` field) |
| Build orchestration | Turborepo |
| Language | TypeScript 6, `strict: true`, `noUncheckedIndexedAccess: true`, `module: nodenext` |
| Backend framework | NestJS 12 (ADR-0004) |
| Lint / format | ESLint (with module-boundary rules) + Prettier |
| Tests | Vitest 5 with SWC (unit/integration) against a disposable database created per run on a PostgreSQL service (Docker Compose locally, service container in CI); Playwright (end-to-end, from the first UI phase) |
| Local services | Docker Compose (`infra/docker/compose.yaml`): PostgreSQL 17, PgBouncer, Redis; MinIO and Mailpit added when documents and email arrive |

## 2. Repository structure

```text
healthcare/
├── apps/
│   ├── api/                      # NestJS modular monolith
│   │   ├── src/
│   │   │   ├── main.http.ts      # HTTP entry point
│   │   │   ├── main.worker.ts    # Worker entry point (jobs, outbox relay, schedulers)
│   │   │   ├── platform/         # Shared core services (Layer 0)
│   │   │   │   ├── tenancy/  identity/  authorization/  entitlements/
│   │   │   │   ├── audit/    config/    numbering/      events/
│   │   │   │   ├── documents/  notifications/  database/  http/
│   │   │   └── modules/          # Domain modules (Layer 1+)
│   │   │       ├── organization/
│   │   │       │   ├── organization.module.ts
│   │   │       │   ├── index.ts              # PUBLIC interface: the only importable file
│   │   │       │   ├── api/                  # controllers, request/response DTOs
│   │   │       │   ├── application/          # use cases, services, event handlers
│   │   │       │   ├── domain/               # entities, rules, state machines, domain events
│   │   │       │   └── infrastructure/       # Drizzle schema, repositories, adapters
│   │   │       └── …
│   │   ├── migrations/           # Reviewed SQL migrations (ordered)
│   │   └── test/                 # Cross-module integration and isolation suites
│   ├── web/                      # Staff app (React + Vite)
│   ├── admin/                    # Platform console (React + Vite)
│   └── booking/                  # Public booking page (Phase 08); later patient portal
├── packages/
│   ├── contracts/                # Zod schemas, API types, enums shared by API and apps
│   ├── permissions/              # Permission catalogue and role templates (single source)
│   ├── ui/                       # Shared React components, API client, auth provider, sign-in pages
│   ├── i18n/                     # Translation keys and English messages
├── e2e/                          # Playwright browser tests (local stack + Mailpit)
├── infra/
│   ├── deploy/                   # Single-VM deployment (free-tier plan, ADR-0017)
│   └── docker/                   # Dockerfile, compose for local development
├── docs/                         # Source of truth (this folder)
│   ├── phases/                   # Per-phase implementation instructions and reviews
│   └── openapi/                  # Generated OpenAPI specification
├── .github/workflows/            # CI/CD
├── AGENTS.md / CLAUDE.md         # Rules for AI assistants (point to docs)
└── turbo.json, pnpm-workspace.yaml, package.json, tsconfig.base.json, eslint.config.mjs, .prettierrc.json
```

Frontend app structure (`apps/web/src`): `app/` (routing, providers), `features/<module>/` (screens, hooks,
api calls per module), `shared/` (layout, guards, utilities). Features import only from `shared`, `packages/*`
and their own folder.

## 3. Module boundary rules (enforced in CI)

1. Import another module only through its `index.ts`.
2. `platform/*` must not import from `modules/*`.
3. Lower-layer modules must not import higher-layer modules (layers in MODULE_DEPENDENCIES.md); use events.
4. A module's tables are accessed only by that module's `infrastructure/` code.
5. No circular dependencies (dependency-cruiser check).
6. Controllers contain no business logic; domain rules live in `domain/` and `application/`.

## 4. Backend coding rules

| Area | Rule |
|---|---|
| Tenancy | Never accept `tenantId` from request input in tenant APIs. Use the request context. Every query runs inside a transaction with tenant context set. |
| Authorization | Every controller method declares `@RequirePermission('resource:action')` and, where applicable, `@RequireEntitlement('feature')`. Record-level checks in application services. Endpoints without a declaration fail a CI test. |
| Validation | Zod schemas from `packages/contracts` for input; domain invariants re-checked in domain layer. |
| Transactions | One transaction per command; domain events written to outbox in the same transaction. |
| State changes | Through explicit state machines in `domain/`; illegal transitions raise `invalid-state-transition`. |
| Finalized records | Never updated; use versioning helpers. |
| Errors | Throw typed domain errors; a global filter maps them to problem details. |
| Money | Integer minor units; helper library; no floats. |
| Time | UTC in storage; `effectiveAt` vs `recordedAt` for clinical data. |
| Logging | Structured JSON; include `requestId`, `tenantId`, `userId`; **never** PHI, tokens, OTPs or passwords. |
| Configuration | Through Config service and settings tables; no hard-coded tenant behaviour; no plan names in code. |
| Clinical content | No clinical rules, thresholds or recommendations in code; only tenant-configured data. |
| Dependencies | New third-party package requires justification in the PR; licence must be permissive and compatible. |

## 4a. Local development

```bash
pnpm install
pnpm local:setup     # Docker (PostgreSQL, Redis, Mailpit), apps/api/.env with new secrets, build, migrations, demo accounts
pnpm local:start     # API :3000, worker, staff :5173, console :5174, booking :5175; Ctrl+C stops all
pnpm test            # needs PostgreSQL and Redis running
pnpm test:e2e        # browser tests; needs Mailpit (http://localhost:8025)
```

The demo organization, its accounts (one per role template plus the two platform roles) and the shared password
are in [DEMO_ACCOUNTS.md](DEMO_ACCOUNTS.md). `seed-demo` refuses to run unless `APP_ENV` is `local`, `dev` or
`test`, and re-running it keeps what exists. What `pnpm local:setup` does, step by step:

```bash
pnpm db:up                                   # PostgreSQL, PgBouncer, Redis, Mailpit
cp apps/api/.env.example apps/api/.env       # then set JWT_SECRET and DATA_ENCRYPTION_KEY
pnpm build
(cd apps/api && set -a && . ./.env && pnpm db:migrate && pnpm db:local-roles)
(cd apps/api && set -a && . ./.env && node dist/src/cli.js seed-demo)
```

Without the demo, create your own first platform account with
`(cd apps/api && set -a && . ./.env && node dist/src/cli.js create-super-admin you@example.com "Your Name")`.
The example `.env` sends mail to Mailpit (`MAIL_TRANSPORT=smtp`, `SMTP_URL=smtp://localhost:1025`);
`MAIL_TRANSPORT=log` prints links to the API log instead.

## 5. Frontend rules

- Server state via TanStack Query; no duplicate client caches of server data.
- Forms: React Hook Form + shared Zod schemas; show server validation errors per field.
- Permissions/entitlements drive navigation and actions via a single `useAccess()` hook fed by the session API;
  hiding is convenience only, the backend enforces.
- Patient banner (name, age/sex, UHID, allergies, alerts) on every patient-context screen.
- Accessibility: WCAG 2.1 AA; keyboard operable; visible focus; labels on all inputs.
- All user-visible text through i18n keys (English first).
- No PHI in browser storage except encrypted-at-rest draft recovery explicitly designed for it; clear on logout.

## 6. Testing standards

| Level | Requirement |
|---|---|
| Unit | Domain rules, state machines, calculations (billing, limits): high coverage (target ≥ 90% for `domain/`) |
| Integration | Each endpoint: happy path, validation, permission denied, entitlement denied, not-found across tenant |
| Tenant isolation | Mandatory suite: data of tenant A never readable/writable from tenant B for every table and endpoint |
| Workflow (E2E) | Each phase's workflows end-to-end in Playwright (`e2e/`) against the local stack; emails read from Mailpit |
| Migrations | Up-migration tested on a copy of the previous schema with seed data |
| Test data | Synthetic only. Real patient data is never used outside production. |

## 7. Git workflow

- Trunk-based: `main` is always releasable; short-lived branches `feature/<phase>-<topic>`, `fix/<topic>`.
- Conventional Commits (`feat(patients): add duplicate detection`).
- Pull request required to merge; CI must pass; review by Claude (and a human for security-sensitive areas:
  auth, tenancy, billing, clinical immutability, migrations).
- PR description: phase, scope, linked instruction document, screenshots for UI, migration notes, docs updated.
- Database migrations follow expand/contract (DEPLOYMENT_STRATEGY.md §5).

## 8. Claude ↔ Cursor handoff

| Artifact | Location | Author |
|---|---|---|
| Phase implementation instructions | `docs/phases/PHASE_XX_<NAME>.md` | Claude |
| Code inspection notes (what exists, conflicts) | Section in the same file | Cursor |
| Review report (issues with severity) | `docs/phases/PHASE_XX_REVIEW.md` | Claude |
| Fix confirmations | Review report, per issue | Cursor |
| Documentation updates | `docs/*` | Both |

Instruction documents contain: objective, in-scope / out-of-scope, dependencies, data model changes, API
endpoints, permissions and entitlements, UI screens and states, business rules, test cases, acceptance criteria.

## 9. Code review checklist

1. Matches instruction document; nothing extra.
2. Module boundaries respected; shared services reused.
3. Tenant context, permissions, entitlements enforced; isolation tests added.
4. Finalized records immutable; audit events emitted.
5. Validation and error handling with correct problem types.
6. No PHI in logs or errors; secrets not committed.
7. Migrations safe (expand/contract), RLS applied to new tables.
8. Tests at required levels; docs and OpenAPI updated.
