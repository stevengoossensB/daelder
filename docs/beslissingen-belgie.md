# Beslissingen voor België

Fiscale en boekhoudkundige keuzes voor een Belgische administratie, met bron. Opgezocht op 24-12-2026. Ze gelden
naast de Nederlandse keuzes in [beslissingen.md](beslissingen.md) en vervangen die niet. De algemene B-nummers (onveranderlijke stukken,
afsluiten, heropenen, bankimport, dubbele facturen) gelden voor beide landen. Wat daar staat over de
Nederlandse btw, rubrieken, factuureisen, afronding op hele euro's, XAF en het Nederlandse rekeningschema geldt
alleen voor een Nederlandse administratie. De code staat in de mappen `belgium` onder `src/core` en `src/services`.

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
- **XSD** schema's van Intervat, versie 0.7: `NewTVA-in`, `NewICO-in` en `NewLK-in`. Sinds 26-12-2026 versie 0.9 (BE26), in `tests/fixtures/belgie/intervat`
- **KB1** koninklijk besluit nr. 1 (facturen), art. 5 en art. 20
- **PRA** tekst van KB nr. 1 art. 20 §3: practicali.be

## Vastgelegd voor België

| # | Beslissing | Bron |
|---|---|---|
| BE1 | Elke journaalregel met btw draagt het rooster van de aangifte als label. Aankopen krijgen het label `IN`; pas het rapport verdeelt dat over 81, 82 en 83. Zo blijft een rooster altijd herleidbaar tot de boekingen. | Keuze; roosters: ODOO, KAL |
| BE2 | Uitgaande handelingen: 00 (0% en bijzondere regeling), 01 (6%), 02 (12%), 03 (21%), 44 (EU-diensten), 45 (medecontractant), 46 (EU-goederen), 47 (uitvoer en buitenland). Aankopen gaan volgens de rekening: klasse 60 naar 81, klasse 2 naar 83, de rest naar 82. EU-goederen ook in 86, EU-diensten ook in 88, andere verleggingen ook in 87. Btw: 54, 55, 56, 57 verschuldigd; 59 aftrekbaar. XX en YY zijn de totalen, 71 is te betalen, 72 terug te krijgen. | ODOO, KAL |
| BE3 | Creditnota's staan niet negatief in het gewone rooster, maar in een eigen rooster. Verkoop: 48 (bij 44 en 46) of 49 (de rest), met de btw in 64. Aankoop: 85 of 84 (bij 86 en 88), met de teruggestorte btw in 63. Bij aankopen met verlegging vermindert de creditnota ook 86, 87 of 88, en staan de verlegde btw en haar aftrek allebei in 62. | ODOO |
| BE4 | Deels aftrekbare btw: code `I21A50` trekt de helft af (auto's); de andere helft is kost. `INAFTR` boekt inclusief btw, zonder aftrek (restaurant). Het percentage is data op de btw-code: een eigen verhouding voor beroepsgebruik voeg je als nieuwe code toe. | Btw-wetboek art. 45; ODOO |
| BE5 | Aangifte per kwartaal (standaard) of per maand, instelbaar per administratie. Kwartaal: uiterlijk de 25e van de maand erna, zonder verschuiving in het weekend. Maand: uiterlijk de 20e, een weekend of feestdag schuift door naar de volgende werkdag. Uitzondering: kwartaal 1 van 2026 op 27 april. De intracommunautaire opgave heeft dezelfde datum. Overstappen van maand naar kwartaal kan als de laatste maand van het kwartaal is afgesloten. | KAL, BLG |
| BE6 | De aangifte is exact tot op de cent, zonder afronding. Een rooster kan niet negatief zijn; de app maakt dan geen bestand en zegt welk rooster het is. Een nihilaangifte heeft rooster 71 met 0. | XSD |
| BE7 | Rechtsvormen: vennootschap (de standaard bij een Belgische administratie) en eenmanszaak. Vennootschap: het resultaat gaat bij de jaarafsluiting naar 140000, kapitaal en reserves blijven staan, en privéuitgaven lopen via 489100 Rekening-courant bestuurder. Eenmanszaak: resultaat en privé gaan naar 100000. De rechtsvorm staat vast na de eerste boeking. | Boekhoudkundige keuze |
| BE8 | Rekeningschema volgens het minimum algemeen rekeningstelsel (MAR), met zes cijfers. Elke bankrekening krijgt een eigen rekening: 550000, 550100, enzovoort. | KB van 21-10-2018; ODOO |
| BE9 | Op de factuur: naam, adres, ondernemingsnummer (bij een vennootschap met "RPR"), btw-nummer, datum, volgnummer, btw per tarief en bij een vrijstelling of verlegging de reden. De clausule voor de medecontractant geldt sinds 1-1-2023. Een controlecijfer bewaakt het ondernemings- en btw-nummer. Elke factuur krijgt een gestructureerde mededeling (`+++123/4567/89002+++`) uit het factuurnummer; de bankimport herkent die. De rechtbank van de zetel vult de gebruiker in als voettekst. | KB1 art. 5; PRA (KB 26-10-2022, BS 10-11-2022) |
| BE10 | De intracommunautaire opgave bevat per klant de bedragen uit 44 (code S) en 46 (code L), verminderd met de creditnota's uit 48. Een klant zonder geldig EU-btw-nummer houdt het bestand tegen. | XSD; KAL |
| BE11 | Klantenlisting: Belgische btw-plichtige klanten met meer dan 250 euro omzet zonder btw in het kalenderjaar, zonder verkoop die vrijgesteld is onder artikel 44. Uiterlijk 31 maart. Is er niets te melden, dan zegt de laatste aangifte van het jaar dat. | [FOD Financiën](https://financien.belgium.be/nl/ondernemingen/btw/aangifte/jaarlijkse_klantenlisting); KAL |
| BE12 | Daelder maakt de XML-bestanden voor Intervat (aangifte, intracommunautaire opgave, klantenlisting). De gebruiker laadt ze zelf op; de app dient niets in. De aangifte en de opgave kunnen pas na het afsluiten van de periode. Terugbetaling vraag je bij het maken van het bestand, hooguit het bedrag in 72. | XSD |
| BE13 | Btw op een kassaticket zonder klantgegevens is niet aftrekbaar. De app waarschuwt, maar blokkeert niet. | KB1; KB nr. 3 art. 3 |
| BE14 | De vrijstellingsregeling voor kleine ondernemingen wordt niet ondersteund. De database weigert ze, met dezelfde controle als voor de KOR (B22). | Keuze |
| BE15 | Tarieven 6%, 12% en 21% zijn data op de btw-code. Sinds 1-3-2026 vallen hotels en campings onder 12% en pesticiden onder 21%. De gebruiker kiest de code; de app kent het tarief per product niet. | TAR |
| BE16 | Een correctie van een ingediende aangifte gaat in de eerstvolgende open periode. | BLG |
| BE17 | Het land hoort bij de administratie (`bookkeeping_country`), Nederland is de standaard. Het bepaalt het rekeningschema, de btw-codes, de rechtsvormen en de aangifte. Het staat vast na de eerste boeking, net als de rechtsvorm. Bestaande administraties blijven Nederlands en de Belgische migratie wijzigt hun gegevens niet. Een Nederlandse btw-code past niet op een Belgische administratie en omgekeerd; de database bewaakt dat. | Keuze eigenaar 24-12-2026 |
| BE18 | Auditfiles in XAF zijn een Nederlands formaat. De import is er daarom alleen voor een Nederlandse administratie. | Keuze |
| BE19 | De bankimport leest ook CODA (versie 1 en 2), de csv van KBC/CBC en Belfius en de Excel-export van Argenta, zonder tussenstap via een ander bestand. Eén bestand kan meer rekeningen bevatten: alles wordt geïmporteerd of niets. Alleen EUR. De herkenning hangt af van de inhoud, niet van het land of de bestandsnaam. | [Febelfin, CODA 2.7](https://febelfin.be/media/pages/publicaties/2023/febelfin-standaarden-voor-online-bankieren/5d601609cd-1754302976/standard-coda-2.7-en.pdf) |
| BE20 | CODA: één transactie per beweging op het afschrift (detailnummer 0000). De details van een verzamelbetaling tellen niet opnieuw mee en blijven bij de brongegevens. De bewegingen moeten optellen tot de totalen in record 9; een ontbrekend afschrift geeft een waarschuwing. | Febelfin, CODA 2.7 |
| BE21 | Een kredietkaart is een aparte rekening. De zichtrekening toont alleen de maandelijkse afschrijving; de aankopen daar ook boeken zou ze dubbel tellen. De afrekening komt op de datum van debet als ontvangst op de kaart. De afrekening en de afschrijving boek je allebei als overboeking tussen eigen rekeningen. | Boekhoudkundige keuze |
| BE22 | Daelder verzint geen saldo. Argenta geeft er geen, en het laatste saldo van Belfius telt alleen als de export tot dat moment loopt en niet gefilterd is. Anders zegt de import dat hij niet kan nagaan of er transacties ontbreken. | Keuze |
| BE23 | De Belgische migraties hebben een eigen map (`src/db/migrations-belgium`) en een eigen tabel (`drizzle.__belgium_migrations`) en draaien na die van Daelder zelf, in dezelfde transactie. Zo kunnen de nummers nooit botsen. Een database die ze nog als 0015 en 0016 heeft uitgevoerd, wordt bij het bijwerken omgezet; boekingen, afgesloten perioden en keuzes blijven gelijk (`tests/integration/belgium/upgrade.test.ts`). Een nieuwe migratie van Daelder die een controle op rechtsvorm, btw-tijdvak, btw-code of bankformaat vervangt, vraagt ook een nieuwe Belgische migratie. | Keuze |
| BE24 | De Belgische rechtsvormen hebben een eigen profiel (`src/core/belgium/legal-form-profiles.ts`), naast de Nederlandse uit B106. Een vennootschap houdt kapitaal en reserves bij de jaarafsluiting. Haar rekening-courant bestuurder (489100) heeft de rol `shareholder_current_account`. De Nederlandse regels voor de bv gelden er niet: resultaatbestemming, termijnen bij de KVK en de grens voor excessief lenen. | Keuze; BE7 |
| BE25 | Een Belgische administratie doet altijd btw-aangifte, per kwartaal of per maand. "Geen btw-aangifte" (B82) is er alleen voor Nederland; zie OE13. | Keuze |
| BE26 | De drie bestanden voor Intervat worden bij elke testronde gecontroleerd met de officiële schema's 0.9, zonder netwerk. Die kennen ook Kroatië en Noord-Ierland. Goederen naar een klant in Noord-Ierland (btw-nummer met `XI`) tellen als EU-levering: rooster 46 en code L. Diensten niet, want daarvoor hoort Noord-Ierland bij het Verenigd Koninkrijk. Griekenland heet in de bestanden `EL`. Een te lang adres of een ongeldig e-mailadres weigert de app voor het bestand er is. | XSD; [herkomst en hashes](../tests/fixtures/belgie/intervat/SOURCES.md); protocol Ierland/Noord-Ierland, art. 8 |
| BE27 | Btw op auto's met gemengd gebruik. Er zijn drie methodes: 1 rittenadministratie, 2 een formule met de afstand tussen woning en werk, 3 een forfait van 35%. Het forfait geldt voor alle auto's met gemengd gebruik samen, minstens vier kalenderjaren, en alleen bij meer dan 10% beroepsgebruik. De aftrek is nooit hoger dan 50%. De code `I21A35` splitst de btw op de cent: 35% naar rooster 59, de rest is kost. De eigenaar kiest onder Instellingen welke code Daelder voorstelt op 241000 en 614100; `I21A50` blijft de standaard. Een andere keuze verandert geen boeking en geen concept. Een andere verhouding (methode 1 of 2) voeg je als eigen btw-code toe (BE4). | Btw-wetboek art. 45 §2; [Baker Tilly](https://bakertilly.be/nl/news/aftrek-btw-van-gemengd-gebruikte-bedrijfsmiddelen/); [KPMG](https://home.kpmg/be/en/home/insights/2021/03/ixt-vat-deductibility-for-mixed-use-cars.html) |
| BE28 | Een btw-correctie die uit geen factuur volgt, komt in rooster 61 (in het voordeel van de Staat) of 62 (in het voordeel van de onderneming). Daelder zet een memoriaalconcept klaar: 61 credit op 451000, 62 debet op 411000, met een gekozen tegenrekening. De reden is verplicht, een bewijsstuk mag erbij. De regel heeft geen btw-code; de database staat dat alleen toe voor 61 en 62, in een memoriaal van een Belgische administratie. Het bedrag is altijd positief; het rooster zegt voor wie het is. Een afgesloten btw-periode weigert de correctie; ze gaat dan mee in een open periode (BE16). Een creditnota hoort hier niet: die heeft 63 en 64 (BE3). De app berekent geen herzieningen. | XSD; [zelfstandige.vlaanderen](https://www.zelfstandige.vlaanderen/wat-zijn-de-verschillende-roosters-bij-de-btw-aangifte/) |

## Open vragen voor België

| # | Vraag | Gevolg tot het is opgelost |
|---|---|---|
| OE1 | Hoort onderaanneming op 602000 in rooster 81 of 82? | De app zet klasse 60 volledig in 81. |
| OE2 | Horen verkopen die vrijgesteld zijn onder artikel 44 in rooster 00 of nergens? | Ze komen in geen rooster. |
| OE3 | Btw op diensten van buiten de EU: rooster 56 of 57? | 56, met de grondslag in 87. 57 is alleen voor invoer met vergunning ET 14.000. |
| OE4 | Driehoeksverkeer (code T in de opgave). | Niet ondersteund. |
| OE5 | Rooster 61 en andere herzieningen. | De app vult 61 niet in; het btw-overzicht zegt dat. Sinds 26-12-2026 boek je een correctie zelf in 61 of 62 (BE28). Open blijft de berekening van de jaarlijkse herzieningen en op welke tegenrekening ze horen: vraag dat aan je boekhouder. |
| OE6 | Bestemming van het resultaat van een vennootschap (dividend, wettelijke reserve, 69x). | Alleen via een memoriaalboeking. |
| OE7 | Gebroken of verlengd boekjaar. | Alleen het kalenderjaar. |
| OE8 | De rekening-courant van de bestuurder met een debetsaldo is een vordering. | De balans toont ze als negatieve schuld. |
| OE9 | De bestanden voor Intervat zijn gecontroleerd met schema 0.7, niet op Intervat zelf. Het actuele schema voor de aangifte is 0.9. Schema 0.7 van de opgave kent Kroatië en Noord-Ierland niet. | Laad het eerste bestand op en kijk het na voor je ondertekent. Sinds 26-12-2026 is de controle met schema 0.9 en worden Kroatië en Noord-Ierland aanvaard (BE26). Een eerste bestand opladen in Intervat blijft een controle die je zelf doet. |
| OE10 | Een memoriaalcorrectie houdt het oorspronkelijke rooster en kan het negatief maken. | De app weigert dan het bestand (BE6). |
| OE11 | De forfaitaire aftrek van 50% voor auto's hangt af van de gekozen methode. | `I21A50` is een standaard, geen advies. Sinds 26-12-2026 kan je onder Instellingen ook het forfait van 35% kiezen (BE27). Open blijft welke methode voor jou geldt, en de lichte vracht: die heeft eigen percentages, en de app kent geen verschil tussen een personenwagen en een bestelwagen. |
| OE12 | De csv-, Excel- en pdf-bestanden zijn alleen met verzonnen voorbeelden getest. De uitgavenstaat met terugbetalingen is niet gezien. | Kijk de eerste import na. De transacties op de uitgavenstaat moeten optellen tot het totaal, anders wordt het bestand geweigerd. |
| OE13 | Hoe werkt een Belgische administratie zonder btw-aangifte, zoals een holding zonder btw-plicht of een vrijgestelde ondernemer? Die kan toch een bijzondere aangifte nodig hebben. | De keuze is er niet in België. De database weigert ze. |
