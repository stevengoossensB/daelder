#!/bin/sh
# Entrypoint and command line of the image: `dossio <command> [args]`.
set -eu
cmd="${1:-serve}"
[ $# -gt 0 ] && shift
case "$cmd" in
  serve)
    node /app/ops/docker-start.mjs
    # The server only needs the app and auth roles: drop the others from its environment.
    unset DATABASE_SUPERUSER_URL DATABASE_OWNER_URL DATABASE_BACKUP_URL POSTGRES_PASSWORD
    exec node /app/server.js
    ;;
  migrate) exec node /app/ops/docker-start.mjs ;;
  init) exec sh /app/ops/init-env.sh "$@" ;;
  create-user) exec node /app/ops/create-user.mjs "$@" ;;
  backup) exec node /app/ops/backup.mjs "$@" ;;
  restore) exec node /app/ops/restore.mjs "$@" ;;
  reopen) exec node /app/ops/reopen.mjs "$@" ;;
  *)
    echo "Unknown command: $cmd (init, serve, migrate, create-user, backup, restore, reopen)" >&2
    exit 64
    ;;
esac
