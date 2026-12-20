# Operations runbook

For the single-VM deployment (`infra/deploy`, ADR-0017). Each alert in `infra/monitoring/alerts.yml` links to its
section here. Commands run in `infra/deploy` on the server unless stated otherwise.

Useful views: `docker compose ps`, `docker compose logs --since 30m api worker`, Prometheus at `localhost:9090` and
Alertmanager at `localhost:9093` (SSH tunnel: `ssh -L 9090:localhost:9090 -L 9093:localhost:9093 <server>`). Every request log
line carries `req.id` (the `X-Request-Id` a user or support can quote) and, inside an organization, `tenantId`.

## API down

The API did not answer its metrics scrape for 2 minutes.

1. `docker compose ps api` — restarting or exited? `docker compose logs --tail 200 api` for the cause.
2. Configuration errors stop the API at start-up with the variable's name (for example `JWT_SECRET`): fix `.env`, then
   `docker compose up -d api`.
3. `curl -s localhost:3000/health/ready` from inside the network (`docker compose exec api wget -qO- localhost:3000/health/ready`):
   503 means PostgreSQL or Redis is unreachable — see [Database](#database).
4. After a deploy: roll back (RELEASE_CHECKLIST.md, "Rollback").

## Errors

More than 2% of requests fail with a server error.

1. Prometheus: `topk(10, sum by (route, status) (rate(hms_http_requests_total{status=~"5.."}[5m])))` names the routes.
2. `docker compose logs --since 15m api | grep '"level":50'` shows the errors with their `reqId`.
3. One route after a deploy: roll back. Everything failing: check [Database](#database) and disk.

## Latency

95% of reads take longer than 500 ms or writes longer than 1 s for 10 minutes.

1. Database first: `docker compose exec postgres psql -U hms_migrator hms -c "SELECT pid, now() - query_start AS running, left(query, 120) FROM pg_stat_activity WHERE state <> 'idle' ORDER BY running DESC LIMIT 10"`.
2. CPU and memory: `docker stats --no-stream`. A report or export running? They are background jobs; check [Queues](#queues).
3. Compare with the last load test (docs/performance/LOAD_TEST_RESULTS.md); a new slow query after a release needs a fix
   or an index (expand migration).

## Queues

A queue has more than 500 jobs waiting, or jobs failed.

1. Is the worker running? `docker compose ps worker`, `docker compose logs --tail 200 worker`. The API does not run jobs.
2. Failed jobs carry their error: `docker compose exec redis redis-cli -a "$REDIS_PASSWORD" ZRANGE bull:<queue>:failed 0 5`
   then `HGET bull:<queue>:<id> failedReason`.
3. Provider failures (SMS, WhatsApp, webhooks, ABDM) retry with back-off; a provider outage clears by itself. Wrong
   credentials need the organization to fix them on Integrations.

## Outbox

Events have waited more than 5 minutes to be published (notifications, webhooks, ABDM linking stop).

1. The worker publishes the outbox: check it as in [Queues](#queues).
2. `SELECT event_type, attempts, last_error FROM platform.outbox_events WHERE published_at IS NULL ORDER BY occurred_at LIMIT 20;`
   — a repeating `last_error` names the cause (often Redis).

## Database

Requests wait for a database connection, or the database is unreachable.

1. `docker compose ps postgres`; `docker compose logs --tail 100 postgres` (disk full stops PostgreSQL: see [Disk](#disk)).
2. Long transactions hold connections: query in [Latency](#latency); end a stuck one with `SELECT pg_cancel_backend(<pid>)`.
3. Pool size per process is `DB_POOL_MAX` (default 10); raise it only if PostgreSQL has room (`max_connections`).

## Backups

No successful backup in 26 hours.

1. `docker compose logs --since 30h backup` shows the last run and its error.
2. Usual causes: disk full ([Disk](#disk)), the off-server copy failing (`rclone` credentials in `./rclone`), a missing
   passphrase file (`BACKUP_PASSPHRASE_FILE`).
3. Run one now: `docker compose exec backup /opt/backup/backup.sh`. The alert clears when `/backups/last-success` is updated.

## Disk

Less than 15% free on a disk, or less than 10% memory available.

1. `df -h`; `docker system df`. Largest: `/var/lib/docker/volumes/hms_backups` (kept `BACKUP_KEEP_DAYS`), WAL
   (`hms_wal`, pruned after the weekly base backup), container logs.
2. Free space: lower `BACKUP_KEEP_DAYS` once off-server copies are confirmed; `docker image prune -a` for old images.
3. Never delete files inside the PostgreSQL data volume.

## Security

Sign-in failures, permission denials or rate limiting above normal for 10 minutes.

1. Sign-in failures: Prometheus by status; the audit log (`login.password` events) shows the accounts. Accounts lock for
   15 minutes after 5 failures; addresses are rate limited.
2. Permission denials: `docker compose logs --since 15m api | grep '"statusCode":403'` gives `tenantId` and routes. Many
   from one user may be a misconfigured role or probing; a denial across organizations is a security incident.
3. Treat confirmed misuse as an incident (below).

## Restore from a backup

Into a new database on the same or a fresh server (the drill script does the same and times it):

```bash
docker compose exec backup sh -c 'PGDATABASE=postgres /opt/backup/restore.sh /backups/hms-<stamp> hms_restored'
```

Then point `DATABASE_URL` and `PLATFORM_DATABASE_URL` at `hms_restored` (or rename databases while the API is stopped),
run the `migrate` service (it must report nothing to apply) and start the API. For an off-server copy, first
`rclone copy <remote>/hms-<stamp> /backups/hms-<stamp>`. Encrypted backups need `BACKUP_PASSPHRASE_FILE`. Patient
documents: decrypt `files.tar.gz.enc` the same way (`openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass file:<passphrase>`)
and unpack it into the `files` volume with the API stopped.

## Point-in-time restore

Needs `compose.wal.yaml` (WAL archiving) and a base backup older than the target time.

1. Stop the stack: `docker compose stop api worker`.
2. On a fresh data directory: unpack the newest base backup older than the target
   (`tar -xzf base.tar.gz -C <datadir>`), copy the archived WAL to `/wal`.
3. Add to `postgresql.conf`: `restore_command = 'cp /wal/%f %p'`, `recovery_target_time = '<ISO time>'`,
   `recovery_target_action = 'promote'`; create an empty `recovery.signal`.
4. Start PostgreSQL; the log shows "recovery stopping before commit …" and "archive recovery complete".
5. Check counts and the newest records, then start the API and worker. Record the restore in docs/operations/DR_DRILL_LOG.md.

## DR drill

Twice a year, and before go-live. On a fresh VM with Node.js, the PostgreSQL client tools, the release's `apps/api`
build and the off-server backup copied in (the API's other settings — Redis, keys — exported as for the API):

```bash
API_DIR=./apps/api DRILL_LOG=/tmp/drill.md infra/deploy/backup/dr-drill.sh /backups/hms-<stamp>
```

It restores into a new database, confirms the migrations, starts the API, waits until it is ready, compares counts (with
`SOURCE_DATABASE`) and prints the times. Add the result to docs/operations/DR_DRILL_LOG.md.

## Incident response

1. **Contain**: suspend the affected user or API client; revoke sessions; rotate exposed secrets (`.env`, vault
   credentials through Integrations).
2. **Preserve**: export logs and audit events for the period before they rotate; do not restore over evidence.
3. **Report**: CERT-In requires reporting of notified incidents within 6 hours of noticing them (to be confirmed by legal
   counsel, SECURITY_COMPLIANCE.md §11); affected hospitals are told as their contracts require, and they inform patients
   under the DPDP Act where it applies.
4. **Recover**: restore or redeploy as above; record the timeline, cause and follow-up actions in the findings tracker
   (docs/security/VAPT_FINDINGS.md, "Incidents").
