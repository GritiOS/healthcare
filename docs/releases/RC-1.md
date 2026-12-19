# Release candidate 1 — record (R16-65, AC-F6)

The first release candidate of the complete platform (Phases 01–16), following [RELEASE_CHECKLIST.md](../RELEASE_CHECKLIST.md).
Lines marked *pending* need the real servers or the product owner.

| Item | Result | By | When |
|---|---|---|---|
| Release commit and image | Branch `claude/friendly-cerf-ubtmyg`, commit "Phase 16F: production readiness"; image from `infra/docker/api.Dockerfile` | Claude | 2026-12-19 |
| CI checks (run in the build environment) | Formatting, build, type-check, lint: pass. Unit and integration tests: 671 passed, 1 skipped. OpenAPI up to date. Dependency audit: clean. Secret scan: clean. Browser tests: all 33 passed. | Claude | 2026-12-19 |
| CI in GitHub Actions (image scan, CodeQL) | *pending*: runs on the next push to a pull request or `main` | Product owner | |
| Open findings | No open critical or high finding except F-08 (independent VAPT), which gates the first customer release, not this candidate | Claude | 2026-12-19 |
| Migration rehearsal (applied, time) | On a copy of the local data restored from an encrypted backup: 25 migrations already applied, none to apply, 0 s. *Pending* on a copy of production (none exists yet) | Claude | 2026-12-19 |
| Load test | ×1, ×2, ×4 of the 300-bed peak: 0% failed, p95 at most 114 ms reads and 98 ms writes (local). *Pending* on the staging server | Claude | 2026-12-19 |
| Backup before deploy | Encrypted backup and timed restore drill (7 s) locally. *Pending* on the server with the off-server copy | Claude | 2026-12-19 |
| Deploy | *pending* | Product owner | |
| Smoke tests | `scripts/smoke.mjs` against the local stack with the production build of the staff app: 8 of 8 passed. *Pending* against staging with `PRODUCTION=1` | Claude | 2026-12-19 |
| Monitoring after 30 minutes | *pending* (enable `compose.monitoring.yaml` and set the on-call address first) | Product owner | |
| Sign-off (product owner) | *pending* | Product owner | |
