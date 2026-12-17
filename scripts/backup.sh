#!/bin/sh
# A snapshot taken by hand — before an upgrade, say. The scheduled ones are
# taken inside the server (src/server/backup.ts), not by this script: nothing
# runs it on a timer. It writes the same file names, so what it writes counts
# towards the schedule and the retention there.
#
# VACUUM INTO is the safe way to snapshot a live SQLite database: it produces a
# consistent copy without stopping writers. Copying the file directly can catch
# it mid-write.
set -e
DATA_DIR="${DATA_DIR:-/data}"
DB="${DATABASE_PATH:-$DATA_DIR/app.db}"
OUT_DIR="$DATA_DIR/backups"
# A unit suffix is allowed ("14-snapshots") — see src/server/env.ts for why.
KEEP=$(printf '%s' "${BACKUP_KEEP:-14}" | sed -n 's/^[[:space:]]*\([0-9][0-9]*\).*/\1/p')
KEEP="${KEEP:-14}"

mkdir -p "$OUT_DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
sqlite3 "$DB" "VACUUM INTO '$OUT_DIR/app-$STAMP.db'"
echo "[backup] wrote $OUT_DIR/app-$STAMP.db"

ls -1t "$OUT_DIR"/app-*.db 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
  rm -f "$old" && echo "[backup] pruned $old"
done
