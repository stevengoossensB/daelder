# Daelder: boekhoudapp voor Nederlandse ondernemers, met een profiel per rechtsvorm

## Doel
Een zelf-gehoste webapp voor de ondernemer en wie die toegang geeft, zoals een boekhouder,
met een multi-tenant datamodel, die Moneybird vervangt voor een zzp'er
(eenmanszaak, btw-plichtig, kwartaalaangifte) met weinig omzet en vooral kosten.
De gebruiker is ontwikkelaar, geen boekhouder: de app moet boekhoudkundig correct
zijn zonder dat de gebruiker journaalposten hoeft te begrijpen.

## Uitgangspunten
- Dubbel boekhouden onder de motorkap. Elke factuur, bon en banktransactie leidt
  tot een journaalpost waarvan debet en credit gelijk zijn. De UI toont facturen,
  bonnen en transacties; het grootboek is een rapport, geen invoerscherm.
- Alle rapporten (btw, winst-en-verlies, balans) worden afgeleid uit journaalposten,
  nooit apart bijgehouden.
- Geld is altijd integer centen. Btw afronden per factuur, niet per regel.
- Definitieve stukken zijn onveranderlijk. Corrigeren gaat via een creditfactuur of
  een tegenboeking. Afgesloten perioden accepteren geen boekingen. Hoort de btw van een
  boeking in een kwartaal waarvan de aangifte al is afgesloten, dan wordt ze na een bevestiging
  een correctie op die aangifte: het kwartaal blijft dicht, en de btw gaat mee in de volgende
  aangifte of in een suppletie (punt 11).
  Heropenen kan alleen met een script (B65-B68), niet in de app en niet via MCP.
  Een administratie verwijderen kan alleen in haar geheel (punt 16), nooit een deel ervan.
- Multi-tenant datamodel. De tenant is de administratie. Tabellen: users,
  administrations, memberships (met rol). Elke andere tabel heeft administration_id,
  met samengestelde foreign keys zodat verwijzingen binnen een administratie blijven.
  Postgres row-level security op elke tabel; de app zet per transactie de actieve
  administratie en draait onder een rol zonder BYPASSRLS, migraties onder een aparte
  rol. Factuurnummers zijn uniek en doorlopend per administratie. Documenten staan
  onder een prefix per administratie. Publieke aanmelding en billing bouwen we niet:
  de eigenaar nodigt mensen uit. Wie Daelder voor anderen draait, sluit daarvoor een eigen programma
  aan via de beheerkoppeling (punt 15).
- Alles wat AI voorstelt (bon-extractie, match-suggesties) is een voorstel dat de
  gebruiker bevestigt. Niets wordt automatisch geboekt.
- Nederlandse UI, Nederlandse boekhoudtermen, bedragen als EUR 1.234,56,
  datums als dd-mm-jjjj.

## Functionaliteit v1
0. Eerste keer inloggen: rechtsvorm (eenmanszaak, vof of maatschap, bv, ook als holding, of
   stichting of vereniging), bij een vof of maatschap de vennoten met hun winstpercentage, de naam, of er btw-aangifte is en de start
   van de boekhouding. Eén scherm. De andere bedrijfsgegevens vraagt de app op het eerste concept van een
   verkoopfactuur waarvoor ze nodig zijn. Eenmalig, niet via MCP.
1. Instellingen: bedrijfsgegevens (naam, adres, KVK, btw-id, IBAN), logo,
   factuurnummerformaat, btw-tijdvak (kwartaal of geen btw-aangifte), KOR aan/uit.
   Bij een vof of maatschap ook de vennoten (twee tot negen) en hun percentages; alleen de eigenaar.
2. Grootboekschema: standaard schema per rechtsvorm (eenmanszaak, vof of maatschap, bv, en
   stichting of vereniging) als seed:
   een gedeeld deel (omzet, kosten per categorie, bank, debiteuren, crediteuren, btw te
   betalen/te vorderen) en het eigen vermogen van de rechtsvorm (bij een eenmanszaak
   prive-opnamen en -stortingen en eigen vermogen; bij een vof of maatschap per vennoot kapitaal,
   stortingen, opnamen en inkomstenbelasting; bij een bv kapitaal, reserves en
   onverdeeld resultaat, plus rekening-courant, belastingen, lonen en deelnemingen; bij een
   stichting of vereniging vrij vermogen, bestemmingsreserves en bestemmingsfondsen, plus
   contributies, giften, subsidies, activiteiten en voorgeschoten bedragen).
   Rekeningen zijn aanpasbaar.
3. Btw-codes als data: 21%, 9%, 0%, vrijgesteld, verlegd, EU-inkoop diensten,
   geen btw. Elke code heeft een mapping naar de aangifterubrieken
   (1a, 1b, 1e, 2a, 3b, 4a, 4b, 5b).
4. Contacten (klanten en leveranciers) en producten/diensten, naar keuze met een eigen nummer.
5. Verkoopfacturen: concept > definitief > betaald. Nummer pas bij definitief maken,
   doorlopend zonder gaten. Voldoet aan de Nederlandse factuureisen. Pdf-generatie.
   Creditfacturen. Naar keuze met een SEPA-QR-code om te betalen, of met een eigen link om online te betalen: een vaste
   link met invulvelden, of een betaalverzoek dat je op het concept plakt. De app opent die link niet en ziet niet of hij is
   gebruikt. Invulvelden in de teksten (maand, kwartaal,
   factuurnummer) volgen de factuurdatum. De pdf is
   in het Nederlands; de eigenaar kan Engels, Duits en Frans toevoegen en kiest dan per klant en per factuur.
   Is mail ingesteld, dan kun je een definitieve factuur of creditfactuur ook mailen, met de pdf erbij en eigen teksten.
   Je ziet de mail eerst en verstuurt hem zelf; de app mailt nooit iets vanzelf. Wat er is gemaild en of dat lukte, staat bij de factuur.
6. Inkoop: upload van pdf, foto (ook via telefooncamera) of e-factuur (UBL). De app leest een
   e-factuur en een pdf met tekst zelf, met vaste regels. Is er een sleutel van Claude of OpenAI
   ingesteld, dan leest die de pdf's en foto's uit, met een strikt schema; een e-factuur gaat
   nooit naar buiten. Het gaat om leverancier, datum, totaal, btw-bedrag en -tarief. Bij twijfel
   blijft een veld leeg. Gebruiker bevestigt en kiest de kostencategorie; de app
   onthoudt de categorie per leverancier. Een factuurnummer dat bij die leverancier al is
   geboekt, vraagt om bevestiging.
7. Bank: import van CAMT.053 (xml, ook in de zip die een bank geeft) en CSV (van ING, begin met
   de bestanden in fixtures/, en van bunq). Een vast scherm helpt bij het bijwerken: tot welke dag de bank bij is, hoe je
   het bestand bij je eigen bank downloadt, en of het saldo aansluit. De app herinnert eraan. Idempotent: hetzelfde of een overlappend bestand opnieuw importeren
   geeft geen dubbele transacties. Staat een betaling er door twee formaten toch dubbel in, dan markeert de gebruiker er een als dubbel:
   die blijft bewaard en telt niet mee. Per transactie: koppelen aan een openstaande
   factuur of bon (suggesties op bedrag, naam, factuurnummer in omschrijving),
   direct boeken op een grootboekrekening, of markeren als prive (bij een vof of maatschap:
   van welke vennoot; bij een bv: rekening-courant aandeelhouder). Een stichting of vereniging
   heeft geen prive: wat een bestuurslid of vrijwilliger voorschiet is een schuld aan die persoon,
   en terugbetalen via de bank haalt die schuld eraf. Boekingsregels:
   "tegenpartij bevat X > boek op rekening Y met btw-code Z".
   Voor Belgische banken ook CODA, de csv van KBC/CBC en Belfius, de Excel-export van Argenta en
   de pdf-uitgavenstaat van een Belfius-kredietkaart, rechtstreeks naar de database. Bij elke banktransactie en elke
   memoriaalboeking kunnen stukken, zoals een contract, brief of berekening. Toevoegen kan altijd,
   weghalen alleen zolang er niets mee is geboekt.
8. Rapporten per periode: btw-overzicht per rubriek met drill-down naar de
   onderliggende boekingen, winst-en-verliesrekening, balans, openstaande posten,
   grootboekkaart per rekening en kolommenbalans (allebei voor afsluiting, of zoals
   geboekt). Bij een vof of maatschap ook het kapitaal per vennoot: begin,
   stortingen, opnamen, winstaandeel en eind. Bij een stichting of vereniging heet de
   winst-en-verliesrekening staat van baten en lasten, en laten de openstaande posten per persoon
   zien wat nog terug te betalen is.
9. Export: alle tabellen als CSV, alle documenten als zip (met een lijst die zegt bij welke
   boeking een stuk hoort), jaaroverzicht als pdf, auditfile (XAF 4.0) per boekjaar.
10. Dashboard: te betalen/te ontvangen btw dit kwartaal, onverwerkte transacties,
    bonnen zonder transactie, openstaande facturen.
11. Periode afsluiten (kwartaal na aangifte, jaar na jaarafsluiting). Bij een bv daarna de
    resultaatbestemming: een memoriaalconcept dat het resultaat verdeelt over reserves en
    dividend, na het besluit van de aandeelhouders. Bij een vof of maatschap verdeelt de
    jaarafsluiting het resultaat over de vennoten: een voorstel op percentage, waarvan de bedragen
    aan te passen zijn. De verdeling is samen altijd precies het resultaat. Bij een stichting of
    vereniging gaat het resultaat naar het vrije vermogen; bestemmingsreserves en -fondsen verandert
    de jaarafsluiting niet. Wie ze wil wijzigen, boekt dat zelf, meestal met een memoriaal.
    Een fout in een afgesloten btw-aangifte verbeter je met een correctie: een inkoopstuk,
    verkoopfactuur, bankboeking, memoriaalboeking of tegenboeking die zegt welk kwartaal ze
    verbetert. Bij het afsluiten van het volgende kwartaal vraagt de app per verbeterd kwartaal
    of de correcties meegaan, als ze samen hooguit EUR 1.000 btw zijn. Is het meer, of wil je
    niet wachten, dan maakt de app de cijfers voor een suppletie over dat kwartaal: alle
    rubrieken zoals ze hadden moeten zijn, wat eerder is aangegeven en het verschil. Die sluit
    je af zoals een kwartaal. Rubriek 3b van een correctie blijft bij het kwartaal van de fout,
    voor de brief aan de Belastingdienst en de correctie in de opgaaf ICP. Alleen voor kwartalen
    waarvan de aangifte in Daelder is afgesloten, tot vijf jaar na het jaar van het kwartaal.
12. MCP-server op /mcp (Streamable HTTP, stateless, OAuth 2.1 via Better Auth, scopes
    read en write). UI en MCP-tools roepen dezelfde functies in src/services aan;
    geen logica in de tools zelf. Lezen: transacties, documenten, facturen,
    btw-overzicht, rapporten, open posten, grootboekrekeningen. Schrijven:
    factuurconcept, contact, bon uploaden, bankbestand importeren, transactie boeken of als dubbel markeren,
    boekingsregel, een stuk bij een memoriaalboeking of banktransactie doen of weer weghalen. Een boeking
    die een correctie op een afgesloten btw-aangifte wordt, vraagt ook via MCP een uitdrukkelijke bevestiging
    in de aanroep, en de AI vraagt die eerst aan de gebruiker. Niet via MCP: factuur definitief maken, factuur mailen
    (wat er is gemaild is wel te lezen), periode of suppletie afsluiten of heropenen, beginnen met een auditfile of
    beginbalans, verwijderen, instellingen, mensen en rollen beheren, je eigen passkeys, wachtwoord en herstel, een
    administratie op alleen-lezen zetten, en de beheerkoppeling. Elke mutatie komt in een audit log met bron (ui/mcp),
    en bij stamgegevens (zoals contacten, producten, rekeningen en bedrijfsgegevens) met de oude en de nieuwe waarde;
    write-tools accepteren een idempotency key.
13. Toegang voor anderen: de eigenaar nodigt per administratie iemand uit met een link (7 dagen
    geldig, een keer te gebruiken, in te trekken), wijzigt de rol en
    trekt de toegang in. Rollen: Eigenaar, Volledig (de hele boekhouding, niet de bedrijfsgegevens
    en niet de toegang van anderen), Klaarzetten (concepten en uploaden, niet boeken) en Alleen lezen
    (alles bekijken en exporteren). De rechten gelden in de UI en via MCP; de laatste eigenaar kan
    niet weg. Iedereen met toegang ziet wie wat deed. Wie bij meer administraties hoort, wisselt daartussen.
    Is mail ingesteld, dan mailt de app de link, hooguit drie keer per administratie per dag, en ziet de
    eigenaar hem niet. Zonder mail krijgt de eigenaar de link en stuurt die zelf door.
    Inloggen gaat met een passkey. Is mail ingesteld, dan kan het ook met e-mailadres en wachtwoord, met op een
    nieuw apparaat een code uit de mail. Wie er niet meer in kan, herstelt de toegang dan zelf met een link in de
    mail. Zonder mail zijn er alleen passkeys en maakt de beheerder op de server een nieuwe link. Een account
    ontstaat alleen met een link, nooit door openbare aanmelding, en houdt altijd minstens een manier om in te loggen.
14. Alleen-lezen stand: wie de server beheert, kan een hele administratie op alleen-lezen zetten en weer
    vrijgeven. Iedereen met toegang kan dan nog alles bekijken, exporteren en downloaden, en een eigenaar kan
    de toegang van anderen intrekken. Eigen passkeys en sessies beheren blijft ook mogelijk. Al het andere wordt
    geweigerd, voor elke rol, in de UI en via MCP. De database dwingt dit af en de app kan de stand niet zelf
    opheffen. De app toont sinds wanneer de stand geldt.
15. Beheerkoppeling, standaard uit: een ander programma op dezelfde server kan vier dingen vragen, en niets
    anders: een administratie met een startlink voor de eerste eigenaar aanmaken, alleen-lezen aan- of
    uitzetten, een administratie verwijderen (punt 16), en de status opvragen. De koppeling draait apart van
    de app, met een eigen sleutel en een eigen databaserol, en is niet bedoeld voor het internet. Ze geeft geen
    boekhoudgegevens terug en geeft nooit toegang tot een bestaand account. Elke opdracht mag veilig worden
    herhaald en wordt vastgelegd. Valt het andere programma uit, dan werkt de app gewoon door.
16. Administratie verwijderen: alle gegevens en documenten van een administratie, voorgoed. Via de
    beheerkoppeling kan dat pas als de administratie minstens 30 dagen onafgebroken op alleen-lezen staat, zodat
    er tijd is om alles te downloaden. Wie de server beheert kan het ook met een script, na bevestiging. Niet in
    de app en niet via MCP. In oude backups blijven de gegevens staan tot die zijn opgeruimd.
17. Overstappen van een ander pakket, een keer per administratie: met een auditfile (XAF), of zonder
    auditfile aan het begin van een boekjaar. Dan vult de gebruiker de balans van 31 december in, en de
    verkoop- en inkoopfacturen die nog openstaan. Die tellen niet mee in het resultaat en niet in een
    btw-aangifte. Het is een boeking die daarna vastligt, en voor de start kan niets meer worden geboekt.
    Een fout in een saldo is met een memoriaalboeking te verbeteren, behalve bij een bankrekening.
    Niet via MCP; de facturen zelf zijn er daarna wel te lezen en te betalen.

## Buiten scope v1
PSD2-bankkoppeling, btw-aangifte indienen via Digipoort, e-facturen versturen of via Peppol
ontvangen, offertes, periodieke facturen, herinneringen, urenregistratie, activa/afschrijvingen,
ICP-opgave, publieke aanmelding, abonnementen en billing (ook niet via de beheerkoppeling: die kent geen
prijzen of betalingen), betalingen ophalen bij een betaaldienst.
Voor de bv: salarisadministratie, aangiften vennootschapsbelasting, dividendbelasting en
loonheffingen, de jaarrekening opstellen en deponeren, consolidatie, een fiscale eenheid en
een boekjaar dat geen kalenderjaar is.
Voor de vof en de maatschap: de cv, in- en uittreden van een vennoot tijdens het jaar, de aangifte
inkomstenbelasting per vennoot, en het berekenen van arbeidsbeloning of rente over kapitaal.
Voor de stichting en de vereniging: ledenadministratie en contributie innen, begroting, aangifte
vennootschapsbelasting, de publicatie voor een ANBI en gedeeltelijke btw-aftrek.
Ontwerp wel zo dat bankkoppeling (zelfde interface als bestandsimport) en
afschrijvingen later passen.

## België als tweede land
Een administratie is Nederlands (de standaard) of Belgisch. Alles hierboven blijft gelden; voor een Belgische
administratie komt dit erbij of ervoor in de plaats. De keuzes met bron staan in docs/beslissingen-belgie.md (BE1-BE18).
- Het land kies je bij de eerste keer inloggen. Het staat vast na de eerste boeking.
- Rechtsvormen: vennootschap en eenmanszaak. Een ondernemingsnummer in plaats van een KVK-nummer.
- Rekeningschema volgens het minimum algemeen rekeningstelsel (MAR).
- Btw-codes voor 21%, 12%, 6% en 0%, medecontractant, EU en invoer, met een mapping naar de roosters van de aangifte.
- Btw-aangifte per kwartaal of per maand, tot op de cent.
- Intracommunautaire opgave en jaarlijkse klantenlisting.
- XML-bestanden voor Intervat (aangifte, opgave en klantenlisting). De gebruiker laadt ze zelf op.
- De app zelf in het Nederlands, Frans of Engels, gekozen per browser (BE86). Nederlands is de standaard. Wat je zelf intikt, boekingen, exports en MCP
  worden niet vertaald.
- Verkoopfacturen met de Belgische vermeldingen en een gestructureerde mededeling, die de bankimport herkent.
- Lezen via MCP: Belgisch btw-overzicht, btw-periode, intracommunautaire opgave en klantenlisting.
- Een e-factuur in UBL 2.1 (Peppol) uploaden bij Inkoop of via MCP. De app leest hem zonder AI (BE29).
- Een definitieve verkoopfactuur of creditfactuur versturen via Peppol, met een eigen account bij een aanbieder (Peppyrus), en
  zien of ze is afgeleverd. Elke factuur gaat hoogstens één keer weg. Versturen en de koppeling instellen kan alleen in de
  app; de status is te lezen via MCP (BE67).
- E-facturen van leveranciers ontvangen via dezelfde aanbieder, elk uur of met een knop. Ze worden inkoopconcepten en het
  origineel blijft bewaard. Ophalen en bekijken kan ook via MCP. Dit staat standaard uit (BE67).
- Van een definitieve verkoopfactuur of creditfactuur een e-factuur (UBL, Peppol BIS Billing 3.0) downloaden, met de pdf erin, of
  lezen via MCP (BE65). De gebruiker verstuurt het bestand zelf of via Peppol (BE67). Mail je de factuur, dan gaat het mee als bijlage (BE66).
- Een pdf of foto bij Inkoop wordt eerst op de eigen computer gelezen, met de tekst van de pdf of met OCR, ook zonder sleutel
  voor een AI-aanbieder. AI is een aanvulling als er een sleutel is (BE47). In een
  Nederlandse administratie geldt punt 6; daar leest OCR een scan of foto als er geen AI is ingesteld (BE49).
- Btw op auto's: de eigenaar kiest welke btw-code de app voorstelt, 50% of het forfait van 35% (BE27). Dit is een instelling
  en staat dus niet in MCP.
- Btw-correcties in rooster 61 en 62 met een verplichte reden en een optioneel bewijsstuk (BE28). Via de UI en via MCP als
  memoriaalconcept; definitief maken gebeurt in de app.
- Activaregister: een investering uit een geboekt inkoopstuk, het afschrijvingsschema, de jaarlijkse afschrijving en verkoop of
  buitengebruikstelling (BE30). Via de UI en via MCP als memoriaalconcept.
- Omzet naast de btw-aangiften: per jaar het verschil tussen de boeken en de aangiften, met de reden en de boekingen (BE91). Via de UI en
  via MCP. Een verschil uitleggen kan alleen in de app, bij Jaarcontrole.
- Rente op de rekening-courant van de bestuurder: uit het dagsaldo, met rentevoeten die de gebruiker kiest (BE93). Via de UI en via MCP als
  memoriaalconcept.
- Kasprognose per week uit het banksaldo, open en terugkerende facturen, btw, leningen en eigen verwachte bedragen, met wat ze niet weet, voor beide landen (BE98). Via de UI en via MCP; een verwacht bedrag verwijderen kan alleen in de app.
- Budget per rekening per jaar, verdeeld over de maanden, naast wat er geboekt is, voor beide landen (BE97). Nooit een journaalpost. Via de UI en via MCP.
- Winst en verlies en de balans naast dezelfde periode of dag een jaar eerder, voor beide landen (BE96). Via de UI en via MCP.
- Dividend van een vennootschap: de verdeling van het resultaat, de uitkeringstesten, de roerende voorheffing en ontwerpen van verslag en notulen
  (BE95). Via de UI en via MCP als memoriaalconcept; definitief maken gebeurt in de app.
- Leningenregister: het aflossingsplan, de splitsing van een aflossing in kapitaal en rente, en de boekingen op het einde van het jaar
  (BE94). Via de UI en via MCP; een lening verwijderen kan alleen in de app.
- Kosten en opbrengsten over twee jaren verdelen: twee boekingen die samen horen, op 31 december en 1 januari (BE31). Via de UI en
  via MCP als memoriaalconcept.
- Boekhouding als Excel: kolommenbalans, grootboek, journaal, klanten en leveranciers van een jaar in een werkboek voor de boekhouder (BE82).
  Via de UI en via MCP, bij de andere exports.
- Vorige jaarrekening (vennootschap): het XBRL-bestand van de Nationale Bank inlezen als beginbalans en ter vergelijking, met per
  totaal wat er nog na te kijken is. Een bestand van een andere onderneming wordt geweigerd.
- Jaarrekening (vennootschap): de cijfers in het micro- of verkort model, een lijst van wat nog ontbreekt, het XBRL-bestand voor de
  Nationale Bank en een leesbare pdf (BE34). De gegevens die de boekhouding niet weet, vult de gebruiker in, via de UI of via MCP.
  Neerleggen gebeurt niet door de app.
- Pakket voor de Nationale Bank (vennootschap): de jaarrekening met de contactpersoon en het gebruikte programma in één zip (BE120). Dezelfde
  contactpersoon kan als gevolmachtigde in de bestanden voor Intervat staan. Invullen via de UI of via MCP.
- Volledig model van de jaarrekening (vennootschap): dezelfde uitvoer, met alle rubrieken en de toelichting (BE111 tot BE114). Wat uit
  de boekingen volgt, is ingevuld; de gebruiker vult de rest in of past aan, via de UI of via MCP. Een vorige jaarrekening in het
  volledig model kan ook ingelezen worden. Wat er niet in zit, staat in OE71.
- Wagenregister (vennootschap): auto's met brandstof, CO2 en besteldatum, hun kosten en het aftrekbare en verworpen deel per jaar (BE35).
  Via de UI en via MCP. Er wordt niets geboekt.
- Vennootschapsbelasting (vennootschap): van het resultaat naar de belasting, per code van de aangifte en van 275U, met een lijst van wat
  nog voorlopig is (BE36). Via de UI en via MCP. De gebruiker typt de cijfers over in BizTax; de app dient niets in.
- Factuur in een andere taal: de wettelijke reden zonder btw staat er volledig in die taal, met de Nederlandse tekst erachter (BE84).
- Fiches 281.50: betaalde erelonen en commissies per begunstigde, wie een fiche nodig heeft en wat er ontbreekt (BE37). Via de UI en via
  MCP, behalve het rijksregisternummer en het verwijderen van persoonsgegevens: dat blijft in de app, voor de eigenaar. Nog geen bestand voor Belcotax (OE20).
- Betalingen naar belastingparadijzen (vennootschap): per begunstigde wat meetelt voor het formulier 275F, met de grens van 100.000 euro en
  een land dat de gebruiker bevestigt (BE81). Via de UI en via MCP; een toegevoegd land weghalen kan alleen in de app. Er wordt niets ingediend.
- Lonen: de totalen van het sociaal secretariaat worden een conceptboeking; verschillen met de boeken en de bank krijgen een uitleg met
  naam (BE38). Geen gegevens per persoon. Via de UI en via MCP.
- Vreemde valuta: bankrekeningen en leningen in een andere munt, met saldo in die munt, gerealiseerde en niet-gerealiseerde
  koersverschillen en de waardering aan het einde van het jaar (BE39). Bewegingen vul je in via de UI of MCP; bankbestanden blijven in euro.
- Stripe en Pleo: het uitbetalingsrapport van Stripe wordt gesplitst in verkopen, terugbetalingen en kosten over een
  tussenrekening; de export van Pleo komt bij Bank en de bonnen bij Inkoop (BE40, BE41). Wat niet zeker is, wordt gemeld en overgeslagen.
- Tussen eigen ondernemingen: facturen, betalingen en saldi van twee eigen administraties naast elkaar (BE42). Alleen in de app:
  niet via MCP, want een token leest een administratie. Er wordt niets geboekt.
- Steekproef inkoop: AI leest willekeurige geboekte stukken opnieuw en de app toont wat afwijkt van de boeking (BE43). Alleen met een
  sleutel voor een AI-aanbieder, met vooraf een schatting van de kosten. Er verandert geen boeking.
- Veel inkoopstukken tegelijk lezen: ze wachten tot je een maximum in geld of in aantal stukken geeft, met vooraf een schatting. Wat
  niet past, blijft wachten, en elk stuk krijgt een uitkomst met de reden (BE83). Via de UI en via MCP.
- Fiscaal advies voor een vennootschap: de app geeft zelf alleen cijfers en signalen, en bewaart het advies dat de gebruiker of een
  verbonden assistent schrijft, per versie en met een wettelijke basis, een bedrag en een datum per aanbeveling (BE44).
- Oude verkoopfacturen en creditnota's uit een vorig programma inlezen, uit e-facturen of een tabel, met hun pdf (BE55, BE56). Wat al
  in de vorige boekhouding staat, wordt bewaard zonder boeking. Via de UI; via MCP het voorbeeld en de facturen die geen boeking geven.
- Vorige boekjaren uit een back-up van Expert/M Plus overnemen: boekingen, klanten, leveranciers, bankrekeningen en wat nog openstaat
  (BE57 tot BE59). De betaalde facturen van die jaren staan zonder eigen boeking in de lijsten van Inkoop en Verkoop (BE62). Alleen in
  de UI, niet via MCP.

Voor beide landen:
- Jaarcontrole: een pagina per jaar met per stap wat klaar, te doen of na te kijken is, elk punt met een link naar het scherm dat
  het oplost (BE32). Een punt uitleggen kan alleen in de app; lezen kan ook via MCP.
- AI-instellingen: de eigenaar kiest per administratie de AI-aanbieder (Claude, OpenAI of alleen lezen op deze computer), het model en
  de API-sleutel, en test de verbinding (BE52). Zonder keuze gelden de instellingen van de server. Alleen in de app en niet via MCP,
  ook niet om te lezen: een sleutel hoort niet in een gesprek met een assistent.
- OpenAI kan de eigenaar ook koppelen door aan te melden met ChatGPT, als Daelder op zijn eigen computer draait (BE54). Ook dat kan
  alleen in de app en niet via MCP: tokens horen evenmin in een gesprek met een assistent.
- E-mailinstellingen: de eigenaar koppelt per administratie een mailaccount (Office 365 of Gmail), kiest het afzenderadres, de naam en het
  antwoordadres van gemailde facturen, en kiest de mailbox en mappen waar inkoopfacturen binnenkomen (BE68 tot BE70). Zonder keuze gaan
  facturen via de mailserver van de installatie. Mails over inloggen en uitnodigingen gaan altijd via die server. Alleen in de app en
  niet via MCP.
- Inkoopfacturen ophalen uit de mailbox (BE72), voor beide landen: zet de eigenaar dit aan, dan kijkt de app elk uur in de gekozen map en maakt
  van elke factuur een concept bij Inkoop. Er wordt niets geboekt en niets uit de mailbox verwijderd. Een verwerkte mail gaat naar de andere map;
  een mail zonder factuur blijft staan. Ophalen en bekijken wat er binnenkwam kan ook via MCP, de instelling niet.
- Betalingen zonder bon (BE73), voor beide landen: per jaar of kwartaal de betalingen die rechtstreeks als kost zijn geboekt zonder bon, met
  een teken waar btw is afgetrokken. Daar kan een bon bij de betaling worden bewaard zonder iets te boeken, en staat een mail klaar om de
  factuur op te vragen; de app verstuurt die niet. Lezen en toevoegen kan ook via MCP, loskoppelen alleen in de app.
- Terugkerende facturen (BE74), voor beide landen; de periodieke facturen uit punt "Buiten scope v1" kunnen hiermee wel. Een factuur keert om de
  zoveel maanden terug als concept, met de datum van die periode. Definitief maken en versturen blijft aan de gebruiker. Pauzeren en stoppen
  kan altijd. Het dashboard toont wat klaarstaat, wat later is klaargezet en wat niet lukte. Alles kan ook via MCP.
- Btw-nummers nakijken in VIES (BE75), voor beide landen: op verzoek bij een contact, en vanzelf voor een factuur zonder btw naar een ander
  EU-land definitief wordt. De uitslag blijft bewaard met de datum. Een nummer dat niet geldig is of een VIES die niet antwoordt geeft een vraag en
  houdt niets tegen. Alleen het btw-nummer gaat naar buiten. Nakijken kan ook via MCP.
- Voorgestelde boekingsregels (BE76), voor beide landen: is een tegenpartij in 24 maanden minstens drie keer en altijd gelijk geboekt, dan stelt de
  app een regel voor met het aantal boekingen. Overnemen, aanpassen of afwijzen is aan de gebruiker, en een afgewezen voorstel komt niet terug. Dit
  is tellen, zonder AI. Kan ook via MCP.
- Controle voor de btw-aangifte (BE77), voor beide landen, per kwartaal, maand of jaar: vijf vaste vragen aan de boekingen, van een mogelijke dubbele
  betaling tot btw zonder bon. Een punt verandert geen boeking en houdt het afsluiten niet tegen. Klopt het, dan legt de gebruiker het uit, met naam
  en datum; veranderen de cijfers, dan komt het terug. Lezen kan ook via MCP, uitleggen alleen in de app.
- Herinneringen voor openstaande verkoopfacturen (BE78), voor beide landen. Dit komt in de plaats van "herinneringen" in de lijst hierboven van wat
  buiten beeld blijft. Een herinnering vraagt het bedrag dat na betalingen en creditfacturen nog openstaat; een betaalde of gecrediteerde factuur krijgt er
  nooit een. Er is een eigen tekst voor de eerste en voor latere herinneringen, en een instelling voor het aantal dagen. De gebruiker controleert en
  verstuurt elke herinnering zelf in de app, nooit via MCP (punt 12). Er gaat niets automatisch weg, en de app rekent geen kosten of interest.
- Leveranciers betalen met een SEPA-bestand (BE92), voor beide landen. De gebruiker kiest open inkoopfacturen, een rekening en een datum, en uploadt het
  bestand zelf bij de bank. De app verstuurt geen betaling en boekt niets: een factuur is pas betaald als de banktransactie is geboekt. De app
  waarschuwt bij een ander IBAN dan voorheen en bij een factuur die al in een bestand zit. Maken, ophalen en intrekken kan alleen in de app; de
  status lezen kan ook via MCP.
- Inkoop: meerdere bestanden tegelijk uploaden, met een resultaat per bestand (BE53). Via MCP is het één aanroep per bestand.

Buiten scope voor België: automatisch indienen bij Intervat, de vrijstellingsregeling voor kleine ondernemingen,
Peppol/UBL, CODA, de jaarrekening voor de NBB, een gebroken boekjaar en de import van een oude boekhouding.
(Intussen wel gebouwd: CODA, UBL inlezen en de jaarrekening als bestand, zie hierboven.)

## Stack
Next.js (App Router, server actions), TypeScript strict, Postgres + Drizzle,
shadcn/ui met Base UI-primitives, Tailwind, Zod, Better Auth (passkey, MCP-plugin),
Vitest, Playwright (e2e en pdf-rendering), Anthropic SDK voor bon-extractie, MCP TypeScript SDK,
S3-compatibele opslag voor documenten met een lokale-map-adapter voor development.
Docker Compose voor lokaal, Dockerfile voor deploy op Coolify.

## UI
Modern, rustig, snel. Zijbalk-navigatie, tabellen met toetsenbordbediening,
command palette, licht en donker. De verwerk-flow (transactie of bon > boeken) moet
met het toetsenbord in een paar toetsen te doen zijn; dat is het scherm waar de
gebruiker de meeste tijd doorbrengt.

## Kwaliteitseisen
- De app is geschikt om achter HTTPS op internet te draaien.
- De boekhoudkern (journaalposten, btw-berekening, rubriek-mapping, rapporten) en de
  bankparsers zijn pure functies zonder framework-afhankelijkheden, met
  tabelgedreven tests. Minimaal: elke btw-code, afronding, creditfactuur,
  dubbele import, periode-afsluiting.
- Database-constraints dwingen af: debet = credit per journaalpost, unieke
  factuurnummers, geen mutaties in afgesloten perioden.
- Een vaste testadministratie (seed) met bekende uitkomsten voor btw-overzicht,
  winst-en-verlies en balans, gebruikt in de tests.
- Isolatietests: voor elke service en elke MCP-tool een test met twee administraties
  die bewijst dat A niets van B kan lezen of wijzigen. MCP-tools lezen de
  administratie uit het token, nooit uit de invoer. De beheerkoppeling krijgt de administratie wel als invoer;
  een test bewijst dat een opdracht voor A niets van B wijzigt en dat geen antwoord boekhoudgegevens bevat.
- Backups: script voor database-dump plus documenten naar object storage, en een
  restore-script dat getest is. Naar keuze versleuteld met een publieke sleutel, en met een
  maximale leeftijd (PLAN.md fase 19).
