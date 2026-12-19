#!/bin/sh
# Nightly backup (R16-63): a custom-format database dump and the patient documents, checked, optionally encrypted
# and copied off the server, then old copies pruned and the success time written for monitoring.
#
# Environment: PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE (libpq), BACKUP_DIR (/backups), FILES_DIR (/data/files),
# KEEP_DAYS (14), BACKUP_PASSPHRASE_FILE (encrypt with AES-256 when set), RCLONE_REMOTE (copy off the server when set,
# e.g. "s3-mumbai:hms-backups").
set -eu

BACKUP_DIR=${BACKUP_DIR:-/backups}
FILES_DIR=${FILES_DIR:-/data/files}
KEEP_DAYS=${KEEP_DAYS:-14}
stamp=$(date -u +%Y%m%d-%H%M%S)
work="$BACKUP_DIR/.partial-$stamp"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work"

echo "backup $stamp: dumping ${PGDATABASE:-hms}"
pg_dump -Fc -Z 6 -f "$work/db.dump"
# The dump must be readable by pg_restore before it counts as a backup.
pg_restore --list "$work/db.dump" > /dev/null

if [ -d "$FILES_DIR" ]; then
  echo "backup $stamp: archiving documents in $FILES_DIR"
  tar -C "$FILES_DIR" -czf "$work/files.tar.gz" .
fi

if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
  for f in "$work"/db.dump "$work"/files.tar.gz; do
    [ -f "$f" ] || continue
    openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$BACKUP_PASSPHRASE_FILE" -in "$f" -out "$f.enc"
    rm "$f"
  done
fi
(cd "$work" && sha256sum -- * > SHA256SUMS)

dest="$BACKUP_DIR/hms-$stamp"
mv "$work" "$dest"
trap - EXIT

if [ -n "${RCLONE_REMOTE:-}" ]; then
  echo "backup $stamp: copying to $RCLONE_REMOTE"
  rclone copy "$dest" "$RCLONE_REMOTE/hms-$stamp"
fi

find "$BACKUP_DIR" -maxdepth 1 -name 'hms-*' -type d -mtime +"$KEEP_DAYS" -exec rm -rf {} +
date +%s > "$BACKUP_DIR/last-success"
echo "backup $stamp: done ($(du -sh "$dest" | cut -f1))"
