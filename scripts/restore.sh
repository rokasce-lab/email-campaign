#!/bin/sh
# Restore from a snapshot. STOP THE CONTAINER FIRST — restoring under a running
# writer is how a database gets corrupted.
#
#   ./scripts/restore.sh /data/backups/app-20260824T000000Z.db
set -e
SRC="$1"
DATA_DIR="${DATA_DIR:-/data}"
DB="${DATABASE_PATH:-$DATA_DIR/app.db}"

[ -f "$SRC" ] || { echo "usage: restore.sh <snapshot.db>"; exit 1; }

if [ -f "$DB" ]; then
  mv "$DB" "$DB.replaced-$(date -u +%Y%m%dT%H%M%SZ)"
  echo "[restore] previous database kept alongside, not deleted"
fi
rm -f "$DB-wal" "$DB-shm"
cp "$SRC" "$DB"
sqlite3 "$DB" "PRAGMA integrity_check;"
echo "[restore] restored from $SRC"
