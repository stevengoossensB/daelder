#!/bin/bash
# The Expert/M converter (docs/expertm.md): runs in Microsoft's SQL Server image, without any network. It watches the
# exchange folder it shares with the app, restores each uploaded backup into a throwaway database, prints the
# bookkeeping as JSON records with export.sql, and removes the backup. Nothing of the dossier stays behind.
#   <id>.bak     from the app: a complete backup (written under another name first)
#   <id>.ndjson  to the app: the records
#   <id>.error   to the app: one word that says what went wrong
#   ready        touched every round, so that the app knows that the converter runs
set -u
exchange="${EXPERTM_EXCHANGE:-/exchange}"
here="$(cd "$(dirname "$0")" && pwd)"
if [ "${ACCEPT_EULA:-N}" != "Y" ]; then
  echo "This service runs Microsoft SQL Server Express. Read its licence (https://go.microsoft.com/fwlink/?LinkId=746388) and set EXPERTM_ACCEPT_EULA=Y to accept it." >&2
  exit 64
fi
work=/var/opt/mssql/expertm
mkdir -p "$work" || exit 1
umask 022
# Nobody can reach this server, and nobody needs the password: it only lives as long as the container.
MSSQL_SA_PASSWORD="A1-$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
export MSSQL_SA_PASSWORD MSSQL_PID="${MSSQL_PID:-Express}"
export SQLCMDPASSWORD="$MSSQL_SA_PASSWORD"
/opt/mssql/bin/sqlservr >"$work/server.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null; rm -f "$exchange/ready"; exit 0' TERM INT
sql() { /opt/mssql-tools18/bin/sqlcmd -C -b -r1 -S 127.0.0.1 -U sa "$@"; }

for _ in $(seq 60); do
  sql -l 2 -Q 'SELECT 1' >/dev/null 2>&1 && break
  kill -0 "$server" 2>/dev/null || { cat "$work/server.log" >&2; exit 1; }
  sleep 1
done
sql -Q 'SELECT 1' >/dev/null || { cat "$work/server.log" >&2; exit 1; }
echo "The Expert/M converter is ready."

# Writes to a new name and then renames: the app never sees half a file.
answer() { # id, extension, file
  cp "$3" "$exchange/$1.$2.part" && chmod 666 "$exchange/$1.$2.part" && mv -f "$exchange/$1.$2.part" "$exchange/$1.$2"
}

convert() { # backup; prints the word for the app when it fails
  local bak="$1" log="$work/log" data log_name
  # Two names from the file go into the command below, so only plain names are taken.
  sql -y 0 -Q "SET NOCOUNT ON; RESTORE FILELISTONLY FROM DISK = N'$bak'" >/dev/null 2>"$log" || { grep -q 'Msg 3169' "$log" && echo version || echo backup; return 1; }
  sql -h -1 -W -s '|' -Q "SET NOCOUNT ON; RESTORE FILELISTONLY FROM DISK = N'$bak'" >"$work/files" 2>"$log" || { echo backup; return 1; }
  data=$(awk -F'|' '$3=="D"{print $1}' "$work/files")
  log_name=$(awk -F'|' '$3=="L"{print $1}' "$work/files")
  [[ "$data" =~ ^[A-Za-z0-9_\ .-]+$ && "$log_name" =~ ^[A-Za-z0-9_\ .-]+$ ]] || { echo structure; return 1; }
  sql -Q "RESTORE DATABASE [expertm_dossier] FROM DISK = N'$bak' WITH REPLACE, RECOVERY, MOVE N'$data' TO N'$work/dossier.mdf', MOVE N'$log_name' TO N'$work/dossier.ldf'" >"$log" 2>&1 || {
    grep -q 'Msg 3169' "$log" && echo version || { grep -Eq 'Msg (1827|3257)' "$log" && echo size || echo backup; }
    return 1
  }
  sql -d expertm_dossier -y 0 -f o:65001 -i "$here/export.sql" -o "$work/out" 2>"$log" || {
    # The names of missing columns, for whoever maintains the converter; no bookkeeping data.
    grep -hEo '(STRUCTURE|LINES|CENTS).*' "$log" "$work/out" 2>/dev/null | head -1 >&2
    grep -hq CENTS "$log" "$work/out" 2>/dev/null && echo cents || echo structure
    return 1
  }
}

while kill -0 "$server" 2>/dev/null; do
  touch "$exchange/ready" 2>/dev/null
  for f in "$exchange"/*.bak; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    id="$(basename "$f" .bak)"
    [[ "$id" =~ ^[0-9a-f-]{36}\.[0-9a-f-]{36}$ ]] || { rm -f "$f"; continue; }
    ( while :; do touch "$exchange/ready"; sleep 3; done ) & beat=$!
    if cp "$f" "$work/in.bak"; then
      if word=$(convert "$work/in.bak"); then answer "$id" ndjson "$work/out" && echo "Converted a dossier."
      else echo "$word" >"$work/word"; answer "$id" error "$work/word"; echo "Could not convert a dossier: $word"; fi
    else
      echo space >"$work/word"; answer "$id" error "$work/word"
    fi
    sql -Q "IF DB_ID('expertm_dossier') IS NOT NULL BEGIN ALTER DATABASE [expertm_dossier] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [expertm_dossier]; END" >/dev/null 2>&1
    rm -f "$f" "$work/in.bak" "$work/out" "$work/files" "$work/word" "$work/log" "$work"/dossier.*
    kill "$beat" 2>/dev/null; wait "$beat" 2>/dev/null
  done
  sleep 1 &
  wait $!
done
cat "$work/server.log" >&2
exit 1
