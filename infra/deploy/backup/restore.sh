#!/bin/sh
# Restore a backup made by backup.sh into a NEW, empty database (R16-63).
#
#   restore.sh <backup-dir> <target-database> [<files-dir>]
#
# Connects with libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD) as a superuser: tenant tables force row-level
# security, which only a superuser's restore bypasses. Creates the application roles when the server lacks them (roles
# are not part of a dump); give them passwords afterwards with provision-roles. BACKUP_PASSPHRASE_FILE decrypts.
set -eu

src=${1:?backup directory}
db=${2:?target database}
files=${3:-}

(cd "$src" && sha256sum -c SHA256SUMS > /dev/null) || { echo "checksum mismatch in $src" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
for name in db.dump files.tar.gz; do
  if [ -f "$src/$name.enc" ]; then
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:${BACKUP_PASSPHRASE_FILE:?needed for an encrypted backup}" \
      -in "$src/$name.enc" -out "$work/$name"
  elif [ -f "$src/$name" ]; then
    ln -s "$(cd "$src" && pwd)/$name" "$work/$name"
  fi
done

if [ "$(psql -d postgres -Atc "SELECT count(*) FROM pg_database WHERE datname = '$db'")" != "0" ]; then
  echo "database $db already exists; restore only into a new database" >&2
  exit 1
fi
psql -d postgres -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN CREATE ROLE app_user NOLOGIN NOBYPASSRLS; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'platform_user') THEN CREATE ROLE platform_user NOLOGIN NOBYPASSRLS; END IF;
END \$\$;
CREATE DATABASE "$db";
SQL
pg_restore --exit-on-error --no-owner -d "$db" "$work/db.dump"

if [ -n "$files" ] && [ -f "$work/files.tar.gz" ]; then
  mkdir -p "$files"
  tar -C "$files" -xzf "$work/files.tar.gz"
fi
echo "restored $src into $db"
