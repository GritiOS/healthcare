#!/bin/sh
# Timed disaster-recovery drill (R16-63, AC-F4): restore a backup into a fresh database, check the migrations are
# complete, start the API on it, wait until it is ready, compare record counts with the source, and report the time
# taken against the 4-hour RTO.
#
#   dr-drill.sh <backup-dir>
#
# Environment: PG* (superuser on the drill server), API_DIR (folder with dist/, default /app), DRILL_PORT (3900),
# DRILL_DB (hms_drill_<time>), APP_DB_URL_USER / PLATFORM_DB_URL_USER (login part, e.g. "app_user:secret"; the roles'
# passwords are set with provision-roles when APP_DB_PASSWORD and PLATFORM_DB_PASSWORD are given), SOURCE_DATABASE (to
# compare counts), DRILL_LOG (markdown file the result is appended to), KEEP_DRILL_DB=1 to keep the database.
# Every other API setting (REDIS_URL, JWT_SECRET, DATA_ENCRYPTION_KEY, …) is taken from the environment.
set -eu

src=${1:?backup directory}
here=$(cd "$(dirname "$0")" && pwd)
API_DIR=${API_DIR:-/app}
DRILL_PORT=${DRILL_PORT:-3900}
DRILL_DB=${DRILL_DB:-hms_drill_$(date -u +%Y%m%d%H%M%S)}
host=${PGHOST:-localhost}
port=${PGPORT:-5432}
start=$(date +%s)
mark() { echo "$(( $(date +%s) - start ))"; }

echo "drill: restoring $src into $DRILL_DB"
"$here/restore.sh" "$src" "$DRILL_DB"
t_restore=$(mark)

admin_url="postgres://${PGUSER:-postgres}:${PGPASSWORD:-}@$host:$port/$DRILL_DB"
if [ -n "${APP_DB_PASSWORD:-}" ] && [ -n "${PLATFORM_DB_PASSWORD:-}" ]; then
  MIGRATION_DATABASE_URL=$admin_url node "$API_DIR/dist/src/platform/database/provision-roles.cli.js"
fi
echo "drill: applying migrations (a complete backup needs none)"
MIGRATION_DATABASE_URL=$admin_url node "$API_DIR/dist/src/platform/database/migrate.cli.js"
t_migrate=$(mark)

echo "drill: starting the API on port $DRILL_PORT"
DATABASE_URL="postgres://${APP_DB_URL_USER:-app_user:app_user}@$host:$port/$DRILL_DB" \
PLATFORM_DATABASE_URL="postgres://${PLATFORM_DB_URL_USER:-platform_user:platform_user}@$host:$port/$DRILL_DB" \
PORT=$DRILL_PORT node "$API_DIR/dist/src/main.http.js" > "${TMPDIR:-/tmp}/dr-drill-api.log" 2>&1 &
api=$!
trap 'kill $api 2>/dev/null || true' EXIT
ready=no
i=0
while [ $i -lt 120 ]; do
  if wget -qO- "http://127.0.0.1:$DRILL_PORT/health/ready" > /dev/null 2>&1 ||
     curl -sf "http://127.0.0.1:$DRILL_PORT/health/ready" > /dev/null 2>&1; then ready=yes; break; fi
  i=$((i + 1)); sleep 1
done
t_ready=$(mark)
[ "$ready" = yes ] || { echo "drill: the API did not become ready; see ${TMPDIR:-/tmp}/dr-drill-api.log" >&2; exit 1; }

counts() {
  psql -d "$1" -Atc "SELECT 'organizations', count(*) FROM platform.tenants
    UNION ALL SELECT 'patients', count(*) FROM app.patients
    UNION ALL SELECT 'visits', count(*) FROM app.encounters
    UNION ALL SELECT 'bills', count(*) FROM app.bills
    UNION ALL SELECT 'clinical documents', count(*) FROM app.clinical_documents
    UNION ALL SELECT 'audit events', count(*) FROM audit.events" | sed 's/|/ /'
}
restored=$(counts "$DRILL_DB")
same=n/a
if [ -n "${SOURCE_DATABASE:-}" ]; then
  if [ "$(counts "$SOURCE_DATABASE")" = "$restored" ]; then same=yes; else same=NO; fi
fi
total=$(mark)
kill $api 2>/dev/null || true
trap - EXIT
[ "${KEEP_DRILL_DB:-0}" = 1 ] || psql -d postgres -qc "DROP DATABASE \"$DRILL_DB\" WITH (FORCE)"

report=$(cat <<REPORT
### DR drill $(date -u +%Y-%m-%dT%H:%MZ)

Backup: \`$(basename "$src")\` · restored into \`$DRILL_DB\`

| Step | Seconds from start |
|---|---|
| Backup checked and restored | $t_restore |
| Migrations confirmed complete | $t_migrate |
| API ready on the restored database | $t_ready |
| Record counts compared | $total |

Counts on the restored database (same as the source: $same):

\`\`\`
$restored
\`\`\`

Total: **$total s** against an RTO of 4 h (14400 s).
REPORT
)
echo "$report"
[ -z "${DRILL_LOG:-}" ] || printf '\n%s\n' "$report" >> "$DRILL_LOG"
[ "$same" != NO ] || exit 1
