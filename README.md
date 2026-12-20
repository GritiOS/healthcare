# Hospital Management SaaS Platform

Multi-tenant, subscription-based hospital management platform serving individual doctors through enterprise
hospital networks on one configurable codebase.

**Current stage:** Phases 01–16 built and approved (16F, production readiness, completes the roadmap). See
[`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md).

All product, architecture and workflow decisions live in [`docs/`](docs/README.md). Read them before making any
change and keep them in sync with the implementation. Rules for AI assistants: [`AGENTS.md`](AGENTS.md).

## Repository

| Path | Contents |
|---|---|
| `apps/api` | NestJS modular monolith: HTTP API and worker; SQL migrations in `apps/api/migrations` |
| `apps/web` | Staff web app (React) |
| `apps/admin` | Platform administration console (React) |
| `apps/booking` | Public patient booking page (React) |
| `packages/contracts` | Shared Zod request/response contracts and the settings registry |
| `packages/permissions` | Permission catalogue, role templates, scope rules |
| `packages/ui` | Shared React components, API client and sign-in pages |
| `e2e` | Browser tests (Playwright) |
| `infra/docker` | Local services (Compose) and the API image |
| `infra/deploy` | Single-VM deployment for the free-tier plan |
| `docs` | Product and architecture documentation, phase instructions and reviews, OpenAPI |

## Local development

Requires Node.js ≥ 22.12 (24 recommended), pnpm 10 and Docker. To try the product on your own computer with a demo
hospital and one account for every role:

```bash
pnpm install
pnpm local:setup   # Docker services, build, migrations, demo accounts
pnpm local:start   # then open http://localhost:5173
```

Accounts, password and links: [`docs/DEMO_ACCOUNTS.md`](docs/DEMO_ACCOUNTS.md). Development steps (tests, browser
tests, manual set-up) are in [`docs/DEVELOPMENT_STANDARDS.md`](docs/DEVELOPMENT_STANDARDS.md) §4a.
