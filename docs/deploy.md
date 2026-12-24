# Daelder zelf draaien

Daelder draait op je eigen computer of server in Docker (Docker Desktop, OrbStack of Docker Engine). De app luistert
alleen op `127.0.0.1`. Er zijn twee manieren:

| | Kant-en-klaar image | Zelf bouwen |
|---|---|---|
| Voor wie | Je wilt Daelder gebruiken | Je werkt aan de code, of vertrouwt alleen je eigen build |
| Nodig | Docker | Docker, de broncode en `pnpm` |
| Bestand | [deploy/docker-compose.yml](../deploy/docker-compose.yml) met `.env` | [docker-compose.prod.yml](../docker-compose.prod.yml) met `.env.prod` |
| Commando's | `docker compose <args>` | `pnpm prod <args>` |

## Kant-en-klaar image

Met één commando:

```bash
curl -fsSL https://raw.githubusercontent.com/JelmerIJff/daelder/main/install.sh | sh
```

[install.sh](../install.sh) maakt de map `daelder`, vraagt je e-mailadres en naam, maakt de wachtwoorden, start de app en
toont de link voor je passkey. Het overschrijft niets; bovenin het script staan de instellingen, zoals een andere poort.
Met de hand komt het op hetzelfde neer:

```bash
mkdir -p daelder/backups && cd daelder
curl -fsSLO https://raw.githubusercontent.com/JelmerIJff/daelder/main/deploy/docker-compose.yml
[ -s .env ] || docker run --rm ghcr.io/jelmerijff/daelder init > .env
docker compose up -d
docker compose exec app daelder create-user --email jij@example.nl --name "Jouw Naam"
```

`init` maakt willekeurige wachtwoorden en schrijft ze naar `.env`. De database wordt met die wachtwoorden aangemaakt:
bewaar het bestand, ook bij je backups, en maak het niet opnieuw. Open de link van de laatste opdracht en registreer een
passkey. De app staat op http://localhost:3100. Een andere poort: `init http://localhost:3200`, of
`DAELDER_URL=http://localhost:3200` bij het script.

- **Bijwerken:** `docker compose pull && docker compose up -d`. Met `DAELDER_VERSION=0.2.0` in `.env` blijf je op één versie.
- **Op Linux** moet de map `backups` schrijfbaar zijn voor gebruiker 1000. Maakte Docker de map aan, dan is hij van root en
  meldt `docker compose logs backup` dat; los het op met `sudo chown 1000 backups`.
- **De rest van deze pagina** geldt ook voor deze manier: lees `docker compose` waar `pnpm prod` staat, `.env` in plaats van
  `.env.prod`, en `daelder-selfhost_pgdata` in plaats van `frugalbird-prod_pgdata`.

### Geïnstalleerd als Frugalbird

Daelder heette tot en met versie 0.1.0 Frugalbird. Laat je map, `docker-compose.yml` en `.env` zoals ze zijn en werk bij met
`docker compose pull && docker compose up -d`. Het oude image `ghcr.io/jelmerijff/frugalbird` krijgt dezelfde versies en het
commando `frugalbird` blijft werken. Vervang je Compose-bestand niet door het nieuwe: dat hoort bij een nieuwe, lege database.
In zo'n installatie heten de instellingen `FRUGALBIRD_...` en de volumes `frugalbird-selfhost_...`.

De databaserollen, de database en het project `frugalbird-prod` hieronder houden de oude naam (B72 in
[beslissingen.md](beslissingen.md)).

### Vanaf andere apparaten

Passkeys werken alleen op `localhost` of via HTTPS, dus niet op `http://192.168.x.x`. Zet een reverse proxy met HTTPS op
dezelfde computer die doorstuurt naar `127.0.0.1:3100`, en maak `.env` met het adres dat je in de browser opent:

```bash
[ -s .env ] || docker run --rm ghcr.io/jelmerijff/daelder init https://boeken.example.nl > .env
```

De proxy moet de oorspronkelijke `Host` doorgeven. Caddy doet dat vanzelf:

```
boeken.example.nl {
  reverse_proxy 127.0.0.1:3100
}
```

Verander je het adres later (`APP_URL`), dan werken je passkeys niet meer. Draai dan `create-user` opnieuw met hetzelfde
e-mailadres en zonder `--administration`; je krijgt een nieuwe registratielink voor dezelfde gebruiker.

Houd de app bij voorkeur binnen je eigen netwerk of VPN. Inloggen, opslaan en de MCP-metadata zijn achter Caddy
geprobeerd, maar de app is niet beoordeeld op gebruik op het open internet.

## Zelf bouwen

| Wat | Waar |
|---|---|
| App | http://localhost:3100 (poort instelbaar) |
| Compose-project | `frugalbird-prod` in [docker-compose.prod.yml](../docker-compose.prod.yml): `db`, `app`, `backup` |
| Database | Postgres 18 in volume `frugalbird-prod_pgdata` (niet bereikbaar van buiten Docker) |
| Documenten | volume `frugalbird-prod_storage` (`/data/storage` in de container) |
| Backups | map `./backups` in de repo, of `DAELDER_BACKUP_DIR` |

De ontwikkelomgeving (`docker compose up -d`, Postgres op 5433, `pnpm dev` op 3000) staat
hier los van: andere volumes, andere wachtwoorden en een andere poort.

`pnpm prod <args>` is een afkorting voor
`docker compose -f docker-compose.prod.yml --env-file .env.prod <args>`.

### Eerste keer

```bash
scripts/init-prod-env.sh
```

Dit schrijft `.env.prod` met willekeurige wachtwoorden voor de vijf databaserollen en een
`BETTER_AUTH_SECRET`. Een andere poort: `scripts/init-prod-env.sh 3200`. Vul eventueel
`ANTHROPIC_API_KEY` in voor het uitlezen van bonnen. `.env.prod` staat in `.gitignore`.

```bash
pnpm prod up -d --build
```

Bij elke start maakt de app eerst de rollen en de database aan (als die er nog niet zijn) en
draait dan de migraties onder de owner-rol. Daarna start de server. `pnpm prod ps` toont
`healthy` zodra `/api/health` antwoordt.

#### Eerste gebruiker en administratie

```bash
pnpm prod exec app daelder create-user --email jij@example.nl --name "Jouw Naam"
```

Open de link die het script geeft (24 uur geldig, eenmalig) en registreer een passkey. De
passkey hoort bij `localhost`, dus inloggen gaat in een browser op dezelfde computer.

### Bijwerken

```bash
git pull
pnpm prod up -d --build
```

Nieuwe migraties draaien bij het starten van de app.

## Stoppen en logs

```bash
pnpm prod logs -f app
pnpm prod stop
```

Gebruik nooit `pnpm prod down -v`: `-v` verwijdert de database- en documentvolumes.

## Databaserollen

| Rol | Gebruikt door | In de serveromgeving |
|---|---|---|
| `postgres` (superuser) | aanmaken van rollen en database bij de start | nee |
| `frugalbird_owner` | migraties, `create-user`, `restore`, `reopen` | nee |
| `frugalbird_app` | de app (RLS, geen BYPASSRLS, geen eigenaar) | ja |
| `frugalbird_auth` | Better Auth, alleen schema `auth` | ja |
| `frugalbird_backup` | `pg_dump` (alleen lezen, BYPASSRLS) | nee |

Het startscript haalt de superuser-, owner- en backup-URL uit de omgeving voordat de server
start. De server weigert te starten als de app-rol superuser is, BYPASSRLS heeft of eigenaar
is van een tabel.

## Environment-variabelen (`.env.prod`)

| Variabele | Betekenis |
|---|---|
| `DAELDER_PORT` | poort op localhost (standaard 3100) |
| `APP_URL` | `http://localhost:<poort>`; moet bij de poort passen (passkeys, OAuth) |
| `POSTGRES_PASSWORD` | wachtwoord van de superuser in de `db`-container |
| `DATABASE_SUPERUSER_URL`, `DATABASE_OWNER_URL`, `DATABASE_APP_URL`, `DATABASE_AUTH_URL`, `DATABASE_BACKUP_URL` | de vijf rollen; host `db` |
| `BETTER_AUTH_SECRET` | sessies en tokens; wijzigen logt iedereen uit |
| `BACKUP_EVERY_HOURS` | interval van de backupservice (standaard 24) |
| `BACKUP_KEEP` | aantal backups dat blijft staan (standaard 30) |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | bon-extractie (optioneel) |
| `DAELDER_BACKUP_DIR` | backupmap op de computer (standaard `./backups`) |
| `DAELDER_ENV_FILE` | ander env-bestand voor de containers (standaard `.env.prod`) |

In het image zijn al gezet: `STORAGE_DRIVER=local`, `STORAGE_DIR=/data/storage`,
`BACKUP_DIR=/backups`, `PORT=3000` en `INTERNAL_APP_URL=http://127.0.0.1:3000` (het adres waarop de
app zichzelf bereikt voor de tokencontrole van MCP; `APP_URL` werkt binnen de container niet).

## Backups

De service `backup` maakt een backup bij de start en daarna elke `BACKUP_EVERY_HOURS` uur. Hij
houdt de nieuwste `BACKUP_KEEP` backups. Een backup is een map
`daelder-<datum>T<tijd>Z` (vóór versie 0.2.0 `frugalbird-<datum>T<tijd>Z`) met:

- `database.dump`: `pg_dump --format=custom` onder de backup-rol;
- `documents/adm/...`: alle documenten uit de opslag, gecontroleerd op sha256;
- `manifest.json`: datum en sha256 van de dump en van elk document, en onder `missing` de documenten die ontbreken.

Een document dat niet te lezen is of niet bij zijn sha256 past, houdt de backup niet tegen: de rest wordt
bewaard en het logboek noemt het document (`pnpm prod logs backup`). Zet het bestand terug in de opslag,
bijvoorbeeld uit een oudere backup. De nieuwste backup waarin alle documenten zitten, blijft altijd staan.

Dump en documentenlijst komen uit één snapshot. Een backup die halverwege stopt, krijgt nooit
zijn definitieve naam. Zet `DAELDER_BACKUP_DIR` op een map die je systeembackup of een
cloudschijf meeneemt, zodat de backups niet alleen op dezelfde schijf staan.

Een backup met de hand:

```bash
pnpm prod exec backup daelder backup
```

### Een backup controleren zonder de echte database te raken

```bash
pnpm prod exec app daelder restore --from /backups/daelder-2026-11-18T22-51-04Z --database daelder_restore_check --storage-dir /tmp/restore-check
```

```bash
pnpm prod exec db dropdb -U postgres daelder_restore_check
```

### Terugzetten na verlies van de database

Restore werkt alleen in een lege database en weigert anders. Pas dit alleen toe als de
database echt weg is. Zet eerst een kopie van de backupmap apart.

```bash
pnpm prod stop app backup
```

Als het volume `frugalbird-prod_pgdata` nog een kapotte database bevat, moet dat eerst weg, alleen na een
gecontroleerde backup. Verwijder eerst de containers die het gebruiken, anders weigert Docker:

```bash
pnpm prod rm --stop --force db
```

```bash
docker volume rm frugalbird-prod_pgdata
```

Daarna:

```bash
pnpm prod up -d db
```

```bash
pnpm prod run --rm app restore --from /backups/<naam>
```

```bash
pnpm prod up -d
```

`restore` maakt de rollen en de database aan, laadt de dump als owner (de rechten van de andere
rollen komen uit de dump), controleert elk bestand op sha256 en zet de documenten terug. De documenten
gaan eerst en de database als laatste. Stopt het halverwege, los dan de oorzaak op en voer `restore` opnieuw uit.

## Een afgesloten periode heropenen

Alleen als een correctie niet in een open periode kan, bijvoorbeeld een vergeten bankbestand van een
afgesloten jaar. Een geïmporteerd jaar en een kwartaal waarvan de aangifte is ingediend, blijven dicht.
De regels staan in [beslissingen.md](beslissingen.md) (B65-B68).

Kijk eerst wat er zou gebeuren. Dit wijzigt niets. Laat je `--administration` weg, dan toont het script de
id's van je administraties.

```bash
pnpm prod exec app daelder reopen --administration <id> --year 2026 --email jij@example.nl --reason "Bankbestand december vergeten"
```

Maak een backup (die mag hooguit een uur oud zijn) en voer dezelfde opdracht uit met `--confirm`.

```bash
pnpm prod exec backup daelder backup
```

```bash
pnpm prod exec app daelder reopen --administration <id> --year 2026 --email jij@example.nl --reason "Bankbestand december vergeten" --confirm
```

Voor een btw-kwartaal: `--quarter 2027-Q1` in plaats van `--year`, met `--not-filed` als bevestiging dat de
aangifte niet is ingediend. Boek daarna de correctie en sluit de periode opnieuw af onder Rapporten, Periodes.

Voor een Belgische administratie met maandaangifte: `--month 2027-01` in plaats van `--quarter`, ook met `--not-filed`.
Een Belgische administratie met kwartaalaangifte gebruikt `--quarter`, net als een Nederlandse.

## MCP-server

Het endpoint is `http://localhost:3100/mcp` (OAuth via Better Auth). Claude Code op dezelfde computer
kan het direct gebruiken:

```bash
claude mcp add --transport http daelder http://localhost:3100/mcp
```

Connectors in claude.ai en de Claude-apps worden vanaf de servers van Anthropic aangeroepen en
kunnen `localhost` niet bereiken. Daarvoor is een publiek HTTPS-adres nodig, en daarop is de app niet beoordeeld.

## Image

[Dockerfile](../Dockerfile): Next.js `output: 'standalone'`, Chromium (headless shell) voor de
pdf's, de Postgres 18-client voor `pg_dump` en `pg_restore`, en de gebundelde scripts in
`/app/ops`. Commando's in de container: `daelder init | serve | migrate | create-user | backup | restore | reopen`.
`fixtures/`, `tests/` en `.env*` gaan niet mee in de build-context (`.dockerignore`).

### Een versie uitbrengen

Een tag `v1.2.3` start [release.yml](../.github/workflows/release.yml). Die bouwt het image voor amd64 en arm64 en zet het
op `ghcr.io/jelmerijff/daelder` als `1.2.3`, `1.2` en `latest`, en ook op `ghcr.io/jelmerijff/frugalbird` voor bestaande installaties. Na de allereerste keer moet het package op GitHub
eenmalig op openbaar worden gezet.
