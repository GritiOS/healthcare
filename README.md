# Hospital Management SaaS Platform

Multi-tenant, subscription-based hospital management platform serving individual doctors through enterprise
hospital networks on one configurable codebase.

**Current stage:** Phase 03 – SaaS Foundation (implemented, in review). See
[`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md).

All product, architecture and workflow decisions live in [`docs/`](docs/README.md). Read them before making any
change and keep them in sync with the implementation. Rules for AI assistants: [`AGENTS.md`](AGENTS.md).

## Repository

| Path | Contents |
|---|---|
| `apps/api` | NestJS modular monolith: HTTP API and worker; SQL migrations in `apps/api/migrations` |
| `packages/contracts` | Shared Zod request/response contracts and the settings registry |
| `packages/permissions` | Permission catalogue |
| `infra/docker` | Local services (Compose) and the API image |
| `docs` | Product and architecture documentation, phase instructions and reviews, OpenAPI |

## Local development

Requires Node.js ≥ 22.12 (24 recommended), pnpm 10 and Docker. Steps are in
[`docs/DEVELOPMENT_STANDARDS.md`](docs/DEVELOPMENT_STANDARDS.md) §4a.
