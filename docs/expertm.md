# Boekjaren overnemen uit Expert/M Plus

Een Belgische administratie kan haar vorige boekjaren overnemen uit Expert/M Plus: alle boekingen, de klanten en leveranciers, de
bankrekeningen en de facturen die nog openstaan. Je doet dit één keer, liefst voor je zelf iets boekt. De keuzes staan in
[beslissingen-belgie.md](beslissingen-belgie.md) (BE57 tot BE59 en BE62).

## Welk bestand

Je hebt de back-up van het dossier nodig: `Exp_<dossier>.bak`, in de map `Epp` van een back-up uit Expert/M. Dat ene bestand bevat alle
boekjaren. Doet je boekhouder de boekhouding, vraag hem dan een back-up van je dossier.

De proefbalansen die Expert/M als xml geeft, zijn geen bron voor de import. Je kan er op de importpagina wel elk jaar mee vergelijken.

## De omzetter starten

De back-up is een database van Microsoft SQL Server. Daelder leest ze met een aparte container, de omzetter. Die staat uit tot je hem start.

1. Lees de [licentie van SQL Server Express](https://go.microsoft.com/fwlink/?LinkId=746388). Ga je akkoord, zet dan
   `EXPERTM_ACCEPT_EULA=Y` in `.env` (kant-en-klaar image) of `.env.prod` (zelf gebouwd).
2. Start de omzetter in de map van Daelder. De eerste keer haalt Docker ongeveer 500 MB op; op de schijf wordt dat ruim 2 GB.

   Kant-en-klaar image:

   ```bash
   docker compose --profile expertm up -d expertm
   ```

   Zelf gebouwd:

   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.prod --profile expertm up -d expertm
   ```

3. Ga naar **Instellingen**, **Importeren** en kies het bestand.
4. Zet de omzetter na de import weer uit, met hetzelfde commando en `stop expertm` in plaats van `up -d expertm`.

De omzetter heeft geen netwerk en geen poort. Hij verwijdert de back-up en de tijdelijke database zodra het omzetten klaar is. Hij heeft
ongeveer 2 GB geheugen nodig en een computer met een Intel- of AMD-processor. Heeft je Daelder een ouder `docker-compose.yml` zonder de service
`expertm`, werk dat bestand dan eerst bij (zie [deploy.md](deploy.md#bijwerken)).

## Importeren

1. Kies de boekjaren. Daelder stelt alle jaren voor die in Expert/M zijn afgesloten. Een jaar dat nog loopt, kan niet mee: na de import
   kan je in die jaren niets meer boeken.
2. Kijk na naar welke rekening elke rekening gaat. Klanten en leveranciers horen op Handelsdebiteuren en Leveranciers van Daelder.
3. Vergelijk eventueel een jaar met de proefbalans uit Expert/M.
4. Importeer. Alles komt erin, of niets. Een tweede import in dezelfde administratie kan niet.
5. Sluit daarna in Daelder de jaren af, het oudste eerst.

Zie je na de import een fout, dan kan je ze niet ongedaan maken in de app. Maak daarom vooraf een [backup](deploy.md#backups), of probeer
de import eerst in een nieuwe administratie.

## Wat je krijgt

- Elke boeking met haar datum. Lag die buiten haar periode in Expert/M, dan staat ze in die periode en staat de eigen datum in de omschrijving.
- Een eerste boekjaar van meer dan twaalf maanden staat verdeeld over de kalenderjaren.
- Facturen die op het einde van het laatste jaar openstaan, met hun nummer, vervaldag en openstaand bedrag.
- De andere facturen en creditnota's van die jaren, meestal al betaald. Ze staan in de lijsten van **Inkoop** en **Verkoop** met hun nummer,
  datum, bedrag en de boeking uit Expert/M waar ze bij horen. Daelder boekt er niets extra voor.
- De btw-aangiften van die jaren, alleen om na te kijken.

Niet mee komen: vaste activa uit het afschrijvingsregister (hun boekingen wel), analytische boekingen, offertes en bestellingen, en de
scans bij de boekingen.

Heb je ook de oude verkoopfacturen als pdf of e-factuur, lees dan eerst Expert/M in en daarna de facturen bij **Verkoop**. Daelder
herkent dan de facturen die nog openstaan.

## Betaalde facturen toevoegen aan een oudere import

Eerst nam Daelder alleen de facturen over die nog openstonden. Heb je toen al geïmporteerd, ga dan naar **Instellingen**, **Importeren** en
kies **Facturen toevoegen**. Daelder haalt de andere facturen uit het bestand dat het bij de import bewaarde. Je hebt de back-up en de
omzetter dus niet meer nodig. Er wordt niets geboekt, en de knop verdwijnt daarna.

## Zonder container

Wie de omzetter niet op dezelfde computer kan draaien, zet de back-up elders om met `docker/expertm/export.sql` en laadt het resultaat op
als `.ndjson` of `.ndjson.gz` (hoogstens 80 MB uitgepakt). Elke regel is een JSON-record met een soort in `t`: `header`, `year`,
`period`, `account`, `journal`, `relation`, `doc`, `entry`, `line`, `vat`, `skipped` en op het einde `end` met de aantallen. Bedragen zijn
hele centen, debet is positief. `src/core/belgium/expertm.ts` controleert elk veld.

## Grenzen

- Een back-up tot 2 GB, gemaakt met SQL Server 2022 of ouder.
- Alleen dossiers in euro waarvan elke boeking in evenwicht is.
- Getest met een verzonnen dossier en op één echt dossier. Kijk je eigen import na (OE27).
