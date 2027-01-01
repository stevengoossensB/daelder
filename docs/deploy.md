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
[ -s .env ] || (umask 077; docker run --rm ghcr.io/jelmerijff/daelder init > .env)
docker compose up -d
docker compose exec app daelder create-user --email jij@example.nl --name "Jouw Naam"
```

`init` maakt willekeurige wachtwoorden en schrijft ze naar `.env`. De database wordt met die wachtwoorden aangemaakt:
bewaar het bestand, ook bij je backups, en maak het niet opnieuw. Open de link van de laatste opdracht en registreer een
passkey. De app staat op http://localhost:3100. Een andere poort: `init http://localhost:3200`, of
`DAELDER_URL=http://localhost:3200` bij het script.

- **Bijwerken:** `docker compose pull && docker compose up -d`. Met `DAELDER_VERSION=0.6.3` in `.env` blijf je op één versie.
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

### Teruggaan naar de vorige versie

Vanaf versie 0.3.0 maakt de app vlak voor een databasewijziging zelf een backup in `backups/`, en alleen dan. Lukt dat niet,
dan gaat de update door en toont het dashboard een waarschuwing. De laatste backup van voor een wijziging blijft staan,
hoeveel nieuwere er ook zijn, tenzij je een [maximale leeftijd](#na-een-aantal-dagen-weg) hebt ingesteld. Zo ga je terug; alles wat je na de update hebt ingevoerd, ben je dan kwijt.

Zoek de backup van voor de update. In het `manifest.json` staat `beforeMigration`:

```bash
grep -l beforeMigration backups/*/manifest.json
```

Kopieer die map naar een andere schijf. Is hij [versleuteld](#backups-versleutelen), maak er dan eerst een leesbare kopie van: een oudere versie kan
hem niet openen. Zet daarna in `.env` de versie die je had, bijvoorbeeld `DAELDER_VERSION=0.2.0`
(`FRUGALBIRD_VERSION=0.1.0` bij een installatie als Frugalbird). Volg dan
[Terugzetten na verlies van de database](#terugzetten-na-verlies-van-de-database) met die backup. Een oudere versie op een nieuwere
database zetten zonder de backup terug te zetten kan niet.

Veranderde de update niets aan de database, zoals van 0.6.0 naar 0.6.1, dan is er geen backup van vlak voor de update. Zet dan alleen
`DAELDER_VERSION` op de vorige versie en start opnieuw; je bent dan niets kwijt.

Kreeg de database er wel Belgische wijzigingen bij, dan verandert ze ook als er voor Nederland niets nieuws is. Dan is er wel een backup van vlak
voor de update, en ga je terug zoals hierboven.

### Vanaf andere apparaten en op internet

Passkeys werken alleen op `localhost` of via HTTPS, dus niet op `http://192.168.x.x`. Gebruik op internet versie 0.3.0 of
nieuwer: eerdere versies zijn daar niet voor gemaakt. Lees eerst [wat je zelf moet doen](#wat-je-zelf-moet-doen).

**Met de ingebouwde Caddy (nieuwe installatie).** Het domein moet al naar je server wijzen en poort 80 en 443 moeten open
staan. Het certificaat komt vanzelf en wordt vanzelf verlengd.

```bash
curl -fsSL https://raw.githubusercontent.com/JelmerIJff/daelder/main/install.sh | DAELDER_DOMAIN=boeken.example.nl sh
```

Zonder `DAELDER_DOMAIN` vraagt het script of je de app alleen op deze computer of op een domein wilt gebruiken.

**Met de ingebouwde Caddy (bestaande installatie).** Zet in `.env`:

```
APP_URL=https://boeken.example.nl
COMPOSE_PROFILES=https
DAELDER_DOMAIN=boeken.example.nl
```

Haal het nieuwe [docker-compose.yml](../deploy/docker-compose.yml) op en start met `docker compose up -d`. Heb je Daelder als
Frugalbird geïnstalleerd, houd dan je eigen Compose-bestand en neem alleen `caddy`, de twee volumes `caddy_...` en
`TRUSTED_PROXIES` over. Je adres verandert, dus je passkeys werken niet meer: zie hieronder.

**Met je eigen reverse proxy.** Laat hem doorsturen naar `127.0.0.1:3100` en maak `.env` met het adres dat je in de browser
opent:

```bash
[ -s .env ] || (umask 077; docker run --rm ghcr.io/jelmerijff/daelder init https://boeken.example.nl > .env)
```

De proxy moet de oorspronkelijke `Host` doorgeven en het adres van de bezoeker achteraan `X-Forwarded-For` zetten. Caddy doet
dat vanzelf:

```
boeken.example.nl {
  reverse_proxy 127.0.0.1:3100
}
```

nginx doet het niet vanzelf: zonder deze regels geeft hij een `X-Forwarded-For` van de bezoeker ongewijzigd door, en kan die
zich als elk adres voordoen.

```
location / {
  proxy_pass http://127.0.0.1:3100;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  client_max_body_size 25m;
}
```

Vertel de app daarna in `.env` welke proxy hij mag geloven, en voer `docker compose up -d` uit:

| De proxy draait | `TRUSTED_PROXIES` |
|---|---|
| op dezelfde computer, buiten Docker | `gateway` |
| als container in hetzelfde netwerk | de naam van de container, bijvoorbeeld `caddy` |
| op een andere computer | zijn IP-adres, of een reeks als `10.0.0.0/24` |

Meer dan één mag, gescheiden door een komma. Zonder deze instelling werkt alles, maar lijken alle bezoekers van één adres te
komen: ze delen dan de limieten hieronder, en één bezoeker die heel veel verzoeken stuurt kan het inloggen voor iedereen
blokkeren. Stel dit dus in voordat je het adres aan anderen geeft. Het dashboard zegt welke waarde je nodig hebt. Zet er nooit een adres in dat geen
proxy van jou is: die kan zich dan als iedere bezoeker voordoen.

**Een ander adres.** Verander je `APP_URL`, dan werken je passkeys en MCP-koppelingen niet meer. Draai `create-user` opnieuw met
hetzelfde e-mailadres en zonder `--administration`; je krijgt een nieuwe registratielink voor dezelfde gebruiker.

#### Wat de app doet

- Inloggen kan met een passkey, en als je [mail instelt](#mail-instellen) ook met e-mailadres en wachtwoord. Een nieuwe gebruiker
  komt binnen met een uitnodiging van de eigenaar, of je maakt hem op de server. Er is geen openbare aanmelding.
- Een sessie duurt hooguit 7 dagen. Voor het toevoegen of verwijderen van een passkey moet je opnieuw inloggen als je
  langer dan 10 minuten geleden inlogde, en ook als je een app via MCP koppelt. Onder **Mijn toegang** zie je je passkeys, wachtwoord, sessies en gekoppelde apps en trek je ze in.
- Er zijn limieten per bezoeker of gebruiker op inloggen, codes, herstellen, registratielinks, `/mcp`, uploaden en het uitlezen van bonnen
  (300 per uur en 1000 per dag per administratie). Ze staan in het geheugen en beginnen na een herstart opnieuw.
- Elk antwoord heeft beveiligingsheaders. Met https hoort daar HSTS bij: browsers openen dit adres dan een jaar lang alleen via
  https. Subdomeinen vallen er niet onder.

#### Mail instellen

Dit hoeft niet. Zonder mail kent Daelder alleen passkeys, stuur je uitnodigingen zelf door, en maak je met `create-user` een nieuwe
link voor wie zijn passkey kwijt is. Met mail kan iedereen:

- ook een wachtwoord kiezen, met op een nieuw apparaat een code uit de mail;
- zelf de toegang herstellen met **Lukt inloggen niet?** op de inlogpagina;
- een uitnodiging per mail krijgen, hooguit drie per administratie per dag.

Zet in `.env` de gegevens van je mailprovider, en voer `docker compose up -d` uit:

```
SMTP_URL=smtp://gebruiker:wachtwoord@smtp.example.nl:587
MAIL_FROM=Daelder <daelder@example.nl>
```

Gebruik `smtps://` voor poort 465. Daelder verstuurt nooit zonder TLS. Staan er tekens als `@`, `/` of `:` in het wachtwoord, schrijf ze dan
als `%40`, `%2F` en `%3A`. Vul beide in: met maar een van de twee start de app niet. Gebruik een afzender waarvoor je domein SPF en DKIM
heeft, anders belandt een code in de spam.

**Bedenk vooraf:** wie bij een mailbox kan, kan daarna bij de boekhouding. Dat geldt ook voor wie nu alleen een passkey heeft, want
herstellen kan dan voor iedereen. In deze mails staat nooit iets uit de boekhouding zelf, behalve de naam van een administratie.

Haal je de instellingen weer weg, dan werken wachtwoorden niet meer. Maak eerst zelf een passkey.

#### Facturen via Peppol (België)

Alleen voor een Belgische administratie. Een eigenaar koppelt zijn account bij Peppyrus in de app: **Instellingen**, **Peppol**. Er is geen
instelling op de server nodig, maar de app moet `api.peppyrus.be` kunnen bereiken (en `api.test.peppyrus.be` voor de testomgeving). Ze
vraagt elk uur zelf naar nieuwe facturen, dus er hoeft niets van buitenaf bij de app te kunnen. Staat de computer uit, dan haalt ze de
facturen op als ze weer draait. Verander je `BETTER_AUTH_SECRET`, vul de sleutel dan opnieuw in (BE67).

#### Btw-nummers nakijken (VIES)

Er is geen instelling nodig. De app moet `ec.europa.eu` kunnen bereiken; lukt dat niet, dan zegt ze dat het nummer niet is nagekeken en gaat het
werk door. Alleen het btw-nummer van het contact wordt verstuurd.

#### Facturen mailen

Is mail ingesteld, dan staat bij een definitieve factuur de knop **Mailen**. De app mailt nooit een factuur vanzelf. Wil je dit niet, zet dan
`INVOICE_MAILS_PER_DAY=0` in `.env`.

Facturen gaan langs `SMTP_URL`, met het adres uit `MAIL_FROM` en de naam van het bedrijf als afzender. Antwoorden gaan naar het e-mailadres van het bedrijf.
Een mail die niet kan worden bezorgd, komt terug op het adres uit `MAIL_FROM`. Lees die mailbox dus, want de app ziet dat niet.

**Houden mensen die je niet kent hun boekhouding op jouw server bij?** Stel dan een eigen afzender in. Iedere eigenaar kiest zelf de bedrijfsnaam en de tekst
van zijn mails. Zonder eigen afzender komen die van hetzelfde adres als de mails met inlogcodes, en dat is te misbruiken voor phishing.

Met een eigen mailserver of afzender raken teruggekomen facturen ook de mails met inlogcodes niet:

```
INVOICE_SMTP_URL=smtp://gebruiker:wachtwoord@smtp.example.nl:587
INVOICE_MAIL_FROM=facturen@example.nl
```

Vul ook deze twee samen in. Vul je alleen deze in en niet `SMTP_URL`, dan kun je facturen mailen terwijl inloggen alleen met een passkey blijft gaan.

Per administratie gaan er hooguit 50 facturen per 24 uur uit. Een ander aantal zet je met `INVOICE_MAILS_PER_DAY`. Facturen gaan alleen weg over TLS en met een
geldig certificaat van de mailserver, ook als het adres `?tls.rejectUnauthorized=false` bevat. De opties `service`, `proxy` en `authMethod` in dat adres werken niet voor facturen.

#### Een eigen mailaccount per administratie

Een eigenaar kan in de app zelf een account koppelen: **Instellingen**, **E-mail**. Facturen van die administratie gaan dan via dat account
in plaats van via de server hierboven. Mails over inloggen en uitnodigingen blijven via `SMTP_URL` gaan. De aanmelding staat versleuteld in de
database met `BETTER_AUTH_SECRET`; verandert dat geheim, dan koppelt de eigenaar het account opnieuw (BE68).

**Office 365.** Registreer de app één keer bij Microsoft. Je hebt daarvoor een account nodig dat apps mag registreren.

1. Open [Microsoft Entra](https://entra.microsoft.com/) en ga naar **App-registraties**, **Nieuwe registratie**. Kies accounts in alleen deze
   organisatie.
2. Kies bij **Omleidings-URI** voor **Web** en vul je adres in met `/instellingen/e-mail/microsoft` erachter, bijvoorbeeld
   `https://boeken.example.be/instellingen/e-mail/microsoft`. Het moet precies gelijk zijn aan `APP_URL` met dat stuk erachter. Een adres dat alleen in
   je eigen netwerk werkt mag ook, want alleen je browser gaat erheen. Microsoft eist `https`, behalve op `http://localhost`.
3. Voeg bij **API-machtigingen**, **Microsoft Graph**, **Gedelegeerde machtigingen** toe: `User.Read`, `Mail.Send` en `Mail.Send.Shared`. Wil je ook
   een mailbox kiezen voor inkoopfacturen, voeg dan `Mail.ReadWrite` en `Mail.ReadWrite.Shared` toe. Klik op **Beheerderstoestemming verlenen**: veel
   organisaties laten gebruikers dit niet zelf goedkeuren.
4. Maak bij **Certificaten en geheimen** een nieuw clientgeheim en kopieer de **waarde**. Noteer wanneer het verloopt: maak voor die dag een nieuw
   geheim, anders stopt het mailen.
5. Zet dit in `.env` en voer `docker compose up -d` uit. De eerste en de laatste waarde staan op de overzichtspagina van de registratie:

```
MICROSOFT_CLIENT_ID=toepassings-id
MICROSOFT_CLIENT_SECRET=waarde-van-het-clientgeheim
MICROSOFT_TENANT_ID=map-id
```

Zonder `MICROSOFT_TENANT_ID` kan elke organisatie met Office 365 zich aanmelden; dan moet de registratie dat ook toestaan. Een persoonlijk
account van Outlook.com werkt niet. Wil je versturen vanaf een ander adres dan het account, dan heeft dat account in Office 365 het recht
**Verzenden als** nodig op die mailbox. Verstuur daarna een testmail vanaf de pagina **E-mail** en kijk of de afzender klopt.

**Gmail.** Er is niets nodig op de server. De eigenaar maakt in het Google-account een
[app-wachtwoord](https://support.google.com/accounts/answer/185833) en vult dat in. Een ander afzenderadres moet eerst in Gmail staan bij
**E-mail verzenden als**.

Uit een mailbox voor inkoopfacturen haalt de app elk uur de facturen op, als een eigenaar dat aanzet. Laat de server daarvoor aanstaan. De eerste
keer kijkt de app vijf minuten na het starten. Neem een map waar alleen facturen in komen: de app leest elke mail die erin staat.

#### Wat je zelf moet doen

- **Bijwerken.** Er is geen automatische update. Volg de releases op GitHub (Watch, Custom, Releases) en werk ook het
  besturingssysteem en Docker bij.
- **Firewall.** Laat alleen 80, 443 en je eigen toegang tot de server open. Docker zet poorten open buiten `ufw` om; daarom
  luistert de app zelf alleen op `127.0.0.1`. Laat dat zo.
- **Versleutelde schijf.** Daelder versleutelt de database en de documenten niet. Backups kun je wel laten [versleutelen](#backups-versleutelen).
- **Andere gebruikers van de computer.** Hebben anderen er een account, sluit dan de map af: `chmod 700` op de map waar
  `.env` en `backups/` in staan.
- **Een backup buiten de server.** Kopieer `backups/` en `.env` naar een andere plek, en zet er af en toe een terug om te
  controleren of het werkt. Vertrouw je die plek niet helemaal, [versleutel ze](#backups-versleutelen) dan.
- **Een limiet bij de AI-provider.** Laat je bonnen uitlezen met AI, stel dan bij de provider een maximumbedrag per maand in.
- **Toegang tot de server.** Wie daar in kan, kan bij alle boekingen en kan een registratielink maken.

### Iemand toegang geven, zoals je boekhouder

De app moet voor die persoon bereikbaar zijn: zie [hierboven](#wat-de-app-doet) voor een openbaar adres, of gebruik een VPN.

1. Ga als eigenaar naar **Instellingen**, **Mensen met toegang** en vul naam, e-mailadres en rol in.
2. Heb je [mail ingesteld](#mail-instellen), dan mailt de app de link en krijg jij hem niet te zien. Neem een persoonlijk adres: bij een
   gedeelde mailbox, zoals info@, kan iedereen die meeleest naar binnen. Zonder mail toont de app de link een keer en stuur je hem
   zelf door, liefst via een kanaal waarvan je weet dat het bij deze persoon hoort. Hij werkt een keer en zeven dagen. Wie hem in handen krijgt kan hem gebruiken, dus is hij bij de
   verkeerde beland, trek hem dan meteen in.
3. Die persoon maakt een passkey (of met mail een wachtwoord), of logt in als er op deze installatie al een account met dat e-mailadres is.

| Rol | Mag |
|---|---|
| Volledig | de hele boekhouding, ook boeken, definitief maken en afsluiten; niet de bedrijfsgegevens en niet de toegang van anderen |
| Klaarzetten | contacten, producten, concepten, en bonnen en bankbestanden uploaden; niet boeken of definitief maken |
| Alleen lezen | alles bekijken en exporteren |

Een rol wijzigen of toegang intrekken doe je op dezelfde plek. Dat werkt direct, ook in een open scherm en voor apps die deze persoon
via MCP koppelde. Een tweede eigenaar maak je door iemand uit te nodigen en daarna de rol te wijzigen. De laatste eigenaar kan niet
weg. Onder **Instellingen**, **Wie deed wat** staat elke wijziging met naam en tijd. Wie alles mag bekijken kan het ook exporteren: wat
iemand al heeft gedownload, haal je met intrekken niet terug.

Is iemand een apparaat kwijt, trek dan de toegang in en laat die persoon onder **Mijn toegang** de passkey van dat apparaat
verwijderen. Accepteert die persoon later een nieuwe uitnodiging, dan stoppen alle andere sessies.

Staan er administraties van meer eigenaren op een installatie, dan deelt iedereen dezelfde accounts. Zonder mail controleert de app niet of een
e-mailadres echt van degene is die de link opent. Vraagt iemand om een nieuwe registratielink voor een account dat met een
uitnodiging is gemaakt, dan laat `create-user` je kiezen: met `--remove-passkeys` werkt alleen de nieuwe link nog, met
`--keep-passkeys` blijven de bestaande passkeys geldig. Weet je niet zeker van wie die zijn, kies dan verwijderen.
Een wachtwoord telt daarbij mee als passkey.

Een passkey hoort bij een adres. Een boekhouder met klanten die elk zelf een Daelder draaien, maakt dus bij elke klant een eigen
passkey. Staan er meer administraties op dezelfde installatie, dan is een passkey genoeg en wissel je onderin het menu.

Verwerkt iemand persoonsgegevens voor jou, zoals namen op facturen en bonnen, dan kan een verwerkersovereenkomst nodig zijn. Dat hangt
af van de dienst. Volgens de beroepsorganisaties is een boekhouder die zelf de administratie voert en adviseert meestal zelf
verantwoordelijk, en is zo'n overeenkomst dan niet nodig, ook als die persoon in jouw Daelder werkt. Wie alleen gegevens verwerkt volgens
jouw instructies is een verwerker, en dan is ze verplicht. Twijfel je, vraag de boekhouder dan om zijn of haar standpunt op papier. Dat geldt meestal ook voor je hostingpartij en voor de dienst die bonnen uitleest. Spreek het af en leg het vast;
Daelder geeft er geen oordeel over.

Je administratie moet zeven jaar leesbaar en controleerbaar blijven, en voor onroerende zaken negen jaar na het jaar
waarin je ze ging gebruiken. Dat blijft jouw taak, ook als een ander haar bijhoudt. Maak dus back-ups, test het terugzetten, en trek toegang in zodra iemand die niet meer nodig heeft.

Heb je de app alleen zelf nodig, dan is een VPN zoals WireGuard of Tailscale veiliger dan een openbaar adres. Wat is
nagekeken en door wie staat in [SECURITY.md](../SECURITY.md).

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
`ANTHROPIC_API_KEY` in om foto's en scans te laten uitlezen. `.env.prod` staat in `.gitignore`.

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

Nieuwe migraties draaien bij het starten van de app, na een backup van de oude stand. Bij veel documenten duurt die eerste
start langer. [Teruggaan](#teruggaan-naar-de-vorige-versie) kan ook.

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
| `frugalbird_owner` | migraties, `create-user`, `restore`, `reopen`, `read-only`, `delete-administration` | nee |
| `frugalbird_app` | de app (RLS, geen BYPASSRLS, geen eigenaar) | ja |
| `frugalbird_auth` | Better Auth, alleen schema `auth` | ja |
| `frugalbird_backup` | `pg_dump` (alleen lezen, BYPASSRLS) | nee |
| `frugalbird_management` | de [beheerkoppeling](beheerkoppeling.md): vijf functies en geen enkele tabel. Bestaat alleen als je die aanzet | nee |

Het startscript haalt de superuser-, owner- en backup-URL en de gegevens van de beheerkoppeling uit de omgeving voordat de server
start. Dat voorkomt vergissingen, het is geen harde grens: ze staan wel in de instellingen van de container, en wie eigen code
in de container kan uitvoeren kan ze vinden. De server weigert te starten als de app-rol superuser is, BYPASSRLS heeft of eigenaar
is van een tabel.

## Environment-variabelen (`.env.prod`)

| Variabele | Betekenis |
|---|---|
| `DAELDER_PORT` | poort op localhost (standaard 3100) |
| `APP_URL` | `http://localhost:<poort>`; moet bij de poort passen (passkeys, OAuth) |
| `POSTGRES_PASSWORD` | wachtwoord van de superuser in de `db`-container |
| `DATABASE_SUPERUSER_URL`, `DATABASE_OWNER_URL`, `DATABASE_APP_URL`, `DATABASE_AUTH_URL`, `DATABASE_BACKUP_URL` | de vijf rollen; host `db` |
| `BETTER_AUTH_SECRET` | sessies en tokens; wijzigen logt iedereen uit |
| `TRUSTED_PROXIES` | proxy's waarvan de app het adres van de bezoeker gelooft; zie [hierboven](#vanaf-andere-apparaten-en-op-internet) |
| `DAELDER_DOMAIN`, `COMPOSE_PROFILES=https` | alleen bij het kant-en-klare image: Caddy met een certificaat voor dit domein |
| `BACKUP_EVERY_HOURS` | interval van de backupservice (standaard 24) |
| `BACKUP_KEEP` | aantal backups dat blijft staan (standaard 30) |
| `BACKUP_MAX_DAYS` | geen backup wordt ouder dan dit aantal dagen; zie [hieronder](#na-een-aantal-dagen-weg) (optioneel) |
| `BACKUP_ENCRYPT_TO` | publieke sleutel waarmee backups worden [versleuteld](#backups-versleutelen); meer dan een kan, met een komma ertussen (optioneel) |
| `DATABASE_MANAGEMENT_URL`, `MANAGEMENT_KEY` | alleen voor de [beheerkoppeling](beheerkoppeling.md); de app zelf krijgt ze niet te zien |
| `SMTP_URL`, `MAIL_FROM` | mail versturen, voor wachtwoorden, herstellen en uitnodigingen; zie [Mail instellen](#mail-instellen) (optioneel, samen) |
| `INVOICE_SMTP_URL`, `INVOICE_MAIL_FROM` | een eigen mailserver en afzender voor facturen; zie [Facturen mailen](#facturen-mailen) (optioneel, samen) |
| `INVOICE_MAILS_PER_DAY` | hoeveel facturen een administratie per 24 uur kan mailen (standaard 50); `0` zet het uit |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID` | app-registratie bij Microsoft, om Office 365 te koppelen; zie [Een eigen mailaccount](#een-eigen-mailaccount-per-administratie) (optioneel) |
| `READ_ONLY_HELP_URL` | adres waar iemand verder kan als de administratie [op alleen-lezen staat](#een-administratie-op-alleen-lezen-zetten) (optioneel) |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | pdf's en foto's uitlezen met AI (optioneel). Zonder sleutel leest de app zelf e-facturen (UBL) en pdf's met tekst, en scans en foto's met OCR op deze computer. Een Belgische administratie leest altijd eerst zelf (BE47, BE49) |
| `EXTRACTION_PROVIDER` | `anthropic`, `openai`, of `local`: niets naar een AI sturen, ook niet als er een sleutel staat (optioneel) |
| `EXPERTM_ACCEPT_EULA` | `Y` om de licentie van Microsoft SQL Server Express te aanvaarden; alleen nodig om een back-up van [Expert/M](expertm.md) om te zetten |
| `DAELDER_BACKUP_DIR` | backupmap op de computer (standaard `./backups`) |
| `DAELDER_ENV_FILE` | ander env-bestand voor de containers (standaard `.env.prod`) |

Een eigenaar kan de AI-aanbieder, het model en de sleutel ook in de app kiezen, per administratie: **Instellingen**, **AI-instellingen**.
Die keuze gaat voor op de variabelen hierboven, en geldt vanaf het volgende stuk zonder herstart. De sleutel staat versleuteld in de database met
`BETTER_AUTH_SECRET`. Verandert dat geheim, of zet je een backup terug op een server met een ander geheim, dan vult de eigenaar de
sleutel opnieuw in (BE52).

Draait Daelder op je eigen computer, op `http://localhost`, dan kan je OpenAI ook koppelen met **Aanmelden met ChatGPT** en je
ChatGPT-abonnement (Plus of Pro). Op een ander adres kan dat niet: OpenAI stuurt de browser altijd terug naar `127.0.0.1`. De tokens staan
versleuteld in de database zoals de sleutel, en na een ander `BETTER_AUTH_SECRET` meld je je opnieuw aan. Verwijder je een administratie
met een koppeling, ontkoppel dan eerst, of doe dat daarna in ChatGPT zelf (BE54).

In het image zijn al gezet: `STORAGE_DRIVER=local`, `STORAGE_DIR=/data/storage`,
`BACKUP_DIR=/backups`, `EXPERTM_DIR=/data/expertm`, `PORT=3000` en `INTERNAL_APP_URL=http://127.0.0.1:3000` (het adres waarop de
app zichzelf bereikt voor de tokencontrole van MCP; `APP_URL` werkt binnen de container niet).

## Backups

De service `backup` maakt een backup bij de start en daarna elke `BACKUP_EVERY_HOURS` uur. Hij
houdt de nieuwste `BACKUP_KEEP` backups, en daarnaast de laatste van voor een update van de database. Een backup is een map
`daelder-<datum>T<tijd>Z` (vóór versie 0.2.0 `frugalbird-<datum>T<tijd>Z`) met:

- `database.dump`: `pg_dump --format=custom` onder de backup-rol;
- `documents/adm/...`: alle documenten uit de opslag, gecontroleerd op sha256;
- `manifest.json`: datum en sha256 van de dump en van elk document, en onder `missing` de documenten die ontbreken.

Een document dat niet te lezen is of niet bij zijn sha256 past, houdt de backup niet tegen: de rest wordt
bewaard, het dashboard toont een melding en het logboek noemt het document (`pnpm prod logs backup`). Zet het bestand terug in de opslag,
bijvoorbeeld uit een oudere backup. De nieuwste backup waarin alle documenten zitten, blijft ook staan. Met
[`BACKUP_MAX_DAYS`](#na-een-aantal-dagen-weg) gelden deze twee uitzonderingen niet: zet een document dan terug voor de laatste backup met dat document is
verlopen.

Elke map is op zichzelf compleet. Een document dat niet is veranderd, staat toch maar een keer op de schijf: de mappen wijzen met een
harde link naar hetzelfde bestand, en dat verdwijnt pas met de laatste map waar het in zit. Kopieer je de backups met `rsync`, gebruik dan `-H`,
anders wordt elk document per map gekopieerd. Kent een schijf geen harde links, dan wordt het bestand gewoon opnieuw geschreven.

Raakt zo'n bestand op de schijf beschadigd, dan geldt dat voor alle mappen die ernaar wijzen. De eerstvolgende backup merkt het, schrijft een goed
exemplaar en meldt het in het logboek. Een oudere backup met zo'n document zet je terug met `restore --skip-damaged`: alles komt dan terug, behalve
de beschadigde documenten, en die worden genoemd. Een kopie op een andere schijf voorkomt dit.

Dump en documentenlijst komen uit één snapshot. Een backup die halverwege stopt, krijgt nooit
zijn definitieve naam. Zet `DAELDER_BACKUP_DIR` op een map die je systeembackup of een
cloudschijf meeneemt, zodat de backups niet alleen op dezelfde schijf staan.

Een backup met de hand:

```bash
pnpm prod exec backup daelder backup
```

### Backups versleutelen

Een backup bevat je hele boekhouding. Versleuteld kan niemand hem lezen zonder de geheime sleutel, ook niet wie de server of een kopie in
handen krijgt. De server heeft alleen de publieke sleutel: daarmee kan hij backups maken, maar ze niet openen.

**Versie 0.5.0 en ouder kennen dit niet.** Die negeren de instelling en maken gewoon leesbare backups. Werk dus eerst bij. Ga je later terug naar zo'n
oude versie, dan zijn de backups vanaf dat moment weer leesbaar.

1. Maak de sleutel op je eigen computer, niet op de server. Dat kan met Docker:

   ```bash
   (umask 077; docker run --rm ghcr.io/jelmerijff/daelder backup-key > daelder-backup-key.txt)
   ```

2. **Bewaar `daelder-backup-key.txt` op twee plekken buiten de server**, bijvoorbeeld in je wachtwoordmanager en op papier. Ben je hem kwijt, dan
   kan niemand de backups nog openen. Er is geen andere weg.
3. Zet de regel `BACKUP_ENCRYPT_TO=age1...` die je te zien krijgt in `.env` op de server en voer `docker compose up -d` uit.
4. Zet meteen een keer een backup terug, [zonder de echte database te raken](#een-backup-controleren-zonder-de-echte-database-te-raken).

Klopt de sleutel in `.env` niet, dan maakt de app geen backup en meldt het logboek dat. Hij maakt er dan geen leesbare voor in de plaats.
Backups van voor je dit aanzette, blijven leesbaar tot ze zijn opgeruimd; verwijder ze zelf als dat eerder moet.

Wie de map ziet, kan zonder sleutel nog wel zien: wanneer de backup is gemaakt en voor welke publieke sleutel, of het er een van voor een update is en
van welke, hoe groot de database en elk document zijn, hoeveel documenten er ontbreken, en door backups te vergelijken wanneer er documenten bij kwamen
of weggingen. Geen namen en geen inhoud. Welke documenten ontbreken of beschadigd waren, staat met naam in `docker compose logs backup`.

Bij `restore` geef je de sleutel mee. Met `--key -` leest het commando hem van de invoer, zodat hij nooit op de server komt te staan:

```bash
ssh jouw-server 'cd daelder && docker compose run --rm -T app restore --from /backups/<naam> --key -' < daelder-backup-key.txt
```

Een leesbare kopie, bijvoorbeeld voor een oudere versie van Daelder, maak je in een eigen map. Zet hem niet in `backups/`: die map gaat misschien mee naar
een cloudschijf.

```bash
mkdir -m 700 leesbaar
```

```bash
docker compose run --rm -T -v "$PWD/leesbaar:/leesbaar" app decrypt-backup --from /backups/<naam> --to /leesbaar/backup --key - < daelder-backup-key.txt
```

Meldt hij op Linux `EACCES: permission denied`, voer dan `sudo chown 1000 leesbaar` uit en probeer het opnieuw. Terugzetten gaat met dezelfde `-v` en `restore --from /leesbaar/backup`.
De kopie wordt niet vanzelf opgeruimd: verwijder de map `leesbaar` als je klaar bent (op Linux met `sudo`), ook als het maken halverwege is
gestopt.

De bestanden zijn gewone [age](https://age-encryption.org)-bestanden. Ook zonder Daelder open je ze dus, met
`age --decrypt -i daelder-backup-key.txt database.dump.age > database.dump`. In `contents.age` staat welk document welk bestand is.

De versleuteling beschermt tegen meelezen, niet tegen wissen of vervangen. Wie op de server kan, kan de backups weggooien of er een andere
neerzetten. Zorg dus voor een kopie op een plek waar de server niets kan wissen.

### Na een aantal dagen weg

Zonder instelling telt alleen het aantal (`BACKUP_KEEP`) en blijven er soms oudere staan. Moet een backup echt weg na een aantal dagen,
bijvoorbeeld omdat je Daelder voor iemand anders draait, zet dan `BACKUP_MAX_DAYS=30` in `.env`. Ook de backup van voor een update en de laatste
met alle documenten gaan dan weg. Wat voor de volgende ronde te oud zou worden, gaat een ronde eerder.

De nieuwste backup blijft altijd staan, hoe oud ook. Lukt er lang geen nieuwe, dan wordt die dus ouder dan je hebt ingesteld. Kijk daarom af en toe onder
**Instellingen** wanneer de laatste is gemaakt. Kopieën die je zelf ergens anders neerzet, ruimt Daelder niet op.

### Een backup controleren zonder de echte database te raken

```bash
pnpm prod exec app daelder restore --from /backups/daelder-2026-11-18T22-51-04Z --database daelder_restore_check --storage-dir /tmp/restore-check
```

Bij een versleutelde backup zet je `-T` achter `exec`, `--key -` achteraan en dan `< daelder-backup-key.txt`.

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

Is de backup versleuteld, dan heb je [de sleutel](#backups-versleutelen) nodig.

```bash
pnpm prod up -d
```

`restore` maakt de rollen en de database aan, laadt de dump als owner (de rechten van de andere
rollen komen uit de dump), controleert elk bestand op sha256 en zet de documenten terug. De documenten
gaan eerst en de database als laatste. Stopt het halverwege, los dan de oorzaak op en voer `restore` opnieuw uit.

Ook wie toegang had komt terug zoals het was op het moment van de backup, met sessies, gekoppelde apps en open uitnodigingen. Heb je
daarna iemand de toegang ontnomen, doe dat dan meteen opnieuw onder **Instellingen**, **Mensen met toegang**. Ook een administratie die je
daarna hebt verwijderd is er weer: [verwijder haar opnieuw](#een-administratie-verwijderen).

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

Voor een suppletie: `--supplement 2027-Q1`, ook met `--not-filed`. Dat heropent de laatste suppletie over dat kwartaal, zolang
ze niet is ingediend. Het kwartaal zelf blijft dicht: die aangifte is ingediend.

Voor een Belgische administratie met maandaangifte: `--month 2027-01` in plaats van `--quarter`, ook met `--not-filed`.
Een Belgische administratie met kwartaalaangifte gebruikt `--quarter`, net als een Nederlandse.

## Een administratie op alleen-lezen zetten

Bijvoorbeeld als je Daelder voor iemand anders draait en die stopt, of als een administratie klaar is. Iedereen met toegang
kan dan nog alles bekijken, exporteren en downloaden, en een eigenaar kan anderen de toegang ontnemen. Al het andere weigert
de database, ook via MCP. Bovenaan elke pagina staat sinds wanneer dat zo is.

Zonder opties toont het commando je administraties met hun id:

```bash
pnpm prod exec app daelder read-only
```

```bash
pnpm prod exec app daelder read-only --administration <id> --on
```

Met `--off` kan er weer worden geboekt. Beide staan daarna bij **Instellingen**, **Wie deed wat**. Boekingen die op dat moment
bezig zijn, worden eerst afgemaakt. `read-only` wijzigt verder niets en heeft geen backup nodig.

Met `READ_ONLY_HELP_URL` in je env-bestand komt er in de app een link bij naar een pagina waar iemand verder kan.

## Een administratie verwijderen

Dit haalt een hele administratie voorgoed weg: alle boekingen, facturen, documenten en instellingen, de toegang van iedereen en
de gekoppelde apps. Een account dat nergens anders bij hoort en in geen ander logboek staat, verdwijnt ook, met passkeys en
sessies. Andere administraties veranderen niet. In de app en via MCP kan dit niet.

Een ondernemer moet de administratie zeven jaar bewaren, voor onroerende zaken langer, en in België tien jaar (BE51). Download dus eerst alles bij **Rapporten**: de
tabellen, alle documenten, en per jaar het jaaroverzicht en de auditfile. Draai je Daelder voor iemand anders, zet de administratie dan eerst
een tijd [op alleen-lezen](#een-administratie-op-alleen-lezen-zetten), bijvoorbeeld 30 dagen, zodat diegene dat zelf kan doen.

Zonder opties toont het commando je administraties met hun id:

```bash
pnpm prod exec app daelder delete-administration
```

```bash
pnpm prod exec app daelder delete-administration --administration <id>
```

Je ziet eerst wat er weggaat. Pas als je de naam van de administratie hebt overgetypt, wordt er verwijderd. Eerst gaat ze op
alleen-lezen, dan gaan in een keer alle gegevens weg, en daarna de bestanden. Stopt het halverwege, voer dan dezelfde opdracht
opnieuw uit: die ruimt op wat er nog staat. Alleen het id en het moment van verwijderen blijven bewaard. Schrijf het id op, voor als je later een oude
backup terugzet.

- **Backups:** in backups van daarvoor staat de administratie nog, tot ze zijn opgeruimd. Bij de standaard van 30 backups, elke dag een,
  is dat na ongeveer een maand. De laatste backup van voor een databaseupdate en de nieuwste backup waarin alle documenten zitten
  blijven langer staan. Met [`BACKUP_MAX_DAYS`](#na-een-aantal-dagen-weg) gaan ook die weg. Kopieën die je zelf ergens anders hebt neergezet blijven staan. Verwijder die met de hand als dat nodig is.
- **Een oude backup terugzetten** brengt ook de administratie terug, met wie er toegang had. Verwijder haar dan meteen opnieuw, met
  hetzelfde id.
- **Opslag in S3:** de sleutel heeft dan ook het recht nodig om de bucket te bekijken en bestanden te verwijderen (`s3:ListBucket` en
  `s3:DeleteObject`). Bewaart je bucket oude versies van bestanden, dan blijven die staan tot je ze daar opruimt.

Moet een ander programma dit kunnen vragen, dan is er de [beheerkoppeling](beheerkoppeling.md). Die staat standaard uit.

## MCP-server

Het endpoint is `http://localhost:3100/mcp` (OAuth via Better Auth). Claude Code op dezelfde computer
kan het direct gebruiken:

```bash
claude mcp add --transport http daelder http://localhost:3100/mcp
```

Connectors in claude.ai en de Claude-apps worden vanaf de servers van Anthropic aangeroepen en
kunnen `localhost` niet bereiken. Daarvoor is een [HTTPS-adres op internet](#vanaf-andere-apparaten-en-op-internet) nodig:
de connector is dan `https://boeken.example.nl/mcp`.

## Image

[Dockerfile](../Dockerfile): Next.js `output: 'standalone'`, Chromium (headless shell) voor de
pdf's, de Postgres 18-client voor `pg_dump` en `pg_restore`, en de gebundelde scripts in
`/app/ops`. Commando's in de container: `daelder init | serve | migrate | create-user | backup | restore | backup-key | decrypt-backup | reopen | read-only | delete-administration | management`.
`fixtures/`, `tests/` en `.env*` gaan niet mee in de build-context (`.dockerignore`).

### Een versie uitbrengen

Maak eerst de testinstallatie van de nieuwe versie, nadat je het versienummer in `package.json` hebt verhoogd:

```bash
pnpm release-fixture
```

Dat schrijft `tests/fixtures/releases/<versie>`: een verzonnen boekhouding, gemaakt met de code van die versie. Elke latere
versie test daarmee haar update; zonder dit bestand faalt `pnpm test`. `pnpm test:docker` test de updates met de echte
images en de installatie met HTTPS. De release notes noemen wat een gebruiker merkt.

Een tag `v1.2.3` start [release.yml](../.github/workflows/release.yml). Die bouwt het image voor amd64 en arm64 en zet het
op `ghcr.io/jelmerijff/daelder` als `1.2.3`, `1.2` en `latest`, en ook op `ghcr.io/jelmerijff/frugalbird` voor bestaande installaties. Na de allereerste keer moet het package op GitHub
eenmalig op openbaar worden gezet.
