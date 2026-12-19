# Restore tests and DR drills (R16-63)

Targets: **RPO 15 minutes**, **RTO 4 hours**. Restore test every quarter, full DR drill twice a year (SECURITY_COMPLIANCE.md
§9). Procedures: [RUNBOOK.md](../RUNBOOK.md) "Restore from a backup", "Point-in-time restore" and "DR drill". Newest first.

## 2026-12-19 – release candidate 1 (local)

### Backup, restore and DR drill

`infra/deploy/backup/backup.sh` made an encrypted backup of the local database (the browser-test data: 167 organizations,
6,799 audit events) and the patient documents in 1 second: `db.dump.enc` (3.5 MB) and `files.tar.gz.enc`, with
checksums. `infra/deploy/backup/dr-drill.sh` then restored it into a new database, confirmed that no migration was
missing, started the API on it and compared record counts with the source:

| Step | Seconds from start |
|---|---|
| Backup checked, decrypted and restored | 4 |
| Migrations confirmed complete (25 applied, none missing) | 4 |
| API ready on the restored database | 7 |
| Record counts compared | 7 |

| Records | Restored | Same as source |
|---|---|---|
| organizations | 167 | yes |
| patients | 164 | yes |
| visits | 159 | yes |
| bills | 81 | yes |
| clinical documents | 106 | yes |
| audit events | 6,799 | yes |

**Total 7 seconds against the 4-hour RTO.** On a real server the time adds provisioning a fresh VM, installing Docker
and copying the backup from off-server storage; the runbook budgets 2 hours for those steps.

### Point-in-time restore from archived WAL

A throwaway PostgreSQL 16 server with WAL archiving (the settings of `infra/deploy/compose.wal.yaml`) took a base backup
with 100 rows, then committed 100 more, then (after the chosen target time) 100 more. Restoring the base backup with
`restore_command` and `recovery_target_time` replayed the archived WAL and stopped exactly at the target: **200 rows**,
"recovery stopping before commit of transaction 733". This is the procedure that meets the 15-minute RPO; the nightly
dump alone gives 24 hours.

### Still to do on the real deployment

- Run the drill on the staging VM from the off-server copy (needs `BACKUP_RCLONE_REMOTE` and the backup passphrase).
- Enable `compose.wal.yaml` before real data, so the RPO target holds.
