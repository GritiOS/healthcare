# Phase 16F – Production readiness: Review Report

Date: 2026-12-19 · Design: [PHASE_16_ENTERPRISE_INTEGRATIONS.md](PHASE_16_ENTERPRISE_INTEGRATIONS.md) §10 · Previous
part: [PHASE_16E_REVIEW.md](PHASE_16E_REVIEW.md) (approved)

## 1. Result

**Complete; approved under the product owner's standing approval of 2026-12-18** to complete the roadmap through
Phase 16. This is the last part of Phase 16 and of the roadmap. Every acceptance criterion passes (§2) on the evidence
available in the build environment; what can only be done on the real servers or by outside parties is listed in §4.3
and tracked as findings. Two bugs in earlier work were found and fixed (§4.1, [bug register](../BUG_REGISTER.md)).

Checks run on 2026-12-19:

| Check | Result |
|---|---|
| Formatting (`prettier --check .`) | Pass |
| Build, type-check and lint | Pass (20 tasks; module boundaries, no violations) |
| Unit and integration tests | **671 passed**, 1 skipped (API 568 in 62 files, contracts 91, permissions 6, UI 6). The skipped test needs a local S3 storage server. |
| OpenAPI | Unchanged: 626 paths (`/metrics` is outside the API document) |
| Browser tests | **All 33 passed**, `phase16f.spec.ts` included (the production build of the staff app under its CSP); run after midnight India time, with the four time-of-day fixes |
| Dependency audit (`pnpm audit --audit-level high`) | Pass, no known vulnerabilities (after the nodemailer upgrade) |
| Secret scan (gitleaks 8.28, whole history) | Pass, no leaks |
| Alert rules (promtool 3.5) | 14 rules valid; 5 rule tests pass; Prometheus and Alertmanager configuration valid |
| Shell scripts (shellcheck 0.10) | Pass |

## 2. Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| AC-F1 | Load test results within budget | k6 scenarios for a 300-bed hospital's peak hour (`load/k6/hospital.js`, seeded by `load/seed.ts`): sign-in, registration, appointments, visits, billing, pharmacy, laboratory and record views. At ×1 (15.5 requests/s), ×2 (30.6/s) and ×4 (60.8/s): **0% failed**; reads p95 44, 78 and 114 ms (budget 500); writes p95 93, 89 and 98 ms (budget 1 s). Recorded in [LOAD_TEST_RESULTS.md](../performance/LOAD_TEST_RESULTS.md). | **Pass** (local machine) |
| AC-F2 | Hardening checks in CI | Request budgets per endpoint group with `Retry-After`; security headers on the API and a strict CSP on the apps, checked by `production.e2e.test.ts` and by `phase16f.spec.ts`, which runs the production build of the staff app under its CSP with no violation; least-privilege roles verified by test (no superuser, BYPASSRLS, CREATE, ownership, TRUNCATE; deletes only on the designed tables; forced RLS everywhere); secret scan, image scan and CodeQL added to CI; the dependency audit made to pass. | **Pass** |
| AC-F3 | ASVS checklist complete | [ASVS_L2_CHECKLIST.md](../security/ASVS_L2_CHECKLIST.md): all 67 sections of ASVS 4.0.3 at Level 2 with evidence — 52 met, 8 partly, 7 not applicable; [THREAT_MODEL.md](../security/THREAT_MODEL.md) (STRIDE over six trust boundaries, 19 threats); [VAPT_FINDINGS.md](../security/VAPT_FINDINGS.md) with 10 open findings and 3 closed. | **Pass** |
| AC-F4 | Restore and DR drill timed | `backup.sh` made an encrypted backup in 1 s; `dr-drill.sh` restored it into a new database, confirmed the migrations, started the API and matched every record count in **7 s** (RTO 4 h). A point-in-time restore from archived WAL stopped exactly at the target time. Recorded in [DR_DRILL_LOG.md](../operations/DR_DRILL_LOG.md). | **Pass** (local) |
| AC-F5 | Monitoring and alerts | `/metrics` (requests by route and status, latency histograms by read and write, job queues, outbox backlog and age, database pool, backup age, process), tested by `production.e2e.test.ts` and read after the load test; 14 alert rules for availability, errors, latency budgets, queues, outbox, database pool, backup age, disk, memory and security signals, unit-tested with promtool; each linked to [RUNBOOK.md](../RUNBOOK.md); compose overlay for Prometheus, Alertmanager and node-exporter. Structured logs with request ids were already in place. | **Pass** |
| AC-F6 | Release checklist used for the release candidate | [RELEASE_CHECKLIST.md](../RELEASE_CHECKLIST.md) with migration rehearsal, smoke tests, rollback plan and sign-off record; used for [RC-1](../releases/RC-1.md): rehearsal on a copy of the data (`rehearse-migration.sh`), smoke tests (`scripts/smoke.mjs`, 8 of 8 against the local stack), CI checks above. The production deploy and sign-off lines wait for the product owner. | **Pass** (local part) |

## 3. What was built

- **API**: `RequestRateLimitGuard` (global, after authentication) with settings per group and a namespace;
  `Retry-After` on 429; `HttpMetrics` middleware and `MetricsController`; settings `METRICS_TOKEN`,
  `BACKUP_STATUS_FILE`, `RATE_LIMIT_*`; nodemailer 10.
- **Apps**: `packages/ui/src/security-headers.ts` used by the three Vite configs (preview headers and `dist/_headers`).
- **CI**: gitleaks over the whole history (`.gitleaks.toml`), Trivy on the image, a CodeQL workflow; the browser tests
  include the production build of the staff app.
- **Infrastructure**: `infra/deploy/backup/` (`backup.sh`, `restore.sh`, `dr-drill.sh`, `rehearse-migration.sh`); the
  backup service runs the script nightly; `compose.wal.yaml` and `compose.monitoring.yaml`; `infra/monitoring/`
  (Prometheus, Alertmanager, alert rules and their tests).
- **Load tests**: `load/seed.ts`, `load/k6/hospital.js`. **Smoke tests**: `scripts/smoke.mjs`.
- **Documents**: runbook, release checklist and RC-1 record, load test results, DR drill log, ASVS checklist, threat
  model, findings tracker; security and deployment documents updated.

## 4. Findings

### 4.1 Bugs in earlier work

1. **CSV formulas in two 16E exports** (security, medium): the accounting journal and the bank file did not neutralise
   formula-like cells, unlike every other export. Found by the ASVS review; fixed with unit tests.
2. **nodemailer advisories** (security, high): 3 high and 12 moderate; the CI audit step would fail. Upgraded to 10.6.8;
   email still reaches Mailpit in the browser tests.

Four time-of-day test faults were also fixed, found because the checks ran around midnight India time: a 16C test that
failed between 23:30 and 23:45; the Phase 08 browser test, which cannot book a slot today after 23:30 and now skips with
a reason in that window; and the Phase 14B and 15A browser tests, whose "20 minutes ago" and "two hours ago" crossed
midnight. Each fix was checked inside the window that broke it.

### 4.2 Decided while building

- Request budgets are general and generous (600 a minute per user, 120 per public address); the narrow limits on
  sign-in, reset and sign-up stay. A hospital behind one public address stays well inside them.
- `/metrics` is served by the API itself behind a token rather than a separate port, because the single VM exposes only
  the API through Caddy; without the token setting it does not exist.
- The CSP allows no inline styles or scripts; React's style props are set through the DOM, which the policy allows.
- Backup encryption stays opt-in in `.env` (a missing passphrase file would stop every backup), and is required before
  real data with the off-server copy and WAL archiving (DEPLOYMENT_STRATEGY.md §3a).

### 4.3 Limits and residual risks

- **Measured locally, not on the target server.** The load test, the drill and the point-in-time restore ran on the build
  machine. The first staging run on the target VM must be recorded before go-live.
- **Not runnable here**: the CI-only steps (Trivy, CodeQL, gitleaks in GitHub Actions) were validated as configuration;
  gitleaks was run locally on the whole history. The Docker image and the compose overlays were not started (no Docker in
  the build environment); their files were validated.
- **Outside parties**: DAST, the independent VAPT (P16-6) and the incident tabletop exercise are open findings F-07 to
  F-09; F-08 gates the first customer release.
- **Operations to switch on**: off-server backup copies, backup encryption, WAL archiving and the monitoring overlay on
  the real server; an on-call address in Alertmanager.

## 5. Choices taken while building

Recorded in the design's *Part F – implementation notes*.

## 6. Open decisions

P16-6 (VAPT vendor and timing) stays open with the product owner. P16-3 and P16-4 (ABDM and NHCX certification) and
P16-8 (bank file formats) are unchanged.

## 7. Next

The roadmap is complete. Next steps belong to the product owner: deploy release candidate 1 to staging, run the
staging load test and DR drill, commission the VAPT, and decide go-live. Phase 17 does not exist; later scope (patient
portal, telemedicine and others, P16-7) would be a new phase if wanted.
