# Deployment Strategy

Status: **Hosting changed in Phase 04** — AWS (ADR-0010) superseded by the free-tier plan (ADR-0017, **proposed**). CI/CD, migrations and release sections remain decided. Last updated: 2026-12-11

## 1. Environments

| Environment | Purpose | Data | Hosting | Deployed from |
|---|---|---|---|---|
| Local | Development | Synthetic seeds | Docker Compose (`infra/docker`) | Developer machine |
| Dev | Integration of merged work | Synthetic | Free-tier VM (ADR-0017) | Every merge to `main` |
| Staging | Release candidate, UAT | Synthetic | Free-tier VM (ADR-0017) | Release candidate tag |
| Production | Customers | Real | **Not decided** — requires a paid hosting plan that meets backups/DR (D-18, accepted 2026-12-11) | Approved release tag |

Real patient data never leaves production. Support reproduction uses synthetic data.

## 2. Hosting topology (free-tier plan, ADR-0017 — accepted)

| Component | Where | Notes |
|---|---|---|
| Staff web app, admin console, public booking page | Static hosting (e.g. Cloudflare Pages) | `pnpm --filter @hms/web build` (and `@hms/admin`, `@hms/booking`), `VITE_API_URL=https://api.<domain>`; the booking page needs an SPA fallback to `index.html` and its URL in `BOOKING_APP_URL` |
| API + worker | One always-free VM in Mumbai or Hyderabad, Docker Compose (`infra/deploy/compose.yaml`) | Same image, two services; the worker runs subscription, notification (every minute), no-show (every 15 minutes) and OPD day-end (every 15 minutes: closes unseen visits after the branch's day ends) jobs |
| PostgreSQL 17 | Same VM (container, persistent volume) | Migrations and role passwords applied by the `migrate` service |
| Redis 7 | Same VM (container, append-only file, password) | BullMQ queues, rate limits, caches |
| TLS | Caddy on the VM (automatic certificates) | Only the API domain is exposed |
| Email | Free SMTP tier | `SMTP_URL`, `MAIL_FROM`; appointment emails count against each organization's `limit.email_monthly` (D-15: SMS/WhatsApp later) |
| Patient files | `files` volume at `/data/files` (`STORAGE_DRIVER=local`), encrypted with `DATA_ENCRYPTION_KEY` | Or `STORAGE_DRIVER=s3` with `S3_*` settings for any S3-compatible store |
| Backups | `backup` service: nightly encrypted dump and documents (`backup/backup.sh`), 14 days on the VM, off-server copy with rclone | WAL archiving with `compose.wal.yaml` for the 15-minute RPO; procedures in [RUNBOOK.md](RUNBOOK.md) |
| Monitoring | `compose.monitoring.yaml`: Prometheus, Alertmanager, node-exporter; the API's `/metrics` with `METRICS_TOKEN` | Alert rules in `infra/monitoring/alerts.yml`, tested with promtool |

Verified locally on 2026-12-11: the stack boots, migrations and role provisioning run, the API answers over HTTPS
through Caddy, the worker runs, and the first backup file is written.

Previous AWS topology (ECS, RDS, ElastiCache, multi-region DR) is retained in git history as the reference for a
future paid production tier.

## 2a. Container image

One image (`infra/docker/api.Dockerfile`) runs the API (`node dist/src/main.http.js`), the worker
(`node dist/src/main.worker.js`) and migrations (`node dist/src/platform/database/migrate.cli.js`). It runs as a
non-root user and has a health check.

## 3. Infrastructure

Single-VM set-up (once per environment):

1. Create the VM (Ubuntu, Docker Engine + Compose plugin), open ports 80/443 only, enable automatic security updates.
2. Point `API_DOMAIN` DNS to the VM.
3. Copy `infra/deploy/` to the VM, create `.env` from `.env.example` with generated secrets.
4. Load or pull the API image (`API_IMAGE`), then `docker compose up -d`.
5. Create the first Super Admin: `docker compose exec api node dist/src/cli.js create-super-admin <email> <name>`.

### 3a. Backups before real data (required)

Set `BACKUP_RCLONE_REMOTE` (object storage in an Indian region, configured in `./rclone`) and
`BACKUP_PASSPHRASE_FILE`, enable `compose.wal.yaml`, and run the DR drill from the off-server copy (RUNBOOK.md, "DR
drill"). Until then the environment may hold synthetic data only.


- Terraform modules in `infra/terraform/modules`; environment roots in `infra/terraform/envs/{dev,staging,prod}`.
- Remote state in S3 with locking; plan on pull request, apply via pipeline with approval for production.
- No manual changes in production consoles (drift detection job).

## 4. CI/CD pipeline (GitHub Actions)

```mermaid
flowchart LR
    PR[Pull request] --> CI[Lint · type-check · unit · integration · isolation · boundary · SAST · dependency & secret scan · build]
    CI --> MERGE[Merge to main]
    MERGE --> IMG[Build images · scan · push to registry]
    IMG --> DEV[Deploy dev · migrate · smoke tests]
    DEV --> RC[Release candidate tag]
    RC --> STG[Deploy staging · migrate · E2E · DAST · performance]
    STG --> APPROVE{Product owner approval}
    APPROVE --> PROD[Deploy production · migrate · smoke · monitor]
```

- Images are immutable and promoted unchanged from dev → staging → production.
- Every deploy records version, commit, migration set and approver.

## 5. Database migrations

- Expand/contract: (1) add new structures compatible with old code, deploy; (2) deploy code using new
  structures, backfill via jobs; (3) remove old structures in a later release.
- Never drop or rename a column in the same release as the code that stops using it.
- Migrations run as a one-off ECS task before the new application version receives traffic.
- Long-running backfills run as resumable jobs, tenant by tenant.
- For dedicated-database tenants, the migration runner iterates the tenant registry; a release completes only when
  all databases are migrated.

## 6. Release and rollback

- Rolling deployment on ECS with health checks and minimum healthy 100%; automatic rollback on failed health
  checks (deployment circuit breaker).
- Application rollback = redeploy previous image (possible because migrations are backward compatible).
- Data rollback only through point-in-time recovery decisions approved by product owner and documented.
- Feature flags (per tenant) to stage risky features and as kill switches. Flags are not entitlements.
- Release cadence: regular scheduled releases; hotfix path through the same pipeline.
- Maintenance windows announced to tenants; hospitals operate 24×7, so releases must be zero-downtime.

## 7. Backup and recovery

As defined in [SECURITY_COMPLIANCE.md](SECURITY_COMPLIANCE.md) §9: RPO ≤ 15 min, RTO ≤ 4 h, quarterly restore
tests, semi-annual DR drill, tenant-level logical export. Scripts: `infra/deploy/backup/` (`backup.sh`, `restore.sh`,
`dr-drill.sh`, `rehearse-migration.sh`); results in [operations/DR_DRILL_LOG.md](operations/DR_DRILL_LOG.md).
Releases follow [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md).

## 8. Monitoring and alerting

| Signal | Alert |
|---|---|
| API availability and p95 latency | SLO burn-rate alerts |
| Error rate (5xx) | Threshold alerts |
| Queue depth / job failures / dead letters | Threshold alerts |
| Database CPU, connections, replication lag, storage | Threshold alerts |
| Authentication anomalies (failed logins, token reuse) | Security alerts |
| Cross-tenant access denials spike | Security alert |
| Certificate and domain expiry | Scheduled checks |

On-call rota and incident response runbook required before the first customer release, including CERT-In
reporting timelines.

Implemented for the single-VM plan (Phase 16F): the API's `/metrics` (requests by route and status, read and write
latency histograms, job queues, outbox backlog, database pool, backup age, process) and 14 alert rules in
`infra/monitoring/alerts.yml` (availability, error rate, latency budgets, queues, outbox, database pool, backup age,
disk, memory, sign-in failures, permission denials, rate limiting), each linked to [RUNBOOK.md](RUNBOOK.md). Certificate
expiry is handled by Caddy's automatic renewal; a blackbox probe is not set up.
