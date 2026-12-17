#!/bin/sh
# Migrations and the bootstrap seed run to completion BEFORE the server binds.
# With a single replica there is no concurrent-migration race to worry about.
set -e

# Nothing here may be left running in the background. The last line is an
# `exec`, so anything this shell started becomes a child of the server — and a
# web server with a shell under it is what the platform's runtime detection
# reports as command injection. Whatever has to run on a schedule runs inside
# the process instead (the snapshots do: src/server/backup.ts).

# The platform refuses environment values shorter than nine characters, so the
# switches take a long form beside the short one. This mirrors envFlag() in
# src/server/env.ts — keep them in step.
#   flag_on VALUE DEFAULT   1|true|yes|on|enabled|*-enabled|*-on   -> on
#                           0|false|no|off|disabled|*-disabled|*-off -> off
flag_on() {
  v=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  case "$v" in
    "") [ "$2" = "1" ] ;;
    1|true|yes|on|enabled|*-enabled|*-on|*-yes) return 0 ;;
    0|false|no|off|disabled|*-disabled|*-off|*-no) return 1 ;;
    *) echo "[entrypoint] unrecognised switch value '$1'; using the default" >&2; [ "$2" = "1" ] ;;
  esac
}

echo "[entrypoint] applying migrations to ${DATA_DIR:-/data}"
node scripts/migrate.mjs

# Idempotent: creates the admin, the workstream, the disclaimer library and the
# template registry on a fresh volume, and is a no-op afterwards. Without this a
# newly deployed container has no users and nobody can sign in.
# SEED_ON_START=seed-disabled skips it.
if flag_on "${SEED_ON_START:-}" 1; then
  echo "[entrypoint] bootstrapping"
  node dist/seed.mjs
fi

echo "[entrypoint] starting server on port ${PORT:-3000}"
exec node server.js
