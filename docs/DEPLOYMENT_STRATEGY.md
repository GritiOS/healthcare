# Deployment Strategy

Status: **DECIDED in Phase 02** · Built from Phase 03 (adjustment ADJ-01) · Last updated: 2026-12-11

## 1. Environments

| Environment | Purpose | Data | AWS account | Deployed from |
|---|---|---|---|---|
| Local | Development | Synthetic seeds | — (Docker Compose) | Developer machine |
| Dev | Integration of merged work | Synthetic | Non-production | Every merge to `main` |
| Staging | Release candidate, UAT, performance tests | Synthetic (production-like volumes) | Non-production | Release candidate tag |
| Production | Customers | Real | Production (separate account) | Approved release tag |

Real patient data never leaves production. Support reproduction uses synthetic data.

## 2. AWS topology (production)

| Component | Service | Notes |
|---|---|---|
| Web apps (`web`, `admin`, `booking`) | S3 + CloudFront | Separate domains; `admin` restricted (IP allowlist + MFA) |
| Edge security | AWS WAF, Shield Standard | Managed rule sets, rate limiting |
| API | ECS Fargate service behind Application Load Balancer | ≥ 2 tasks across AZs, autoscaling on CPU/latency |
| Worker | ECS Fargate service | Scales on queue depth |
| Database | RDS PostgreSQL 17 Multi-AZ | Encrypted (KMS), PITR 35 days; read replica from Phase 16 |
| Connection pooling | PgBouncer in transaction mode (validated, ADR-0016); RDS Proxy only after the spike passes on AWS | Tenant context is transaction-local |
| Cache / queues | ElastiCache Redis (cluster mode off, Multi-AZ) | TLS, auth token |
| Files | S3 (SSE-KMS, versioning, block public access, object lock for issued documents) | Pre-signed URLs only |
| Secrets | Secrets Manager + KMS | Rotated |
| Email | Amazon SES | Domain authentication (SPF, DKIM, DMARC) |
| Observability | CloudWatch logs/metrics + OpenTelemetry traces; error tracking with PHI scrubbing | Log retention ≥ 180 days in India region |
| DR | ap-south-2 (Hyderabad): cross-region snapshot copies, S3 replication, Terraform to rebuild | |
| Network | VPC with private subnets for compute and data; NAT for egress; VPC endpoints for S3/Secrets | No public database access |
| Access | AWS IAM Identity Center; no long-lived keys; production access just-in-time and audited | |

## 2a. Container image

One image (`infra/docker/api.Dockerfile`) runs the API (`node dist/src/main.http.js`), the worker
(`node dist/src/main.worker.js`) and migrations (`node dist/src/platform/database/migrate.cli.js`). It runs as a
non-root user and has a health check.

## 3. Infrastructure as code

> Status: blocked until AWS accounts exist. CI already builds and tests the image (`.github/workflows/ci.yml`).


- Terraform modules in `infra/terraform/modules`; environment roots in `infra/terraform/envs/{dev,staging,prod}`.
- Remote state in S3 with locking; plan on pull request, apply via pipeline with approval for production.
- No manual changes in production consoles (drift detection job).

## 4. CI/CD pipeline (GitHub Actions)

```mermaid
flowchart LR
    PR[Pull request] --> CI[Lint · type-check · unit · integration · isolation · boundary · SAST · dependency & secret scan · build]
    CI --> MERGE[Merge to main]
    MERGE --> IMG[Build images · scan · push to ECR]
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
tests, semi-annual DR drill, tenant-level logical export.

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
