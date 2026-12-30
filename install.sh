#!/bin/sh
# Installs Daelder with Docker Compose, from the published image:
#
#   curl -fsSL https://raw.githubusercontent.com/JelmerIJff/daelder/main/install.sh | sh
#
# Makes a folder `daelder` in the current folder with docker-compose.yml, .env (random passwords)
# and backups/, starts the app and creates your user. It never overwrites or deletes anything: run it
# again and it only starts what is there. Optional settings, placed before `sh`:
#
#   DAELDER_DIR=~/books                   another folder
#   DAELDER_DOMAIN=books.example.com      on the internet with HTTPS: also starts Caddy, on ports 80 and 443
#   DAELDER_URL=http://localhost:3200     another port, or https://... behind your own reverse proxy
#   DAELDER_PORT=3200                     with https: another port on this computer than 3100
#   DAELDER_VERSION=0.6.3                 stay on one version
#   DAELDER_EMAIL=... DAELDER_NAME=...    do not ask for them
set -eu

say() { printf '%s\n' "$*"; }
fail() { printf '\nError: %s\n' "$*" >&2; exit 1; }

# Asks on the terminal, because stdin is this script when it is piped into sh.
ask() {
  # In a subshell: a failed redirection of `:` would end the whole script.
  (: < /dev/tty) 2> /dev/null || fail "There is no terminal to ask for $2. Set $3 and run this again."
  answer=''
  while [ -z "$answer" ]; do
    printf '%s: ' "$1" > /dev/tty
    IFS= read -r answer < /dev/tty || fail 'Stopped.'
  done
}

# Fails when something listens on port $1 (curl's exit code 7: nothing there).
port_free() {
  code=0
  curl -s -o /dev/null --max-time 5 "http://127.0.0.1:$1/" || code=$?
  [ "$code" = 7 ]
}

# On this computer only, or on a domain with HTTPS. Without a terminal: this computer.
choose_domain() {
  (: < /dev/tty) 2> /dev/null || return 0
  {
    printf '\nWhere do you want to use Daelder?\n'
    printf '  1. Only on this computer\n'
    printf '  2. From anywhere, on your own domain with HTTPS. The domain must already point to this computer,\n'
    printf '     and ports 80 and 443 must be open.\n'
    printf 'Choice [1]: '
  } > /dev/tty
  IFS= read -r choice < /dev/tty || fail 'Stopped.'
  case "$choice" in
    '' | 1) ;;
    2) ask 'Domain, for example books.example.com' 'your domain' DAELDER_DOMAIN; domain=$answer ;;
    *) fail 'Choose 1 or 2.' ;;
  esac
}

create_user_hint() {
  say "  cd \"$dir\""
  say "  docker compose exec app $command create-user --email you@example.com --name \"Your Name\""
}

main() {
  source=https://raw.githubusercontent.com/JelmerIJff/daelder/main
  image="ghcr.io/jelmerijff/daelder:${DAELDER_VERSION:-latest}"
  url="${DAELDER_URL:-http://localhost:3100}"
  url="${url%/}"
  domain="${DAELDER_DOMAIN:-}"
  [ -z "$domain" ] || [ -z "${DAELDER_URL:-}" ] || fail 'Set DAELDER_DOMAIN (Daelder takes care of HTTPS) or DAELDER_URL (you do), not both.'

  command -v curl > /dev/null || fail 'curl is not installed.'
  command -v docker > /dev/null || fail 'Docker is not installed. See https://docs.docker.com/get-started/get-docker/'
  docker info > /dev/null 2>&1 || fail 'Docker does not respond. Start Docker, or check that your user may use it (docker info).'
  docker compose version > /dev/null 2>&1 || fail 'Docker Compose is missing. See https://docs.docker.com/compose/install/'

  # Daelder was called Frugalbird first. Such an installation keeps its own folder, database and commands.
  if [ -z "${DAELDER_DIR:-}" ] && [ ! -s daelder/.env ] && docker volume inspect frugalbird-selfhost_pgdata > /dev/null 2>&1; then
    say 'Daelder is the new name of Frugalbird, and Frugalbird is installed on this computer already.'
    say 'There is nothing to install: your books stay where they are. To update, run this in the folder of that'
    say 'installation (usually called frugalbird):'
    say '  docker compose pull && docker compose up -d'
    say 'For a second, empty installation next to it, choose a folder and a port: DAELDER_DIR=daelder DAELDER_URL=http://localhost:3200'
    return
  fi

  mkdir -p "${DAELDER_DIR:-daelder}"
  cd "${DAELDER_DIR:-daelder}"
  dir=$(pwd)
  # Images from before the rename only know the command under its old name.
  command=daelder
  if grep -qs jelmerijff/frugalbird docker-compose.yml; then command=frugalbird; fi
  mkdir -p backups

  new=''
  if [ ! -s .env ]; then
    new=1
    # The database keeps the passwords it was made with, so a new .env does not fit an old database.
    project="${COMPOSE_PROJECT_NAME:-daelder-selfhost}"
    if docker volume inspect "${project}_pgdata" > /dev/null 2>&1; then
      fail "There is a Daelder database on this computer already, but no .env in $dir. Run this in the folder of that installation (DAELDER_DIR), or put its .env back."
    fi
    [ -n "$domain" ] || [ -n "${DAELDER_URL:-}" ] || choose_domain
    if [ -n "$domain" ]; then
      case "$domain" in
        *[!A-Za-z0-9.-]* | .* | -* | *..* | *.) fail "This is not a domain: $domain. Give only the name, for example books.example.com" ;;
        localhost | *.*[A-Za-z]*) ;;
        *) fail "This is not a domain: $domain. Passkeys and certificates need a name, for example books.example.com" ;;
      esac
      domain=$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]')
      url="https://$domain"
      # A compose file from before this choice existed has no Caddy.
      if [ -s docker-compose.yml ] && ! grep -q '^  caddy:' docker-compose.yml; then
        fail "The docker-compose.yml in $dir cannot do HTTPS yet. Move it away and run this again to get the new one."
      fi
      for p in 80 443; do port_free "$p" || fail "Port $p is in use, and HTTPS needs it. Is there a web server or proxy already? Then let that one forward to Daelder: DAELDER_URL=$url"; done
    fi
    case "$url" in
      http://localhost:*) port="${url#http://localhost:}"; other=DAELDER_URL=http://localhost:3200 ;;
      *) port="${DAELDER_PORT:-3100}"; other=DAELDER_PORT=3200 ;;
    esac
    case "$port" in *[!0-9]* | '') fail "This is not a port: $port" ;; esac
    port_free "$port" || fail "Port $port is in use. Choose another one, for example $other"
    say ''
    email="${DAELDER_EMAIL:-}"
    if [ -z "$email" ]; then
      say 'Your e-mail address only identifies your account. This installation sends no mail until you set it up.'
      ask 'E-mail address' 'your e-mail address' DAELDER_EMAIL
      email=$answer
    fi
    name="${DAELDER_NAME:-}"
    if [ -z "$name" ]; then
      ask 'Your name' 'your name' DAELDER_NAME
      name=$answer
    fi
  fi

  if [ ! -s docker-compose.yml ]; then
    say 'Downloading docker-compose.yml...'
    curl -fsSL -o docker-compose.yml.new "$source/deploy/docker-compose.yml" || fail 'Could not download docker-compose.yml.'
    mv docker-compose.yml.new docker-compose.yml
  fi

  if [ -n "$new" ]; then
    say 'Downloading the image, about 400 MB...'
    docker pull -q "$image" < /dev/null > /dev/null || fail "Could not download $image."
    # Through a second file: a run that stops halfway must not leave a broken .env.
    (umask 077; docker run --rm "$image" init "$url" < /dev/null > .env.new) || { rm -f .env.new; fail 'Could not make the .env file.'; }
    [ -z "${DAELDER_VERSION:-}" ] || printf 'DAELDER_VERSION=%s\n' "$DAELDER_VERSION" >> .env.new
    # The image may be older than this script: 0.2.0 and before were not made for the open internet.
    if [ -n "$domain" ] && ! grep -q TRUSTED_PROXIES .env.new; then
      rm -f .env.new
      fail "This version of Daelder cannot be used on a domain with DAELDER_DOMAIN yet: that needs 0.3.0 or later."
    fi
    if [ "$port" != 3100 ]; then
      (umask 077; sed "s/^DAELDER_PORT=.*/DAELDER_PORT=$port/" .env.new > .env.port)
      mv .env.port .env.new
    fi
    [ -z "$domain" ] || printf '# HTTPS with Caddy, see docker-compose.yml.\nCOMPOSE_PROFILES=https\nDAELDER_DOMAIN=%s\n' "$domain" >> .env.new
    mv .env.new .env
  fi

  say 'Starting Daelder...'
  docker compose up -d < /dev/null || fail "Daelder did not start. See what is wrong with: cd \"$dir\" && docker compose logs app db"

  # The containers run as user 1000. On Linux the folder belongs to whoever runs this.
  if ! docker compose exec -T app sh -c 'test -w /backups' < /dev/null; then
    if [ "$(id -u)" = 0 ]; then
      chown 1000 backups
    else
      say ''
      say 'No backups are made yet: the app may not write to the folder. Fix it with:'
      say "  sudo chown 1000 \"$dir/backups\""
    fi
  fi

  if [ -z "$new" ]; then
    say ''
    say "Daelder was installed in $dir already and is running. For a new sign-in link:"
    create_user_hint
    [ -z "$domain" ] || grep -qs '^DAELDER_DOMAIN=' .env || say 'Your settings are unchanged. How to add HTTPS to this installation is in docs/deploy.md.'
    return
  fi

  if ! link=$(docker compose exec -T app daelder create-user --email "$email" --name "$name" < /dev/null); then
    say 'The app runs, but your user was not created. Try again with:' >&2
    create_user_hint >&2
    exit 1
  fi

  say ''
  say 'Daelder runs. Open this link in your browser to register your passkey (valid for 24 hours, works once):'
  say ''
  say "  $(printf '%s\n' "$link" | grep -o 'http[^ ]*')"
  say ''
  say "After that you sign in on $url"
  [ -z "$domain" ] || say 'The certificate can take a minute. No page? Look in: docker compose logs caddy'
  case "$domain$url" in
    https://*) say 'Tell the app about your proxy: set TRUSTED_PROXIES in .env. How is in docs/deploy.md. Without it one visitor can block signing in for all.' ;;
  esac
  say "Installed in $dir. Keep a copy of .env and backups/ on another disk,"
  say 'and never run `docker compose down -v`: -v deletes your books.'
}

# In a function, so that a download that breaks off halfway runs nothing.
main
