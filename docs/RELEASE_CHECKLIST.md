# Release checklist (R16-65)

Copy the "Record" section into `docs/releases/<version>.md` for every release candidate and fill it in as each step is
done. A release goes to production only with every required line ticked and the product owner's sign-off.

## 1. Before the release

- [ ] **CI green** on the release commit: formatting, build, type-check, lint, unit and integration tests (tenant
      isolation and least-privilege roles included), OpenAPI up to date, dependency audit, secret scan, browser tests
      (the production build under its security headers included), image built and scanned, CodeQL.
- [ ] **Changelog** and **implementation status** describe the release; open findings in docs/security/VAPT_FINDINGS.md
      reviewed (no open critical or high).
- [ ] **Migration rehearsal on a copy of production**: with the latest production backup and the new release's
      `apps/api` build (`dist/` and `migrations/`), run `infra/deploy/backup/rehearse-migration.sh <backup-dir>` on a
      machine with the PostgreSQL client tools and Node.js (a staging server, or the production host with
      `postgresql-client` installed) pointed at a database server that is not production. Record the migrations
      applied and the time taken. Migrations must be expand-only (DEPLOYMENT_STRATEGY.md §5).
- [ ] **Load test** on staging at ×1 (docs/performance/LOAD_TEST_RESULTS.md) when the release changes queries or adds
      busy screens; within budget.
- [ ] **Fresh backup** taken and its off-server copy confirmed (`docker compose exec backup /opt/backup/backup.sh`).
- [ ] **Rollback plan** below checked against this release (any migration that the previous image cannot run with?).

## 2. Deploy

1. Announce the window to organizations if the release changes how they work (hospitals run 24×7; releases are
   zero-downtime).
2. `API_IMAGE=<new image> docker compose up -d` — the `migrate` service applies migrations first; the API and worker
   start only if it succeeds.
3. Web apps: publish the new `dist/` of `@hms/web`, `@hms/admin` and `@hms/booking` (each carries its `_headers`).

## 3. After the deploy

- [ ] **Smoke tests**: `API_URL=https://api.<domain> WEB_URL=https://app.<domain> PRODUCTION=1 node scripts/smoke.mjs`
      — all pass.
- [ ] Sign in as a test user of the operator's own organization; open patients, a bill and the dashboard.
- [ ] Monitoring: no new alert for 30 minutes; error rate and latency as before (Prometheus).

## 4. Rollback

- **Application**: `API_IMAGE=<previous image> docker compose up -d api worker`, and republish the previous web `dist/`.
  Safe because migrations are backward compatible (expand first, contract in a later release).
- **Data**: only by restoring a backup or a point-in-time restore (RUNBOOK.md), decided by the product owner and
  recorded; never by editing records.
- Triggers: smoke test failure, error rate alert, or a broken core workflow (registration, billing, prescriptions,
  results) reported within the first hour.

## 5. Record (copy into docs/releases/<version>.md)

| Item | Result | By | When |
|---|---|---|---|
| Release commit and image | | | |
| CI run | | | |
| Migration rehearsal (applied, time) | | | |
| Load test (if needed) | | | |
| Backup before deploy | | | |
| Deploy | | | |
| Smoke tests | | | |
| Monitoring after 30 minutes | | | |
| Sign-off (product owner) | | | |
