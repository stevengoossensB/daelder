# Beslissingen

Fiscale en boekhoudkundige keuzes van de Belgische versie, met bron. Opgezocht op 24-12-2026. Een regel die hier
niet staat, is niet opgezocht: eerst opzoeken, dan hier vastleggen, dan bouwen.

Dossio is gebouwd op Daelder. De algemene keuzes daarvan (onveranderlijke stukken, afsluiten, heropenen,
bankimport, dubbele facturen) blijven gelden en staan met een B-nummer in
[historie/daelder-beslissingen.md](historie/daelder-beslissingen.md). Alles wat daar over de Nederlandse btw,
factuureisen, rubrieken, afronding op hele euro's, XAF en het Nederlandse rekeningschema staat, is vervangen door de
BE-nummers hieronder.

> **Controleer dit met je boekhouder.** De site van de FOD Financiën vroeg tijdens het opzoeken om een captcha, dus de
> officiële toelichting is niet rechtstreeks gelezen. De keuzes steunen op de bronnen in de kolom "Bron" en op de
> officiële XSD-schema's van Intervat. De officiële pagina's om tegen te controleren:
> [btw-kalender](https://financien.belgium.be/nl/ondernemingen/btw/btw-kalender),
> [toelichting bij de periodieke aangifte](https://financien.belgium.be/sites/default/files/downloads/165-625-richtlijnen-2019.pdf),
> [jaarlijkse klantenlisting](https://financien.belgium.be/nl/ondernemingen/btw/aangifte/jaarlijkse_klantenlisting).

Bronnen (afkortingen):

- **KAL** btw-kalender en roosters: https://factuursimpel.be/tools/btw-kalender
- **BLG** nieuwe btw-ketting en termijnen (28-05-2026): blogitaa.be
- **TAR** tariefwijzigingen 2026: dovacc.be
- **ODOO** Belgische lokalisatie van Odoo 18 (`l10n_be`): btw-codes, roosters en MAR-rekeningen, https://github.com/odoo/odoo/tree/18.0/addons/l10n_be
- **XSD** schema's van Intervat, versie 0.7: `NewTVA-in`, `NewICO-in` en `NewLK-in`
- **KB1** koninklijk besluit nr. 1 (facturen), art. 5 en art. 20
- **PRA** tekst van KB nr. 1 art. 20 §3: practicali.be

## Vastgelegd

| # | Beslissing | Bron |
|---|---|---|
| BE1 | Elke journaalregel met btw draagt het rooster van de aangifte als label. Aankopen krijgen het label `IN`; pas het rapport verdeelt dat over 81, 82 en 83. Zo blijft een rooster altijd herleidbaar tot de boekingen. | Keuze; roosters: ODOO, KAL |
| BE2 | Uitgaande handelingen: 00 (0% en bijzondere regeling), 01 (6%), 02 (12%), 03 (21%), 44 (EU-diensten), 45 (medecontractant), 46 (EU-goederen), 47 (uitvoer en buitenland). Aankopen gaan volgens de rekening: klasse 60 naar 81, klasse 2 naar 83, de rest naar 82. EU-goederen ook in 86, EU-diensten ook in 88, andere verleggingen ook in 87. Btw: 54, 55, 56, 57 verschuldigd; 59 aftrekbaar. XX en YY zijn de totalen, 71 is te betalen, 72 terug te krijgen. | ODOO, KAL |
| BE3 | Creditnota's staan niet negatief in het gewone rooster, maar in een eigen rooster. Verkoop: 48 (bij 44 en 46) of 49 (de rest), met de btw in 64. Aankoop: 85 of 84 (bij 86 en 88), met de teruggestorte btw in 63. Bij aankopen met verlegging vermindert de creditnota ook 86, 87 of 88, en staan de verlegde btw en haar aftrek allebei in 62. | ODOO |
| BE4 | Deels aftrekbare btw: code `I21A50` trekt de helft af (auto's); de andere helft is kost. `INAFTR` boekt inclusief btw, zonder aftrek (restaurant). Het percentage is data op de btw-code: een eigen verhouding voor beroepsgebruik voeg je als nieuwe code toe. | Btw-wetboek art. 45; ODOO |
| BE5 | Aangifte per kwartaal (standaard) of per maand, instelbaar per administratie. Kwartaal: uiterlijk de 25e van de maand erna, zonder verschuiving in het weekend. Maand: uiterlijk de 20e, een weekend of feestdag schuift door naar de volgende werkdag. Uitzondering: kwartaal 1 van 2026 op 27 april. De intracommunautaire opgave heeft dezelfde datum. Overstappen van maand naar kwartaal kan als de laatste maand van het kwartaal is afgesloten. | KAL, BLG |
| BE6 | De aangifte is exact tot op de cent, zonder afronding. Een rooster kan niet negatief zijn; de app maakt dan geen bestand en zegt welk rooster het is. Een nihilaangifte heeft rooster 71 met 0. | XSD |
| BE7 | Rechtsvormen: vennootschap (standaard) en eenmanszaak. Vennootschap: het resultaat gaat bij de jaarafsluiting naar 140000, kapitaal en reserves blijven staan, en privéuitgaven lopen via 489100 Rekening-courant bestuurder. Eenmanszaak: resultaat en privé gaan naar 100000. De rechtsvorm staat vast na de eerste boeking. | Boekhoudkundige keuze |
| BE8 | Rekeningschema volgens het minimum algemeen rekeningstelsel (MAR), met zes cijfers. Elke bankrekening krijgt een eigen rekening: 550000, 550100, enzovoort. | KB van 21-10-2018; ODOO |
| BE9 | Op de factuur: naam, adres, ondernemingsnummer (bij een vennootschap met "RPR"), btw-nummer, datum, volgnummer, btw per tarief en bij een vrijstelling of verlegging de reden. De clausule voor de medecontractant geldt sinds 1-1-2023. Een controlecijfer bewaakt het ondernemings- en btw-nummer. Elke factuur krijgt een gestructureerde mededeling (`+++123/4567/89002+++`) uit het factuurnummer; de bankimport herkent die. De rechtbank van de zetel vult de gebruiker in als voettekst. | KB1 art. 5; PRA (KB 26-10-2022, BS 10-11-2022) |
| BE10 | De intracommunautaire opgave bevat per klant de bedragen uit 44 (code S) en 46 (code L), verminderd met de creditnota's uit 48. Een klant zonder geldig EU-btw-nummer houdt het bestand tegen. | XSD; KAL |
| BE11 | Klantenlisting: Belgische btw-plichtige klanten met meer dan 250 euro omzet zonder btw in het kalenderjaar, zonder verkoop die vrijgesteld is onder artikel 44. Uiterlijk 31 maart. Is er niets te melden, dan zegt de laatste aangifte van het jaar dat. | [FOD Financiën](https://financien.belgium.be/nl/ondernemingen/btw/aangifte/jaarlijkse_klantenlisting); KAL |
| BE12 | Dossio maakt de XML-bestanden voor Intervat (aangifte, intracommunautaire opgave, klantenlisting). De gebruiker laadt ze zelf op; de app dient niets in. De aangifte en de opgave kunnen pas na het afsluiten van de periode. Terugbetaling vraag je bij het maken van het bestand, hooguit het bedrag in 72. | XSD |
| BE13 | Btw op een kassaticket zonder klantgegevens is niet aftrekbaar. De app waarschuwt, maar blokkeert niet. | KB1; KB nr. 3 art. 3 |
| BE14 | De vrijstellingsregeling voor kleine ondernemingen wordt niet ondersteund. De database weigert ze. | Keuze |
| BE15 | Tarieven 6%, 12% en 21% zijn data op de btw-code. Sinds 1-3-2026 vallen hotels en campings onder 12% en pesticiden onder 21%. De gebruiker kiest de code; de app kent het tarief per product niet. | TAR |
| BE16 | Een correctie van een ingediende aangifte gaat in de eerstvolgende open periode. | BLG |
| BE17 | Een Nederlandse administratie wordt niet omgezet: migratie 0014 weigert een database waar al een administratie in staat. De import van Nederlandse auditfiles (XAF) is verwijderd. | Keuze |

## Open vragen

| # | Vraag | Gevolg tot het is opgelost |
|---|---|---|
| OE1 | Hoort onderaanneming op 602000 in rooster 81 of 82? | De app zet klasse 60 volledig in 81. |
| OE2 | Horen verkopen die vrijgesteld zijn onder artikel 44 in rooster 00 of nergens? | Ze komen in geen rooster. |
| OE3 | Btw op diensten van buiten de EU: rooster 56 of 57? | 56, met de grondslag in 87. 57 is alleen voor invoer met vergunning ET 14.000. |
| OE4 | Driehoeksverkeer (code T in de opgave). | Niet ondersteund. |
| OE5 | Rooster 61 en andere herzieningen. | De app vult 61 niet in; het btw-overzicht zegt dat. |
| OE6 | Bestemming van het resultaat van een vennootschap (dividend, wettelijke reserve, 69x). | Alleen via een memoriaalboeking. |
| OE7 | Gebroken of verlengd boekjaar. | Alleen het kalenderjaar. |
| OE8 | De rekening-courant van de bestuurder met een debetsaldo is een vordering. | De balans toont ze als negatieve schuld. |
| OE9 | De bestanden voor Intervat zijn gecontroleerd met schema 0.7, niet op Intervat zelf. Het actuele schema voor de aangifte is 0.9. Schema 0.7 van de opgave kent Kroatië en Noord-Ierland niet. | Laad het eerste bestand op en kijk het na voor je ondertekent. |
| OE10 | Een memoriaalcorrectie houdt het oorspronkelijke rooster en kan het negatief maken. | De app weigert dan het bestand (BE6). |
| OE11 | De forfaitaire aftrek van 50% voor auto's hangt af van de gekozen methode. | `I21A50` is een standaard, geen advies. |
