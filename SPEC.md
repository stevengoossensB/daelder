# Dossio: boekhoudapp voor Belgische ondernemingen

## Doel
Een zelf-gehoste webapp voor de boekhouding van een Belgische vennootschap of eenmanszaak die btw-plichtig is, met
aangifte per kwartaal of per maand. Een installatie kan meerdere administraties (dossiers) bevatten. De gebruiker hoeft
geen journaalposten te begrijpen: de app moet boekhoudkundig correct zijn zonder dat.

Dossio is gebouwd op [Daelder](https://github.com/JelmerIJff/daelder) van Jelmer IJff (AGPL-3.0). De oorspronkelijke
beschrijving staat in [docs/historie/daelder-spec.md](docs/historie/daelder-spec.md).

## Uitgangspunten
- Dubbel boekhouden onder de motorkap. Elke factuur, bon en banktransactie leidt
  tot een journaalpost waarvan debet en credit gelijk zijn. De UI toont facturen,
  bonnen en transacties; het grootboek is een rapport, geen invoerscherm.
- Alle rapporten (btw, winst-en-verlies, balans) worden afgeleid uit journaalposten,
  nooit apart bijgehouden.
- Geld is altijd integer centen. Btw afronden per factuur, niet per regel.
- Definitieve stukken zijn onveranderlijk. Corrigeren gaat via een creditfactuur of
  een tegenboeking. Afgesloten perioden accepteren geen boekingen.
  Heropenen kan alleen met een script (B65-B68), niet in de app en niet via MCP.
- Multi-tenant datamodel. De tenant is de administratie. Tabellen: users,
  administrations, memberships (met rol). Elke andere tabel heeft administration_id,
  met samengestelde foreign keys zodat verwijzingen binnen een administratie blijven.
  Postgres row-level security op elke tabel; de app zet per transactie de actieve
  administratie en draait onder een rol zonder BYPASSRLS, migraties onder een aparte
  rol. Factuurnummers zijn uniek en doorlopend per administratie. Documenten staan
  onder een prefix per administratie. Publieke aanmelding en billing bouwen we niet.
- Alles wat AI voorstelt (bon-extractie, match-suggesties) is een voorstel dat de
  gebruiker bevestigt. Niets wordt automatisch geboekt.
- Nederlandstalige UI, Belgische boekhoudtermen, bedragen als EUR 1.234,56,
  datums als dd-mm-jjjj.

## Functionaliteit v1
0. Eerste keer inloggen: rechtsvorm (vennootschap of eenmanszaak; maatschap en vzw staan er als "komt later"),
   bedrijfsgegevens, btw per kwartaal of maand en de start van de boekhouding. Eenmalig, niet via MCP.
1. Instellingen: bedrijfsgegevens (naam, adres, ondernemingsnummer, btw-nummer, IBAN), logo,
   factuurnummerformaat, btw-periode (kwartaal of maand).
2. Rekeningschema volgens het MAR als seed, per rechtsvorm (BE7, BE8). Rekeningen zijn aanpasbaar.
3. Btw-codes als data: 21%, 12%, 6%, 0%, vrijgesteld, medecontractant, EU-goederen en -diensten, uitvoer, invoer met
   verlegging, deels en niet aftrekbaar. Elke code heeft een mapping naar de roosters van de aangifte (BE1-BE4).
4. Contacten (klanten en leveranciers) en producten/diensten.
5. Verkoopfacturen: concept > definitief > betaald. Nummer pas bij definitief maken,
   doorlopend zonder gaten. Voldoet aan de Belgische factuurvermeldingen (BE9), met
   gestructureerde mededeling. Pdf-generatie. Creditnota's.
6. Inkoop: upload van pdf of foto (ook via telefooncamera). Extractie van
   leverancier, datum, totaal, btw-bedrag en -tarief, omschrijving via de Claude API
   met een strikt schema. Gebruiker bevestigt en kiest de kostencategorie; de app
   onthoudt de categorie per leverancier. Een factuurnummer dat bij die leverancier al is
   geboekt, vraagt om bevestiging.
7. Bank: import van CAMT.053 (xml) en CSV (ING-formaat, begin met de bestanden
   in fixtures/). Idempotent: hetzelfde of een overlappend bestand opnieuw importeren
   geeft geen dubbele transacties. Per transactie: koppelen aan een openstaande
   factuur of bon (suggesties op bedrag, naam, factuurnummer in omschrijving),
   direct boeken op een grootboekrekening, of markeren als prive. Boekingsregels:
   "tegenpartij bevat X > boek op rekening Y met btw-code Z".
8. Rapporten per periode: btw-overzicht per rooster met drill-down naar de
   onderliggende boekingen, intracommunautaire opgave, klantenlisting, winst-en-verliesrekening, balans, openstaande posten,
   grootboekkaart per rekening.
9. Export: alle tabellen als CSV, alle documenten als zip, jaaroverzicht als pdf,
   en de XML-bestanden voor Intervat (BE12).
10. Dashboard: te betalen/te ontvangen btw deze periode, onverwerkte transacties,
    bonnen zonder transactie, openstaande facturen.
11. Periode afsluiten (btw-periode voor de aangifte, jaar na jaarafsluiting).
12. MCP-server op /mcp (Streamable HTTP, stateless, OAuth 2.1 via Better Auth, scopes
    read en write). UI en MCP-tools roepen dezelfde functies in src/services aan;
    geen logica in de tools zelf. Lezen: transacties, documenten, facturen,
    btw-overzicht, rapporten, open posten, grootboekrekeningen. Schrijven:
    factuurconcept, contact, bon uploaden, bankbestand importeren, transactie boeken,
    boekingsregel. Niet via MCP: factuur definitief maken, periode afsluiten
    of heropenen, verwijderen, instellingen. Elke mutatie komt in een audit log met bron (ui/mcp);
    write-tools accepteren een idempotency key.

## Buiten scope v1
Peppol/UBL, facturen ontvangen per e-mail, CODA, PSD2-bankkoppeling, aangiften zelf indienen via Intervat,
jaarrekening voor de NBB, vennootschapsbelasting, personenbelasting, import uit Expert/M of een ander pakket, offertes,
periodieke facturen, herinneringen, urenregistratie, afschrijvingstabellen, vrijstellingsregeling voor kleine
ondernemingen, gebroken boekjaar, publieke aanmelding, abonnementen en billing, online betalen.
Sinds 1-1-2026 moeten Belgische ondernemingen elkaar facturen via Peppol sturen. Zolang dat niet is gebouwd, verstuur je
de factuur zelf met een Peppol-dienst.
Ontwerp wel zo dat bankkoppeling (zelfde interface als bestandsimport) en
afschrijvingen later passen.

## Stack
Next.js (App Router, server actions), TypeScript strict, Postgres + Drizzle,
shadcn/ui met Base UI-primitives, Tailwind, Zod, Better Auth (passkey, MCP-plugin),
Vitest, Playwright (e2e en pdf-rendering), Anthropic SDK voor bon-extractie, MCP TypeScript SDK,
S3-compatibele opslag voor documenten met een lokale-map-adapter voor development.
Docker Compose voor lokaal en voor eigen gebruik.

## UI
Modern, rustig, snel. Zijbalk-navigatie, tabellen met toetsenbordbediening,
command palette, licht en donker. De verwerk-flow (transactie of bon > boeken) moet
met het toetsenbord in een paar toetsen te doen zijn; dat is het scherm waar de
gebruiker de meeste tijd doorbrengt.

## Kwaliteitseisen
- De boekhoudkern (journaalposten, btw-berekening, mapping naar roosters, rapporten) en de
  bankparsers zijn pure functies zonder framework-afhankelijkheden, met
  tabelgedreven tests. Minimaal: elke btw-code, afronding, creditnota,
  dubbele import, periode-afsluiting.
- Database-constraints dwingen af: debet = credit per journaalpost, unieke
  factuurnummers, geen mutaties in afgesloten perioden.
- Een vaste testadministratie (seed) met bekende uitkomsten voor btw-overzicht,
  winst-en-verlies en balans, gebruikt in de tests.
- Isolatietests: voor elke service en elke MCP-tool een test met twee administraties
  die bewijst dat A niets van B kan lezen of wijzigen. MCP-tools lezen de
  administratie uit het token, nooit uit de invoer.
- Backups: script voor database-dump plus documenten naar object storage, en een
  restore-script dat getest is.
