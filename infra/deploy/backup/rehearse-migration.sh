#!/bin/sh
# Migration rehearsal (R16-65): apply a release's migrations to a copy of production before the release.
#
#   rehearse-migration.sh <backup-dir>
#
# Restores the backup into a new database, runs the NEW release's migrations against it (API_DIR holds that release's
# dist/ and migrations/), reports what was applied and how long it took, then drops the copy (KEEP_COPY=1 keeps it).
# Environment: PG* (superuser), API_DIR (/app), BACKUP_PASSPHRASE_FILE for encrypted backups.
set -eu

src=${1:?backup directory}
here=$(cd "$(dirname "$0")" && pwd)
API_DIR=${API_DIR:-/app}
copy=hms_rehearsal_$(date -u +%Y%m%d%H%M%S)
"$here/restore.sh" "$src" "$copy"
start=$(date +%s)
out=$(MIGRATION_DATABASE_URL="postgres://${PGUSER:-postgres}:${PGPASSWORD:-}@${PGHOST:-localhost}:${PGPORT:-5432}/$copy" \
  node "$API_DIR/dist/src/platform/database/migrate.cli.js")
took=$(( $(date +%s) - start ))
echo "$out"
echo "rehearsal: migrations on a copy of $(basename "$src") took ${took}s"
[ "${KEEP_COPY:-0}" = 1 ] || psql -d postgres -qc "DROP DATABASE \"$copy\" WITH (FORCE)"
