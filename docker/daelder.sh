#!/bin/sh
# Entrypoint and command line of the image: `daelder <command> [args]`.
set -eu
cmd="${1:-serve}"
[ $# -gt 0 ] && shift
case "$cmd" in
  serve)
    node /app/ops/docker-start.mjs
    # The server only needs the app and auth roles: drop the others from its environment.
    unset DATABASE_SUPERUSER_URL DATABASE_OWNER_URL DATABASE_BACKUP_URL POSTGRES_PASSWORD DATABASE_MANAGEMENT_URL MANAGEMENT_KEY
    exec node /app/server.js
    ;;
  management)
    # The other way round: the management link gets its own role and key, and nothing of the app.
    unset DATABASE_SUPERUSER_URL DATABASE_OWNER_URL DATABASE_APP_URL DATABASE_AUTH_URL DATABASE_BACKUP_URL POSTGRES_PASSWORD BETTER_AUTH_SECRET ANTHROPIC_API_KEY OPENAI_API_KEY
    exec node /app/ops/management.mjs
    ;;
  migrate) exec node /app/ops/docker-start.mjs ;;
  init) exec sh /app/ops/init-env.sh "$@" ;;
  create-user) exec node /app/ops/create-user.mjs "$@" ;;
  backup) exec node /app/ops/backup.mjs "$@" ;;
  restore) exec node /app/ops/restore.mjs "$@" ;;
  backup-key) exec node /app/ops/backup-key.mjs "$@" ;;
  decrypt-backup) exec node /app/ops/decrypt-backup.mjs "$@" ;;
  reopen) exec node /app/ops/reopen.mjs "$@" ;;
  read-only) exec node /app/ops/read-only.mjs "$@" ;;
  delete-administration) exec node /app/ops/delete-administration.mjs "$@" ;;
  *)
    echo "Unknown command: $cmd (init, serve, migrate, create-user, backup, restore, backup-key, decrypt-backup, reopen, read-only, delete-administration, management)" >&2
    exit 64
    ;;
esac
