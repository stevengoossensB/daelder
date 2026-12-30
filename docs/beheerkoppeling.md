# De beheerkoppeling

Voor wie Daelder voor anderen draait. Een ander programma op dezelfde server kan hiermee vier dingen vragen: een administratie aanmaken,
haar op alleen-lezen zetten of vrijgeven, haar verwijderen, en de status opvragen. Meer kan het niet, en boekhoudgegevens geeft de koppeling nooit terug.

Draai je Daelder voor jezelf, dan heb je dit niet nodig. Zonder de stappen hieronder bestaat de koppeling niet.

## Aanzetten

Zet drie regels in je `.env`. Maak eerst twee keer een lange willekeurige waarde met `openssl rand -hex 32`, een voor het wachtwoord en een
voor de sleutel:

```
COMPOSE_PROFILES=management
DATABASE_MANAGEMENT_URL=postgres://frugalbird_management:<wachtwoord>@db:5432/frugalbird
MANAGEMENT_KEY=<sleutel>
```

Staat er al `COMPOSE_PROFILES=https`, maak daar dan `https,management` van. Daarna `docker compose up -d`. De app maakt bij het starten de databaserol
aan, en dan start de service `management`.

Installeerde je Daelder voordat deze koppeling bestond, neem dan eerst de service `management` over uit
[deploy/docker-compose.yml](../deploy/docker-compose.yml).

De koppeling luistert op `http://management:3001`, alleen binnen het Docker-netwerk van Daelder. Het andere programma moet dus ook in dat netwerk
zitten. **Zet deze poort nooit open naar het internet** en laat je reverse proxy er niet naar verwijzen: er zit geen HTTPS op en geen limiet op
het aantal pogingen.

Uitzetten: haal `management` uit `COMPOSE_PROFILES`, haal de twee andere regels weg, en voer `docker compose rm --stop management` en
`docker compose up -d` uit. De app haalt dan bij het starten ook de rechten van de databaserol weg. De app en de administraties blijven gewoon
werken.

## Opdrachten

Elk verzoek heeft de sleutel nodig: `Authorization: Bearer <sleutel>`. Alles behalve de status heeft ook een `Idempotency-Key`: een
willekeurige waarde van 16 tot 100 letters, cijfers, `-` of `_`, die je zelf kiest en bewaart. Gebruik er geen naam of e-mailadres in.

Kreeg je geen antwoord, stuur dan precies hetzelfde verzoek met dezelfde sleutel nog eens. Het wordt niet dubbel uitgevoerd.

| Opdracht | Verzoek | Antwoord |
|---|---|---|
| Aanmaken | `POST /v1/administrations` met `{"name": "...", "email": "..."}` van de eerste eigenaar, en als je die weet `"administrationName"` | `administrationId`, `startLink`, `startLinkExpiresAt` |
| Alleen-lezen | `PUT /v1/administrations/<id>/read-only` met `{"on": true}` of `{"on": false}` | `readOnlySince` |
| Verwijderen | `DELETE /v1/administrations/<id>` | `deletedAt` |
| Status | `GET /v1/administrations/<id>` | `exists`, `startLinkUsed`, `readOnlySince`, `deletedAt`, `filesDeletedAt`, `version` |

Momenten zijn in UTC, zoals `2026-12-27T14:30:00.000Z`, of `null`.

**Aanmaken.** De startlink werkt een keer, 24 uur lang, en alleen voor dat e-mailadres. Daelder mailt deze link nooit, ook niet als mail is ingesteld: dat doet het andere programma. Wie nog geen
account heeft, maakt met de link een passkey aan, of met mail een wachtwoord. Wie er al een heeft, moet eerst op de eigen manier inloggen. Is de link verlopen, stuur het
verzoek dan opnieuw met dezelfde `Idempotency-Key`: je krijgt een nieuwe link en de oude vervalt. Heeft iemand de link gebruikt,
dan is `startLink` `null`. De code in de link staat achter een `#`, zodat hij niet in een serverlog komt. Geef de link in zijn geheel door.

Met `administrationName`, zoals de bedrijfsnaam, hoeft de eigenaar die bij de start niet meer in te vullen. Wijzigen kan daar nog wel. De naam telt alleen bij het
eerste verzoek: bij een herhaling verandert hij niets.

Daelder controleert niet of het e-mailadres van die persoon is. Doe dat in het andere programma, voordat je de link verstuurt.

**Alleen-lezen.** Zie [Een administratie op alleen-lezen zetten](deploy.md#een-administratie-op-alleen-lezen-zetten). Een herhaling geeft het eerste
antwoord en verandert niets, ook als de stand intussen anders is. Gebruik voor elke nieuwe wijziging dus een nieuwe `Idempotency-Key`.

**Verwijderen.** Dit kan niet ongedaan worden gemaakt. Het kan pas als de administratie 30 dagen zonder onderbreking op alleen-lezen staat, zodat de klant
alles kan downloaden. Eerder krijg je `too_early`, met in `possibleAt` vanaf wanneer het kan. Over backups:
[Een administratie verwijderen](deploy.md#een-administratie-verwijderen).

De koppeling kent alleen administraties die ermee zijn aangemaakt. Elke andere, zoals je eigen, geeft `not_found`. Daarvoor zijn er de
commando's `read-only` en `delete-administration`.

## Fouten

Een geweigerd verzoek heeft een vaste code: `{"error": "too_early", "possibleAt": "..."}`.

| Status | Code | Betekenis |
|---|---|---|
| 400 | `invalid_input`, `invalid_json` | de invoer of de `Idempotency-Key` klopt niet |
| 401 | `unauthorized` | de sleutel ontbreekt of is verkeerd |
| 404 | `not_found` | geen administratie die via de koppeling is aangemaakt |
| 404 | `unknown_command` | dit verzoek bestaat niet |
| 409 | `key_reused` | deze `Idempotency-Key` hoort bij een andere opdracht of andere invoer |
| 409 | `read_only` | geen nieuwe startlink zolang de administratie op alleen-lezen staat |
| 409 | `not_read_only`, `too_early` | verwijderen kan nog niet |
| 409 | `storage_mismatch` | er zijn documenten, maar de koppeling ziet geen bestanden: controleer de opslag van de service |
| 410 | `deleted` | de administratie is verwijderd |
| 413 | `too_large` | meer dan 10 kB |
| 500 | `files_left` | de gegevens zijn weg, maar niet alle bestanden: stuur hetzelfde verzoek nog eens |
| 500 | `internal_error` | iets anders ging mis; kijk in de log |

## Wat er wordt vastgelegd

- **In de log** van de service (`docker compose logs management`) staat van elk verzoek een regel: het moment, de opdracht, het id en de uitkomst. Nooit de sleutel, een link,
  een naam of een e-mailadres.
- **In de database** staat elke uitgevoerde wijziging, met het id, het moment en de `Idempotency-Key`. Dat blijft ook staan als de administratie is
  verwijderd, zodat een oud verzoek haar niet opnieuw aanmaakt.
- **In de app** ziet de eigenaar bij **Instellingen**, **Wie deed wat** wanneer alleen-lezen aan of uit ging.

## Als de sleutel is uitgelekt

Wie de sleutel heeft en bij het netwerk kan, kan administraties van de koppeling stilzetten en na 30 dagen verwijderen. Ook kan diegene zelf een
nieuwe, lege administratie maken en daarin werken, ook met het lezen van bonnen als je dat hebt ingesteld. Bij de boekhouding van een ander of een bestaand account
komt diegene er niet mee.

Zet een nieuwe `MANAGEMENT_KEY` en een nieuw wachtwoord in `DATABASE_MANAGEMENT_URL` in je `.env`, want die twee staan bij elkaar. Voer
`docker compose up -d` uit, en kijk in de log wat er is gevraagd. Verbindingen met het oude wachtwoord verbreek je met `docker compose restart db`.
