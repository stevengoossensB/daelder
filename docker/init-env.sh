#!/bin/sh
# Prints an environment file with fresh random passwords and secrets.
# Usage: init-env.sh [url]   (default http://localhost:3100; elsewhere than localhost it must be https)
set -eu
url="${1:-http://localhost:3100}"
url="${url%/}"
port=3100
case "$url" in
  http://localhost:*) port="${url#http://localhost:}" ;;
  https://*) ;;
  *) echo "The address must be http://localhost:<port> or https://<name>: passkeys do not work on other addresses." >&2; exit 64 ;;
esac
secret() { openssl rand -hex 24; }
pg=$(secret); owner=$(secret); app=$(secret); auth=$(secret); backup=$(secret); session=$(openssl rand -hex 32)
cat <<ENV
# Generated for Daelder. Never commit or share this file.
# The address you open in the browser. Passkeys belong to it: change it and you register them again.
APP_URL=$url
DAELDER_PORT=$port
# The database is created with these passwords: do not change them afterwards.
POSTGRES_PASSWORD=$pg
DATABASE_SUPERUSER_URL=postgres://postgres:$pg@db:5432/postgres
DATABASE_OWNER_URL=postgres://frugalbird_owner:$owner@db:5432/frugalbird
DATABASE_APP_URL=postgres://frugalbird_app:$app@db:5432/frugalbird
DATABASE_AUTH_URL=postgres://frugalbird_auth:$auth@db:5432/frugalbird
DATABASE_BACKUP_URL=postgres://frugalbird_backup:$backup@db:5432/frugalbird
BETTER_AUTH_SECRET=$session
# Is there a reverse proxy in front? Name its address here (or "gateway" for a proxy on this computer), so that
# visitors are told apart. See docs/deploy.md.
#TRUSTED_PROXIES=gateway
BACKUP_KEEP=30
BACKUP_EVERY_HOURS=24
# Encrypt the backups for this public key, and remove every backup after this many days. See docs/deploy.md.
#BACKUP_ENCRYPT_TO=age1...
#BACKUP_MAX_DAYS=30
# Reading receipts with AI (optional): each uploaded PDF or photo is then sent to this provider.
# Without a key the app reads e-invoices (UBL) and PDFs with text itself, and you fill in photos yourself.
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
ENV
