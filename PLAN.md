# Daelder: plan

Opgesteld op 11-11-2026 op basis van SPEC.md, CLAUDE.md, de bestanden in fixtures/ en
de actuele documentatie. Fiscale keuzes met bron staan in docs/beslissingen.md
(verwijzingen B1.. en O1..).

## Voortgang

- [x] Fase 1: spec en plan. Afwijkingen van SPEC.md en CLAUDE.md staan in paragraaf 1.
- [x] Fase 2: fundament (11-11-2026). Afwijkingen en uitgezochte punten staan onder
  "Fase 2: fundament" in paragraaf 9: geen bron-FK's op het journaal tot fase 3/4,
  btw-afsluitpost naar fase 6, TypeScript 7 met de TS 6-API voor typescript-eslint,
  strengere btw-checks in de database.
- [x] Fase 3: verkoop (11-11-2026). Afwijkingen staan onder "Fase 3: verkoop" in paragraaf 9:
  extra kolom `vat_snapshot`, geen foreign key voor het logo, `contact_ibans` naar fase 5,
  S3-adapter niet tegen een echte bucket getest, twee fase-2-tests met akkoord omgezet naar
  specificaties in src/db/app-privileges.ts en src/mcp/tool-manifest.ts.
- [x] Fase 4: inkoop (11-11-2026). Afwijkingen staan onder "Fase 4: inkoop" in paragraaf 9: extractie voorlopig
  getest met OpenAI (geen Anthropic-key), extra extractievelden, horeca-regel op de kostenrekening (B26),
  `reverse_purchase_document` erbij in MCP, e2e op een eigen dev-server met gemockte extractie.
- [x] Fase 5: bank (12-11-2026). Afwijkingen staan onder "Fase 5: bank" in paragraaf 9: eigen XML-lezer, extra
  kolommen en saldocontroles, `confirm_booking_proposals` erbij in MCP, via MCP geen nieuwe bankrekening, betalingsverschil
  zonder btw-effect (B27, O11), tegenboeken op de transactiedatum (B28), open punten voor fase 6.
- [x] Fase 6: rapporten, afsluiten, import en export (12-11-2026). Afwijkingen staan onder "Fase 6" in paragraaf 9:
  migraties 0005–0010, strenger btw-slot op de btw-rekeningen en btw-overboekingen (O12 opgelost), memoriaal met
  btw-codes, extra MCP-tools en `request_export` als schrijftool, XAF-import alleen-lezen via een databaseregel, bankimport
  weigert transacties in een afgesloten periode (heropenscript is nu een harde eis voor fase 7).
- [x] Fase 7: deploy (23-12-2026). Lokaal draaien in Docker is af (18-11-2026); Coolify vervalt op verzoek van de eigenaar.
  Het script voor heropenen (harde eis, B40) is af (23-12-2026, B65-B68). Afwijkingen staan onder "Fase 7: deploy" in paragraaf 9.
- [x] België als tweede land (24-12-2026). Nederland blijft de standaard en verandert niet. Wat afwijkt en wat open
  staat, staat onder "België als tweede land" in paragraaf 9.
- [x] Fase 8: veilig op internet (25-12-2026). Afwijkingen en de bevindingen van de beveiligingsreview staan onder
  "Fase 8: veilig op internet" in paragraaf 9: extra limieten en grenzen aan importbestanden (B101-B105), een nieuw
  toestemmingsscherm, en geen migraties. Er staan geen bevindingen van hoog of middel niveau open.
- [x] Fase 9: profiel per rechtsvorm (25-12-2026). Afwijkingen staan onder "Fase 9: profiel per rechtsvorm" in paragraaf 9:
  boeken kan pas als de rekening voor het resultaat er is (B107), de rechtsvorm ligt ook vast na de eerste boeking (B108), en
  migratie 0015. De boekhoud-reviewer heeft geen open bevindingen.
- [x] Fase 10: administratie zonder btw (25-12-2026). Afwijkingen staan onder "Fase 10: administratie zonder btw" in paragraaf 9:
  zonder btw-aangifte wordt er ook niets op de btw-rekeningen geboekt (B115), concepten worden bij het wisselen omgezet (B113), en
  migratie 0016. De boekhoud-reviewer heeft geen open bevindingen.
- [x] Fase 11: bv en holding (26-12-2026). Afwijkingen staan onder "Fase 11: bv en holding" in paragraaf 9: de app weigert een
  resultaat twee keer te verdelen (B117), de grens voor excessief lenen loopt tot en met 2027 (O15, later aangevuld: B154), de afronding van
  dividendbelasting is later uitgezocht (B165), en migratie 0017. De boekhoud-reviewer heeft geen open bevindingen.
- [x] Fase 12: toegang voor de boekhouder (26-12-2026). Afwijkingen staan onder "Fase 12: toegang voor de boekhouder" in
  paragraaf 9: wie uitnodigt, een rol wijzigt of accepteert, moet net hebben ingelogd (B124, B126), een uitnodiging geeft
  hooguit Volledig (B127), en migratie 0018. De beveiligingsreview heeft geen open bevindingen van hoog of middel niveau.
- [x] Fase 13: auditfile-export
- [x] Fase 14: vof en maatschap (26-12-2026). Afwijkingen staan onder "Fase 14: vof en maatschap" in paragraaf 9: een vennoot kan
  niet weg maar krijgt 0% (B144), een heropend jaar houdt zijn eigen percentages, de database controleert ook later toegevoegde
  regels van een jaarafsluiting (voor elke rechtsvorm), en migraties 0019 en 0020. De boekhoud-reviewer heeft geen open bevindingen.
- [x] Fase 15: stichting en vereniging (26-12-2026). Afwijkingen staan onder "Fase 15: stichting en vereniging" in paragraaf 9: een
  voorgeschoten bon is een schuld per persoon op rekening 1650, er zijn geen nieuwe MCP-tools, wie iets aan een reserve of fonds
  toevoegt boekt dat zelf (B148), en migratie 0021. De boekhoud-reviewer heeft geen open bevindingen.

- [x] Fase 16: alleen-lezen stand, administratie verwijderen en beheerkoppeling. Uitgewerkt en gebouwd op 27-12-2026.
- [x] Fase 17: inkoop lezen zonder AI (27-12-2026). E-facturen (UBL) en pdf's met tekst. Foto's en scans vult de gebruiker zelf in
  als er geen AI is ingesteld. Geen migratie. Zie "Fase 17" in paragraaf 9.
- [x] Fase 20: kortere start (28-12-2026). Eén scherm in plaats van drie; de gegevens voor de factuur vraagt de app bij de eerste factuur.
  Geen migratie. Zie "Fase 20" in paragraaf 9.
- [ ] Fase 22: facturen mailen. Deel 1, een factuur of creditfactuur mailen, is klaar (29-12-2026, migratie 0032). Deel 2, herinneringen, is nog
  niet gebouwd. Zie "Fase 22" in paragraaf 9.
- [x] Fase 23: bankrondje (29-12-2026). De zip van de bank inlezen, een vast scherm om de bank bij te werken, en een herinnering. Migratie 0034,
  B217-B222. Zie "Fase 23" in paragraaf 9.
- [x] Fase 24: betaallink op de factuur (30-12-2026). Een vaste link met invulvelden, of een betaalverzoek dat je op het concept plakt. Migratie 0035,
  B223-B225. Zie "Fase 24" in paragraaf 9. Fase 25 (Ponto) is uitgewerkt en nog niet gebouwd.
- [x] Overstappen zonder auditfile (issue 36, 29-12-2026): beginbalans en openstaande facturen invullen. Migratie 0031, B198-B207, O31 en O32.
  Zie "Overstappen zonder auditfile" in paragraaf 9. Openstaande facturen inlezen uit UBL volgt apart.
- [x] Fase 27: negen punten waar de app nu controleert, toont of bewaart wat ze eerst niet deed (31-12-2026): btw op facturen, het saldo van
  de bank, de kolommenbalans, oude stamgegevens en stukken bij een boeking. Migraties 0037-0040, B230-B238, O33. Afwijkingen staan per punt
  onder "Fase 27" in paragraaf 9, met wat de app daarna nog niet kan. Fase 26 (bezittingen met afschrijving) is ontworpen en wacht op akkoord;
  de nummers van haar besluiten botsen met deze fase.
- [x] Fase 28: btw-codes beheren in de app, een te laat concept melden bij het afsluiten, en een dubbele banktransactie zelf kiezen
  (31-12-2026). Afwijkingen: btw-codes zijn via MCP alleen te lezen (SPEC.md punt 12), het afsluiten noemt ook concepten voor diensten binnen
  de EU met een leverdatum in het kwartaal, en een paar dat twee keer is geboekt krijgt een aanwijzing maar is pas na tegenboeken te markeren.
  B239-B241. Zie "Fase 28" in paragraaf 9.
- [x] Fase 29: acht verbeteringen aan btw, bank en afsluiten (31-12-2026): de btw-datum van een tegenboeking, btw die de leverancier per
  regel afrondt, Monaco, een directe bankboeking met een btw-code die het btw-id vraagt, twee bankbestanden van dezelfde dag, Kruisposten en
  Vraagposten bij het afsluiten, een auditfile zonder beginbalans en de melding voor een bv over het resultaat. Afwijkingen: de saldocontrole
  van de bank is niet strenger geworden, het inlezen waarschuwt; ook binnenlands verlegde btw (VVERL) is niet meer direct te boeken.
  Migratie 0041, B242-B249. Zie "Fase 29" in paragraaf 9, met wat de app daarna nog niet kan.
- [x] Fase 30: een aangegeven btw-kwartaal corrigeren en de suppletie (31-12-2026, issue 59). Een boeking waarvan de btw in een afgesloten
  kwartaal hoort, wordt na een bevestiging een correctie op die aangifte; bij het afsluiten vraagt de app per kwartaal of kleine correcties
  meegaan, en daarboven maakt ze de cijfers voor de suppletie. Afwijkingen: een suppletie sluit pas af als de vorige aangifte over het
  kwartaal een indieningsdatum heeft, een indieningsdatum kan niet in de toekomst liggen, en staat een correctie na de vijf jaar nog open,
  dan waarschuwt de app in plaats van te weigeren. Migraties 0042-0046, B250-B256, O34-O37. Zie "Fase 30" in paragraaf 9, met wat de app
  daarna nog niet kan.
- [x] Fase 31: geïmporteerde perioden, correcties in de rapporten en vier losse punten (01-01-2027). Een auditfile die midden in een kwartaal
  eindigt, hield dat kwartaal, het boekjaar en elk later kwartaal dicht; zo'n kwartaal sluit je nu af in Daelder, over de dagen na de
  import. Verder: boeken voor een geïmporteerde periode wordt geweigerd, één regel beslist overal de stand van een kwartaal, een aangifte
  neemt geen correcties van na haar kwartaal mee, een memoriaalregel met een EU-code noemt de klant, de pdf van een definitieve factuur zit
  in de export, en een bv ziet ook de datum om zonder uitstel te deponeren. Afwijkingen: werk met een datum tot en met het einde van een
  import houdt afsluiten niet meer tegen, het jaaroverzicht bestaat alleen als pdf, en de export maakt per keer hooguit een halve minuut
  lang pdf's. Migraties 0047-0049, B257-B265, O38-O40. Zie "Fase 31" in paragraaf 9, met wat de app daarna nog niet kan.

Fase 8 t/m 15 zijn uitgewerkt op 24-12-2026, met een goal-prompt per fase, onder "Fase 8 t/m 15" in paragraaf 9.

Per fase: afvinken met een korte notitie over wat afwijkt van dit plan.

### Later

Nog niet gepland en nog geen fase. Eerst een ontwerp, dan pas bouwen.

- [ ] Online betalen: betalingen ophalen bij een provider zoals Mollie (issue 42). De betaallink zelf is er: zie fase 24.
- [ ] Een bankbestand vanuit je telefoon of computer rechtstreeks met Daelder openen (delen op Android, openen met Chrome of Edge).
- [ ] Tekst uit scans en foto's halen zonder AI, met OCR op de eigen server (issue 73).
- [ ] AI-aanbieder, model en sleutel per administratie instellen in de app (issue 74). Hangt samen met een eigen AI-server (issue 34).
- [ ] Controle van het boekjaar: een overzicht van wat er nog ontbreekt voor je een jaar afsluit (issue 75).

Wat er voor de btw en per rechtsvorm nog ontbreekt, in deze volgorde na fase 27:

- [ ] De kleineondernemersregeling (KOR) en een btw-aangifte per maand of per jaar. De start weigert ze nu allebei.
- [ ] Goederenhandel: btw-codes voor een levering binnen de EU, export, invoer-btw (issue 79) en 9% verlegd. Goederen naar Noord-Ierland gaan met
  een XI-nummer in 3b en de ICP-opgave; dat kan de app niet, ze weigert XI in 3b (B234). Privégebruik (rubriek 1d) en het btw-nummer
  van een klant controleren bij VIES. Het btw-scherm noemt 1c, 1d, 3a en 3c nu "niet ondersteund",
  terwijl de rekenkern ze met eigen codes wel optelt.
- [ ] Afschrijvingen (fase 26, ontworpen), en standaardrekeningen voor kas, voorraad, overlopende posten, en leningen en loon buiten de bv.
  Een verkoopfactuur in vreemde valuta.
- [ ] Bv: een verlengd of gebroken eerste boekjaar, de fiscale eenheid voor de btw en de cijfers voor de deponering bij KVK.
- [ ] E-facturen versturen. Tussen bedrijven verplicht per 1 juli 2030, digitaal rapporteren per 1 juli 2031 (kabinetsbesluit van 11-09-2026).

## 1. Beslissingen die je moet nalopen

Dit zijn de punten waar het plan afwijkt van SPEC.md of CLAUDE.md, of waar ik een
keuze heb gemaakt die je anders kunt willen.

1. **Better Auth-tabellen hebben geen administration_id.** Sessies, passkeys en
   OAuth-tokens horen bij een gebruiker, niet bij een administratie. Die tabellen
   staan in een eigen Postgres-schema `auth` met een eigen databaserol; de regel
   over administration_id en RLS geldt voor het schema `public`. De app-rol kan in
   `auth` alleen `users` lezen. Besloten op 11-11-2026; CLAUDE.md is hierop
   aangepast.
2. **Twee soorten periodeslot.** SPEC.md zegt dat een afgesloten periode geen
   boekingen accepteert. Een kwartaal sluit je in januari af na de aangifte, maar de
   afschrijving per 31-12 boek je pas bij de jaarafsluiting. Daarom: een btw-slot
   (kwartaal) weigert alleen journaalposten met btw-regels; een volledig slot (jaar)
   weigert alles. Beide dwingt de database af.
3. **Heropenen kan niet in de app.** Correcties gaan in de eerstvolgende open periode
   (B21). Heropenen kan alleen met `scripts/reopen.ts` onder de eigenaarsrol, met audit-regel (B65-B68).
4. **Uitbreidingen door je antwoorden:** import van de Moneybird-auditfile (XAF),
   memoriaalboeking, verkoop aan zakelijke EU-klanten (3b), inkoop in vreemde
   valuta. KOR kan niet aan in v1 (B22).
5. **Uitbreidingen uit de fixtures:** inkoop van goederen uit de EU (4b) en diensten
   van buiten de EU (4a), bon prive betaald (boeking tegen privestortingen), meerdere
   bankrekeningen in het model (parsers alleen voor ING), heic-foto's.
6. **MCP ruimer dan de lijst in SPEC.md,** omdat CLAUDE.md elke use-case via MCP eist
   tenzij SPEC.md hem uitsluit: producten aanmaken, een bon boeken, een bankboeking
   tegenboeken, memoriaalconcept, export aanvragen. Niet via MCP, naast de lijst uit
   SPEC.md: XAF-import en memoriaal definitief maken. Wil je "bon boeken" alleen in
   de UI, schrap dan `book_purchase_document`.
7. **Boekingsregels vullen een voorstel in,** ze boeken niet zelf. Er is wel een
   bulkactie "bevestig alle voorstellen". Die slaat een transactie over die past bij een
   openstaande factuur of bon, of die mogelijk dubbel is ingelezen (B231), want de regel zou kosten of omzet en btw dubbel boeken.
8. **Facturen mailen kan sinds fase 22,** als er mail is ingesteld. Daarvoor kon je alleen de pdf downloaden.
9. **Geanonimiseerde testbestanden zijn volledig verzonnen op de structuur na:** namen, IBAN's,
   kenmerken en omschrijvingen, en sinds het open source maken ook bedragen en datums (B69).
10. **Drizzle 0.45 (stabiel) in plaats van 1.0-rc.** Geen relational queries v1
    gebruiken, zodat de overstap naar 1.0 mechanisch blijft.

## 2. Wat de fixtures laten zien

- **ING CAMT.053** (camt.053.001.02): een statement per bestand, saldi OPBD en CLBD,
  elke boeking heeft een unieke `NtryRef` en `AcctSvcrRef`, een `TxDtls` per boeking,
  alles EUR en status BOOK. Tegenpartij staat in `RltdPties` (Cdtr of Dbtr naar
  richting); bij bankkosten en pinbetalingen ontbreekt die. Omschrijving in
  `RmtInf/Ustrd`, soms een gestructureerd kenmerk in `RmtInf/Strd/CdtrRefInf`.
- **ING CSV**: puntkomma, alles tussen aanhalingstekens, Engelse kolomkoppen
  (`Date`, `Name / Description`, `Account`, `Counterparty`, `Code`, `Debit/credit`,
  `Amount (EUR)`, `Transaction type`, `Notifications`, `Resulting balance`, `Tag`),
  datum `jjjjmmdd`, bedrag met komma, nieuwste regel eerst, geen unieke id per regel.
- **De twee bestanden bevatten dezelfde transacties.** Gemeten: de sleutel
  (boekdatum, bedrag met teken, tegenrekening) is in beide gelijk en komt nergens
  dubbel voor; het lopend saldo uit de CSV is gelijk aan beginsaldo plus cumulatief
  uit de CAMT. Hierop rust de ontdubbeling in paragraaf 5.5.
- **Bonnen**: een kassabon (pinbetaling, 21%), een Nederlandse factuur met 21%, een
  Duitstalige factuur met intracommunautaire levering (0%, btw-id's van beide
  partijen), een factuur waarop een vooruitbetaling is verrekend (te betalen bedrag
  wijkt af van subtotaal plus btw) en een heic-foto van 4032 x 3024.
- **Verkoopfacturen**: nummer `jjjj-nnnn`, een regel met aantal, prijs en 21%,
  vervaldatum 14 dagen, contactpersoon in de adressering.
- **Moneybird-export**: auditfile XAF 3.2 en 4.0 (50 rekeningen, 34 beginbalansregels,
  120 boekingen in 5 dagboeken, 4 btw-codes), kolommenbalans, balans,
  resultatenrekening en btw-overzicht. Die vier rapporten zijn de verwachte uitkomst
  voor de importtest in fase 6. In gebruik: 21% verkoop (1a), 21% inkoop (5b),
  binnen EU verlegd (4b) en buiten EU verlegd (4a).

## 3. Stack (versies gecontroleerd op 11-11-2026)

| Onderdeel | Keuze | Let op |
|---|---|---|
| Runtime | Node 24 LTS, pnpm 12 | |
| Framework | Next.js 16.4, React 19.2, App Router | `proxy.ts` in plaats van middleware; `cookies()`, `headers()` en `params` zijn async; Turbopack is standaard; `next lint` bestaat niet meer. Cache Components blijft uit: alles is per gebruiker en per administratie. |
| TypeScript | strict; 7.0 als Next, drizzle-kit en typescript-eslint ermee werken, anders laatste 5.x | Uitkomst vastleggen in fase 2. |
| Database | PostgreSQL 18 | `uuidv7()` is ingebouwd. |
| ORM | drizzle-orm 0.45, drizzle-kit 0.31, drizzle-zod | Policies met `pgPolicy`; `FORCE ROW LEVEL SECURITY`, triggers en functies in handgeschreven SQL-migraties (`drizzle-kit generate --custom`). |
| Validatie | Zod 4 | Ook vereist door de MCP SDK. |
| Auth | better-auth 1.7 met `@better-auth/passkey`, `@better-auth/mcp`, `@better-auth/cimd`, `jwt()` | De oude ingebouwde `mcp`-plugin bestaat niet meer; `@better-auth/mcp` is de OAuth 2.1-provider. |
| MCP | `@modelcontextprotocol/server` 2.x (`createMcpHandler`, `responseMode: 'json'`), `@modelcontextprotocol/client` in tests | Spec 2026-07-28 is stateless. `legacy: 'stateless'` aan laten staan: Claude documenteert nog de 2025-revisies. |
| UI | shadcn CLI 4 met `-b base` (Base UI), Tailwind 4, cmdk, TanStack Table 9 | Base UI gebruikt `render={...}` in plaats van `asChild`. |
| Tests | Vitest 5, Playwright 1.65 | Integratietests tegen een echte Postgres 18. Passkey in e2e via de virtuele WebAuthn-authenticator van Chromium. |
| Pdf | Playwright (Chromium) rendert een HTML-sjabloon | Chromium moet in het Docker-image. |
| Extractie | Anthropic SDK, model via `ANTHROPIC_MODEL` (standaard `claude-sonnet-5-5`), uitvoer volgens een strikt Zod-schema | Heic wordt eerst naar jpeg omgezet; de API-details opzoeken aan het begin van fase 4. Zonder sleutel leest de app zelf (fase 17), met `unpdf` voor de tekst in een pdf. |
| Opslag | S3-compatibel met een lokale-map-adapter | Sleutels onder `adm/{administration_id}/`. |

Mappen:

```
src/core/      pure functies: geld, btw, journaalposten, factuurtotalen, nummering,
               bankparsers, xaf-parser, matching, boekingsregels, rapporten
src/db/        Drizzle-schema, migraties, clients (app, auth), withAdministration
src/services/  use-cases: (ctx, input) => resultaat; validatie, audit, idempotentie
src/mcp/       serverfabriek en toolregister; een tool is schema plus service-aanroep
src/app/       routes en server actions; een action is sessie plus service-aanroep
src/lib/       auth, opslag, pdf, extractie
tests/         fixtures (geanonimiseerd), verwacht, integratie, mcp, e2e
scripts/       seed, create-user, anonymize-fixtures, backup, restore
```

`Ctx = { userId, administrationId, role, source: 'ui' | 'mcp' | 'system', clientId?, requestId }`.
Een lintregel verbiedt in `src/core` imports van `next`, `drizzle-orm`, `pg`, `node:*`
en alles buiten `src/core`.

## 4. Tenant-isolatie

### 4.1 Rollen

| Rol | Gebruik | Rechten |
|---|---|---|
| `frugalbird_owner` | migraties, seed, noodscripts | eigenaar van beide schema's, BYPASSRLS |
| `frugalbird_app` | de applicatie | geen eigenaar, NOBYPASSRLS, alleen DML op `public`; op de journaaltabellen en het audit log alleen SELECT en INSERT; in `auth` alleen SELECT op `users` |
| `frugalbird_auth` | Better Auth | alleen het schema `auth` |
| `frugalbird_backup` | pg_dump | alleen lezen, BYPASSRLS |

De app weigert te starten als haar rol superuser is, BYPASSRLS heeft of eigenaar van
een tabel is.

### 4.2 Helper en policies

`withAdministration(ctx, fn)` opent een transactie, zet
`set_config('app.user_id', ..., true)` en `set_config('app.administration_id', ..., true)`,
controleert het lidmaatschap en roept `fn(tx)` aan. Services krijgen alleen die `tx`;
er is geen andere weg naar de app-pool.

Functies `app.current_administration_id()` en `app.current_user_id()` lezen de
instelling en geven NULL terug als die ontbreekt, zodat een query zonder context
niets ziet.

Elke tabel in `public` behalve `administrations` en `memberships`:

```sql
ALTER TABLE t ENABLE ROW LEVEL SECURITY;
ALTER TABLE t FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON t FOR ALL TO frugalbird_app
  USING (administration_id = app.current_administration_id())
  WITH CHECK (administration_id = app.current_administration_id());
```

- `administrations`: SELECT als `id` de actieve administratie is of de gebruiker er
  lid van is; UPDATE alleen de actieve; geen INSERT of DELETE voor de app-rol.
- `memberships`: SELECT op de actieve administratie of op `user_id` van de gebruiker;
  geen INSERT, UPDATE of DELETE voor de app-rol. Administraties
  maak je met een script onder de owner-rol.
- Wie toegang heeft verandert alleen via databasefuncties (migratie 0018, B124). Uitnodigen, rol wijzigen en intrekken
  vragen het token van een geldige sessie van een eigenaar. De app-rol kan `app.user_id` zelf zetten maar geen sessies lezen,
  dus alleen die instelling is niet genoeg. Accepteren loopt via de auth-rol. Op `invitations` heeft de app-rol alleen SELECT.

Elke tenant-tabel heeft `UNIQUE (administration_id, id)`. Elke verwijzing is een
samengestelde foreign key `(administration_id, x_id)` naar `(administration_id, id)`.

### 4.3 Bewaking

Een catalogustest loopt over `pg_catalog` en faalt als een tabel in `public`
geen `administration_id` heeft (behalve `administrations`, die op `id` filtert), RLS
niet aan of niet geforceerd is, geen policy heeft, of een foreign key naar een
tenant-tabel heeft zonder `administration_id`. Een nieuwe tabel zonder policy laat dus
de testsuite falen. Dezelfde test faalt als het schema `auth` een tabel bevat die
niet in de door Better Auth gegenereerde lijst staat, of als de app-rol daar meer
mag dan SELECT op `users`.

## 5. Datamodel

Conventies: `id uuid` met `uuidv7()`; `administration_id uuid not null`; geld als
`bigint` in centen met de naam `*_cents`; aantallen als `*_milli` (duizendsten);
tarieven in basispunten; datums als `date`; geen `numeric` of float voor geld.
Teken in het journaal: positief is debet, negatief is credit.

### 5.1 Auth-schema (gegenereerd door Better Auth, meervoudige namen)

`users`, `sessions` (met extra veld `active_administration_id`), `accounts`,
`verifications`, `passkeys`, `jwks`, `oauth_clients`, `oauth_resources`,
`oauth_client_resources`, `oauth_refresh_tokens`, `oauth_access_tokens`,
`oauth_consents`, `oauth_client_assertions`. De definitieve lijst komt uit
`npx auth generate` in fase 2. `reference_id` op consent en refresh token bevat het
`administration_id` waarvoor het token geldt.

### 5.2 Kern

**administrations**: `name`, `legal_name`, `address_line1`, `address_line2`,
`postal_code`, `city`, `country_code`, `kvk_number`, `vat_id`, `iban`, `email`,
`phone`, `logo_document_id`, `invoice_number_format` (standaard `{jjjj}-{nnnn}`),
`default_payment_term_days` (14), `invoice_footer`, `vat_period` (check: `quarter`),
`kor_enabled` (check: `false`), `bookkeeping_start_date`, `legal_form` (check: `sole_proprietorship`, B70),
`onboarded_at` (leeg: de eigenaar ziet eerst de onboarding).

**memberships**: PK `(administration_id, user_id)`, `role` (`owner`, `bookkeeper`, `preparer`, `viewer`; in de app
Eigenaar, Volledig, Klaarzetten en Alleen lezen). Wat elke rol mag staat in `src/services/permissions.ts`.

**invitations**: `name`, `email` (kleine letters), `role` (niet `owner`), `token_hash` (sha256, uniek), `created_by_user_id`,
`expires_at` (7 dagen), `accepted_at`, `accepted_by_user_id`, `revoked_at`.

**ledger_accounts**: `code` (uniek per administratie), `name`,
`type` (`asset`, `liability`, `equity`, `revenue`, `expense`),
`system_role` (nullable, uniek per administratie: `debtors`, `creditors`,
`vat_receivable`, `vat_payable`, `vat_settlement`, `equity`, `private_deposits`,
`private_withdrawals`, `transfers`, `suspense`, `payment_differences`,
`fx_differences`, `vat_rounding`), `closes_at_year_end` (gaat de rekening bij de
jaarafsluiting naar nul; ligt vast bij elk type behalve `equity`),
`default_vat_code_id`, `archived_at`.
Trigger: `type`, `system_role` en `closes_at_year_end` wijzigen niet zodra er
journaalregels zijn; verwijderen kan alleen zonder regels (foreign key). Zonder
rekening met de rol `equity` weigert de database elke journaalpost.

Een rekening van een vennoot heeft ook `partner_id` en `partner_role` (`capital`, `deposits`, `withdrawals`, `income_tax`),
uniek per vennoot. Die liggen vast, en zo'n rekening kan niet weg.

**partners** (alleen bij een vof of maatschap): `name` (uniek per administratie, hoofdletters tellen niet), `position` (1 t/m 9,
ligt vast), `profit_share_ppm` (miljoensten). Bij het vastleggen van de transactie: twee tot negen vennoten, samen precies
1.000.000, elk met vier rekeningen. Verwijderen kan niet.

**vat_codes**: `code` (uniek per administratie), `name`, `direction` (`sales`,
`purchase`), `rate_bps`, `mechanism` (`charged`, `reverse_charge`, `none`),
`base_rubric`, `vat_rubric`, `deduction_rubric` (alle drie nullable),
`period_basis` (`invoice_date`, `delivery_date`), `requires_customer_vat_id`,
`invoice_note`, `archived_at`. Trigger: tarief, mechanisme en rubrieken wijzigen
niet zodra de code is gebruikt; een nieuw tarief is een nieuwe code.

**number_sequences**: PK `(administration_id, kind, series_key)`, `next_value`.
`kind` is `sales_invoice` of `journal_entry`. Ophogen gebeurt met een rijslot in
dezelfde transactie als het stuk, zodat een rollback geen gat laat.

**journal_entries**: `entry_no` (uniek per administratie), `date`, `vat_date`,
`description`, `source_type` (`sales_invoice`, `purchase_document`,
`bank_transaction`, `private_payment`, `manual`, `vat_return`, `year_close`,
`opening_balance`, `ledger_import`), en een foreign key per bron:
`sales_invoice_id`, `purchase_document_id`, `bank_transaction_id`,
`manual_entry_id`, `vat_return_id`, `fiscal_year_closing_id`, `ledger_import_id`;
`reverses_entry_id` (uniek: een post wordt hooguit een keer tegengeboekt),
`created_by_user_id`, `created_via` (`ui`, `mcp`, `system`), `created_xact`.
Check: precies de foreign key die bij `source_type` hoort is gevuld
(`private_payment` gebruikt `purchase_document_id`, `opening_balance` gebruikt
`ledger_import_id`). Uitzondering sinds fase 6: `manual_entry_id` en
`fiscal_year_closing_id` mogen alleen bij hun soort staan, maar een `manual`- of
`year_close`-post zonder bronrij blijft toegestaan (memoriaal van voor fase 6, bankhistorie
van fase 5); de jaarafsluiting zelf heeft altijd haar rij.

**journal_lines**: `entry_id`, `line_no`, `ledger_account_id`, `amount_cents`
(check: niet 0), `description`, `contact_id`, `vat_code_id`, `vat_rubric`,
`vat_component` (`base`, `vat`), `sales_invoice_id`, `purchase_document_id`.
Check: een rubriek vereist een component en een btw-code. Een regel op de rekening voor voorgeschoten bedragen noemt de
persoon in `contact_id`, behalve in een memoriaal of import (0021).
De rubriek staat op de regel zelf. Het btw-overzicht telt regels per rubriek en
component; openstaande posten zijn de regels op debiteuren en crediteuren per
factuur of bon. Rapporten hebben dus alleen `journal_entries`, `journal_lines` en
`ledger_accounts` nodig.

**period_locks**: `kind` (`vat`, `full`), `start_date`, `end_date`,
`vat_return_id`, `closed_by_user_id`, `closed_at`. Exclusion constraint: geen
overlap binnen dezelfde administratie en soort. Alleen INSERT voor de app-rol.

**audit_log**: `occurred_at`, `actor_user_id`, `source` (`ui`, `mcp`, `system`),
`oauth_client_id`, `action`, `entity_type`, `entity_id`, `idempotency_key`,
`summary` (jsonb), `request_id`. Alleen INSERT en SELECT. Elke muterende service
loopt via een wrapper die de audit-regel in dezelfde transactie schrijft.
`created_xact` koppelt de regel aan wat er in die transactie veranderde (B237).

**record_changes**: de vroegere stand van stamgegevens (B237), geschreven door een trigger.
`changed_at`, `created_xact`, `changed_by_user_id`, `table_name`, `record_id`, `operation`
(`update`, `delete`), `old_values` en `new_values` (jsonb). Alleen SELECT voor de app-rol.
Welke tabellen en kolommen staat in `src/db/record-history.ts`.

**idempotency_keys**: PK `(administration_id, action, key)`, `request_hash`,
`response` (jsonb). Zelfde sleutel en zelfde hash geeft het opgeslagen antwoord;
zelfde sleutel met andere invoer is een fout.

### 5.3 Database-constraints op het journaal

| Regel | Afdwinging |
|---|---|
| Debet is credit | Deferred constraint trigger op `journal_lines`: per post is de som 0 en zijn er minstens twee regels. |
| Journaal is onveranderlijk | Geen UPDATE of DELETE-recht voor de app-rol, plus een trigger die beide weigert. Regels kunnen alleen worden toegevoegd in de transactie waarin de post is gemaakt (`created_xact`). |
| Volledig slot | Trigger bij INSERT op `journal_entries`: weigert als `date` in een `full`-slot valt. |
| Btw-slot | Dezelfde deferred trigger: weigert als de post een regel met `vat_rubric` heeft en `vat_date` in een `vat`-slot valt. |
| Geen verwijzing buiten de administratie | Samengestelde foreign keys. |

Corrigeren is altijd een tegenboeking: een nieuwe post met omgekeerde tekens en
`reverses_entry_id`, gedateerd in een open periode.

### 5.4 Verkoop en inkoop

**contacts**: `is_customer`, `is_supplier`, `company_name`, `attention`,
`address_line1`, `address_line2`, `postal_code`, `city`, `country_code`, `email`,
`phone`, `kvk_number`, `vat_id`, `payment_term_days`, `default_expense_account_id`,
`default_purchase_vat_code_id`, `default_sales_vat_code_id`, `external_ref`,
`archived_at`.

**contact_ibans**: `contact_id`, `iban` (uniek per administratie). Wordt gevuld als
je een transactie aan een contact koppelt; voedt de match-suggesties.

**products**: `name`, `description`, `unit`, `unit_price_cents`, `vat_code_id`,
`revenue_account_id`, `archived_at`.

**documents**: `storage_key` (check: begint met `adm/{administration_id}/`),
`original_filename`, `mime_type`, `size_bytes`, `sha256` (uniek per administratie),
`kind` (`purchase`, `sales_pdf`, `bank_file`, `ledger_file`, `logo`, `export`, `attachment`),
`derived_from_document_id`, `uploaded_by_user_id`, `uploaded_via`.

**sales_invoices**: `kind` (`invoice`, `credit_note`), `status` (`draft`, `final`),
`number`, `contact_id`, `credited_invoice_id`, `invoice_date`, `delivery_date`,
`due_date`, `reference`, `notes`, `subtotal_cents`, `vat_cents`, `total_cents`,
`seller_snapshot`, `buyer_snapshot` (jsonb), `is_imported`, `finalized_at`,
`finalized_by_user_id`.
- `UNIQUE (administration_id, number)`.
- Check: `draft` heeft geen nummer; `final` heeft nummer, snapshots en totalen.
- Check: een creditfactuur heeft `credited_invoice_id`.
- Trigger: een rij met status `final` kan niet worden gewijzigd of verwijderd; dat
  geldt ook voor haar regels.
- "Betaald" is geen kolom maar volgt uit het journaal: het openstaande bedrag op
  debiteuren voor deze factuur is 0. De pdf wordt uit de snapshot gerenderd en als
  document bewaard; de factuurrij verandert daarbij niet.

**sales_invoice_lines**: `invoice_id`, `position`, `product_id`, `description`,
`quantity_milli`, `unit_price_cents`, `line_total_cents`, `vat_code_id`,
`vat_rate_bps`, `revenue_account_id`.

**purchase_documents**: `status` (`draft`, `booked`, `reversed`), `document_id`,
`contact_id`, `invoice_number`, `invoice_date`, `delivery_date`, `due_date`,
`currency` (standaard `EUR`), `total_foreign_cents`, `fx_rate_e6`, `subtotal_cents`,
`vat_cents`, `total_cents` (altijd EUR), `extraction_id`, `replaces_id`,
`is_imported`, `booked_at`, `booked_by_user_id`.
- Trigger: vanaf `booked` is alleen de overgang naar `reversed` toegestaan.
- Tegenboeken maakt een tegenpost en een nieuw concept met `replaces_id`.

**purchase_document_lines**: `purchase_document_id`, `position`, `description`,
`ledger_account_id` (kosten- of activarekening), `vat_code_id`, `amount_cents`
(excl. btw, EUR), `vat_cents` (zoals op de factuur; 0 bij verlegging),
`foreign_amount_cents`.

**extractions**: `document_id`, `status` (`pending`, `succeeded`, `failed`), `model`,
`prompt_version`, `result` (jsonb, gevalideerd met het Zod-schema), `error`,
`input_tokens`, `output_tokens`. Een extractie is een voorstel; ze boekt niets.

**manual_entries** (memoriaal): `status` (`draft`, `posted`), `date`, `description`,
`lines` (jsonb: rekening, bedrag, omschrijving), `posted_at`, `posted_by_user_id`.
Definitief maken controleert de regels en maakt de journaalpost. Geen btw-rubrieken
op memoriaalregels in v1.

**entry_documents** (B238): een stuk bij een boeking. `document_id` en precies een van
`manual_entry_id` en `bank_transaction_id`, met `attached_by_user_id`, `attached_via` en
`attached_at`. Wijzigen kan niet. Een trigger weigert verwijderen zodra de memoriaalboeking
definitief is of de banktransactie ooit is geboekt.

### 5.5 Bank

**bank_accounts**: `iban` (uniek per administratie), `name`, `ledger_account_id`
(uniek), `import_start_date` (transacties van voor die datum worden overgeslagen;
die zitten in de geimporteerde historie).
Sinds fase 23 ook `confirmed_through` (tot welke dag de gebruiker bevestigt dat er niets meer gebeurde, B219) en
`update_reminder` (`monthly`, `quarterly` of `off`, B221).

**bank_imports**: `bank_account_id`, `document_id`, `format` (`camt053`, `ing_csv`;
later `psd2`; voor Belgische banken `coda`, `kbc_csv`, `belfius_csv`, `argenta_xlsx`,
`belfius_card_pdf`), `period_start`, `period_end`, `opening_balance_cents`,
`closing_balance_cents`, `parsed_count`, `inserted_count`, `duplicate_count`.

**bank_transactions**: `bank_account_id`, `import_id`, `booking_date`, `value_date`,
`amount_cents` (positief is ontvangen), `counterparty_name`, `counterparty_iban`,
`description`, `payment_reference`, `end_to_end_id`, `mandate_id`,
`bank_reference`, `transaction_code`, `balance_after_cents`, `dedupe_key`,
`dedupe_seq`, `journal_entry_id` (de huidige boeking; NULL is onverwerkt), `raw`.
- `UNIQUE (administration_id, bank_account_id, dedupe_key, dedupe_seq)`.
- Trigger: de verwijzing in `journal_entry_id` moet een post zijn met dit
  `bank_transaction_id`.

**booking_rules**: `name`, `priority`, `match_field` (`counterparty_name`,
`counterparty_iban`, `description`), `match_operator` (`contains`, `equals`),
`match_value`, `direction` (`in`, `out`, `any`), `action` (`book`, `private`),
`ledger_account_id`, `vat_code_id`, `partner_id` (alleen bij `private`), `is_active`. Bij een stichting of vereniging weigert
de database een actieve regel met `private` (0021).

**Ontdubbeling.** `dedupe_key` is de hash van rekening, boekdatum, bedrag met teken
en tegenrekening. Een tegenrekening die geen IBAN is, telt niet mee: de CSV geeft
die wel, CAMT niet. `dedupe_seq` is het volgnummer binnen dezelfde sleutel. De
sleutels van opgeslagen transacties worden bij elke import opnieuw berekend uit hun
velden, want eerdere versies telden zo'n tegenrekening wel mee. Importeren is
`INSERT ... ON CONFLICT DO NOTHING`. Hetzelfde bestand, een
overlappend bestand of dezelfde periode in het andere formaat levert zo geen dubbele
transacties op. Na elke import controleert de service of beginsaldo plus som gelijk
is aan het eindsaldo en of dat aansluit op wat er al staat; een verschil is een
waarschuwing in het importresultaat. Bekende beperking: twee identieke transacties
op een dag, verdeeld over twee bestanden die elk maar een deel van die dag bevatten.
Verschilt alleen een tegenrekening die geen IBAN is, dan geeft de import een
waarschuwing (`duplicate_other_account`). Een bestand met de hele dag voegt de
ontbrekende transactie alsnog toe.

**Een bron, later meer.** Parsers leveren `ParsedStatement` (rekening, saldi,
transacties). De importservice kent alleen dat type; een PSD2-koppeling wordt later
een extra bron met dezelfde uitvoer.

### 5.6 Afsluiten en importeren

**vat_returns**: `period_start`, `period_end` (uniek per administratie),
`rubrics` (jsonb: exact en afgerond per rubriek), `payable_cents`, `filed_on`.
De afsluitpost brengt de saldi van te betalen en te vorderen btw naar de rekening
Btw-afdracht en het afrondingsverschil naar Afrondingsverschillen btw-aangifte
(B9). Daarna volgt het btw-slot, in dezelfde transactie.

**fiscal_year_closings**: `year` (uniek per administratie), `closed_at`. De
afsluitpost per 31-12 brengt het resultaat en de priverekeningen naar het eigen
vermogen; daarna volgt het volledige slot.

**profit_distributions** (alleen bij een vof of maatschap): `fiscal_year_closing_id`, `partner_id`, `amount_cents`,
`profit_share_ppm` (het percentage van dat moment). Ontstaat in de transactie van de afsluiting en verandert nooit. Bij het
vastleggen is de som precies het resultaat en krijgt elke vennoot in de afsluitpost precies dat deel (B141).

**ledger_imports**: `document_id`, `format` (`xaf_3_2`, `xaf_4_0`, `opening_balance`), `fiscal_year`,
`period_start`, `period_end`, `account_mapping`, `vat_code_mapping` (jsonb),
`entry_count`. Een per administratie. Bij `opening_balance` (B198) is er geen document en is de periode het
kalenderjaar voor de start; de boeking zelf staat op de dag erna.

## 6. Standaard grootboekschema

Vier cijfers, klassieke Nederlandse indeling. Rekeningen zijn aanpasbaar; de
rekeningen met een systeemrol kun je hernoemen maar niet verwijderen.

| Code | Naam | Type | Systeemrol |
|---|---|---|---|
| 0100 | Computers en apparatuur | activa | |
| 0110 | Afschrijving computers en apparatuur | activa | |
| 0120 | Inventaris | activa | |
| 0130 | Afschrijving inventaris | activa | |
| 0500 | Eigen vermogen | eigen vermogen | equity |
| 0510 | Privestortingen | eigen vermogen | private_deposits |
| 0520 | Prive-opnamen | eigen vermogen | private_withdrawals |
| 0530 | Prive: inkomstenbelasting en Zvw | eigen vermogen | |
| 1000 | Bank (een rekening per bankrekening: 1000, 1010, ...) | activa | |
| 1090 | Kruisposten | activa | transfers |
| 1100 | Debiteuren | activa | debtors |
| 1190 | Overige vorderingen | activa | |
| 1400 | Te vorderen btw | activa | vat_receivable |
| 1500 | Te betalen btw | passiva | vat_payable |
| 1550 | Btw-afdracht | passiva | vat_settlement |
| 1600 | Crediteuren | passiva | creditors |
| 1690 | Overige schulden | passiva | |
| 1990 | Vraagposten | activa | suspense |
| 4100 | Huisvesting en werkruimte | kosten | |
| 4200 | Kantoorkosten | kosten | |
| 4210 | Software en abonnementen | kosten | |
| 4220 | Hosting en domeinen | kosten | |
| 4230 | Telefoon en internet | kosten | |
| 4240 | Kleine apparatuur (tot EUR 450) | kosten | |
| 4300 | Reclame en marketing | kosten | |
| 4310 | Representatie en relatiegeschenken | kosten | |
| 4320 | Eten en drinken zakelijk | kosten | |
| 4400 | Reis- en verblijfkosten | kosten | |
| 4500 | Administratie en advies | kosten | |
| 4510 | Verzekeringen | kosten | |
| 4520 | Bankkosten | kosten | |
| 4600 | Opleiding en vakliteratuur | kosten | |
| 4700 | Uitbesteed werk | kosten | |
| 4800 | Afschrijvingskosten | kosten | |
| 4900 | Overige kosten | kosten | |
| 4910 | Betalingsverschillen | kosten | payment_differences |
| 4920 | Koersverschillen | kosten | fx_differences |
| 4930 | Afrondingsverschillen btw-aangifte | kosten | vat_rounding |
| 8000 | Omzet | omzet | |
| 8100 | Omzet EU (btw verlegd) | omzet | |
| 8900 | Overige opbrengsten | omzet | |

Een bv krijgt in plaats van 0500 t/m 0530 (B116):

| Code | Naam | Type | Systeemrol |
|---|---|---|---|
| 0300 | Deelnemingen | activa | |
| 0310 | Verstrekte leningen | activa | |
| 0600 | Geplaatst kapitaal | eigen vermogen | |
| 0610 | Agioreserve | eigen vermogen | |
| 0620 | Herwaarderingsreserve | eigen vermogen | |
| 0630 | Wettelijke reserves | eigen vermogen | |
| 0640 | Statutaire reserves | eigen vermogen | |
| 0650 | Overige reserves | eigen vermogen | other_reserves |
| 0660 | Onverdeeld resultaat | eigen vermogen | equity |
| 0700 | Ontvangen leningen | passiva | |
| 1200 | Rekening-courant aandeelhouder | passiva | shareholder_current_account |
| 1210 | Rekening-courant groepsmaatschappijen | passiva | group_current_account |
| 1700 | Vennootschapsbelasting (te betalen of te vorderen) | passiva | corporate_tax_payable |
| 1710 | Te betalen loonheffingen | passiva | |
| 1720 | Te betalen nettolonen | passiva | |
| 1730 | Te betalen dividend | passiva | dividend_payable |
| 1740 | Te betalen dividendbelasting | passiva | dividend_tax_payable |
| 4000 | Lonen en salarissen | kosten | |
| 4010 | Sociale lasten | kosten | |
| 4530 | Rentelasten | kosten | |
| 8700 | Resultaat deelnemingen | omzet | |
| 8800 | Rentebaten | omzet | |
| 9000 | Vennootschapsbelasting | kosten | corporate_income_tax |

Een vof of maatschap krijgt in plaats van 0500 t/m 0530 (B141, B142), met `n` het nummer van de vennoot (1 t/m 9):

| Code | Naam | Type | Rol |
|---|---|---|---|
| 0900 | Onverdeeld resultaat | eigen vermogen | equity |
| 09n0 | Kapitaal (naam) | eigen vermogen | capital, van de vennoot |
| 09n1 | Privéstortingen (naam) | eigen vermogen | deposits, van de vennoot |
| 09n2 | Privé-opnamen (naam) | eigen vermogen | withdrawals, van de vennoot |
| 09n3 | Privé: inkomstenbelasting en Zvw (naam) | eigen vermogen | income_tax, van de vennoot |

Een stichting of vereniging krijgt in plaats van 0500 t/m 0530 (B146, B147, B150):

| Code | Naam | Type | Systeemrol |
|---|---|---|---|
| 0800 | Vrij vermogen | eigen vermogen | equity |
| 0810 | Bestemmingsreserves | eigen vermogen | |
| 0820 | Bestemmingsfondsen | eigen vermogen | |
| 1650 | Terug te betalen voorgeschoten bedragen | passiva | advances_payable |
| 4750 | Kosten van activiteiten | kosten | |
| 8200 | Contributies | omzet | |
| 8210 | Giften en donaties | omzet | |
| 8220 | Subsidies | omzet | |
| 8230 | Opbrengst van activiteiten | omzet | |

Op 1650 noemt elke regel de persoon (`contact_id`). Alleen een memoriaal of import kan er een regel zonder persoon boeken.

Het resultaat van een niet afgesloten jaar staat niet op een rekening; de balans
berekent het als "Resultaat lopend boekjaar".

## 7. Btw-codes en rubriek-mapping

"Grondslag" is de rubriek waarin de omzet of waarde komt, "btw" de rubriek van de
verschuldigde btw, "aftrek" de rubriek van de voorbelasting. Bron: B1 t/m B7.

| Code | Naam | Tarief | Mechanisme | Grondslag | Btw | Aftrek | Btw-datum |
|---|---|---|---|---|---|---|---|
| V21 | Verkoop 21% | 21% | berekend | 1a | 1a | | factuur |
| V9 | Verkoop 9% | 9% | berekend | 1b | 1b | | factuur |
| V0 | Verkoop 0% binnenland | 0% | geen | 1e | | | factuur |
| VVERL | Verkoop, btw verlegd (binnenland) | 0% | geen | 1e | | | factuur |
| VEUD | Verkoop diensten EU, btw verlegd | 0% | geen | 3b | | | levering |
| VVRIJ | Verkoop vrijgesteld | 0% | geen | | | | factuur |
| VGEEN | Verkoop zonder btw | 0% | geen | | | | factuur |
| I21 | Inkoop 21% | 21% | berekend | | | 5b | factuur |
| I9 | Inkoop 9% | 9% | berekend | | | 5b | factuur |
| IGEEN | Inkoop zonder aftrekbare btw | 0% | geen | | | | factuur |
| IVERL | Inkoop, btw verlegd (binnenland) | 21% | verlegd | 2a | 2a | 5b | factuur |
| IEUD | Inkoop diensten EU, btw verlegd | 21% | verlegd | 4b | 4b | 5b | levering |
| IEUG | Inkoop goederen EU | 21% | verlegd | 4b | 4b | 5b | factuur |
| IBEUD | Inkoop diensten buiten EU, btw verlegd | 21% | verlegd | 4a | 4a | 5b | factuur |

- VVERL en VEUD vereisen een btw-id bij de klant en zetten "btw verlegd" plus beide
  btw-id's op de factuur (B14). Een eigen code voor verlegde btw moet dat ook doen (B235).
- VVRIJ zet "Vrijgesteld van btw" op de factuur. Zonder tarief staat er een streepje in de btw-kolom (B235).
- IGEEN dekt vrijgestelde inkoop, buitenlandse btw (B19), horeca (B20) en bankkosten:
  het brutobedrag gaat naar de kosten.
- Bij "verlegd" berekent de app de btw zelf over de grondslag en boekt die
  tegelijk op te betalen en te vorderen btw.
- 5a is de som van de btw uit 1a, 1b, 2a, 4a en 4b. Het totaal is 5a min 5b.
- Niet in v1: 1c, 1d, 3a, 3c, goederen naar de EU, invoer van goederen van buiten de
  EU, verkoop buiten de EU, KOR. Codes zijn data: een 9%-variant van een
  verleggingscode voeg je zelf toe.

Journaalposten per mechanisme (bedragen in centen, D is debet, C is credit):

| Stuk | Regels |
|---|---|
| Verkoop 21%, 100 excl. | D Debiteuren 12100; C Omzet 10000 (1a grondslag); C Te betalen btw 2100 (1a btw) |
| Verkoop EU-dienst, 100 | D Debiteuren 10000; C Omzet EU 10000 (3b grondslag) |
| Creditfactuur | Dezelfde regels met omgekeerd teken, in het tijdvak van de creditfactuur (O4). De debiteurenregel verwijst naar de oorspronkelijke factuur zolang die openstaat. |
| Inkoop 21%, 100 excl. | D Kosten 10000; D Te vorderen btw 2100 (5b btw); C Crediteuren 12100 |
| Inkoop verlegd, 100 | D Kosten 10000 (4b grondslag); D Te vorderen btw 2100 (5b btw); C Te betalen btw 2100 (4b btw); C Crediteuren 10000 |
| Bank: betaling van een bon | D Crediteuren; C Bank |
| Bank: direct boeken, 121 bruto met I21 | D Kosten 10000; D Te vorderen btw 2100 (5b btw); C Bank 12100 |
| Bank: prive | D Prive-opnamen; C Bank (of D Bank; C Privestortingen) |
| Bon prive betaald | D Crediteuren; C Privestortingen |
| Btw-afsluiting | D Te betalen btw; C Te vorderen btw; C of D Btw-afdracht; verschil naar 4930 |

Afronding: rekenkundig, half van nul af, per factuur per btw-code (B8). Een
creditfactuur is daardoor exact het spiegelbeeld van het origineel.

## 8. MCP

- Endpoint `/mcp`, alleen POST, JSON-antwoord, een verse server per request.
- `requireMcpAuth` controleert handtekening, issuer, audience (`{APP_URL}/mcp`) en
  verlooptijd. Geen token geeft 401 met `WWW-Authenticate` en `resource_metadata`;
  een write-tool met alleen `read` geeft 403 `insufficient_scope`.
- **Administratie uit het token.** Tussen inloggen en toestemming kies je de
  administratie (overgeslagen bij een lidmaatschap). `consentReferenceId` bewaart
  die keuze op consent en refresh token; `customAccessTokenClaims` zet haar als
  claim in het token en weigert uitgifte als het lidmaatschap weg is. Geen enkele
  tool heeft een parameter voor de administratie. Een connector is dus een
  administratie.
- Access tokens zijn JWT's en niet intrekbaar: levensduur 10 minuten, en
  `withAdministration` controleert het lidmaatschap bij elke aanroep opnieuw.
- Clients registreren via CIMD. Dynamic client registration blijft uit tenzij de
  proef met Claude in fase 2 laat zien dat het nodig is.
- Conventies: namen in snake_case, Zod-schema voor in- en uitvoer, bedragen als
  integer centen, lijsten met `limit` (maximaal 100) en `cursor`, annotaties
  `readOnlyHint`, `destructiveHint`, `idempotentHint`. Elke write-tool vereist
  `idempotency_key`.
- Bestanden: `get_document` en `request_export` geven een ondertekende download-URL
  die vijf minuten geldig is. Uploaden kan inline (base64 tot 5 MB) of via
  `request_document_upload`, dat een eenmalige upload-URL teruggeeft: voor een bon, of met
  `manual_entry_id` of `bank_transaction_id` voor een stuk bij die boeking (B238).

| Fase | Lezen (scope `read`) | Schrijven (scope `write`) |
|---|---|---|
| 2 | `get_administration`, `list_ledger_accounts`, `list_vat_codes` | |
| 3 | `list_contacts`, `get_contact`, `list_products`, `list_sales_invoices`, `get_sales_invoice`, `get_document` | `create_contact`, `update_contact`, `create_product`, `update_product`, `create_sales_invoice_draft`, `update_sales_invoice_draft`, `create_credit_note_draft` |
| 4 | `list_purchase_documents`, `get_purchase_document` | `request_document_upload`, `upload_purchase_document`, `update_purchase_document_draft`, `book_purchase_document`, `register_private_payment`, `reverse_purchase_document` |
| 5 | `list_bank_accounts`, `list_bank_transactions`, `get_bank_transaction` (met match-suggesties), `list_booking_rules` | `import_bank_file`, `book_bank_transaction`, `reverse_bank_booking`, `create_booking_rule`, `update_booking_rule`, `confirm_booking_proposals` |
| 6 | `get_vat_report`, `get_profit_and_loss`, `get_balance_sheet`, `list_open_items`, `get_ledger_account_statement`, `list_journal_entries`, `get_dashboard`, `get_period_status`, `get_trial_balance`, `list_manual_entries`, `get_manual_entry`, `get_vat_quarter` | `create_manual_entry_draft`, `update_manual_entry_draft`, `request_export` |
| 7 | | |
| 11 | | `create_result_appropriation_draft`, `reverse_private_payment` |
| 12 | `list_audit_log` | |
| 14 | `list_partners`, `get_partner_capital` | |
| 23 | `get_bank_round` | `confirm_bank_up_to_date` |
| 27 | | `mark_bank_transaction_duplicate`, `unmark_bank_transaction_duplicate`, `remove_entry_document` |
| 0 | `get_belgian_vat_report`, `get_belgian_vat_period`, `get_intra_listing`, `get_client_listing`, `get_sales_e_invoice`, `list_peppol_documents`, `list_fixed_assets`, `list_accruals`, `list_filed_accounts`, `get_annual_accounts`, `get_filing_contact`, `get_turnover_check`, `list_cars`, `get_corporate_tax`, `list_fee_slips`, `get_current_account_interest`, `list_loans`, `get_dividend`, `get_payroll`, `list_currency_accounts`, `get_payment_services`, `preview_past_sales_invoices`, `list_document_reviews`, `get_tax_advice`, `get_year_check` (beide landen), `get_vat_check` (beide landen), `list_purchase_mails` (beide landen), `list_payments_without_document` (beide landen), `list_recurring_invoices` (beide landen), `list_payment_reminders` (beide landen), `list_payable_invoices` (beide landen), `list_payment_files` (beide landen), `get_budget` (beide landen), `get_cash_forecast` (beide landen), `get_vat_number_status` (beide landen), `list_booking_rule_suggestions` (beide landen), `get_listed_state_payments`, `get_purchase_reading_batch` | `collect_purchase_mails` (beide landen), `attach_payment_document` (beide landen), `create_recurring_invoice` (beide landen), `update_recurring_invoice` (beide landen), `prepare_recurring_invoices` (beide landen), `save_budget` (beide landen), `start_budget_from_last_year` (beide landen), `save_expected_payment` (beide landen), `check_vat_number` (beide landen), `dismiss_booking_rule_suggestion` (beide landen), `fetch_peppol_documents`, `create_vat_correction_draft`, `create_fixed_asset`, `create_depreciation_draft`, `create_asset_disposal_draft`, `create_accrual_draft`, `create_opening_balance_draft`, `set_annual_accounts_details`, `set_filing_contact`, `save_car`, `assign_car_costs`, `set_car_benefit`, `set_corporate_tax_details`, `confirm_fee_slip`, `set_fee_beneficiary`, `set_fee_accounts`, `create_current_account_interest_draft`, `create_dividend_draft`, `create_dividend_grant_draft`, `save_dividend_documents`, `create_loan`, `reschedule_loan`, `create_loan_year_end_drafts`, `create_payroll_draft`, `set_no_wages`, `explain_payroll_difference`, `create_currency_account`, `create_currency_movement_draft`, `set_currency_statement`, `create_currency_valuation_draft`, `create_stripe_payout_drafts`, `attach_pleo_receipts`, `store_past_sales_invoices`, `start_document_review`, `save_tax_advice`, `confirm_payee_country`, `add_listed_state`, `read_purchase_batch` |

Rij 0 hoort bij België als tweede land, buiten de genummerde fasen.

Niet via MCP: factuur definitief maken, memoriaal definitief maken, periode of jaar
afsluiten, XAF-import, beginnen met een beginbalans, alles wat verwijdert, instellingen, grootboekschema en
btw-codes wijzigen, mensen en rollen beheren. `remove_entry_document` haalt alleen een koppeling weg waar nog niets
mee is geboekt; het bestand blijft.

## 9. Fases

Elke fase eindigt met groene `pnpm typecheck`, `pnpm lint` en `pnpm test` (en
`pnpm test:e2e` waar genoemd), een isolatietest per nieuwe service en per nieuwe
MCP-tool, en de catalogustest uit 4.3.

### Fase 2: fundament

Op te leveren:
- Project: Next.js, TypeScript strict, lint met de importgrens voor `src/core`,
  Vitest, Playwright, `docker compose` met Postgres 18, `.env.example`.
- Database: de vier rollen, de schema's `public` en `auth`, migraties onder de
  owner-rol, `withAdministration`, de tabellen uit 5.1 en 5.2, de constraints uit 5.3.
- `src/core`: geld (parsen, formatteren als `EUR 1.234,56`, verdelen), btw-berekening
  per factuur per code, btw uit een brutobedrag, verlegging, journaalpost bouwen en
  valideren, de posten per mechanisme uit paragraaf 7, optellen per rubriek.
- Seed: grootboekschema en btw-codes; de vaste testadministratie met minstens een
  boeking per btw-code en een creditfactuur, met de verwachte uitkomsten in
  `tests/fixtures/verwacht` (met de hand uitgerekend, niet door de code).
- Auth: inloggen met passkey, geen aanmelding, `scripts/create-user` dat een
  eenmalige registratielink voor de eerste passkey maakt, administratie kiezen.
- Services met tests: administratie lezen en wijzigen, grootboekrekeningen en
  btw-codes beheren, journaalpost boeken en tegenboeken.
- MCP: endpoint, OAuth via Better Auth, de drie read-tools, audit log en
  idempotentie-wrapper.
- App-schil: zijbalk, licht en donker, lege pagina's.

Tests die bewijzen dat het af is:
- Tabelgedreven in `src/core`: elke btw-code geeft de regels en rubrieken uit
  paragraaf 7; afronding op de grens (0,5 cent, negatieve bedragen, meerdere
  tarieven op een factuur); elke gebouwde post is in balans.
- Database, als app-rol met ruwe SQL: een ongebalanceerde post faalt bij commit; een
  post met een regel faalt; UPDATE en DELETE op het journaal falen; een regel
  toevoegen aan een bestaande post faalt; een post in een volledig slot faalt; een
  post met btw-regel in een btw-slot faalt en een post zonder btw-regel slaagt; een
  verwijzing naar een rij van een andere administratie faalt.
- Isolatie: met twee administraties ziet en wijzigt A niets van B, via elke service
  en elke MCP-tool; een query zonder context geeft nul rijen.
- MCP met de echte client tegen de route-handler: `tools/list`, een read-tool,
  401 zonder token, 401 met een verlopen of verkeerd ondertekend token, 403 bij een
  ontbrekende scope, en een token van administratie A leest nooit B.
- De app-rol heeft geen BYPASSRLS en is geen eigenaar (startcontrole plus test).
- De boekhoud-reviewer heeft geen open bevindingen.

In deze fase uitzoeken en vastleggen: werkt de Drizzle-adapter van Better Auth met
tabellen in een eigen schema; hoe de protected-resource-metadata onder
`/.well-known` in Next.js wordt geserveerd; of Claude via CIMD verbindt en welke
redirect-URI's nodig zijn; TypeScript 7 of 5.

Uitkomst (11-11-2026):
- **Drizzle-adapter en schema `auth`:** werkt. `npx auth generate` (pakket `auth`
  1.7.21) levert 13 tabellen; ze staan met `pgSchema('auth')` in
  `src/db/schema/auth.ts`. Het model `jwks` heet bij `usePlural` `jwkss`; de tabel heet
  `jwks`, de export blijft `jwkss`. De catalogustest bewaakt de lijst.
- **Metadata:** Better Auth beantwoordt de discovery-paden zelf; Next.js stuurt
  `/.well-known/oauth-protected-resource/[[...path]]` en
  `/.well-known/oauth-authorization-server/[[...path]]` door naar `auth.handler`. De
  401 van `/mcp` wijst naar `{APP_URL}/.well-known/oauth-protected-resource/mcp`; de
  issuer is `{APP_URL}/api/auth`.
- **CIMD met Claude:** niet lokaal te proberen (Claude moet de server via https
  bereiken). Open voor fase 7; DCR blijft uit.
- **TypeScript:** 7.0.2 (`tsc`, ook in `next build`). TS 7 heeft geen klassieke JS-API
  meer. Next.js 16.4 gebruikt standaard de CLI (`experimental.useTypeScriptCli`) en werkt
  ermee. typescript-eslint 8.72 heeft de API nodig (`typescript <6.1`): `.pnpmfile.cjs`
  maakt van de `typescript`-peer van typescript-eslint, `@typescript-eslint/*` en
  `ts-api-utils` een dependency op `npm:@typescript/typescript6@6.0.2`, het officiele
  compat-pakket met de TS 6-API. Overrides in package.json werken hier niet, omdat pnpm ze
  niet op peer-dependencies toepast. Zodra typescript-eslint TS 7 ondersteunt, vervalt de
  hook. vitest, tsx en drizzle-kit gebruiken esbuild en hebben geen `typescript` nodig.
- **Registratielink:** de passkey-plugin kent `registration.requireSession: false` met
  `resolveUser`; het eenmalige token uit `scripts/create-user` gaat mee als WebAuthn
  `context`, staat gehasht in `auth.verifications` en wordt na registratie verbruikt.
- **OAuth-flow:** een client moet in `auth.oauth_client_resources` aan de resource
  `{APP_URL}/mcp` gekoppeld zijn (CIMD doet dat bij registratie); het token-endpoint
  weigert aanroepen met sessiecookie zonder Origin (CSRF), een echte MCP-client heeft
  geen cookies. Het legacy-transport (2025-revisies) antwoordt met SSE, ook bij
  `responseMode: 'json'`; die optie geldt alleen voor de 2026-revisie.

Notitie bij afronding (11-11-2026), afwijkingen van dit plan:
- Lokaal Node 25 en pnpm 10.30 (`packageManager` in package.json); de compose-app draait
  op `node:24`. pnpm 12 is niet gebruikt.
- `journal_entries` heeft nog geen bron-foreign-keys en geen check per `source_type`, en
  `journal_lines` nog geen `contact_id`, `sales_invoice_id` en `purchase_document_id`:
  die tabellen bestaan pas vanaf fase 3 en 4. De kolommen en de check komen in de fase
  die de brontabel toevoegt. Fase 2 boekt met `source_type = 'manual'`.
- De btw-afsluitpost (paragraaf 7, laatste rij) zit niet in de kern van fase 2; die hoort
  bij de afronding van B9 in fase 6.
- Strenger dan gepland: de database controleert dat rubriek en component bij de
  btw-code horen en dat een btw-code-mapping past bij richting en mechanisme; een
  volledig slot sluit ook de btw-datum van posten met btw-regels; boeken en afsluiten
  sluiten elkaar uit met een advisory lock per administratie
  (`app.lock_periods_for_closing()` voor de afsluitservice in fase 6).
- `parseEuro` weigert de dubbelzinnige notatie "1.234". CAMT, ING-CSV en de
  extractie-API krijgen in fase 4 en 5 een eigen strikte parser.
- Opgegeven btw op een inkoopstuk mag per code hooguit 1 cent per regel afwijken van de
  berekende btw (leverancier rondt per regel af); meer is een invoerfout.
- Creditnota's worden aan de postbouwers met positieve regels aangeleverd; de bouwer
  draait de tekens om.
- Bewust open uit de review (geen fout, wel aandacht later): regelomschrijvingen gaan bij
  het samenvoegen van regels verloren (fase 3, factuurregels); de policy op
  `administrations` toont in context A alle kolommen van andere administraties van
  dezelfde gebruiker (services filteren op id); het toestemmingsscherm leest de actieve
  administratie bij het renderen en `consentReferenceId` bij akkoord; de balanstrigger
  draait per regel (kwadratisch, maximaal 500 regels per post).
- e2e (`pnpm test:e2e`) draait tegen de dev-database en maakt daar wegwerpgebruikers
  `e2e-…@example.test` aan. Passkey en de echte OAuth-flow zijn met de virtuele
  authenticator getest; CIMD met Claude zelf nog niet (fase 7).
- Boekhoud-reviewer: eerste ronde 9 "moet"- en 15 "kan"-bevindingen; alle "moet"-punten
  en K1, K3, K7, K10-K13, K15 en K16 opgelost en getest, de rest staat hierboven.
  Hercontrole: M1-M9 dicht, fixtures nagerekend; nieuwe punten N1 (deadlock boeken en
  afsluiten: gedeelde periodelock nu voor het nummerslot) en N2-N8 opgelost en getest
  (onder meer `invalid_grant` in plaats van 500 bij refresh zonder lidmaatschap, de
  OAuth-flow met twee administraties, en B8a in docs/beslissingen.md). Geen open
  bevindingen. De afsluitservice van fase 6 begint met `app.lock_periods_for_closing()`.

### Fase 3: verkoop

Op te leveren:
- Opslagadapter (lokale map en S3), `documents`.
- Schermen voor instellingen (bedrijfsgegevens, logo, nummerformaat, eerstvolgend
  nummer) en het grootboekschema.
- Contacten en producten.
- Verkoopfacturen: concept bewerken, definitief maken (nummer, snapshot, journaalpost
  in een transactie), pdf, creditfactuur, factuur met btw verlegd aan een EU-klant.
- MCP-tools van fase 3.

Tests:
- Nummering: twee facturen tegelijk definitief maken geeft opeenvolgende nummers;
  een mislukte poging laat geen gat; een concept heeft geen nummer; het jaar in het
  nummer volgt de factuurdatum.
- Onveranderlijkheid in de database: UPDATE en DELETE op een definitieve factuur en
  haar regels falen als app-rol.
- De journaalpost van elke factuur is gelijk aan de verwachting uit paragraaf 7; een
  creditfactuur is het spiegelbeeld en verlaagt de openstaande post van het origineel.
- Pdf: de tekst uit de gerenderde pdf bevat elk verplicht gegeven uit B11 en B12, en
  bij verlegging de tekst en beide btw-id's (B14); een creditfactuur noemt het
  oorspronkelijke nummer (B15).
- Definitief maken weigert een factuur met een verleggingscode zonder btw-id van de
  klant, en een factuurdatum in een gesloten periode.
- Playwright: van concept naar definitieve factuur met kloppende journaalpost en pdf.

Notitie bij afronding (11-11-2026), afwijkingen van dit plan:
- **Snapshot:** naast `seller_snapshot` en `buyer_snapshot` heeft `sales_invoices` een kolom
  `vat_snapshot` (btw per code met naam, tarief, mechanisme en factuurtekst, plus de verwijzing
  naar de gecrediteerde factuur, en de eenheid per regel). De factuurtekst van een btw-code en de
  eenheid van een product mogen wijzigen, de pdf van een definitieve factuur niet. Een creditfactuur
  neemt de eenheid van de oorspronkelijke factuur over.
- **Bedragen:** regels en totalen van een creditfactuur staan positief in de database; `kind`
  geeft het teken. De pdf en de UI tonen ze negatief.
- **Database:** een trigger maakt een definitieve factuur en haar regels onveranderlijk; bij het
  definitief maken controleert hij regels, subtotaal en actuele tarieven. Een deferred trigger
  eist precies een journaalpost per definitieve factuur, met debiteurenregels gelijk aan het
  getekende totaal. Journaalregels verwijzen alleen naar definitieve facturen. `journal_entries`
  heeft nu `sales_invoice_id` met een check per `source_type`; `journal_lines` heeft `contact_id`
  en `sales_invoice_id`. De check op `line_total_cents` rekent in de database met dezelfde afronding.
- **Creditfactuur:** de debiteurenregel verwijst naar de oorspronkelijke factuur zolang die
  openstaat. Staat er minder open dan gecrediteerd wordt, dan splitst de regel: de rest wordt een
  eigen (negatieve) open post van de creditfactuur. Meer crediteren dan het origineel wordt geweigerd,
  in totaal en per btw-code (B77).
  Het generieke tegenboeken weigert verkoopposten ("corrigeer met een creditfactuur").
- **Definitief maken** controleert ook dat EU-diensten (3b) naar een klant in een ander EU-land
  gaan, en weigert een factuur waarop EU-diensten en andere codes een verschillende btw-datum
  zouden krijgen. Vervaldatum: betaaltermijn van het contact, anders die van de administratie.
- **Nummering:** reeks per kalenderjaar als het formaat `{jjjj}` of `{jj}` bevat, anders een reeks.
  Het eerstvolgende nummer is in te stellen zolang in die reeks nog geen factuur definitief is
  gemaakt (doornummeren vanuit Moneybird); daarna ligt het vast.
- **Logo:** `administrations.logo_document_id` heeft geen foreign key, omdat de catalogustest
  terecht eist dat elke foreign key naar een tenant-tabel `administration_id` bevat en
  `administrations` die kolom niet heeft. De service controleert de verwijzing; RLS doet de rest.
- **Documenten:** opslag is content-addressed (`adm/{id}/{soort}/{sha256}.{ext}`), dus een
  teruggedraaide transactie laat hoogstens een ongebruikt bestand achter. De pdf van een definitieve
  factuur wordt bij de eerste opvraag gerenderd en als document bewaard, niet in de transactie van
  het definitief maken. `get_document` geeft een HMAC-ondertekende URL naar `/api/documenten/[id]`,
  vijf minuten geldig; de route controleert het lidmaatschap opnieuw.
- **S3:** de adapter (`@aws-sdk/client-s3`) is geschreven maar niet tegen een echte bucket getest;
  tests gebruiken de lokale map. Testen hoort bij fase 7 (backup naar object storage).
- **MCP:** write-tools zonder scope `write` geven een HTTP 403 `insufficient_scope` (de body wordt
  vooraf gelezen) en weigeren ook in de tool zelf. Playwright staat in `serverExternalPackages`.
- **Niet gebouwd:** `contact_ibans` (pas nodig in fase 5 bij het koppelen van transacties).
  Contacten en producten verwijderen kan niet, alleen archiveren.
- **Bestaande tests:** `tests/integration/catalog.test.ts` (exacte rechten per tabel) en
  `tests/mcp/mcp.test.ts` (exacte toollijst) waren momentopnamen van fase 2 en faalden door elke
  nieuwe tabel of tool. Met akkoord van de gebruiker eenmalig omgezet: de verwachting staat nu als
  specificatie in `src/db/app-privileges.ts` en `src/mcp/tool-manifest.ts`. De tests vergelijken de
  database en `tools/list` exact met die bestanden, eisen dat elke tabel in `public` een regel heeft,
  houden journaal, audit log, periodesloten en documenten append-only, en controleren het
  toolmanifest tegen de tabel in paragraaf 8 (juiste fase en kolom, en elke tool van een afgeronde
  fase bestaat). Volgende fases passen alleen die twee bestanden aan, niet de tests. Verder is geen
  bestaande test gewijzigd of verwijderd.
- Tests: `src/core/sales-invoice.test.ts` (totalen, afronding, nummering, controles, posten per
  code, creditfactuur), `tests/integration/sales.test.ts` (nummering gelijktijdig en zonder gaten,
  onveranderlijkheid als app-rol, journaalposten, creditfacturen, weigeringen, pdf-tekst voor B11,
  B12, B14, B15), `tests/integration/sales-isolation.test.ts` en `tests/mcp/sales-tools.test.ts`
  (isolatie per service en per tool), `tests/e2e/verkoop.spec.ts` (concept tot definitief met
  journaalpost, pdf en creditfactuur). De UI is gebouwd door de ui-builder.

### Fase 4: inkoop

Op te leveren:
- Upload van pdf en foto (ook via de camera van de telefoon), heic naar jpeg met
  behoud van het origineel, ontdubbeling op sha256.
- Extractie via de Claude API met het Zod-schema: leverancier (naam, btw-id, KVK,
  land, IBAN), soort stuk, nummer, datum, valuta, totaal, btw per tarief,
  btw-behandeling (berekend, verlegd, intracommunautair, geen, buitenlandse btw),
  omschrijving. Bedragen komen als decimale tekst en worden in `src/core` naar
  centen omgezet.
- Voorstel bevestigen: leverancier koppelen of aanmaken, categorie en btw-code
  kiezen, boeken. De categorie en btw-code worden per leverancier onthouden.
- Vreemde valuta: valuta en bedrag op het stuk, het bedrag in euro bij het boeken
  (O3 eerst opzoeken); het verschil bij betaling gaat naar Koersverschillen.
- Bon prive betaald; tegenboeken met een nieuw concept.
- MCP-tools van fase 4.
- `scripts/eval-extractie`: draait de extractie lokaal op `fixtures/bonnen` en
  vergelijkt met de bekende bedragen. Schrijft niets in de repository.

Tests:
- Het Zod-schema weigert ontbrekende en extra velden; een afgekeurd antwoord wordt
  een mislukte extractie, geen half voorstel.
- Uploaden en extraheren maken geen journaalpost; pas boeken doet dat.
- Journaalposten voor: 21%, twee tarieven op een bon, verlegd EU-dienst, EU-goederen,
  buiten EU, geen btw, een factuur met verrekende vooruitbetaling, vreemde valuta.
- De tweede bon van dezelfde leverancier krijgt de onthouden categorie als voorstel.
- Dezelfde upload twee keer geeft een document; dezelfde idempotency key geeft
  hetzelfde antwoord.
- Een bon boven EUR 100 zonder klantgegevens geeft een waarschuwing (B18).
- Playwright met een gemockte extractie: van upload tot geboekte journaalpost.
- Niets uit `fixtures/` staat in de repository (test op `git ls-files`).

Notitie bij afronding (11-11-2026), afwijkingen van dit plan:
- **Extractie:** `src/lib/extraction.ts` roept de Claude API aan (`client.beta.messages.create`, model uit
  `ANTHROPIC_MODEL`, standaard `claude-sonnet-5-5`) met structured outputs volgens `extractionAnswerSchema` in
  `src/core/purchase.ts`, effort `high` en de server-side fallback bij een weigering. Het antwoord wordt in `src/core`
  opnieuw strikt gevalideerd (ontbrekende en extra velden geweigerd) en daarna naar centen omgezet; een afgekeurd
  antwoord of een API-fout wordt een mislukte extractie zonder voorstel. Velden boven het plan: `amount_due`
  (verrekende vooruitbetaling), `supply_type` (goederen of diensten, voor IEUG/IEUD), `customer_details_on_document`
  (B18). Foto's gaan rechtop en hooguit 2000 px naar de API. `EXTRACTION_MOCK=1` geeft een vast antwoord (e2e).
- **Upload:** het bestandstype volgt uit de eerste bytes, niet uit naam of header. HEIC blijft bewaard; de JPEG is een
  afgeleid document (`derived_from_document_id`) dat wordt uitgelezen en getoond.
- **Database:** nieuwe tabellen `extractions`, `purchase_documents`, `purchase_document_lines` (migratie 0003) met RLS.
  Extra kolommen boven 5.4: `description` en `customer_details_on_document` op het stuk; regels hebben `amount_cents`
  nullable (concept in vreemde valuta zonder koers). Triggers: vanaf `booked` alleen de overgang naar `reversed`;
  regels van een geboekt stuk liggen vast; een afgeronde extractie verandert niet; een deferred trigger eist precies
  één boeking waarvan de crediteurenregels gelijk zijn aan min het totaal, en bij `reversed` de tegenboeking.
  `journal_entries` en `journal_lines` hebben `purchase_document_id`; de check per `source_type` dekt nu ook
  `purchase_document` en `private_payment`.
- **Onthouden per leverancier:** bij boeken krijgt het contact de rekening en btw-code van de grootste kostenregel.
  Een voorstel neemt de rekening over; een onthouden verleggingscode beslist tussen IEUG en IEUD. Niet-aftrekbare
  horeca hangt aan de kostenrekening, niet aan de leverancier (B26): een leverancier die één keer zonder btw is geboekt,
  verliest later geen aftrek. Kies je een bekende leverancier op een concept, dan worden de regels opnieuw voorgesteld.
- **Leverancier koppelen** op btw-id, KVK-nummer of genormaliseerde naam (zonder rechtsvorm). Niet op IBAN:
  `contact_ibans` komt in fase 5.
- **Vreemde valuta (B24, O3 opgelost):** koers per stuk als eenheden vreemde valuta per euro maal 10^6; elke regel wordt
  omgerekend. `total_foreign_cents` is de som van de regels exclusief btw. Het koersverschil bij betaling
  (rekening 4920) hoort bij het koppelen van banktransacties in fase 5. Open: O10.
- **Verrekende vooruitbetaling (B25):** een regel zonder btw op 1190; crediteuren krijgen het te betalen bedrag.
- **Tegenboeken** maakt een tegenpost, zet het stuk op `reversed` en maakt een nieuw concept met `replaces_id`; een
  (deels) betaald stuk wordt geweigerd. Het generieke tegenboeken weigert inkoopposten en neemt bij een privébetaling
  de verwijzing naar het stuk mee, zodat de open post terugkomt.
- **MCP:** `reverse_purchase_document` toegevoegd aan de tabel in paragraaf 8 (CLAUDE.md: elke use-case via MCP).
  `request_document_upload` geeft een HMAC-ondertekende URL naar `POST /api/uploads` (15 minuten); de nonce is de
  idempotency key, dus de URL accepteert één bestand. Concept verwijderen kan alleen in de UI.
- **e2e:** Playwright start een eigen dev-server op poort 3200 (sinds fase 7; 3100 is de lokale productie-app) met `NEXT_DIST_DIR=.next-e2e` en `EXTRACTION_MOCK=1`,
  zodat e2e naast een gewone `pnpm dev` draait en nooit de API aanroept. Daarvoor is `distDir` in next.config.ts
  instelbaar.
- **Voorlopig OpenAI (op verzoek, 11-11-2026):** er was geen Anthropic-key. `src/lib/extraction.ts` heeft daarom ook
  een OpenAI-extractor (Responses API, structured outputs met hetzelfde schema en dezelfde instructies, model uit
  `OPENAI_MODEL`, standaard `gpt-6.1-terra`). Claude blijft de standaard; OpenAI wordt gebruikt met
  `EXTRACTION_PROVIDER=openai` of als alleen `OPENAI_API_KEY` is gezet. De echte bonnen gaan dan naar OpenAI.
  `pnpm eval:extractie` met OpenAI: vijf van vijf stukken voldoen aan het schema en kloppen met de bekende bedragen,
  btw-codes en waarschuwingen. Vergeleken (12-11-2026): `gpt-6-astra`, `gpt-6.1-sol`, `gpt-6.1-terra` (twee runs) en
  `gpt-5-mini` 5/5; `gpt-5.4-mini`, `gpt-5.4-nano` en `gpt-5-nano` 4/5 (missen de verrekende vooruitbetaling of het
  te betalen bedrag). Terra is de goedkoopste die alles goed had: ongeveer een halve cent per stuk, 4 tot 7 seconden. Het Claude-pad is nog niet tegen de echte API gedraaid; dat volgt zodra er een key is.
- **Hersteld (26-12-2026), met tests voor beide API's:** `tests/integration/extraction.test.ts` laat de echte SDK's met
  een lokale nepserver praten; tests doen nooit een betaalde aanroep (`tests/helpers/env.ts`). Zonder OpenAI-key blijft
  een upload bewaard en mislukt alleen het uitlezen. Een onbekende `EXTRACTION_PROVIDER` stuurt niets op, in plaats van
  stilzwijgend Claude te kiezen; `claude` blijft werken als `anthropic` (B93). Een mislukt antwoord van OpenAI toont de reden. `extractions.answered_model` (0022)
  bewaart welk model antwoordde. Beide paden zijn hiermee niet tegen de echte API getest.
- **Eval:** `pnpm eval:extractie` leest `fixtures/bonnen` uit en vergelijkt met `fixtures/bonnen/verwacht.json` (ook
  genegeerd door git); de uitvoer toont alleen bedragen en codes. Een integratietest bewaakt dat `git ls-files
  fixtures` alleen `fixtures/LEESMIJ.md` bevat.
- **Niet gebouwd:** invoer van goederen van buiten de EU (waarschuwing in het voorstel), een inkoopcreditnota als eigen
  soort (een creditnota krijgt negatieve regels).
- Tests: `src/core/purchase.test.ts` en `src/core/file-type.test.ts`, `tests/integration/purchases.test.ts`,
  `tests/integration/purchases-isolation.test.ts`, `tests/integration/fixtures-not-committed.test.ts`,
  `tests/mcp/purchase-tools.test.ts`, `tests/e2e/inkoop.spec.ts`. De UI is gebouwd door de ui-builder.

### Fase 5: bank

Op te leveren:
- `scripts/anonymize-fixtures`: maakt uit `fixtures/` de bestanden in
  `tests/fixtures` (namen, IBAN's, kenmerken en omschrijvingen vervangen, bedragen en
  datums behouden), plus de verwachte parse-uitkomst per bestand.
- Parsers in `src/core`: CAMT.053 en ING-CSV (Engelse en Nederlandse kolomkoppen).
- Bankrekeningen, import met ontdubbeling en saldocontrole.
- Match-suggesties (pure functie): bedrag, factuurnummer in de omschrijving, IBAN van
  een bekend contact, naam, datum.
- Boeken: koppelen aan een of meer facturen of bonnen, direct op een rekening met
  btw-code, prive, tussen eigen rekeningen, btw-betaling; betalingsverschil;
  tegenboeken.
- Boekingsregels en de bulkbevestiging.
- De verwerk-flow met toetsenbordbediening.
- MCP-tools van fase 5.

Tests:
- Elk bestand in `tests/fixtures` geeft exact de verwachte transacties; het aantal
  en de som kloppen met de kop van het bestand; een kapot bestand geeft een fout en
  importeert niets.
- Hetzelfde bestand twee keer: nul nieuwe transacties. CSV na CAMT van dezelfde
  periode: nul nieuwe. Een overlappend bestand: alleen de nieuwe.
- Saldocontrole: een bestand met een ontbrekende transactie geeft een waarschuwing.
- Match-suggesties en boekingsregels tabelgedreven, inclusief volgorde en geen match.
- Journaalposten voor elk boekingstype; een deelbetaling laat het restant open; na
  een volledige betaling is de factuur betaald; tegenboeken zet de transactie terug
  op onverwerkt en de factuur weer open.
- Een bankboeking met btw zonder document geeft een waarschuwing.
- Playwright: van import tot geboekte journaalpost met alleen het toetsenbord.
- De boekhoud-reviewer heeft geen open bevindingen.

Notitie bij afronding (12-11-2026), afwijkingen van dit plan:
- **Testbestanden:** `pnpm anonymize:fixtures` (`scripts/anonymize-fixtures.ts`) schrijft `tests/fixtures/bank/ing-camt053.xml`,
  `ing.csv` en per bestand `*.verwacht.json`. De verwachte uitkomst komt uit het verzonnen model van het script, niet uit de
  parsers. Dezelfde transactie krijgt in beide bestanden dezelfde verzonnen waarden. Bedragen, datums, saldi en bankcodes zijn
  behouden; tijdstippen en BIC's van tegenpartijen zijn vervangen. Het script weigert te schrijven als een originele waarde
  of een onbekend XML-element in de uitvoer staat, en print alleen aantallen.
- **Parsers:** CAMT.053 versie 001.02 t/m 001.13 en ING-CSV (Engelse en Nederlandse koppen, `;` of `,`, met of zonder
  saldokolom). `src/core/xml.ts` is een eigen strikte XML-lezer zonder DTD of externe entiteiten, zodat er geen afhankelijkheid
  bijkomt en XXE niet kan. Een kapot bestand (ongeldige XML, aantal of som die niet klopt met `TxsSummry`, andere valuta, een
  ongeldig bedrag of datum, een rij met te weinig velden, twee rekeningen) geeft een fout en importeert niets, ook geen
  rekening of document. Een ontbrekende transactie zonder kopregel geeft een waarschuwing. Alleen boekingen met status BOOK.
  Transacties van 0 worden overgeslagen. Meerdere afschriften in één CAMT-bestand worden samengevoegd als ze op elkaar aansluiten.
- **Ontdubbeling:** `dedupe_key` is de sha256 van rekening, boekdatum, bedrag met teken en tegenrekening (alleen een IBAN). Een
  overgeslagen transactie met een andere tegenrekening die geen IBAN is, geeft een waarschuwing. Getest: hetzelfde
  bestand twee keer, CSV na CAMT en omgekeerd, een overlappend bestand.
- **Saldocontroles:** drie waarschuwingen in het importresultaat:
  - het bestand zelf (begin plus transacties is eind; lopend saldo in de CSV);
  - aansluiting op de vroegste eerdere import;
  - de opgeslagen som in de periode van het bestand tegen eind- min beginsaldo. Deze gaat uit van hele dagen per bestand,
    zoals ING exporteert.
- **Database (migratie 0004):** naast 5.5 heeft `bank_imports` de kolommen `skipped_count`, `warnings`, `created_by_user_id`
  en `created_via`. Een importregel wordt na zijn transacties geschreven (uitgestelde foreign key) en is append-only.
  `bank_accounts` heeft `archived_at`. `journal_entries` heeft `bank_transaction_id` met de check per `source_type`.
  Uitgestelde triggers eisen:
  - hooguit één levende boeking per transactie, en `journal_entry_id` wijst daarnaar;
  - elke boeking zet precies het transactiebedrag op de grootboekrekening van de bank;
  - een tegenboeking hoort bij dezelfde transactie.

  Verder:
  - Geïmporteerde velden veranderen niet.
  - De grootboekrekening van een bankrekening wordt alleen via haar transacties geboekt (en door beginbalans, XAF-import en
    jaarafsluiting).
  - Een nieuwe bankrekening krijgt 1000 Bank als die vrij en ongebruikt is, anders 1010, 1020, ...
- **Importstartdatum:** standaard de `bookkeeping_start_date` van de administratie. Beginsaldo en periode worden opgeschoven
  over wat is overgeslagen.
- **Boeken:**
  - **match:** een of meer facturen of bonnen, ook creditnota's ertussen; de volgorde bepaalt de verdeling bij een
    deelbetaling.
  - **direct:** rekening met of zonder btw-code. Niet op debiteuren, crediteuren, de btw-rekeningen of een bankrekening.
  - **privé**, **tussen eigen rekeningen** (Kruisposten) en **btw-betaling** (Btw-afdracht).
  - **Verschil afboeken:** naar 4910 Betalingsverschillen zonder btw-effect (B27, open vraag O11). Naar 4920 Koersverschillen
    alleen bij een inkoopstuk in vreemde valuta (B24).
  - **Waarschuwingen:** bij btw zonder document, omzet zonder factuur en een afgeboekte onderbetaling.
  - **Vergrendeling:** de gekoppelde stukken worden vergrendeld, zodat twee betalingen niet samen meer afboeken dan er
    openstaat (getest).
  - **IBAN onthouden:** het IBAN wordt in `contact_ibans` bij het contact onthouden.
- **Tegenboeken** gebeurt altijd op de datum van de oorspronkelijke boeking (B28). Het generieke tegenboeken weigert bankposten.
- **MCP:**
  - `confirm_booking_proposals` is toegevoegd aan de tabel in paragraaf 8, omdat CLAUDE.md elke use-case via MCP eist. Het
    antwoord bevat per boeking de waarschuwingen.
  - `import_bank_file` maakt via MCP geen nieuwe bankrekening aan, want dat is een instelling; het weigert een onbekend IBAN.
    In de app gebeurt het automatisch.
  - Alleen in de app: bankrekening wijzigen of archiveren en een regel verwijderen.
- **UI** (gebouwd door de ui-builder):
  - `/bank`: rekeningen, import (ook slepen, meerdere bestanden), "Bevestig alle voorstellen" met de waarschuwingen, en
    instellingen en archiveren per rekening.
  - `/bank/verwerken`: de verwerk-flow met toetsenbord:
    - `↑`/`↓` of `j`/`k` wisselt transactie, `1`-`5` kiest een suggestie, `Enter` boekt (suggestie of regelvoorstel);
    - `p` privé, `t` tussen eigen rekeningen, `b` btw-betaling;
    - `d` direct, met rekening en btw-code door typen en `Enter`;
    - bij een verschil `r`/`v`/`f`;
    - verwerkt-tab met journaalpost en tegenboeken.
  - `/bank/regels`: boekingsregels.
- **Uit de review, ook gebouwd:**
  - Afboeken van een verschil vereist het verschil als bedrag (`differenceCents`, MCP `difference_cents`), als controle
    tegen een vergissing.
  - CAMT neemt de andere partij als tegenpartij als de verwachte kant de eigen rekening is of ontbreekt (storno).
  - Het IBAN van de laatst bevestigde koppeling wint in `contact_ibans`, zodat een verkeerde koppeling zich herstelt.
  - Bij direct boeken en in regels hoort een verkoopcode bij een omzetrekening en een inkoopcode bij een kosten- of
    activarekening.
  - Een herhaalde bulkbevestiging met dezelfde sleutel na een afgebroken run meldt ook wat de eerste run boekte.
  - De controle op opgeslagen transacties loopt bij een CSV alleen over de hele dagen tussen de eerste en de laatste dag,
    zodat een bestand dat midden op een dag begint geen vals alarm geeft.
  - Gearchiveerde rekeningen staan op `/bank` met een knop "Terugzetten".
- **Naar fase 6** (opgenomen in de opleverlijst hieronder): een pad voor correcties in een gesloten periode, en onverwerkte
  transacties van een gearchiveerde rekening bij het afsluiten van een kwartaal.
- **Tests:**
  - core: `src/core/bank-statement.test.ts` (elk testbestand exact, varianten, kapotte bestanden, saldo, ontdubbeling),
    `bank-matching.test.ts`, `booking-rules.test.ts`, `bank-booking.test.ts` (journaalpost per type, verdeling, waarschuwingen);
  - integratie en MCP: `tests/integration/bank.test.ts`, `tests/integration/bank-isolation.test.ts`,
    `tests/mcp/bank-tools.test.ts`;
  - e2e: `tests/e2e/bank.spec.ts`, met van import tot geboekte journaalpost alleen met het toetsenbord.

  Boekhoud-reviewer: eerste ronde 5 "moet" en 14 "kan", tweede ronde 2 "moet" en 6 "kan", derde ronde 2 "kan". Alle punten
  zijn opgelost of als fase-6-werk in de opleverlijst gezet. Geen bestaande test is gewijzigd of verwijderd.

### Fase 6: rapporten, afsluiten, import en export

Op te leveren:
- Rapporten in `src/core`: btw-overzicht per rubriek met drill-down naar de regels,
  winst-en-verliesrekening, balans, openstaande posten, grootboekkaart, en een lijst
  per klant voor de ICP-opgave.
- Dashboard.
- Kwartaal afsluiten: btw-overzicht vastleggen, afsluitpost, btw-slot. Voorwaarden:
  geen onverwerkte transacties (ook niet van een gearchiveerde bankrekening) en geen conceptbonnen in het kwartaal.
- Jaar afsluiten: afsluitpost en volledig slot. Voorwaarde: vier btw-sloten.
- Memoriaal: concept en definitief maken. Ook voor correcties van een bankboeking in een gesloten periode (B28): andere
  rekening of btw-code, en een betaling verplaatsen naar een andere factuur of bon (memoriaalregel met verwijzing naar het
  stuk op debiteuren of crediteuren).
- XAF-import (3.2 en 4.0): rekeningen en btw-codes koppelen aan het eigen schema,
  contacten overnemen, beginbalans en boekingen als journaalposten, openstaande
  debiteuren en crediteuren als geimporteerde stukken zodat latere betalingen
  koppelbaar zijn. Geimporteerde historie is alleen-lezen.
- Export: elke tabel als CSV, alle documenten als zip, jaaroverzicht als pdf.
- MCP-tools van fase 6.

Tests:
- Op de vaste testadministratie zijn btw-overzicht, winst-en-verlies en balans exact
  gelijk aan `tests/fixtures/verwacht`.
- Eigenschappen: de balans is in evenwicht op elke datum; de som van alle
  grootboekkaarten is 0; de drill-down per rubriek telt op tot het rubriekbedrag;
  de afgeronde aangifte volgt B9.
- XAF: na import van de geanonimiseerde auditfile zijn kolommenbalans, balans,
  resultatenrekening en btw-overzicht gelijk aan de Moneybird-rapporten; twee keer
  importeren van hetzelfde jaar wordt geweigerd.
- Afsluiten: na een kwartaal staan te betalen en te vorderen btw op 0 en staat het
  te betalen bedrag op Btw-afdracht; een nieuwe factuur in dat kwartaal faalt op de
  database-constraint (test met ruwe SQL als app-rol); na het jaar faalt elke post
  in dat jaar; afsluiten is niet beschikbaar via MCP.
- Export: de CSV's van administratie A bevatten geen rij van B; de zip bevat elk
  document van A en geen van B.
- Een bankboeking in een afgesloten kwartaal wordt met een memoriaalboeking in een open periode gecorrigeerd, ook naar een
  andere factuur; een onverwerkte transactie van een gearchiveerde rekening blokkeert het afsluiten.
- De boekhoud-reviewer heeft geen open bevindingen.

Notitie bij afronding (12-11-2026), afwijkingen van dit plan:
- **Database (migraties 0005 t/m 0009):** tabellen `vat_returns`, `fiscal_year_closings`, `manual_entries`,
  `ledger_imports` met RLS; bronverwijzingen op `journal_entries`. Afwijkend van 5.2: `manual_entry_id` en
  `fiscal_year_closing_id` zijn een implicatie in plaats van een gelijkwaardigheid, omdat memoriaal van voor fase 6 en
  de bankhistorie van fase 5 zonder bronrij bestaan. Extra kolommen: `created_xact` op de afsluit- en importtabellen,
  `ledger_import_id` op `sales_invoices` en `purchase_documents`. `vat_returns` is niet append-only: de aangiftedatum
  mag één keer worden gezet (B38–B42); `fiscal_year_closings` en `ledger_imports` zijn append-only.
- **Sloten:** het btw-slot dekt ook elke regel op Te betalen en Te vorderen btw, niet alleen regels met een rubriek
  (B38). Een "btw-overboeking" (alleen 1400/1500/1550 zonder code) is de enige memoriaal zonder rubriek op een
  btw-rekening; zo worden de uit Moneybird meegenomen btw-saldi (O12, opgelost) naar Btw-afdracht gebracht.
  Afsluitposten worden in de app niet tegengeboekt; heropenen gaat met het script van fase 7 (B65-B68).
- **Afsluiten (B32, B39, B40):** kwartalen op volgorde en pas na afloop; blokkades zijn onverwerkte transacties (ook
  van gearchiveerde rekeningen) en conceptbonnen in het kwartaal of zonder datum; conceptfacturen en conceptmemoriaal
  worden alleen gemeld. Een jaar vereist alle btw-sloten, het vorige jaar volledig gesloten, en dezelfde blokkades over
  het hele jaar. Een bankimport slaat transacties in een volledig gesloten of geïmporteerde periode over met een
  waarschuwing. Afronding van de aangifte: B9 met negatieve bedragen uitgewerkt in B30 (bij verlegging kan dat EUR 1
  teruggave geven).
- **Memoriaal (B31, B41):** regels mogen een btw-code hebben, in afwijking van 5.4, voor correcties van een bankboeking
  in een gesloten periode (B28); regels op debiteuren of crediteuren verwijzen naar het stuk. Tegenboeken van een
  memoriaal kan in een open periode.
- **Rapporten:** "Resultaat lopend boekjaar" wordt berekend; resultaat van eerdere, niet afgesloten jaren staat apart.
  Extra: kolommenbalans en zoeken in het journaal. De ICP-lijst (B29) zit in `get_vat_report`. Te betalen en te
  vorderen btw zijn na afsluiting 0 op btw-datum, niet altijd op boekdatum (B42).
- **Export:** "elke tabel als CSV" is één zip met een CSV per tabel plus `tabellen.csv` met toelichting; CSV-injectie
  wordt voorkomen zonder getallen te veranderen; NULL en lege tekst zijn te onderscheiden. Exports zijn documenten van
  soort `export` en staan in het audit log.
- **MCP:** boven de tabel in paragraaf 8 toegevoegd: `get_trial_balance`, `list_manual_entries`, `get_manual_entry`,
  `get_vat_quarter` en `update_manual_entry_draft` (CLAUDE.md: elke use-case via MCP). `request_export` staat bij
  schrijven, omdat het een document en een auditregel aanmaakt. Niet via MCP: afsluiten, memoriaal definitief maken of
  tegenboeken, XAF-import (getest).
- **XAF-import (B33–B37, B50–B59):** alleen-lezen via een databaseregel in plaats van een periodeslot; één import per
  administratie; openstaande posten afgeleid per relatie (een auditfile koppelt betalingen niet); bankrekeningen uit
  de IBAN's van de auditfile. Na import van de geanonimiseerde auditfile (3.2 en 4.0) zijn kolommenbalans,
  winst-en-verlies en btw-overzicht gelijk aan de Moneybird-rapporten en de balans per rekening; de totalen van de
  balans wijken in presentatie af omdat Moneybird negatieve groepen aan de andere kant zet (B57). Bekende beperking:
  een betaling van een abonnement met hetzelfde bedrag kan een latere factuur dekken in plaats van de beginbalans (B50).
  De testbestanden bevatten geen echte namen, nummers, bedragen of datums (B59, B69).
- **Werkwijze:** gebouwd door parallelle agents (rapporten, afsluiten en memoriaal, XAF-import) en de ui-builder.
  `TEST_DATABASE` is instelbaar, zodat suites naast elkaar draaien. Bestaande tests: één fase-5-test viel door de
  strengere bron-check en is opgelost door de check te versoepelen, niet de test; aangepast zijn alleen de
  fase-6-tests zelf (onder meer `request_export` naar schrijven).
- **Tests:** core `reports`, `vat-closing`, `manual-entry`, `xaf`, `xaf-review`, `reports-opening`; integratie
  `reports`, `reports-isolation`, `closing`, `closing-fixes`, `closing-isolation`, `csv`, `vat-drilldown`,
  `ledger-import`, `ledger-import-isolation`; MCP `report-tools`, `manual-entry-tools`, `phase6-fix-tools`,
  `ledger-import-not-in-mcp`, `phase6-rereview`; e2e `rapporten`, `afsluiten`, `xaf-import`.
- **Boekhoud-reviewer:** ronde 1 (rapporten, afsluiten, memoriaal) 3 "moet" en 17 "kan"; XAF 5 "moet" en 12 "kan"; herreview
  1 "moet" en 2 "kan" plus 6 "kan" bij XAF; slotronde 2 "kan" en 1 "kan" bij XAF. Alles opgelost met een test of vastgelegd
  als beslissing (B29–B42, B50–B64). Geen open bevindingen.

### Fase 7: deploy

Op te leveren:
- Dockerfile (`output: 'standalone'`, Chromium voor pdf, migraties bij het starten
  onder de owner-rol), health-endpoint.
- `scripts/backup`: database-dump onder de backup-rol plus documenten naar
  S3-compatibele opslag. `scripts/restore`.
- Noodscript voor het heropenen van een periode, met audit-regel. Harde eis sinds fase 6 (B40): een bankbestand met
  nog niet ingelezen transacties in een afgesloten periode wordt geweigerd, en alleen heropenen lost dat op.
- `docs/deploy.md`: stappen en environment-variabelen voor Coolify, de vier
  databaserollen, de eerste gebruiker en administratie, de MCP-server als connector
  in Claude.

Tests:
- `docker build` slaagt en de container beantwoordt het health-endpoint.
- Een backup terugzetten in een lege database geeft een identiek btw-overzicht en
  een identieke balans, en dezelfde documenten (op sha256).
- De app start niet met een rol die BYPASSRLS heeft.

Uitvoering (18-11-2026), afwijkingen van het plan:
- **Lokaal in plaats van Coolify:** op verzoek van de eigenaar draait de app lokaal in Docker. Het compose-project
  `frugalbird-prod` ([docker-compose.prod.yml](docker-compose.prod.yml)) heeft `db`, `app` en `backup`, luistert alleen op
  `127.0.0.1:3100` en staat los van de ontwikkelomgeving. `scripts/init-prod-env.sh` schrijft `.env.prod` met willekeurige
  wachtwoorden; `pnpm prod` is de compose-afkorting. [docs/deploy.md](docs/deploy.md) beschrijft dit in plaats van Coolify.
  SPEC.md noemt nog Coolify en is niet gewijzigd.
- **Image:** standalone-server, Chromium headless shell, Postgres 18-client en de scripts gebundeld met esbuild (`pnpm
  build:ops`, `/app/ops`). Next's file tracing nam playwright-core maar deels mee; de Dockerfile kopieert de volledige
  pakketten. De Next-build typecheckt niet in Docker (`SKIP_BUILD_TYPECHECK`), want `tests/` zit niet in de build-context;
  `pnpm typecheck` dekt dat. De root-layout is `force-dynamic`: zonder database bij de build mag niets worden voorgerenderd.
- **Start:** bij een superuser-URL eerst rollen en database (`bootstrapDatabase`), dan de migraties onder de owner-rol; de
  server krijgt de superuser-, owner- en backup-URL niet in zijn omgeving. De seed draait niet in productie.
- **Backups naar een lokale map, niet naar S3:** een map per backup met dump, documenten en manifest (sha256), uit één
  snapshot (`pg_export_snapshot`). De backupservice draait elke `BACKUP_EVERY_HOURS` en houdt `BACKUP_KEEP` backups.
  De S3-adapter is daardoor nog steeds niet tegen een echte bucket getest. Migratie 0011 geeft de backup-rol leesrecht op
  het schema `drizzle`, anders weigert `pg_dump` en mist een teruggezette database zijn migratiegeschiedenis.
- **Restore:** alleen in een lege database, als owner met `--no-owner` (alle tabellen en eigen functies zijn van de owner,
  dus dat verliest niets); de rechten van de andere rollen komen uit de dump. `--database` en `--storage-dir` controleren
  een backup zonder de echte database te raken.
- **Tests:** `tests/integration/backup-restore.test.ts` (identiek btw-overzicht, balans en documenten na terugzetten, weigert
  een niet-lege database en een gewijzigde dump, opruimen, de backup-rol mag de app niet starten). `pg_dump` 18 komt uit
  `postgres:18` via Docker als de lokale versie ouder is (`PG_TOOLS_DOCKER`). `docker build` en het health-endpoint zijn met
  de hand gecontroleerd, net als create-user, backup en restore in de container en een pdf via Chromium; dat zit niet in
  `pnpm test`.
- **MCP in de container (gevonden op 22-12-2026):** elke MCP-aanroep met token gaf een 500, omdat de app haar JWKS via `APP_URL`
  (poort 3100) ophaalde en in de container op 3000 luistert. `INTERNAL_APP_URL` in het image lost dat op;
  `tests/mcp/port-mapping.test.ts` bewaakt het.
- **Verouderd factuurconcept (gevonden op 22-12-2026):** het factuurscherm slaat alle velden op en wiste zo een wijziging die intussen
  via MCP of een ander tabblad was gedaan. Een concept heeft nu een `version` (uit `updated_at`); het scherm stuurt die mee bij
  opslaan en definitief maken, en een oudere versie wordt geweigerd. Via MCP is `expected_version` optioneel. Inkoopconcepten en
  memoriaalconcepten hebben deze controle nog niet.
- **Heropenen (23-12-2026, B65-B68):** `scripts/reopen.ts` en `src/services/reopen.ts`, uitgewerkt in
  [docs/voorstel-heropenen.md](docs/voorstel-heropenen.md). Migratie 0012: opheffen van een slot en heropenen van een afsluiting
  alleen door de eigenaarsrol, met de exacte tegenboeking van de afsluitpost; uniciteit en sloten tellen alleen wat nog
  geldt. De geschiedenis staat op het periodescherm en in `get_period_status`. Getest in `tests/integration/reopening.test.ts`,
  `backup-restore` (terugzetten met een heropende periode), `report-tools` (MCP) en e2e `afsluiten`. Niet opgelost: een
  vergeten bon met btw in een ingediend kwartaal op de eigen boekdatum, en het verwerken van een suppletie. Allebei gebouwd in fase 30.

### Open source (23-12-2026)

Geen fase uit het oorspronkelijke plan. De repository is klaargemaakt om openbaar te worden:
- Licentie AGPL-3.0 (`LICENSE`), README en bijdrageregels in het Engels, app en boekhouddocumentatie blijven Nederlands.
- Testbestanden en tests bevatten geen echte bedragen, datums of saldi meer (B69). De test van de balans vergelijkt per
  rekening en niet meer met Moneybirds eigen totalen, die er door B57 toch al van afweken.
- CI op GitHub Actions: typecheck, lint, core- en integratietests en e2e.
- De ontwikkeldatabase en -app luisteren alleen nog op `127.0.0.1`. `shadcn` is een devDependency: alleen de css is nodig bij de build.
- De bouwprompts per fase staan ter documentatie in [docs/historie/bouwprompts.md](docs/historie/bouwprompts.md).
- Nieuwe vormgeving "Reiger": lettertype Archivo, lijnen in plaats van kaders, een okeren markering voor wat gekozen is of nog
  werk vraagt, eigen iconen (`src/components/icons.tsx`) en een reiger als beeldmerk. Wijkt af van de eerdere schermen:
  - De bovenbalk is vervallen. Thema, administratie wisselen en uitloggen staan onderaan het menu, dat ingeklapt kan worden.
    Op de telefoon opent het over het hele scherm.
  - De rapporten staan in het menu onder Rapporten. Bank en Inkoop tonen daar hoeveel er te verwerken is (`getWorkCounts`,
    dezelfde aantallen als `get_dashboard` via MCP, dus geen nieuwe tool).
  - Bank verwerken is een tabel met de details onder de gekozen regel. Op de telefoon staat elke transactie op een eigen scherm.
    De toetsen zijn gelijk gebleven, maar boeken alleen nog een transactie die in beeld is.
  - Tabellen tonen bedragen zonder "EUR" als de kop of omschrijving dat al zegt; schermlezers krijgen het wel.
- Zelf hosten zonder broncode: [deploy/docker-compose.yml](deploy/docker-compose.yml) met een image van `ghcr.io`, dat
  `.github/workflows/release.yml` bij een tag `v*` bouwt. [install.sh](install.sh) installeert dat met één commando. `daelder init` maakt de `.env`. De eigen installatie
  (`docker-compose.prod.yml`, `pnpm prod`) is niet veranderd. De backupservice stopt nu met een melding als de backupmap
  niet schrijfbaar is, in plaats van zonder backups door te draaien.
- Onboarding na de eerste keer inloggen (`/start`, migratie 0013): rechtsvorm, bedrijfsgegevens en startdatum. Alleen de
  eenmanszaak is te kiezen (B70). Bestaande administraties slaan het over, een `viewer` ziet het niet. Het is een instelling
  en dus geen MCP-tool; `get_administration` geeft de rechtsvorm wel terug.
  De startdatum is daarna bij Instellingen te wijzigen.
  `create-user` vraagt geen bedrijfsnaam meer: een nieuwe gebruiker krijgt een administratie zonder naam en vult die hier in.
- Dubbele inkoopfacturen (24-12-2026, B71), naar aanleiding van een reactie op de openbare versie: dezelfde factuur als pdf en
  als foto werd twee keer geboekt, omdat alleen het bestand zelf werd vergeleken. `src/core/purchase-duplicates.ts` vergelijkt nu
  per leverancier; bij een al geboekt factuurnummer vraagt het scherm om bevestiging en weigert `book_purchase_document` zonder
  `confirm_duplicate`. Ook eerder geboekte dubbele stukken tonen de waarschuwing. Geen migratie en geen nieuwe tool.
  Een bankbetaling die al rechtstreeks als kosten is geboekt, geeft op het stuk dezelfde vraag (`payment_booked_directly`). Valt die betaling in een afgesloten
  periode, dan zegt de melding hoe het stuk toch wordt geboekt en het dubbele deel er met een memoriaalboeking uit gaat.
- Naam gewijzigd van Frugalbird naar Daelder (24-12-2026, B72): app, commando, image, installatiescript en documentatie. Wat in
  bestaande databases, volumes en backups zit, houdt de oude naam. Het image verschijnt onder beide namen en het commando
  `frugalbird` blijft werken, zodat een installatie van v0.1.0 gewoon bijwerkt.

### België als tweede land (24-12-2026)

Een administratie heeft een land: `bookkeeping_country`, `NL` (standaard) of `BE`. `country_code` blijft het land van het adres.
- **Core**: de Belgische regels staan naast de Nederlandse in `src/core/belgium`: roosters, nummercontrole, periodes, btw-controle
  en -afsluitpost, btw-overzicht, opgave, klantenlisting en Intervat. `src/core/countries.ts` bevat de landen.
- **Database** (`src/db/migrations-belgium`, een eigen reeks sinds 26-12-2026, BE23): land en ondernemingsnummer op de administratie, ondernemingsnummer op contacten, aftrekpercentage op
  de btw-code, maandaangifte en de rechtsvorm vennootschap, die laatste twee alleen voor België. De labels op journaalregels zijn
  per land verschillend, zodat een Belgisch rooster nooit in een Nederlandse rubriek kan belanden. Geen nieuwe tabellen.
- **Services**: `src/services/belgium` voor periodes, rapporten en bestanden. Wat alleen voor één land bestaat, weigert het andere.
- **MCP**: vier leestools erbij. De bestaande tools houden hun invoer en uitvoer; er zijn alleen optionele velden bij gekomen.
- **Schermen**: landkeuze bij `/start`, Belgisch btw-overzicht, periodes per maand of kwartaal en de klantenlisting.
- **Heropenen**: `scripts/reopen.ts` kent `--month` voor een Belgische maandaangifte.
- **Tests**: de bestaande tests zijn niet aangepast. De Belgische staan in `tests/integration/belgium`,
  `tests/mcp/belgium-tools.test.ts`, `tests/e2e/belgie.spec.ts` en `src/core/belgium`, met een eigen vaste testadministratie
  in `tests/fixtures/belgie`.

**Bankbestanden van Belgische banken (25-12-2026, BE19 tot BE22).** CODA, de csv van KBC/CBC en Belfius, de Excel-export van Argenta en
de pdf-uitgavenstaat van een Belfius-kredietkaart gaan rechtstreeks naar de database, via dezelfde import, ontdubbeling en
saldocontroles als CAMT.053 en ING. De parsers staan in `src/core/belgium`; `src/lib/pdf-text.ts` en `src/lib/unzip.ts` pakken pdf en
Excel uit. De Belgische migratie laat de nieuwe formaten toe. Geen nieuwe tabel of tool: `import_bank_file` kent de formaten, en een bestand
met meer rekeningen geeft de volgende in `otherAccounts`. `unpdf` is van een ontwikkel- een gewone afhankelijkheid geworden.
Tests: `src/core/belgium/bank-files.test.ts` en `tests/integration/belgium/bank-files.test.ts`, met verzonnen gegevens. De pdf en de
exports zijn nog niet met een echt bestand geprobeerd (OE12).

**Samengevoegd met 0.3.0 en 0.4.0 (26-12-2026, BE23 tot BE25).** Belgische migraties staan in een eigen reeks, met een omzetting voor
databases die ze als 0015 en 0016 hebben uitgevoerd. De Belgische rechtsvormen hebben een eigen profiel. Drie tests van Daelder zelf zijn
aangepast omdat er een tweede land is: `private-limited.test.ts` (rechtsvormen per land), `turns.test.ts` (andere naam van de
bankparser) en `legal-form-migration.test.ts` (de kolom met het land).

**Intervat 0.9, auto-btw en btw-correcties (26-12-2026, BE26 tot BE28).** De bestanden voor Intervat worden in de testronde met de
officiële schema's 0.9 gecontroleerd (`libxml2-wasm`, alleen voor de tests), waar dat eerst met 0.7 en alleen met een los programma kon.
Nieuw zijn de btw-code `I21A35` met een keuze onder Instellingen, en correcties in rooster 61 en 62 via `/rapporten/btw/regularisatie`,
de btw-keuze in het memoriaal en de tool `create_vat_correction_draft`. De Belgische migratie `0001` voegt de code toe aan bestaande
Belgische administraties, laat 61 en 62 zonder btw-code toe en geeft een memoriaal een optioneel document. Geen nieuwe tabel. De tool
is de eerste Belgische schrijftool; ze maakt alleen een concept. `tests/mcp/belgium-tools.test.ts` test de leestools daarom apart.

**Functies uit de vergelijking met Komptine (vanaf 26-12-2026).** De issues #10 tot #24 van de fork, elk met hun BE-nummer.
- **E-facturen (BE29)**: `src/core/belgium/ubl.ts` leest UBL naar dezelfde vorm als de extractie; de upload, het concept en de
  controle op dubbele stukken zijn die van Inkoop. Geen nieuwe tabel of tool: `upload_purchase_document` neemt het bestand aan.
- **Activaregister (BE30)**: tabellen `fixed_assets` en `fixed_asset_bookings` (migratie `0002_fixed_assets`), rekenregels in
  `src/core/belgium/fixed-assets.ts`, scherm onder Rapporten, Jaareinde. De boekingen zijn memoriaalconcepten; wat is afgeschreven,
  volgt uit de definitieve boekingen. Een ontbrekende afschrijving staat bij Periodes voor je het jaar afsluit, maar houdt het niet tegen.
- **Over twee jaren verdelen (BE31)**: tabel `accruals` (migratie `0003_accruals`) koppelt de twee memoriaalboekingen aan hun bron.
  `manual-entries.ts` weigert een van de twee apart te wijzigen, definitief te maken, tegen te boeken of te verwijderen.
- **Jaarcontrole (BE32)**: voor beide landen. De regels staan als pure functies in `src/core/year-check.ts`, de feiten komen uit
  `src/services/year-check.ts`, een uitleg staat in `year_check_explanations` (migratie `0004_year_check`; in de reeks van België,
  omdat `src/db/migrations` gelijk blijft aan die van Daelder zelf). MCP leest alleen (`get_year_check`): een uitleg is een oordeel van de eigenaar.
- **Vorige jaarrekening (BE33)**: `src/core/belgium/nbb-rubrics.ts` heeft de rubrieken van de modellen voor micro- en kleine
  vennootschappen met hun rekeningen en hun plaats in de taxonomie; `filed-accounts.ts` leest het XBRL-bestand en maakt de beginbalans.
  Tabel `filed_accounts` (migratie `0005_filed_accounts`). De beginbalans is een gewone memoriaalboeking die als enige ook op de
  rekening van een bankrekening mag boeken: de migratie vervangt daarvoor `app.check_bank_ledger_line` van migratie 0004 van Daelder.
- **Jaarrekening voor de Nationale Bank (BE34)**: `src/core/belgium/annual-accounts.ts` rekent, `annual-accounts-xbrl.ts` schrijft het
  bestand en de test leest het terug met `parseFiledAccounts`. De invoer per jaar staat in `year_inputs` (migratie `0006_year_inputs`),
  een tabel die ook andere jaarlijkse aangiften gebruiken. De downloads zijn exports (`annual_accounts_xbrl`, `annual_accounts_pdf`).
- **Wagenregister (BE35)**: tabellen `cars` en `car_costs` (migratie `0007_cars`), percentages in `src/core/belgium/cars.ts`. De kosten komen
  uit de journaalregels op 6141 en 6142 en de afschrijving uit het activaregister; er wordt niets geboekt. Het voordeel van alle aard per
  auto staat in `year_inputs`.
- **Vennootschapsbelasting (BE36)**: `src/core/belgium/corporate-tax.ts` rekent van het resultaat naar de belasting per code van de aangifte
  en van 275U; tarieven per boekjaar als data met bron (2025 en 2026). Keuzes en hun reden staan in `year_inputs`. Er wordt niets ingediend.
- **Fiches 281.50 (BE37)**: betaalde erelonen per begunstigde uit de betalingen, met keuze en identiteit; tabel `fee_beneficiaries`
  (migratie `0008_fee_beneficiaries`) met persoonsgegevens die weg kunnen. Rijksregisternummers ziet alleen de eigenaar in de app; via MCP
  komen ze er niet in en niet uit. Het bestand voor Belcotax ontbreekt nog (OE20).
- **Loonafstemming (BE38)**: totalen van het sociaal secretariaat worden een concept-memoriaalboeking; de vergelijking met kosten en
  betalingen staat ernaast. Totalen, koppeling en uitleg staan in `year_inputs`.
- **Vreemde valuta (BE39)**: een register naast het journaal met rekeningen en leningen in een andere munt (migratie `0009_currency_accounts`);
  elke beweging en elke waardering is een concept-memoriaalboeking. Bankbestanden in een andere munt worden nog geweigerd.
- **Stripe en Pleo (BE40, BE41)**: het uitbetalingsrapport van Stripe wordt per uitbetaling een concept over 580100; de export van
  Pleo is een bankformaat en de bonnen worden inkoopconcepten (migratie `0010_payment_services`).
- **Tussen eigen ondernemingen (BE42)**: vergelijkt twee eigen administraties, elk gelezen in haar eigen transactie. Geen tabel,
  geen boeking en geen MCP-tool: een token hoort bij een administratie.
- **Steekproef inkoop (BE43)**: leest een willekeurige steekproef van geboekte stukken opnieuw met de bestaande AI-instelling en toont
  de verschillen (migratie `0011_document_reviews`). Getest met een nagebootst antwoord, niet met een echt model.
- **Fiscaal advies (BE44)**: de cijfers van een jaar in een MCP-tool, en het advies dat de gebruiker of een assistent schrijft, per versie
  bewaard (migratie `0012_tax_advices`). De app zelf geeft nog altijd signalen en geen advies.

Nog niet (CODA is er intussen, zie hierboven): Peppol/UBL, CODA, resultaatverwerking en jaarrekening voor de NBB, gebroken boekjaar. De XML-bestanden zijn
gecontroleerd met het schema van Intervat (0.7, sinds BE26 met 0.9), niet op Intervat zelf (OE9).

**Pakket voor de Nationale Bank en gevolmachtigde voor Intervat (1-1-2027, BE120 en BE121).** `src/core/belgium/xbrl-instance.ts` schrijft
elk XBRL-bestand, `filing-contact.ts` de contactpersoon en het programma. Nieuw: de export `annual_accounts_zip`, het scherm
Contactpersoon voor aangiften bij Instellingen, en de MCP-tools `get_filing_contact` en `set_filing_contact`. Geen migratie. Anders dan
bedoeld: de functie van een bestuurder stond op de plaats van zijn beroep; dat is hersteld (BE121).

**Volledig model van de jaarrekening (30-12-2026, BE111 tot BE114, issue 87).** `src/core/belgium/nbb-full.ts` heeft de rubrieken, de
toelichting, de tabellen, de teksten en de controles, een keer overgenomen uit de taxonomie van de Nationale Bank;
`annual-accounts-full.ts` vult de toelichting uit de boeken en doet de controles. Geen migratie: de invoer staat in `year_inputs`, de
toelichting van een ingelezen jaar bij de cijfers in `filed_accounts`. MCP: `get_annual_accounts` kreeg `form` en
`set_annual_accounts_details` kreeg `full`. Anders dan bedoeld: ook het micro- en het verkort bestand zijn veranderd, want de eerste
controle met Arelle vond er fouten in (BE112). De controle met Arelle zit niet in de testreeks, omdat het pakket van de Nationale Bank en
Arelle niet in de repository horen: haal het taxonomiepakket van nbb.be en draai
`arelleCmdLine --packages <zip> --validate --formula run -f <bestand>`.

**Inkoop lezen zonder AI (26-12-2026, BE47).** `src/core/document-reader.ts` leest een factuur of bon uit woorden met hun plaats,
`src/lib/ocr.ts` haalt die met Tesseract en Poppler uit een scan of foto. AI wordt alleen nog gevraagd als er een sleutel is en
de eigen lezing iets mist. Er is geen migratie: vraagt de app AI, dan krijgt dat antwoord een eigen rij in `extractions`.

**Samengevoegd met fase 12 tot 14 (26-12-2026, BE45 en BE46).** De Belgische onderdelen kennen nu de rollen: elke actie heeft een
regel in `src/services/belgium/permissions.ts`, een naam in "Wie deed wat" en een test per rol, ook via MCP. De twee rijen voor België
in de tabel van fase 12 horen daarbij. De auditfile-export (fase 13) en de vof en maatschap (fase 14) zijn er alleen voor een
Nederlandse administratie. De Belgische migratie `0013` laat de rechtsvormen van beide landen toe. Aangepast aan tests van Daelder
zelf: de twee tests met alle rollen slaan de Belgische acties over, want die hebben hun eigen test.

**Samengevoegd met 0.5.0 (27-12-2026, BE48 en OE26).** De stichting en vereniging (fase 15) zijn er alleen voor een Nederlandse
administratie; de Belgische migratie `0014` laat de rechtsvormen van beide landen toe. Nieuwe Nederlandse teksten over
betalingsverschillen, suppletie en de uiterste datum gelden niet voor België. De datum van diensten van buiten de EU is in België
niet veranderd (OE26).

**Samengevoegd met fase 16 en 17 (27-12-2026, BE49 tot BE51).** Alleen-lezen en verwijderen gelden ook voor de Belgische tabellen; de
Belgische migratie `0015` zorgt daarvoor. Een Nederlandse administratie leest e-facturen en pdf's zoals in fase 17, met de OCR van BE47
erbij als er geen sleutel is. Een Belgische houdt haar eigen lezers. Aangepast aan tests van Daelder zelf: de test die een volle
administratie verwijdert en de MCP-test met alleen-lezen slaan de Belgische tabellen en tools over, want die hebben hun eigen test.

**AI-instellingen in de app (27-12-2026, BE52).** Instellingen heeft een pagina waar de eigenaar de AI-aanbieder, het model en de
API-sleutel per administratie kiest, voor beide landen. De tabel `ai_settings` staat in de Belgische reeks (migratie `0016_ai_settings`), zodat
de migraties van Daelder zelf gelijk blijven; de sleutel wordt versleuteld in `src/lib/secret-box.ts`. Zonder rij werkt alles zoals
voorheen met de omgevingsvariabelen. De rij in de tabel van fase 12 hoort hierbij. Er is bewust geen MCP-tool. Getest met een nagebootste
aanbieder, niet met een echte sleutel. Niet gebouwd: andere aanbieders of een eigen adres, zoals Ollama.

**Meerdere stukken tegelijk en aanmelden met ChatGPT (27-12-2026, BE53 en BE54).** Inkoop neemt meerdere bestanden tegelijk aan en toont
per bestand wat ermee gebeurde. Bij AI-instellingen kan een eigenaar OpenAI koppelen door aan te melden met ChatGPT; de tokens staan in
`ai_settings` (Belgische migratie `0017_chatgpt_sign_in`). Voor Claude is er alleen een link naar de pagina voor API-sleutels, want
Anthropic staat een aanmelding met een abonnement in andere apps niet toe. Er is bewust geen MCP-tool voor het aanmelden. Getest met een
nagebootste OpenAI, niet met een echt account: of een pdf en een foto met het strikte schema lukken via een abonnement, is nog na te kijken.
Niet gebouwd: aanmelden als Daelder op een andere computer draait dan de browser, en een mislukt stuk opnieuw laten lezen zonder het
opnieuw te uploaden.

**Oude verkoopfacturen inlezen (27-12-2026, BE55 en BE56).** Verkoop heeft in een Belgische administratie een pagina die facturen en
creditnota's uit een vorig programma leest (UBL, csv of Excel, met pdf's), eerst als voorbeeld en daarna in één keer. De nieuwe tabel
`sales_invoice_imports` en drie kolommen op `sales_invoices` staan in de Belgische migratie `0018_sales_invoice_imports`; die vervangt ook de
controles op ingelezen facturen, met dezelfde regels voor de auditfile. MCP: `preview_past_sales_invoices` en `store_past_sales_invoices`, de
tweede zonder boekingen. In de tabel van fase 12 hoort inlezen bij de regel met de registers. Niet gebouwd: andere munten, betalingen mee inlezen, en facturen uit een pdf zelf lezen. Alleen getest met
verzonnen facturen.

**Boekjaren uit Expert/M (27-12-2026, BE57 tot BE59).** Instellingen, Importeren leest in een Belgische administratie de back-up van een
dossier uit Expert/M Plus. De container `expertm` (`docker/expertm`, profiel `expertm`) zet ze om in regels JSON; `src/core/belgium/expertm.ts`
maakt daar een reeks boekjaren van en `src/services/belgium/expertm-import.ts` boekt die als één rij in `ledger_imports`, met formaat
`expertm_1`. Migratie `0019_expertm_import` staat dat formaat toe, met een import die langer is dan een jaar. Uitleg voor de gebruiker:
[docs/expertm.md](docs/expertm.md). Niet via MCP. In de tabel van fase 12 hoort deze import bij de regel met de registers. De winst-en-verliesrekening
van een Belgische administratie telt 69 en 79 niet meer mee. Niet gebouwd: vaste activa, analytische boekingen, documenten bij de
boekingen, en een tweede import in dezelfde administratie.

**Samengevoegd met 0.6.1 en fase 20 (28-12-2026, BE60 en BE61).** Het startscherm heeft de landkeuze en de Belgische rechtsvormen en
btw-keuzes, en het concept van een verkoopfactuur vraagt de Belgische bedrijfsgegevens. De lezer van BE47 neemt een regel onder een kolomkop
niet meer als totaal. Geen migratie en geen nieuwe tool.

**Betaalde facturen uit Expert/M in de lijsten (28-12-2026, BE62).** De import zet ook de facturen en creditnota's die niet meer openstaan bij
Inkoop en Verkoop, zonder journaalregels. Migratie `0020_expertm_paid_documents` voegt `purchase_documents.import_treatment` toe en laat deze
rijen ook na de import toe. Voor een import van daarvoor staat op de importpagina de knop **Facturen toevoegen**
(`listPaidExpertmInvoices`, actie `expertm.list_paid`), die het bewaarde bestand gebruikt. Net als de import niet via MCP.

**Samengevoegd met fase 21 en 22 (29-12-2026, BE63 en BE64).** Facturen in vier talen, QR-code, klant- en productnummers en mailen werken ook
in een Belgische administratie. De Belgische woorden staan in `src/core/belgium/invoice-language.ts` en de standaardteksten van de mail in
`src/core/belgium/invoice-mail.ts`. Instellingen wijst op de taalregel in Vlaanderen, en het mailscherm op Peppol. Een klant uit een
import krijgt geen klantnummer; daarvoor is er de knop bij Instellingen. Geen Belgische migratie en geen nieuwe tool.

**E-factuur van een verkoopfactuur (29-12-2026, BE65, OE29).** Een definitieve factuur of creditfactuur in een Belgische administratie heeft de
knop **E-factuur downloaden**. `src/core/belgium/ubl-invoice.ts` maakt de UBL uit de momentopname, `src/services/belgium/e-invoice.ts` haalt
de gegevens op en voegt de pdf toe. Kan er geen e-factuur van gemaakt worden, dan staat de reden al bij het concept. MCP:
`get_sales_e_invoice`, zonder de pdf. Geen migratie. Buiten de tests om gecontroleerd met de regels van CEN en Peppol en met het
UBL-schema: 15 voorbeelden, met elke Belgische verkoopcode, een creditfactuur en gemengde btw. Niet gebouwd: versturen via Peppol, en nakijken of een klant
op Peppol zit.

**E-factuur in de mail (29-12-2026, BE66).** Een gemailde Belgische factuur heeft de e-factuur als tweede bijlage. Belgische migratie
`0021_mailed_e_invoice` voegt `invoice_emails.with_e_invoice` toe. Via MCP zegt `get_sales_invoice` bij `mails` of de e-factuur meeging; mailen
zelf kan alleen in de app.

**Versturen en ontvangen via Peppol (29-12-2026, BE67, OE30).** Een eigenaar koppelt bij Instellingen, **Peppol** een account van
Peppyrus. Daarna heeft een definitieve factuur de knop **Via Peppol versturen**, met de status eronder, en haalt Daelder elk uur
facturen van leveranciers op naar Inkoop. Belgische migratie `0022_peppol`: `peppol_settings`, `peppol_deliveries` en
`peppol_receipts`. De regels van Peppol staan in `src/core/belgium/peppol.ts`, de aanbieder in `src/lib/peppol`, de use-cases in
`src/services/belgium/peppol-*.ts`; `src/instrumentation.ts` start de klok. MCP: `list_peppol_documents` en
`fetch_peppol_documents`. Getest met een nagemaakte Peppyrus (`tests/helpers/fake-peppyrus.ts`), nog niet met de echte. Niet
gebouwd: automatisch versturen, een tweede aanbieder, en antwoorden aan leveranciers over een ontvangen factuur.

**E-mailinstellingen (29-12-2026, BE68 tot BE70 en OE31).** Instellingen heeft een pagina **E-mail**, voor beide landen. De eigenaar koppelt
Office 365 (aanmelden bij Microsoft) of Gmail (app-wachtwoord), kiest de afzender van gemailde facturen en kiest de mailbox en mappen voor
inkoopfacturen. De tabellen `mail_accounts` en `mail_settings` staan in de Belgische migratie `0023_mail_settings`. `src/lib/microsoft-mail.ts`
praat met Microsoft Graph, `src/lib/gmail.ts` met Gmail, en `src/services/mail-accounts.ts` bewaart de versleutelde aanmelding. Zonder keuze werkt
alles zoals voorheen met de omgevingsvariabelen. De rij in de tabel van fase 12 hoort hierbij. Er is bewust geen MCP-tool. Nieuw pakket:
`imapflow`, om de mappen van Gmail te lezen. Getest met een nagebootste Microsoft en Google, niet met een echt account. Niet gebouwd: facturen
ophalen uit de mailbox (issue 50), aanmelden met Google, en andere mailproviders.

**Samengevoegd met de beginbalans (29-12-2026, BE71).** De ingevulde beginbalans blijft voor een Nederlandse administratie. Belgische migratie
`0024_ledger_import_formats` zet de controle op het formaat van een import opnieuw voor beide landen, en `park.sql` en `restore.sql` zetten
een import uit Expert/M opzij tijdens de update.

**Inkoopfacturen uit de mailbox (29-12-2026, BE72, OE33).** Bij Instellingen, **E-mail** kan de eigenaar het ophalen aanzetten. Daelder kijkt dan
elk uur in de gekozen map en zet elke factuur als concept bij Inkoop, waar de pagina **Uit de mailbox** laat zien wat er binnenkwam. Belgische
migratie `0025_mail_receipts`: `mail_receipts`, `mail_receipt_documents` en drie kolommen in `mail_settings`. Welke bijlage een concept wordt, staat
in `src/core/collected-mail.ts`; de mailbox zelf in `src/lib/microsoft-mail.ts` en `src/lib/gmail.ts`; de use-case in
`src/services/mail-collect.ts`, met de klok in `src/services/mail-round.ts`. MCP: `list_purchase_mails` en `collect_purchase_mails`, voor beide
landen. Nieuw pakket: `postal-mime`, om een mail te ontleden. Getest met een nagebootste Microsoft en Google, niet met een echt account. Niet
gebouwd: zipbestanden, een factuur achter een link in de mail, en andere mailproviders.

**Betalingen zonder bon (29-12-2026, BE73).** De jaarcontrole linkt naar een nieuwe pagina bij Rapporten met de betalingen zelf, voor beide
landen. Daar kun je een bon toevoegen, of de factuur opvragen met een klaargezette mail. De jaarcontrole en de lijst gebruiken dezelfde query in
`src/services/payment-documents.ts`; de mailtekst staat in `src/core/document-request.ts`. Belgische migratie `0026_payment_documents` met de
tabel `payment_documents`. MCP: `list_payments_without_document` en `attach_payment_document`, voor beide landen. Niet gebouwd: de mail door
Daelder laten versturen, en een bon lezen om na te gaan of hij bij de betaling past.

**Terugkerende facturen (29-12-2026, BE74).** Een factuur of concept heeft de knop **Laten terugkeren**; Verkoop heeft een pagina **Terugkerende
facturen**, en het dashboard toont de concepten die klaarstaan. Belgische migratie `0027_recurring_invoices`: `recurring_invoices`,
`recurring_invoice_lines` en `recurring_invoice_periods`. De data staan in `src/core/recurring.ts`, de use-cases in
`src/services/recurring-invoices.ts` en de klok in `src/services/recurring-round.ts`. MCP: `list_recurring_invoices`,
`create_recurring_invoice`, `update_recurring_invoice` en `prepare_recurring_invoices`, voor beide landen. Niet gebouwd: automatisch definitief
maken of versturen, wekelijkse facturen, en in het scherm een regel toevoegen (maak dan een nieuwe van een aangepaste factuur; via MCP kan het wel).

**Btw-nummers nakijken in VIES (29-12-2026, BE75).** Op een contact staat de uitslag van de laatste controle met de knop **Nakijken in VIES**, en de
gevonden naam en het adres kun je in het formulier laten invullen. Voor een factuur zonder btw naar een ander EU-land definitief wordt, kijkt de app het
nummer zelf na en stelt een vraag als het niet geldig is of VIES niet antwoordt. Belgische migratie `0028_vat_id_checks` met de tabel `vat_id_checks`.
Het lezen van het antwoord staat in `src/core/vies.ts`, de aanvraag in `src/lib/vies.ts` en de use-cases in `src/services/vat-id-checks.ts`. MCP:
`get_vat_number_status` en `check_vat_number`, voor beide landen. Niet gebouwd: het raadplegingsnummer van VIES (OE34).

**Boekingsregels voorstellen (29-12-2026, BE76).** Bij **Bank**, **Boekingsregels** staan voorgestelde regels voor tegenpartijen die telkens op dezelfde
manier zijn geboekt, met het aantal boekingen. Je maakt er een regel van, past hem eerst aan of wijst hem af. Belgische migratie `0029_rule_suggestions`
met de tabel `dismissed_rule_suggestions`. Het tellen staat in `src/core/rule-suggestions.ts`, de use-cases in `src/services/rule-suggestions.ts`. MCP:
`list_booking_rule_suggestions` en `dismiss_booking_rule_suggestion`, voor beide landen. Niet gebouwd: voorstellen op de omschrijving.

**Controle voor de btw-aangifte (29-12-2026, BE77).** Bij **Btw-overzicht** en **Periodes** staat per periode hoeveel boekingen na te kijken zijn, met
een pagina **Controle voor de btw-aangifte** (`/rapporten/btw/controle`): mogelijk dubbel betaald, binnenlandse btw van een buitenlandse leverancier,
verlegde btw die niet bij het land past, btw op kosten waar dat ongewoon is, en btw zonder bon. Elk punt leidt naar de boeking en kan worden uitgelegd,
zoals bij de jaarcontrole. De regels staan in `src/core/vat-check.ts`, de use-cases in `src/services/vat-check.ts`. Geen migratie: een uitleg staat in
`year_check_explanations` met een sleutel die met `vat_check:` begint. MCP leest alleen (`get_vat_check`, voor beide landen). Niet gebouwd: de latere
stap met AI uit issue 56.

**Herinneringen (29-12-2026, BE78).** Bij **Verkoop**, **Herinneringen** staan de facturen die te laat zijn, met wat er nog openstaat en welke
herinneringen al weg zijn. **Herinnering mailen** opent hetzelfde mailscherm als bij een factuur, met een eigen tekst voor de eerste en voor latere
herinneringen; de gebruiker kijkt na en verstuurt. De dagen en teksten staan bij **Instellingen**, **Herinneringen**. Belgische migratie
`0030_payment_reminders`: tabellen `reminder_settings` en `reminder_texts`, en `reminder_no` bij `invoice_emails`. De regels staan in
`src/core/payment-reminder.ts`, de use-cases in `src/services/payment-reminders.ts`, en versturen blijft in `src/services/invoice-mails.ts`. MCP leest
alleen (`list_payment_reminders`, voor beide landen). Niet gebouwd: automatisch versturen, kosten en interest. Deel 2 van fase 22 komt nog van Daelder
zelf; bij die sync moeten beide naast elkaar worden gelegd.

**Betalingen naar belastingparadijzen (29-12-2026, BE81, OE41 en OE42).** Jaareinde heeft voor een Belgische vennootschap een pagina die uit de
journaalposten optelt wat naar landen op de Belgische en de EU-lijst ging, met de landenlijsten als data in
`src/core/belgium/listed-states.ts`. Bevestigde landen en zelf toegevoegde landen staan in `year_inputs`, dus er is geen migratie. MCP:
`get_listed_state_payments`, `confirm_payee_country` en `add_listed_state`. De lijst van het Mondiaal Forum ontbreekt (OE41). Niet gebouwd: het
formulier zelf als bestand, en een melding in de jaarcontrole.

**Boekhouding als Excel (29-12-2026, BE82, OE43).** Export heeft in een Belgische administratie een werkboek per jaar.
`src/core/belgium/year-workbook.ts` maakt de bladen en `xlsx-writer.ts` schrijft het bestand, zonder nieuwe afhankelijkheid. MCP: `request_export` met
`year_workbook_xlsx`. Geen migratie en geen overlap met de auditfile van fase 13. Niet gebouwd: SAF-T.

**Veel stukken lezen met een maximum (29-12-2026, BE83, OE44).** `src/core/belgium/reading-budget.ts` houdt per stuk eerst het duurste geval
apart, en `src/services/belgium/purchase-batch.ts` leest de wachtende stukken een voor een. Een oproep doet er hoogstens 5; het scherm gaat verder
met wat overblijft. MCP: `get_purchase_reading_batch`, `read_purchase_batch`, en `read_later` bij `upload_purchase_document`. Geen migratie.
Een los stuk en een Nederlandse administratie werken zoals ervoor.

**Wettelijke vermeldingen in de taal van de factuur (29-12-2026, BE84, OE45).** Fase 21 bracht de factuurtalen en BE63 de Belgische woorden. De reden
zonder btw staat nu volledig in de taal van de factuur, met de Nederlandse tekst erachter. Alleen `src/core/belgium/invoice-language.ts` en de uitleg
bij Instellingen; geen migratie en geen nieuwe tool.

**Samengevoegd met fase 23 en 24 (30-12-2026, BE85).** Bank bijwerken geeft in een Belgische administratie algemene stappen, noemt de Belgische
bestanden en rekent met de Belgische aangifte per maand of kwartaal. Een bestand met meer rekeningen gaat voortaan per rekening, zoals in B218. De
jaarcontrole telt een maand mee die je op Bank bijwerken bevestigde. Geen nieuwe Belgische migratie. Niet gebouwd: CODA in een zip, en de stappen per
Belgische bank.

**Samengevoegd met Daelder 0.6.3 (30-12-2026, BE115).** Een Belgische administratie leest ook de CSV van bunq. De Belgische migratie
`0035_bank_import_formats` kent de bankbestanden van beide landen; `park.sql` en `restore.sql` bewaren bestaande imports. De e2e-tests van de
Belgische schermen draaien nu ook op een gebouwde app.

**Samengevoegd met Daelder fase 31 (2-1-2027, BE122).** Een btw-periode die maar deels uit Expert/M is geïmporteerd, sluit je ook in een Belgische
administratie af in Daelder, per maand of per kwartaal. Een memoriaalboeking met btw verlegd of een verkoop binnen de EU vraagt de klant. Geen nieuwe
Belgische migratie. Getest in `src/core/belgium/split-period.test.ts`, `customer.test.ts` en `tests/integration/belgium/imported-periods.test.ts`.

**Samengevoegd met Daelder fase 27 tot 30 (1-1-2027, BE116, OE74).** Correcties op een afgesloten kwartaal en de suppletie zijn er alleen voor een
Nederlandse administratie; in België blijft een correctie een gewone boeking in een open periode. De rest werkt voor beide landen. De Belgische
migratie `0036_corrections_and_history` en `park.sql` en `restore.sql` bewaren bestaande gegevens. Nog niet gebouwd: nieuwe btw-codes met Belgische
roosters.

**De app in het Frans en Engels (30-12-2026, issue #26, BE86, OE46).** Iedereen kiest de taal van de app in het menu onderaan of op de inlogpagina. De
schermen blijven in het Nederlands geschreven; de vertalingen staan in `src/i18n/catalog.json` en komen er bij het bouwen in. Een test vindt teksten
zonder vertaling en `pnpm i18n` zet ze klaar. Geen migratie en geen nieuwe tool: via MCP blijft alles zoals het was. Niet vertaald: het
rekeningschema, de btw-codes, omschrijvingen van boekingen en exports.

**Omzet naast de btw-aangiften (30-12-2026, issue 82, BE91, OE51).** Jaareinde heeft een pagina die per jaar de omzet in de boeken naast die in
de aangiften zet, met een reden en de boekingen per verschil. Wat niet vanzelf te verklaren is, komt als punt in de jaarcontrole. Geen migratie.
Via MCP te lezen met `get_turnover_check`.

**Rente op de rekening-courant (30-12-2026, issue 80, BE93, OE53, OE54).** Jaareinde heeft een pagina die de debet- en creditrente van de
bestuurder uit het dagsaldo berekent, met het voordeel van alle aard, de roerende voorheffing en het deel dat als dividend kan gelden, en er een
memoriaalconcept van maakt. Een debetstand zonder rente is een punt in de jaarcontrole. Geen migratie. Via MCP met
`get_current_account_interest` en `create_current_account_interest_draft`. Niet gebouwd: meer dan een bestuurder met een eigen rekening.

**Leningenregister (30-12-2026, issue 81, BE94, OE55).** Jaareinde heeft een pagina met de leningen, hun aflossingsplan en de vergelijking met het
grootboek. Bij Bank verwerken wordt een aflossing gesplitst in kapitaal en rente, en op het einde van het jaar maakt de app de concepten voor wat
binnen het jaar vervalt en voor de toe te rekenen rente. Migratie `0032_loans`: `loans`, `loan_schedules`, `loan_instalments`, `loan_payments` en
`loan_bookings`. De regels staan in `src/core/belgium/loans.ts`, de use-cases in `src/services/belgium/loans.ts`. Via MCP met `list_loans`,
`create_loan`, `reschedule_loan`, `create_loan_year_end_drafts` en de boeking `loan_payment` van `book_bank_transaction`. Een lening uit het
register halen kan alleen in de app. Niet gebouwd: leasing en leningen in vreemde munt.

**Dividend van een Belgische vennootschap (30-12-2026, issue 79, BE95, OE6, OE56, OE57).** Jaareinde heeft een pagina die het resultaat verdeelt over
reserves en dividend, met de nettoactieftest vooraf, de vaststelling van het bestuursorgaan over de liquiditeit, de roerende voorheffing per deel
met de gegevens voor de aangifte 273A, en ontwerpen van het verslag en de notulen. Geen migratie: alles van een jaar staat in `year_inputs`. De
regels staan in `src/core/belgium/dividend.ts`, de use-cases in `src/services/belgium/dividend.ts`. Via MCP met `get_dividend`,
`create_dividend_draft`, `create_dividend_grant_draft` en `save_dividend_documents`. Niet gebouwd: het aanleggen van een liquidatiereserve, een
interimdividend uit de winst van het lopende jaar en de alarmbelprocedure.

**Vergelijking met vorig jaar (30-12-2026, issue 83 deel 1, BE96), voor beide landen.** Winst en verlies en de balans tonen dezelfde periode of dag een
jaar eerder, met het verschil. Geen migratie. De regels staan in `src/core/report-comparison.ts`. Via MCP met `compare_with_last_year` bij
`get_profit_and_loss` en `get_balance_sheet`.

**Budget (30-12-2026, issue 83 deel 2, BE97), voor beide landen.** `/rapporten/budget` toont per rekening van omzet en kosten het budget naast de boeken en
het jaar ervoor. Migratie `0033_budgets`: `budget_months`. De regels staan in `src/core/budget.ts`, de use-cases in `src/services/budget.ts`. MCP:
`get_budget`, `save_budget` en `start_budget_from_last_year`. Een budget is nooit een journaalpost.

**Kasprognose (30-12-2026, issue 83 deel 3, BE98, OE58), voor beide landen.** `/rapporten/kasprognose` toont het verwachte banksaldo per week, waaruit het
is opgebouwd en wat de app niet weet. Migratie `0034_expected_payments`. De regels staan in `src/core/cash-forecast.ts`, de use-cases in
`src/services/cash-forecast.ts`. MCP: `get_cash_forecast` en `save_expected_payment`. Er wordt niets geboekt.

**Betalen met een SEPA-bestand (30-12-2026, issue 78, BE92, OE52), voor beide landen.** `/inkoop/betalen` toont open inkoopfacturen en maakt er een
pain.001.001.09 van. Migratie `0031_payment_files`: `payment_files`, `payment_file_payments` en `payment_file_documents`. De regels staan in
`src/core/payment-file.ts`, de use-cases in `src/services/payment-files.ts`. De lezers bewaren voortaan de gestructureerde mededeling van een factuur.
MCP leest (`list_payable_invoices`, `list_payment_files`). Nog niet bij een echte bank geprobeerd. Niet gebouwd: de oude versie 03 en betalingen
buiten de EER.

### Fase 8 t/m 15: internet, rechtsvormen en boekhouder

Opgesteld op 24-12-2026. Aanleiding: de app is openbaar en mensen hosten hem zelf, dus ook op internet. Er is vraag naar
andere rechtsvormen, en veel ondernemers laten hun boekhouding door een boekhouder doen. Fiscale regels met bron staan in
[beslissingen.md](docs/beslissingen.md) (B80 t/m B92), wat nog open is in O13 t/m O20.

- **Fase 8, veilig op internet en veilig bijwerken:** eerst. De updatetest daaruit is bij elke volgende fase nodig.
- **Fase 9, profiel per rechtsvorm:** na fase 8. Voorbereiding; er verandert niets zichtbaars.
- **Fase 10, administratie zonder btw:** na fase 9. Nodig voor een holding die alleen aandelen houdt en voor veel stichtingen.
- **Fase 11, bv en holding:** na fase 10.
- **Fase 12, toegang voor de boekhouder:** na fase 8. Heeft de rechtsvormen niet nodig en mag dus eerder.
- **Fase 13, auditfile-export:** na fase 8, verder los.
- **Fase 14, vof en maatschap:** na fase 9.
- **Fase 15, stichting en vereniging:** na fase 10.

**Werkwijze.** Een sessie per fase, een voor een: bijna elke fase heeft een migratie en raakt dezelfde tests. Commit na elke fase.
De goals draai je in auto mode. Fase 9, 10, 11 en 14 vragen het sterkste model; schermen gaan naar ui-builder. Elke fase begint
met het lezen van haar open vragen: is er een nodig om verder te kunnen, dan stopt de sessie en stelt ze die, in plaats van te gokken.

**Geldt voor elke fase**
- De eerste stap is SPEC.md bijwerken met alleen de wijziging die bij die fase staat. Akkoord op dit plan is akkoord op die wijziging.
- Bestaande tests blijven gelijk. De uitzonderingen staan per fase genoemd; een andere test wijzigen vraagt eerst akkoord.
- Een rechtsvorm gaat pas open in de onboarding en in `administrations_legal_form_check` als alles van zijn fase af is.
- Bestaande installaties blijven werken; zie hieronder.
- README.md, SECURITY.md en docs/deploy.md beloven niets wat nog niet werkt.

**Bestaande installaties (B93).** Er draaien al installaties op v0.1.0 en v0.2.0, ook met de oude naam. Voor elke fase geldt:
- Bijwerken blijft `docker compose pull && docker compose up -d`. Wie zijn `.env` en Compose-bestand niet aanraakt, houdt een
  werkende app. Een nieuwe instelling is optioneel en heeft een veilige standaardwaarde; iets nieuws in het Compose-bestand ook.
- Iets wat nu werkt wordt niet ineens geweigerd. Een bestaande installatie met een onhandige instelling krijgt een waarschuwing;
  alleen een nieuwe installatie wordt geweigerd.
- De updatetest (fase 8) slaagt vanaf elke uitgebrachte versie, ook als iemand versies overslaat: balans, winst-en-verlies,
  btw-overzicht, afgesloten perioden, documenten, passkeys en MCP-koppelingen zijn na de update gelijk.
- Een migratie verwijdert geen gegevens en wijzigt geen bestaande boekingen, facturen of sloten.
- Bestaande MCP-tools houden hun naam en betekenis. Een nieuw veld is optioneel voor administraties die er al waren.
- `install.sh` en `deploy/docker-compose.yml` worden van `main` gehaald, terwijl het image van de laatste release komt. Ze moeten
  op `main` dus altijd werken met het laatst uitgebrachte image.
- De release notes noemen wat een gebruiker merkt, zoals een keer opnieuw inloggen.

### Fase 8: veilig op internet

Wat er al is: inloggen alleen met passkeys, geen openbare aanmelding, een container zonder root, de pdf-maker zonder netwerk, en de
standaardlimiet van Better Auth op de inlogroutes. Wat ontbreekt staat hieronder.

SPEC.md: onder Kwaliteitseisen komt "De app is geschikt om achter HTTPS op internet te draaien".

Op te leveren:
- **Veilig bijwerken, als eerste.** Nu start de backupservice pas nadat de app gezond is, dus na de migraties. Voortaan maakt de
  app zelf een backup voordat hij een migratie uitvoert, en alleen dan. Lukt dat niet, dan gaat de update door en toont de app een
  waarschuwing (B93). Die backup telt mee bij het opruimen, maar de laatste van voor een migratie blijft altijd staan. In
  docs/deploy.md staat hoe je teruggaat: de vorige versie vastzetten en die backup terugzetten.
- **Updatetest in CI:** een verzonnen database per uitgebrachte versie in tests/fixtures, met boekingen, een afgesloten jaar en
  kwartaal, een passkey en een MCP-koppeling. Elke release voegt de zijne toe.
- **Beveiligingsheaders** op elk antwoord: Content-Security-Policy, HSTS als `APP_URL` https is (alleen voor dat adres, zonder
  subdomeinen), geen insluiting in een frame, `nosniff`, en geen Referer (registratielinks hebben een token in de URL). Het
  beleid mag opslag in S3 en de terugkeer naar een MCP-client na toestemming niet blokkeren.
- **Limieten.** Het echte IP-adres achter een proxy: alleen de ingestelde proxy wordt vertrouwd (`TRUSTED_PROXIES`), een zelf
  meegestuurde `X-Forwarded-For` telt niet. Eigen limieten op registratielinks, `/mcp`, uploaden en bon-extractie (die kost geld).
  In het geheugen: er draait een container. Zonder `TRUSTED_PROXIES`, zoals bij iedereen die nu al een proxy heeft, lijkt al het
  verkeer van een adres te komen. De limieten zijn dan ruim genoeg voor normaal gebruik en de app wijst op de instelling.
- **Uploads** worden geweigerd voordat ze helemaal zijn ingelezen, ook zonder `content-length` en ook bij server actions zonder sessie.
- **Scherm "Mijn toegang":** eigen passkeys bekijken, een tweede toevoegen en verwijderen (nooit de laatste), en andere sessies
  en gekoppelde MCP-clients intrekken. Persoonlijk en dus niet via MCP. Alle passkeys kwijt blijft `create-user` op de server.
- **Sessies:** een vastgelegde maximale duur (bestaande gebruikers loggen hooguit een keer opnieuw in, MCP-koppelingen
  blijven), en opnieuw je passkey gebruiken voor passkeys beheren en (fase 12) mensen uitnodigen.
- **HTTPS bij installatie:** een optionele Caddy in `deploy/docker-compose.yml` met automatisch certificaat, en een keuze in
  `install.sh`. Zonder domein blijft alles op `127.0.0.1`. Een `http`-adres dat niet lokaal is wordt bij een nieuwe
  installatie geweigerd (dat doet `init` al); een bestaande installatie start gewoon en krijgt een waarschuwing.
- **Afhankelijkheden:** een controle op bekende lekken in CI en automatische updatevoorstellen.
- **Documentatie:** wat je zelf moet doen (updates, firewall, versleutelde schijf, een backup buiten de server), en in
  SECURITY.md precies wat is nagekeken en door wie. "Audited" staat er alleen na een externe audit.

Tests: bijwerken vanaf v0.1.0 en v0.2.0 met het oude Compose-bestand en de oude `.env`, ook achter een proxy zonder
`TRUSTED_PROXIES` en met een backupmap die niet schrijfbaar is; een migratie die halverwege faalt laat de database ongewijzigd;
headers op pagina, API en MCP; een vervalst IP omzeilt de limiet niet; een te grote upload zonder lengte stopt; intrekken
van een sessie of client werkt direct; e2e via Caddy met HTTPS: registreren, inloggen, uploaden en een MCP-koppeling.

Notitie bij afronding (25-12-2026), afwijkingen van dit plan:
- **Geen migratie en geen nieuwe tabel.** Een installatie van v0.1.0 krijgt nog wel de migraties van v0.2.0, met de backup vooraf.
- **De updatetest** staat op twee plekken. `tests/integration/releases.test.ts` (in `pnpm test`) werkt een verzonnen installatie per
  versie bij en vergelijkt de cijfers. `tests/docker/` (`pnpm test:docker`, een eigen job in CI) doet hetzelfde met de echte images,
  het oude Compose-bestand en de oude `.env`, ook achter een bestaande proxy. `pnpm release-fixture` maakt de fixture van een release.
- **HTTPS** is getest via Caddy met een eigen certificaat. Een echt domein met een certificaat van Let's Encrypt is niet getest.
- **Meer dan gepland, door de review:** het toestemmingsscherm toont het adres van de app, koppelen vraagt een verse inlog (B101),
  limieten op onbekende MCP-clients (B102), grenzen aan importbestanden (B104) en aan databaseverbindingen (B105).
- **Niet gedaan:** een passkey zonder controle van de gebruiker blijft toegestaan (B103).

Beveiligingsreview (25-12-2026) door twee subagents die de code niet hadden geschreven: een voor inloggen, tokens, proxy en
installatie, een voor uploads, parsers, pdf en tenant-isolatie. Ze lazen de code en vielen een draaiende installatie aan; elke
oplossing is door dezelfde reviewer nagerekend. `boekhoud-reviewer` keek de wijzigingen in de importparsers na en vond geen
boekhoudfout. Geen externe audit.

| Bevinding (middel) | Oplossing |
|---|---|
| Het toestemmingsscherm toonde alleen de naam die de app zelf koos | Adres van de app, bestemming en duur van de toegang staan erop |
| Onbekenden konden het opzoeken van MCP-clients opmaken en de database vullen | Limieten per adres en samen; ongebruikte clients verdwijnen na een uur |
| Een oude of gestolen sessie gaf blijvende toegang via MCP, later ook nog via een POST | Verse inlog verplicht; alleen GET |
| ING-bestand, auditfile, dubbele transacties, koppelen aan facturen en btw-regels zoeken konden de server minuten ophouden | Snellere algoritmes en grenzen (B104); uitkomst vergeleken met de oude code |
| De bronvelden van een CSV en het voorbeeld van een auditfile konden de database of het geheugen vullen | Grenzen aan kolommen, tekst en aantal meldingen |
| Zwaar werk begon voordat de rol was gecontroleerd | Eerst de rol, dan het werk |
| Een gebruiker kon alle databaseverbindingen bezetten | Hooguit 4 van de 10 per gebruiker en per administratie (B105) |
| Veel bankbestanden tegelijk van een gebruiker konden het geheugen vullen en de server stoppen | Beurten per gebruiker, voordat een bestand wordt gelezen (B105) |

Hoog: geen. Na de laatste hercontrole staat ook niets van middel niveau meer open. Nog te doen buiten deze fase:
`tests/integration/sales-isolation.test.ts` vergelijkt rijen zonder vaste volgorde en kan daardoor een enkele keer falen; bestaande
tests zijn in deze fase niet aangepast. De open punten van laag niveau staan in [SECURITY.md](SECURITY.md).

```text
/goal Fase 8 uit PLAN.md is af: alle onderdelen onder "Fase 8: veilig op internet" zijn gebouwd en getest, een vervalste X-Forwarded-For omzeilt de limieten aantoonbaar niet, inloggen, uploaden en een MCP-koppeling werken via Caddy met HTTPS, een installatie van v0.1.0 en van v0.2.0 werkt na de update met haar oude Compose-bestand en .env ongewijzigd, ook achter een bestaande proxy, met een backup van vlak voor de migratie, en een onafhankelijke beveiligingsreview (een verse subagent die de code niet heeft geschreven, op inloggen, uitgifte van tokens, uploads, parsers, tenant-isolatie en de proxy-instelling) heeft geen open bevindingen van hoog of middel niveau. Bewijs: pnpm typecheck, pnpm lint, pnpm test en pnpm test:e2e tonen exit 0 in dit gesprek en fase 8 is afgevinkt in PLAN.md met de bevindingen van de review. Geen bestaande tests aangepast of verwijderd. Zet niets online en push niets. Of stop na 50 beurten en vat samen wat nog open staat.
```

### Fase 9: profiel per rechtsvorm

SPEC.md: de titel en "standaard schema voor een eenmanszaak" worden "per rechtsvorm"; er gaat nog geen nieuwe rechtsvorm open.

Op te leveren:
- **`src/core/legal-form-profiles.ts`:** per rechtsvorm het grootboekschema (een gedeeld deel plus het eigen vermogen), waar een
  privéboeking heen gaat, waar het resultaat bij de jaarafsluiting heen gaat, en de woorden op het scherm. Geen losse
  vergelijkingen op rechtsvorm buiten dit bestand.
- **Afsluiten per rekening.** Nu gaat elke vermogensrekening behalve 0500 bij de jaarafsluiting naar nul, in `isYearClosingAccount`
  en nog eens in de databasecontrole (0012). Bij een bv zou dat het aandelenkapitaal wissen. Er komt een kolom
  `ledger_accounts.closes_at_year_end`; code en database lezen allebei die. De migratie vult hem zo dat de eenmanszaak precies
  hetzelfde blijft doen. Hij ligt vast zodra er op de rekening is geboekt. De systeemrol `equity` betekent voortaan: de rekening
  waar het resultaat heen gaat.
- **Schema na de keuze.** `createAdministration` laadt het schema nu voordat de rechtsvorm bekend is. `create-user` laat het
  vermogensdeel voortaan weg en de onboarding voegt het toe, in dezelfde transactie. Tot de onboarding klaar is weigert
  de app boekingen, ook via MCP.
- **Administraties die er al zijn** houden hun hele schema, ook eigen rekeningen; de migratie verwijdert geen rekening. Is de
  onboarding nog niet gedaan (`onboarded_at` leeg) maar is er al iets geboekt, dan blijft het een eenmanszaak en blijft boeken
  gewoon werken. Is er nog niets geboekt, dan voegt de onboarding alleen toe wat de gekozen rechtsvorm nog mist en archiveert ze
  het ongebruikte vermogensdeel.
- **De rechtsvorm ligt vast** na de onboarding. Van eenmanszaak naar bv is een nieuwe administratie.
- XAF-import, de prompt voor bon-extractie, MCP-beschrijvingen, balans en jaaroverzicht halen hun rekeningen en woorden uit het profiel.

Tests: de vaste testadministratie en de jaarafsluiting geven voor en na de migratie dezelfde bedragen, ook met zelf toegevoegde
vermogensrekeningen en met boekingen van voor de onboarding; een vermogensrekening die
blijft staan houdt haar saldo na het afsluiten, en de database weigert een afsluitpost die haar leegt; boeken voor de onboarding faalt.

Uitgevoerd (25-12-2026), met deze afwijkingen en keuzes (B106-B108, migratie 0015):
- **Boeken voor de onboarding** hangt aan de rekening met de rol `equity`: zonder die rekening weigert de database elke journaalpost
  en zegt de app dat de inrichting nog moet. Een administratie van een oudere versie heeft die rekening al. Daar blijft boeken dus
  ook werken als er nog niets is geboekt en de onboarding niet is gedaan. Het plan noemde alleen het geval met boekingen, maar
  een update mag niets weigeren wat eerst werkte (B93).
- **De rechtsvorm** ligt ook vast zodra er is geboekt, niet pas na de onboarding. De database weigert een wijziging.
- **Jaaroverzicht:** er stonden geen woorden van een rechtsvorm in; de rekeningen komen uit het journaal. Er is niets aan veranderd.
- **Rekeningtype "Eigen vermogen"** bij Instellingen en in de import blijft een vast woord, naast Activa, Schulden, Omzet en Kosten.
- **`closes_at_year_end` staat niet in de app of in `list_ledger_accounts`:** er valt voor de eenmanszaak niets te kiezen.
- **Verwijderde standaardrekening:** is er niets geboekt, dan zet de onboarding een standaardrekening die de eigenaar had verwijderd
  terug ("alleen toevoegen wat mist"). Is er wel geboekt, dan verandert de onboarding geen enkele rekening.
- **De afsluitcontrole** (0012) kijkt nu naar `closes_at_year_end` en de rol `equity` in plaats van naar het type. Een nieuwe check
  houdt die rol en de twee privérollen op vermogensrekeningen, zodat een afsluitpost nog steeds geen activa of schulden raakt (B62).
- **`scripts/seed.ts`** laadt het vermogensdeel alleen bij administraties die zijn ingericht of het al hebben.
- **MCP:** elk verzoek leest eerst de rechtsvorm voor de woorden in de toolbeschrijvingen, in een korte transactie extra. Die telt
  mee in de grenzen van B105; is het te druk, dan gelden de standaardwoorden.
- **Voor fase 11:** `suggestAccountMapping`, `validateBookingRule` en `buildYearClosing` vallen zonder profiel terug op de
  eenmanszaak, omdat bestaande tests ze zo aanroepen. Alle aanroepen in de app geven het profiel mee; houd dat zo. De uitleg in
  de onboarding ("werkt nu voor de eenmanszaak") verandert als er een rechtsvorm opengaat.
- **Vergelijking per release** (`tests/integration/legal-form-migration.test.ts`): een installatie van 0.1.0, 0.2.0 en 0.3.0, met
  een eigen vermogensrekening en boekingen zonder afgeronde onboarding, geeft voor en na 0015 dezelfde cijfers. 2025 heropenen en
  opnieuw afsluiten geeft dezelfde afsluitpost als die release maakte.

```text
/goal Fase 9 uit PLAN.md is af: grootboekschema, privéboeking en jaarafsluiting komen uit een profiel per rechtsvorm in src/core, code en database bepalen per rekening (closes_at_year_end) of die bij de jaarafsluiting naar nul gaat, het vermogensdeel van het schema wordt pas bij de onboarding geladen, en een database van v0.1.0 en van v0.2.0 met boekingen en een afgesloten jaar geeft na de migratie exact dezelfde balans, winst-en-verliesrekening en btw-cijfers. Bv, vof en stichting blijven geweigerd. De boekhoud-reviewer heeft geen open bevindingen meer. Bewijs: pnpm typecheck, pnpm lint, pnpm test en pnpm test:e2e tonen exit 0 in dit gesprek en fase 9 is afgevinkt in PLAN.md. Geen bestaande tests aangepast of verwijderd. Of stop na 40 beurten en vat samen wat nog open staat.
```

### Fase 10: administratie zonder btw

SPEC.md: bij Instellingen wordt het btw-tijdvak "kwartaal of geen btw-aangifte". De KOR blijft buiten scope (O5).

Op te leveren:
- Een keuze in de onboarding: doet deze onderneming btw-aangifte? Opgeslagen als `vat_period` = `none` naast `quarter` (B82).
- Zonder btw: btw op een inkoop hoort bij de kosten, facturen hebben geen btw, en btw-codes, btw-overzicht en kwartalen zijn weg uit
  schermen en dashboard. De btw-tools in MCP geven een duidelijke melding.
- Het jaar sluit af zonder btw-kwartalen. De database weigert in zo'n administratie elke journaalregel met een btw-rubriek.
- Bij een inkoop uit een ander EU-land, of met verlegde btw, waarschuwt de app dat een losse aangifte nodig kan zijn, met uitleg
  over de grens van EUR 10.000 voor goederen. De app maakt die aangifte niet (B83).
- De keuze ligt vast na de eerste boeking. Later wel of niet btw-plichtig worden is een bewuste beperking, met een route (B176).

Tests: een tweede vaste testadministratie zonder btw met met de hand uitgerekende uitkomsten; van bon tot jaarafsluiting;
bestaande administraties met btw veranderen niet.

Uitgevoerd (25-12-2026), met deze afwijkingen en keuzes (B109-B115, migratie 0016):
- **De btw-rekeningen** worden zonder btw-aangifte niet gebruikt (B115). Het plan noemde alleen de rubriek, maar btw zonder rubriek
  bleef dan op de balans staan. De database, de bank, boekingsregels, het memoriaal en de import weigeren ze. Een auditfile met btw
  op de regels kan niet worden geïmporteerd in zo'n administratie.
- **De keuze** ligt ook vast na een afgesloten btw-kwartaal zonder boekingen (B112). Tot dan kan zij ook bij Instellingen.
- **Wisselen met concepten** (B113): naar geen aangifte krijgt een conceptinkoop de btw in de bedragen. Terug naar kwartaal kan pas
  zonder conceptregels en zonder actieve producten die geen btw hebben.
- **Vaste btw-codes** van producten, contacten, boekingsregels en rekeningen worden genegeerd en niet getoond, maar niet gewist (B114).
- **Facturen** noemen geen btw. Een tekst over een vrijstelling zet de gebruiker zelf in de voettekst (B110).
- **De waarschuwing** (B109) houdt niets tegen en telt de grens niet bij. Betaalde btw van een losse aangifte boek je op de
  kostenrekening. Of een organisatie zonder btw-id ook bij diensten aangifte moet doen, staat in B155 en B169.
- **MCP:** geen nieuwe tool. `vat_code_id` is optioneel geworden op inkoopregels en producten; met btw-aangifte geeft weglaten een
  melding van de service in plaats van een schemafout. In `get_dashboard` is `vat` leeg zonder btw-aangifte.
- **Voor fase 11 en verder:** `getDashboard` houdt zijn oude type, omdat bestaande tests dat gebruiken; schermen en MCP gebruiken
  `getDashboardView`. Nieuwe code die een btw-code of rekening aanneemt, gebruikt `checkCodeFits` en `checkAccountFits`.
- **Vergelijking per release** (`tests/integration/without-vat-migration.test.ts`): een installatie van 0.1.0, 0.2.0 en 0.3.0 geeft
  voor en na 0016 dezelfde cijfers, en houdt btw-aangifte per kwartaal.

```text
/goal Fase 10 uit PLAN.md is af: een administratie zonder btw-aangifte werkt van onboarding tot jaarafsluiting in de UI en via MCP, btw op inkopen gaat naar de kosten, de database weigert daar journaalregels met een btw-rubriek, een inkoop uit de EU geeft de waarschuwing uit het plan, en de uitkomsten kloppen met een met de hand uitgerekende testadministratie in tests/fixtures/verwacht. Administraties met btw geven dezelfde cijfers als ervoor. De boekhoud-reviewer heeft geen open bevindingen meer. De updatetest slaagt vanaf elke uitgebrachte versie. Bewijs: pnpm typecheck, pnpm lint, pnpm test en pnpm test:e2e tonen exit 0 in dit gesprek en fase 10 is afgevinkt in PLAN.md. Geen bestaande tests aangepast of verwijderd. Of stop na 40 beurten en vat samen wat nog open staat.
```

### Fase 11: bv en holding

SPEC.md: de bv komt bij de rechtsvormen. Buiten scope komen te staan: salarisadministratie, aangiften Vpb, dividendbelasting en
loonheffingen, de jaarrekening opstellen en deponeren, consolidatie, een fiscale eenheid en een boekjaar dat geen kalenderjaar is.

Op te leveren:
- **Schema:** geplaatst kapitaal, agio, wettelijke en statutaire reserves, overige reserves en onverdeeld resultaat (B84);
  deelnemingen; leningen; rekening-courant met de aandeelhouder en met groepsmaatschappijen; te betalen Vpb, loonheffingen, nettoloon,
  dividend en dividendbelasting; lonen en sociale lasten; rente; resultaat deelnemingen; vennootschapsbelasting.
- **Privé bestaat niet.** De knop en de toets P boeken op rekening-courant aandeelhouder en heten ook zo. Een bon die de
  aandeelhouder zelf betaalde gaat dezelfde kant op.
- **Jaarafsluiting:** het resultaat na belasting gaat naar onverdeeld resultaat; kapitaal en reserves blijven staan (B85).
- **Resultaatbestemming** is een eigen stap na het besluit van de aandeelhouders: een deel naar de reserves, een deel dividend, met
  15% dividendbelasting of zonder inhouding aan een moeder-bv (B86). De app zet een memoriaalconcept klaar op de datum van het
  besluit; via UI en MCP (`create_result_appropriation_draft`). Definitief maken blijft een aparte stap.
- **Winst-en-verliesrekening:** resultaat voor belasting, vennootschapsbelasting, resultaat na belasting. De Vpb zelf vul je in; de
  app rekent hem niet uit.
- **Balans** vermeldt dat hij van voor de resultaatbestemming is, zolang die niet is geboekt.
- **Holding:** deelnemingen tegen verkrijgingsprijs, ontvangen dividend als bate. Nettovermogenswaarde kan met een
  memoriaalboeking (O14). Elke bv is een eigen administratie, toe te voegen met `create-user --administration`; de app boekt niets
  automatisch in de andere bv.
- **Signalen, geen advies:** termijnen voor vaststellen en deponeren (B87), en een melding als de schuld van de aandeelhouder in de
  buurt van de grens voor excessief lenen komt. Die grens staat als tabel per jaar, omdat hij na 2026 waarschijnlijk daalt (O15).
- **De onboarding zegt vooraf wat niet kan:** een fiscale eenheid voor de btw, een gebroken of verlengd boekjaar, maandaangifte.
- **Import** van een auditfile van een bv: kapitaal en reserves komen op de juiste rekeningen, niet op Eigen vermogen.

Te wijzigen bestaande tests: alleen de asserties die beweren dat een bv wordt geweigerd of "Komt later" is
(`tests/integration/services.test.ts`, `tests/e2e/onboarding.spec.ts`). `tests/mcp/mcp.test.ts` leest de fase uit de tabel in
paragraaf 8 als een cijfer; vanaf fase 10 moet dat `\d+` worden, verder niets.

Tests: twee vaste testadministraties, een werkmaatschappij en een holding zonder btw, over twee boekjaren, met winst, verlies,
dividend met en zonder inhouding, en een rekening-courant die van schuld naar vordering gaat.

Uitgevoerd (26-12-2026), met deze afwijkingen en keuzes (B116-B120, migratie 0017):
- **Schema** (paragraaf 6): eigen codes naast die van de eenmanszaak (B116). Rekening-courant aandeelhouder, rekening-courant
  groepsmaatschappijen en vennootschapsbelasting staan op de balans aan de kant van hun saldo (B118).
- **Resultaatbestemming** (B117): verdeelt wat op Onverdeeld resultaat staat; de rest gaat naar Overige reserves. De app weigert als
  hetzelfde resultaat daardoor twee keer verdeeld zou worden, en waarschuwt als een memoriaalconcept niet meer klopt met de rekening
  of als het jaar is heropend. Dividend boven de reserves geeft een waarschuwing, geen weigering.
- **Signalen** (B119, B120): de termijnen staan bij Periodes en op het dashboard, tot het resultaat is bestemd. De grens voor
  excessief lenen staat in een tabel tot en met 2027; voor latere jaren zweeg de app tot de wettekst was bevestigd (O15). Sinds 27-12-2026 loopt de tabel door (B154).
- **Afronding van dividendbelasting** is later alsnog gevonden op het aangifteformulier: naar beneden op hele euro's (B165).
- **Import:** de RGS-codes zijn vergeleken met RGS 3.9. Vermogen zonder herkende code of naam wordt een eigen rekening.
- **MCP:** `create_result_appropriation_draft` staat ook bij een eenmanszaak in de lijst en geeft daar een melding, omdat de
  bestaande catalogustest de lijst exact met het manifest vergelijkt. Nieuwe uitvoervelden zijn optioneel en ontbreken bij een
  eenmanszaak.
- **Bestaande tests:** naast de genoemde regels is in `tests/mcp/legal-form.test.ts` een regel aangepast (de geweigerde rechtsvorm is
  nu `partnership`), met akkoord vooraf, en is 0.3.0 toegevoegd aan `tests/docker/update.spec.ts`, zoals in de opdracht stond.
- **Voor fase 14 en 15:** `planEquityAccounts` archiveert bij een andere keuze alleen vermogensrekeningen, niet de andere
  rekeningen van een bv. Dat kan nu niet voorkomen, want een schema wordt alleen voor een eenmanszaak vooraf geladen.
  Nagekeken bij fase 14 en 15: dat geldt nog steeds, dus er is niets aan veranderd.

```text
/goal Fase 11 uit PLAN.md is af: een bv en een holding werken van onboarding tot en met jaarafsluiting en resultaatbestemming in de UI en via de MCP-tools uit het plan, aandelenkapitaal en reserves blijven na de jaarafsluiting staan, het resultaat na belasting staat op onverdeeld resultaat, privé boekt op rekening-courant aandeelhouder, en balans en winst-en-verliesrekening van twee met de hand uitgerekende testadministraties (werkmaatschappij en holding, elk twee boekjaren) kloppen exact met tests/fixtures/verwacht. De eenmanszaak geeft dezelfde cijfers als ervoor. De boekhoud-reviewer heeft geen open bevindingen meer. De updatetest slaagt vanaf elke uitgebrachte versie. Bewijs: pnpm typecheck, pnpm lint, pnpm test en pnpm test:e2e tonen exit 0 in dit gesprek en fase 11 is afgevinkt in PLAN.md. Van de bestaande tests zijn alleen de regels aangepast die het plan bij fase 11 noemt. Bij een fiscale regel zonder bron: niet gokken, vastleggen als open vraag. Of stop na 60 beurten en vat samen wat nog open staat.
```

### Fase 12: toegang voor de boekhouder

De eigenaar kiest per persoon hoeveel die mag, en kan dat altijd wijzigen of intrekken. **Volledig** is de standaard, omdat veel
ondernemers alles door hun boekhouder laten doen (B80).

| Wat | Eigenaar | Volledig | Klaarzetten | Alleen lezen |
|---|---|---|---|---|
| Alles bekijken, rapporten, exporteren | ja | ja | ja | ja |
| Contacten, producten, concepten, bonnen en bankbestanden uploaden | ja | ja | ja | nee |
| Bonnen en banktransacties boeken en tegenboeken, boekingsregels | ja | ja | nee | nee |
| Facturen en memoriaal definitief maken, facturen mailen | ja | ja | nee | nee |
| Kwartaal en jaar afsluiten, auditfile importeren, beginbalans boeken | ja | ja | nee | nee |
| Grootboekschema en btw-codes | ja | ja | nee | nee |
| België: concepten, rapporten en bonnen uploaden, steekproef, advies (BE45) | ja | ja | ja | nee |
| België: registers, gegevens voor aangiften, btw-periode afsluiten; jaarcontrole uitleggen in beide landen (BE45) | ja | ja | nee | nee |
| Bedrijfsgegevens, IBAN, logo, factuurnummering, mailteksten, onboarding | ja | nee | nee | nee |
| AI-instellingen en de sleutel van de AI-aanbieder (BE52) | ja | nee | nee | nee |
| België: Peppol-koppeling en haar sleutel (BE67) | ja | nee | nee | nee |
| E-mailinstellingen en de gekoppelde mailaccounts (BE68) | ja | nee | nee | nee |
| Mensen uitnodigen, rol wijzigen, toegang intrekken | ja | nee | nee | nee |

Een ondernemer die ook dat laatste uit handen geeft, maakt de boekhouder mede-eigenaar. Heropenen blijft een script (B68).

SPEC.md: "boekhouder-login" verdwijnt uit Buiten scope; de rollen komen bij de functionaliteit. Mensen en rollen beheren komt
in de lijst "Niet via MCP".

Op te leveren:
- **Rollen:** `memberships.role` wordt `owner`, `bookkeeper`, `preparer` of `viewer`. Bestaande leden houden hun rol;
  een bestaande `viewer` mag voortaan ook exporteren.
- **Een lijst met rechten** in `src/services/permissions.ts`: elke actie die `mutate` kent, met de laagste rol die hem mag. Een
  actie zonder regel wordt geweigerd en een test vergelijkt de lijst met de code. `mutate` laat nu alleen de eigenaar door; daardoor
  kan een `viewer` nu ook niet exporteren.
- **De schermen** tonen geen knoppen die je niet mag gebruiken; de server blijft de controle doen.
- **Uitnodigen:** de eigenaar vult naam, e-mailadres en rol in en krijgt een link om zelf te versturen (de app verstuurt geen
  e-mail). Zeven dagen geldig, een keer te gebruiken, in te trekken, alleen als hash bewaard. Wie nog geen account heeft maakt een
  passkey; wie er al een heeft logt in en accepteert.
- **Database:** tabel `invitations` met `administration_id`, RLS en isolatietest. De app-rol krijgt geen vrije schrijfrechten op
  `memberships`: uitnodigen, accepteren, rol wijzigen en intrekken gaan via databasefuncties die zelf controleren of de aanvrager
  eigenaar is. De laatste eigenaar kan niet weg.
- **Intrekken werkt direct,** ook voor een open sessie en een gekoppelde MCP-client.
- **Wie deed wat:** een scherm en een MCP-leestool `list_audit_log`, en de naam bij elke boeking.
- **Meer klanten:** een boekhouder met meer administraties op dezelfde installatie wisselt daartussen. Bij klanten die elk zelf
  hosten heeft hij per adres een eigen passkey.
- **Documentatie** voor de eigenaar: hoe je iemand toegang geeft, en dat een verwerkersovereenkomst nodig kan zijn (O18).

Tests: elke actie met elke rol, via service en MCP; iemand met een lagere rol kan zichzelf niet ophogen, ook niet met directe SQL
onder de app-rol; een link werkt een keer, niet na intrekken en niet voor een andere administratie.

Uitgevoerd (26-12-2026), met deze afwijkingen en keuzes (B124-B130, migratie 0018):
- **Database** (B124): de functies die toegang wijzigen vragen het token van een geldige sessie van een eigenaar, omdat de app-rol
  `app.user_id` zelf zet. Uitnodigen, een rol wijzigen en accepteren vragen een inlog van hooguit 10 minuten geleden;
  intrekken niet, want dat moet altijd meteen kunnen.
- **Rollen:** een bankrekening toevoegen of wijzigen hoort bij Volledig (B125). Een uitnodiging geeft hooguit Volledig; mede-eigenaar
  wordt iemand door daarna de rol te wijzigen (B127).
- **Uitnodigen** (B126): een account dat al een passkey of toegang heeft, of dat op de server is gemaakt, krijgt er via een link nooit
  een passkey bij. Accepteren beëindigt de andere sessies van die persoon.
- **Intrekken** (B128) verwijdert ook de gekoppelde apps van die persoon voor die administratie.
- **`create-user`** vraagt een keuze (`--remove-passkeys` of `--keep-passkeys`) voor een account dat met een uitnodiging is gemaakt.
- **Export:** de CSV-export laat de hash van uitnodigingen en opgeslagen antwoorden met tijdelijke links weg (B129).
- **Bestaande tests:** alleen de regel over exporteren door een `viewer` in `tests/integration/connecting.test.ts` is aangepast, en
  0.4.0 is toegevoegd aan `tests/docker/update.spec.ts`, zoals in de opdracht stond.
- **Oud tabblad** (B130, niet in het plan): elke pagina en elke wijziging controleert of de administratie op het scherm nog de actieve
  is. Dat werd nodig nu iemand bij meer administraties kan. Een nieuwe server action gebruikt daarom `requireActionCtx`.
- **Beveiligingsreview:** acht rondes door een subagent die de code niet had geschreven. Wat laag is en open blijft staat in
  SECURITY.md.

```text
/goal Fase 12 uit PLAN.md is af: een eigenaar nodigt via een link iemand uit als Volledig, Klaarzetten of Alleen lezen, wijzigt die rol en trekt de toegang in, de rechten kloppen exact met de tabel bij fase 12 en zijn voor elke actie en elke rol getest via service en MCP, de app-rol kan zichzelf in de database geen toegang of hogere rol geven, intrekken werkt direct voor sessies en MCP-tokens, en een Playwright-test loopt van uitnodiging tot een door de boekhouder afgesloten kwartaal. Een onafhankelijke beveiligingsreview door een verse subagent heeft geen open bevindingen van hoog of middel niveau. De updatetest slaagt vanaf elke uitgebrachte versie. Bewijs: pnpm typecheck, pnpm lint, pnpm test en pnpm test:e2e tonen exit 0 in dit gesprek en fase 12 is afgevinkt in PLAN.md. Geen bestaande tests aangepast of verwijderd, behalve het fasecijfer in tests/mcp/mcp.test.ts als fase 11 dat nog niet deed. Of stop na 50 beurten en vat samen wat nog open staat.
```

### Fase 13: auditfile-export

SPEC.md: bij Export komt "auditfile (XAF 4.0) per boekjaar".

Op te leveren:
- XAF 4.0 per boekjaar, als pure functie in `src/core`, in `request_export` (UI en MCP) naast csv, zip en pdf. Alleen 4.0: vanaf
  01-01-2027 accepteert de Belastingdienst geen oudere versie (B88).
- Beginbalans, alle journaalposten, relaties, btw-codes en grootboekrekeningen, met controletotalen. Geen RGS-codes, want de app
  gebruikt ze niet zelf.
- Een jaar dat nog niet is afgesloten mag ook; het scherm meldt dat het dan nog kan veranderen.

Tests: geldig volgens de officiële XSD; onze eigen import leest het bestand terug met dezelfde kolommenbalans; namen met `&`, `<`
en accenten; een jaar met een heropening en tegenboekingen. Haal daarna een testbestand door de ValidatieTestService van de Belastingdienst (O17).

Uitgevoerd (26-12-2026), met deze afwijkingen en keuzes (B131-B137, open vragen O23-O25, geen migratie):
- **Controle op de XSD:** de officiële XSD (4.0.3) staat ongewijzigd in `tests/fixtures/xaf/xsd` en de tests controleren elk bestand
  ermee via `xmllint-wasm` (alleen voor de tests), zonder internet en dus ook op GitHub. Dezelfde helper controleert de tien regels
  uit de functionele specificatie, zoals totalen en unieke nummers.
- **Beginbalans** (B132, B133): gelijk aan de kolommenbalans, dus ook met het resultaat van een eerder jaar dat nog niet is
  afgesloten. Een jaar zonder boekingen of een jaar dat nog niet is begonnen wordt geweigerd.
- **Meldingen:** de export geeft `notices` terug, op het scherm en via MCP: het jaar is nog niet afgesloten, het btw-id ontbreekt, of
  btw heeft geen plek bij een regel (O24).
- **Import** (B137, niet in het plan): een auditfile uit Daelder herkent de import. Rekeningen en btw-codes worden op hun eigen code
  voorgesteld en een betaling hoort bij de factuur die in het bestand staat. Voor bestanden van andere pakketten verandert er niets.
- **MCP:** de uitleg over de auditfile staat bij de parameter `kind`, niet in de omschrijving van de tool. Een bestaande test keurt
  het woord daar af, omdat de import niet via MCP mag.
- **Scherm:** de jaarkeuze heet "Periode", omdat een bestaande e2e-test het veld "Jaar" op een deel van de tekst zoekt.
- **Nog te doen:** een testbestand door de ValidatieTestService van de Belastingdienst halen (O17).

```text
/goal Fase 13 uit PLAN.md is af: request_export levert in de UI en via MCP een auditfile XAF 4.0 per boekjaar, het bestand is geldig volgens de officiële XSD van odb.belastingdienst.nl, onze eigen import leest het terug in een lege administratie met exact dezelfde kolommenbalans, en er staat niets in van een andere administratie. De boekhoud-reviewer heeft geen open bevindingen meer. De updatetest slaagt vanaf elke uitgebrachte versie. Bewijs: pnpm typecheck, pnpm lint, pnpm test en pnpm test:e2e tonen exit 0 in dit gesprek en fase 13 is afgevinkt in PLAN.md. Geen bestaande tests aangepast of verwijderd. Of stop na 30 beurten en vat samen wat nog open staat.
```

### Fase 14: vof en maatschap

SPEC.md: vof en maatschap komen bij de rechtsvormen. Buiten scope: een cv, in- en uittreden tijdens het jaar en de aangifte per vennoot.

Op te leveren:
- **Vennoten:** tabel `partners` met naam en winstpercentage, en per vennoot eigen rekeningen voor kapitaal, stortingen, opnamen en
  inkomstenbelasting. Twee tot negen vennoten. De btw blijft van de vof als geheel (B89).
- **Privé vraagt welke vennoot,** bij de bank, bij een zelf betaalde bon en in boekingsregels. Met het toetsenbord: P en dan het
  cijfer van de vennoot. MCP krijgt `partner_id`, verplicht bij een vof en verboden bij andere rechtsvormen, zodat
  bestaande koppelingen niets merken.
- **Jaarafsluiting met winstverdeling:** de app stelt een verdeling voor op percentage, tot op de cent sluitend. Je past de
  bedragen per vennoot aan als het contract een arbeidsbeloning of rente kent (B90). De som moet precies het resultaat zijn; dat
  dwingt de database af. Privé van elke vennoot gaat naar zijn eigen kapitaal.
- **Overzicht per vennoot** in jaaroverzicht en MCP: beginkapitaal, stortingen, opnamen, winstaandeel, eindkapitaal.

Te wijzigen bestaande tests: alleen de asserties dat een vof wordt geweigerd of "Komt later" is.

Tests: een vof met twee en een met drie vennoten, winst en verlies, percentages die niet mooi uitkomen, aangepaste bedragen, en
heropenen en opnieuw afsluiten met een andere verdeling.

```text
/goal Fase 14 uit PLAN.md is af: een vof met twee en met drie vennoten werkt van onboarding tot jaarafsluiting in de UI en via MCP, elke privéboeking hoort bij een vennoot, de winstverdeling is bij het afsluiten aan te passen en de database weigert een verdeling die niet exact het resultaat is, en kapitaal per vennoot klopt met een met de hand uitgerekende testadministratie in tests/fixtures/verwacht. Heropenen en opnieuw afsluiten met een andere verdeling werkt. Andere rechtsvormen geven dezelfde cijfers als ervoor. De boekhoud-reviewer heeft geen open bevindingen meer. De updatetest slaagt vanaf elke uitgebrachte versie. Bewijs: pnpm typecheck, pnpm lint, pnpm test en pnpm test:e2e tonen exit 0 in dit gesprek en fase 14 is afgevinkt in PLAN.md. Van de bestaande tests zijn alleen de regels aangepast die het plan bij fase 14 noemt. Of stop na 50 beurten en vat samen wat nog open staat.
```

Uitgevoerd (26-12-2026), met deze afwijkingen en keuzes (B138-B144, open vragen O26 en O27, migraties 0019 en 0020):
- **Een keuze "Vof of maatschap"** (B138): schema, afsluiting en schermen zijn gelijk. De app zegt overal "vennoot".
- **Percentages** hebben vier cijfers achter de komma en zijn samen precies 100% (B139). Een vennoot kan niet weg; wie uittreedt
  krijgt 0% (B144, O26).
- **Alleen de eigenaar** wijzigt vennoten, en alleen in de app. MCP leest ze met `list_partners` en `get_partner_capital`. Afsluiten
  en dus verdelen blijft buiten MCP, zoals bij elke rechtsvorm; het voorstel en de vastgelegde verdeling zijn er wel te lezen.
- **`partner_id`** staat bij andere rechtsvormen niet in het schema van de MCP-tools, zodat die tools daar precies gelijk blijven.
- **Heropenen** (B141, B144): de oude verdeling blijft bewaard en het jaar houdt zijn eigen percentages, ook als er later een vennoot
  bij kwam.
- **Alle rechtsvormen, na de review:** de database controleert nu ook regels die binnen dezelfde transactie later aan een
  jaarafsluiting worden toegevoegd (0020). De app deed dat nooit; er verandert geen boeking en geen cijfer.
- **Import** (B143): een rekening van een vennoot wordt herkend op naam en anders op het nummer in de RGS-code. De import vraagt
  altijd om te controleren of de juiste vennoot is gekozen.
- **Tests:** van de bestaande tests zijn de asserties over een geweigerde vof aangepast, ook in `tests/mcp/legal-form.test.ts`. In de
  drie rollentests (`tests/integration/roles.test.ts`, `tests/mcp/roles.test.ts`, `tests/helpers/roles.ts`) kwamen regels bij.
- **Het punt bij fase 11 over `planEquityAccounts`** speelt hier niet: een administratie kiest haar rechtsvorm een keer, vanaf het
  gewone schema, dus een vof heeft nooit de rekeningen van een bv.

### Fase 15: stichting en vereniging

SPEC.md: stichting en vereniging komen bij de rechtsvormen. Buiten scope: ledenadministratie en contributie innen, begroting,
aangifte Vpb, de publicatie voor een ANBI en gedeeltelijke btw-aftrek.

Op te leveren:
- **Schema:** vrij vermogen, bestemmingsreserves en bestemmingsfondsen; contributies, giften, subsidies en opbrengst van
  activiteiten; kosten van activiteiten. Het resultaat gaat naar het vrije vermogen, reserves en fondsen blijven staan.
- **Privé bestaat niet.** De knop verdwijnt. Een bon die een bestuurslid voorschoot komt op een schuld aan dat bestuurslid.
- **Woorden:** "staat van baten en lasten" in plaats van winst-en-verliesrekening, in schermen, pdf en MCP-beschrijvingen.
- **Btw:** wel of geen aangifte (fase 10). Wie zowel belaste als vrijgestelde activiteiten heeft, krijgt in de onboarding te horen
  dat de app de aftrek niet verdeelt (O20).
- **Signalen, geen advies:** jaarstukken binnen zes maanden (B91), en dat Vpb kan spelen bij een onderneming (B92).

Te wijzigen bestaande tests: alleen de asserties dat een stichting of vereniging wordt geweigerd of "Komt later" is.

Uitgevoerd (26-12-2026), met deze afwijkingen en keuzes (B145-B151, open vragen O28 en O29, migratie 0021):

- **Voorgeschoten bon:** een schuld aan een persoon op een gedeelde rekening (1650), met de persoon op de regel. De app toont per
  persoon wat nog terug te betalen is, bij de openstaande posten. Terugbetalen via de bank kan voor hooguit dat bedrag.
- **MCP:** geen nieuwe tools. `register_private_payment` vraagt bij deze rechtsvorm `contact_id`, `book_bank_transaction` kent
  `repay_advance` in plaats van `private`, en `list_open_items` geeft `advances`. Voor de andere rechtsvormen zijn alle tools
  gelijk gebleven, op een waarde na: `legalForm` in het antwoord van `get_administration` kan nu ook deze rechtsvorm zijn.
- **Geen verdeling bij de afsluiting:** een toevoeging aan een reserve of fonds boekt de gebruiker zelf (B148).
- **Een later jaar uit een auditfile** heeft geen personen bij de beginbalans; dat deel staat onder "Zonder persoon", met een melding na de import (B151).
- **Het punt bij fase 11 over `planEquityAccounts`** is nagekeken: een administratie kiest haar rechtsvorm een keer, vanaf het
  gewone schema. Alleen de vermogensrekeningen 0500 t/m 0530 worden dan gearchiveerd; andere rekeningen van een vorige
  rechtsvorm bestaan er niet. Een test in `src/core/foundation.test.ts` legt dat vast.

```text
/goal Fase 15 uit PLAN.md is af: een stichting zonder btw en een vereniging met btw werken van onboarding tot jaarafsluiting in de UI en via MCP, het resultaat gaat naar het vrije vermogen terwijl bestemmingsreserves en fondsen blijven staan, privé boeken is onmogelijk, een voorgeschoten bon staat als schuld op de balans, en de staat van baten en lasten en de balans kloppen met met de hand uitgerekende testadministraties in tests/fixtures/verwacht. Andere rechtsvormen geven dezelfde cijfers als ervoor. De boekhoud-reviewer heeft geen open bevindingen meer. De updatetest slaagt vanaf elke uitgebrachte versie. Bewijs: pnpm typecheck, pnpm lint, pnpm test en pnpm test:e2e tonen exit 0 in dit gesprek en fase 15 is afgevinkt in PLAN.md. Van de bestaande tests zijn alleen de regels aangepast die het plan bij fase 15 noemt. Of stop na 40 beurten en vat samen wat nog open staat.
```

### Velden en knoppen (27-12-2026)

Alle formulieren en knoppen zijn omgezet naar één stijl, als een kasboek. Voor nieuwe schermen:

- **Velden** die bij elkaar horen staan samen in een `FieldSheet`, met het label in het vak (`Field`). In een `Field` staat één veld,
  geen selectievakje of knop. Regels met bedragen staan met hun totalen in een `LineSheet`.
- **Knoppen:** één gevulde knop per formulier. Andere acties zijn `outline`, en staan samen in een `ButtonGroup`. Verwijderen is
  `remove`, met prullenbak. Onderstreept (`link`) is alleen voor wie naar een andere pagina gaat.
- **In lange lijsten** hebben de knoppen per regel geen kader (`ghost`), anders wordt de lijst te druk.
- Wat de knoppen doen en de tests zijn gelijk gebleven. Op de bankpagina zegt de hoofdknop nu wat er nog moet gebeuren ("Kies eerst waar
  dit bij hoort"), en hij ontbreekt als er niets te kiezen is.

### Fase 16: alleen-lezen stand, verwijderen en beheerkoppeling

Opgesteld en gebouwd op 27-12-2026. Aanleiding: wie Daelder voor anderen draait, moet een administratie kunnen aanmaken,
stilzetten en opruimen zonder zelf in de database te werken. Alles staat standaard uit. Wie Daelder voor zichzelf draait, merkt er
niets van en krijgt er twee scripts bij. Aanmelden, abonnementen en betalen komen niet in deze repo.

De regels onder "Geldt voor elke fase" en "Bestaande installaties (B93)" bij fase 8 t/m 15 gelden ook hier.

SPEC.md: al bijgewerkt op 27-12-2026 (punten 14, 15 en 16, en de uitzonderingen op MCP).

CLAUDE.md: een hele administratie verwijderen is sinds 27-12-2026, met akkoord van de eigenaar, de tweede uitzondering op de regel dat
definitieve facturen en afgesloten perioden nooit worden gemuteerd. De eerste is heropenen.

**1. Alleen-lezen stand**
- **Eigen tabel** met `administration_id`, RLS en alleen SELECT voor de app-rol. Niet als kolom in `administrations`, want die mag de
  app-rol wijzigen. Erin staat sinds wanneer de stand geldt.
- **De database weigert** elke wijziging door de app-rol in een administratie die alleen-lezen is, met een trigger op elke tabel in
  `public`. Uitzonderingen: het audit log, idempotency keys, en documenten van de soort `export` en `sales_pdf`. Een export en de pdf
  van een definitieve factuur worden bij het openen namelijk bewaard. Een nieuwe test over `pg_catalog` faalt als een tabel de
  trigger mist; de bestaande catalogustest blijft zoals hij is.
- **De functies uit migratie 0018** draaien niet als app-rol en krijgen de controle dus apart. Toegang en uitnodigingen intrekken mag,
  want dat is beveiliging. Eigen passkeys en sessies beheren ook. Uitnodigen, een uitnodiging accepteren en een rol wijzigen mag niet.
- **In de services** controleert `mutate` de stand naast de rol, en `requirePermission` ook, zodat een bon niet eerst voor geld
  wordt uitgelezen. Welke acties mogen staat in `src/services/permissions.ts`.
- **Tegelijk boeken en stilzetten:** een boeking gaat in haar geheel door of wordt in haar geheel geweigerd.
- **In de app** een balk bovenaan met sinds wanneer, en wat nog kan. Knoppen die niets meer doen verdwijnen, zoals bij de rol Alleen
  lezen. Wie de server beheert kan een adres instellen waar iemand verder kan; zonder instelling staat er geen link.
- **MCP:** geen nieuwe tools. Leestools en `request_export` blijven werken, schrijftools geven een duidelijke weigering.
  `get_administration` krijgt een optioneel veld met de stand.
- **Script** `scripts/read-only.ts`: aan of uit, met een regel in het audit log.

Onderdeel 1 is gebouwd op 27-12-2026 (migratie 0023). Wat afwijkt van of komt bij het plan hierboven:
- De functies uit 0018 zijn niet herschreven. De trigger kijkt wie er verbonden is (`session_user`) in plaats van onder welke rol een
  functie draait, en houdt zo ook uitnodigen, accepteren en een rol wijzigen tegen. De eigenaarsrol zelf wordt niet tegengehouden.
  Onderdeel 2 en 3 moeten daar rekening mee houden: een functie die via `frugalbird_management` draait, wordt wel tegengehouden.
- De link van een open uitnodiging geeft tijdens alleen-lezen "ongeldig", zodat niemand eerst een passkey maakt en daarna wordt
  geweigerd. Na het opheffen werkt hij weer, als hij niet is verlopen.
- Een eigenaar die de inrichting nog niet had afgerond, ziet de app met de balk en niet de onboarding: die kan toch niet worden bewaard.
- Het adres voor de link in de balk is `READ_ONLY_HELP_URL`.
- `legal-form-migration.test.ts` leest een oude database met de code van nu en krijgt daarvoor tijdelijk een lege tabel.

**2. Administratie verwijderen**
- **Alles of niets in de database:** alle rijen in een transactie onder de eigenaarsrol, daarna de bestanden onder `adm/<id>/`. Stopt het
  halverwege, dan maakt een herhaling het af. De opslag krijgt daarvoor een functie om een hele administratie te wissen, voor de
  lokale map en voor S3. De app zelf gebruikt die nergens.
- **Onveranderlijk blijft onveranderlijk:** de triggers op journaal, audit log, sloten en documenten laten verwijderen
  alleen toe binnen deze ene functie, voor een hele administratie. De app-rol kan de functie niet uitvoeren.
- **MCP-koppelingen en sessies:** koppelingen met deze administratie vervallen. Een gebruiker die nergens anders bij hoort en in geen
  ander audit log staat, verdwijnt met passkeys en sessies. Anders blijft het account bestaan.
- **Wat overblijft:** het id van de administratie en het moment van verwijderen. Geen naam en geen e-mailadres.
- **Backups:** oude backups bevatten de administratie nog. Zet iemand zo een terug, dan komt ze ook terug. docs/deploy.md legt uit
  hoe je haar dan opnieuw verwijdert.
- **Script** `scripts/delete-administration.ts`: toont eerst wat er weggaat, vraagt de naam over te typen, en wacht geen 30 dagen.

Onderdeel 2 is gebouwd op 27-12-2026 (migratie 0024). Wat afwijkt van of komt bij het plan hierboven:
- Verwijderen kan alleen als de administratie op alleen-lezen staat; `app.delete_administration` weigert anders. Het script zet
  haar na de bevestiging zelf op alleen-lezen. Zo is alles wat bezig was klaar en wacht niemand op elkaar.
- "Alleen als geheel" dwingt de database af. De triggers laten verwijderen alleen toe in de transactie die de regel in
  `deleted_administrations` schrijft, en die transactie kan niet slagen zolang de administratie zelf nog bestaat. De functies
  achter de triggers zijn niet gewijzigd; verwijderen heeft per tabel een eigen trigger gekregen.
- Het verslag staat in `public.deleted_administrations`, met `administration_id` en RLS zoals elke andere tabel. Een eigen schema en een
  nieuwe regel in CLAUDE.md zijn daarvoor dus niet nodig. Er staat ook in of de bestanden al weg zijn.
- Ook wie vroeger toegang had tot alleen deze administratie, verliest het account.
- Onderdeel 3 kan de functie overnemen. De 30 dagen staan er bewust niet in: die gelden alleen voor de koppeling.

**3. Beheerkoppeling**
- **Een eigen proces** uit hetzelfde image (`daelder management`), zoals de backupservice. De app krijgt de sleutel en de rol dus nooit te
  zien. In het Compose-bestand staat de service niet aan. Zonder sleutel van minstens 32 bytes start ze niet, en ze luistert alleen op
  het interne netwerk.
- **Databaserol `frugalbird_management`** zonder rechten op tabellen: alleen een paar functies met `SECURITY DEFINER` uitvoeren.
  De rol ontstaat alleen als de koppeling is ingesteld. De migratie werkt ook zonder, want bestaande installaties hebben haar niet.
- **Vier opdrachten:**

| Opdracht | Invoer | Antwoord |
|---|---|---|
| Aanmaken | naam en e-mailadres van de eerste eigenaar | id van de administratie en een startlink |
| Alleen-lezen | id, aan of uit | sinds wanneer |
| Verwijderen | id | verwijderd op, of hoe lang het nog duurt |
| Status | id | bestaat, startlink gebruikt, alleen-lezen sinds, verwijderd op, versie van de app |

- **De startlink** is eenmalig, 24 uur geldig en hoort bij het e-mailadres. Nieuw adres: passkey registreren en beginnen bij de
  onboarding. Heeft het adres al een account, dan moet die persoon eerst inloggen met de eigen passkey. De link opent dus nooit zelf een
  bestaand account, ook niet als het andere programma is gehackt. Is de link verlopen, dan geeft dezelfde opdracht een nieuwe, zolang
  niemand de administratie heeft aangenomen. Tot dat moment heeft ze geen eigenaar.
- **Herhalen:** elke opdracht heeft een sleutel van de aanroeper. Dezelfde sleutel met dezelfde invoer geeft hetzelfde resultaat, met
  andere invoer een weigering. Een startlink staat alleen als hash in de database; herhalen maakt een nieuwe en trekt de oude in.
- **Vastleggen:** elke opdracht met moment, soort en id, zonder naam, e-mailadres of link. Alleen-lezen aan en uit komt ook in het audit
  log van de administratie, zodat de eigenaar het ziet.
- **Fouten** zijn vaste codes. Een logregel bevat nooit de sleutel, de link of persoonsgegevens.

Onderdeel 3 is gebouwd op 27-12-2026 (migratie 0025). Uitleg voor wie hem aanzet: docs/beheerkoppeling.md. Wat afwijkt van of komt bij het plan
hierboven:
- **Alleen eigen administraties:** de koppeling kent alleen administraties die ermee zijn aangemaakt. Voor elke andere geeft ze `not_found`. Zo
  kan een gestolen sleutel niet bij de boeken die iemand zelf op dezelfde server heeft.
- **De startlink is een uitnodiging** voor de rol Eigenaar, zonder uitnodiger, voor 24 uur. Alles wat fase 12 daarvoor regelt, geldt dus ook hier. In de app
  kan niemand zo'n uitnodiging maken.
- **Herhalen:** er wordt geen invoer bewaard om te vergelijken. Bij aanmaken vergelijkt de database met de uitnodiging zelf. Een geweigerde opdracht verbruikt
  de sleutel van de aanroeper niet, dus verwijderen kan elke dag met dezelfde sleutel worden geprobeerd tot het mag.
- **Vastleggen:** wat iets verandert staat in `public.management_commands` (B179). Een vraag om de status en een weigering staan alleen in de log van het proces.
- **De rechten van de rol** staan niet in een migratie, want de meeste installaties hebben de rol niet. `MANAGEMENT_FUNCTIONS` in src/db/admin.ts is de lijst;
  het startscript deelt ze uit na de migraties. Een backup onthoudt dat de rol bestond, zodat terugzetten ook werkt op een server zonder koppeling.
- **Verkeerde opslag:** ziet het proces geen bestanden terwijl er documenten zijn, dan verwijdert het niets.
- `app.set_read_only` is nu de enige plek die de stand omzet, ook voor het script uit onderdeel 1.
- **Uit een onafhankelijke beveiligingsreview**, verholpen: een export die bezig was terwijl de administratie werd verwijderd, kon nog een bestand achterlaten
  (`storeDocument` houdt de administratie nu vast en schrijft niets als ze weg is); een fout in `DATABASE_MANAGEMENT_URL` hield de app tegen en kon het
  wachtwoord in de log zetten; na uitzetten hield de databaserol haar rechten. Bewust zo gelaten: wie het databasewachtwoord van de koppeling heeft, kan met
  locks het opslaan in de app ophouden, maar niets lezen of wijzigen buiten de vijf functies.

**Volgorde:** 1, 2, 3. Elk onderdeel heeft zijn eigen migratie en is los te committen.

Vooraf uit te zoeken, met bron in docs/beslissingen.md:
- Opgelost (B178): wat wie Daelder voor anderen draait moet doen bij opzeggen, en of 30 dagen daarbij past.
- Opgelost (B179): waar het verslag van de opdrachten staat.

Te wijzigen bestaande tests: alleen regels erbij in de specificatie `src/db/app-privileges.ts` en in de rollentests.

Tests:
- Elke actie uit `permissions.ts` en elke MCP-schrijftool wordt geweigerd als de administratie alleen-lezen is, ook voor een
  eigenaar. Rechtstreeks SQL als app-rol ook. Alle rapporten en alle vier de exports werken, en geven dezelfde cijfers als ervoor.
- Vrijgeven maakt alles weer mogelijk. De app-rol kan de stand niet wijzigen.
- Verwijderen van A laat B gelijk, tot op de cent en tot op het bestand. Na afloop heeft geen enkele tabel of map nog iets van A. Een
  onderbreking tussen database en bestanden is te herstellen.
- Via de koppeling: verwijderen na 29 dagen wordt geweigerd, na 30 dagen niet, en een onderbreking van de stand begint opnieuw te tellen.
- Een verkeerde sleutel, een onbekende opdracht en een herhaling met andere invoer worden geweigerd. De databaserol kan geen enkele
  tabel lezen.
- Een startlink voor een bestaand adres geeft zonder passkey geen toegang.
- e2e: aanmaken, startlink, onboarding, boeken, stilzetten, exporteren, vrijgeven en weer boeken.
- De updatetest vanaf elke uitgebrachte versie, zonder nieuwe instellingen: er draait geen koppeling en er bestaat geen nieuwe rol.

```text
/goal Fase 16 uit PLAN.md is af: een administratie die op alleen-lezen staat weigert elke wijziging in de UI, via MCP en met rechtstreekse SQL als app-rol, terwijl alle rapporten en exports dezelfde cijfers geven als ervoor; een verwijderde administratie laat geen rij en geen bestand achter en de andere administraties zijn exact gelijk gebleven; en de beheerkoppeling staat standaard uit, kan alleen de vier opdrachten, geeft geen boekhoudgegevens terug en geeft nooit toegang tot een bestaand account. Een onafhankelijke beveiligingsreview (een verse subagent die de code niet heeft geschreven, op de databaserol, de databasefuncties, de startlink, de sleutel en het verwijderen) heeft geen open bevindingen van hoog of middel niveau. De updatetest slaagt vanaf elke uitgebrachte versie met ongewijzigde instellingen. Bewijs: pnpm typecheck, pnpm lint, pnpm test en pnpm test:e2e tonen exit 0 in dit gesprek en fase 16 is afgevinkt in PLAN.md. Van de bestaande tests zijn alleen de regels aangepast die het plan bij fase 16 noemt. Zet niets online en push niets. Of stop na 50 beurten en vat samen wat nog open staat.
```

### Fase 17: inkoop lezen zonder AI

Gebouwd op 27-12-2026. Aanleiding: zonder sleutel van een AI-aanbieder mislukte het uitlezen bij elke upload, met een foutmelding.
Nu leest de app zelf wat zonder model te lezen is. Er gaat niets naar buiten en het kost niets.

- **E-factuur (UBL)**, ook in een Peppol-envelop: uit de velden (`src/core/ubl.ts`). Zit er een pdf in, dan staat die naast het
  formulier. Een e-factuur gaat ook met een sleutel nooit naar een AI. Ander xml wordt geweigerd.
- **Pdf met tekst**: met vaste regels (`src/core/purchase-text.ts`). De tekst komt uit een aparte thread met een tijd- en
  geheugengrens (`src/lib/pdf-text.ts`), want het bestand komt van een ander.
- **Foto, scan of pdf zonder factuur**: geen uitlezing en geen foutmelding. De gebruiker vult de velden in.
- **Is er een sleutel**, dan gaan pdf's en foto's naar de AI, zoals voorheen. `EXTRACTION_PROVIDER=local` zet dat uit.
- **Bij twijfel blijft het leeg** (B180-B182). Een totaal kan nu dus ontbreken; de regel krijgt dan geen bedrag, en boeken wordt geweigerd.
- **Aftrek alleen met bewijs:** er moet een Nederlands btw-id of KVK-nummer van de leverancier op staan (B181). Dit kwam uit de review
  door de boekhoud-reviewer, net als de grenzen aan grote pdf's en de controle op onbekende valuta's.
- De velden, het voorstel en de MCP-tools zijn dezelfde als bij de AI. In `extractions.model` staat `daelder-ubl` of `daelder-pdf`.

Getest op de eigen inkoopstukken uit `fixtures/` (12 e-facturen en 25 pdf's, 11 leveranciers): totaal en datum overal goed, 2 keer geen
factuurnummer. De regels zijn op diezelfde stukken gemaakt en twee leveranciers zijn samen driekwart, dus nieuwe stukken kunnen slechter
uitvallen. `EXTRACTION_PROVIDER=local pnpm eval:extractie` meet het op stukken met bekende bedragen.

Nog niet gebouwd: tekst uit foto's en scans halen zonder AI.

### Fase 18: wachtwoord, toegang herstellen en mail

Gebouwd op 27-12-2026, na akkoord op het ontwerp hieronder. Aanleiding: inloggen kan nu alleen met een passkey, en wie die kwijt is heeft iemand op
de server nodig. Dat past niet bij een online dienst.

**Alles hieronder hangt aan mail.** Staan `SMTP_URL` en `MAIL_FROM` niet in `.env`, dan verandert er niets: alleen passkeys, en herstellen met
`daelder create-user`. Wie zelf host krijgt dus niet ongevraagd een zwakkere inlog.

**Inloggen**
- **Passkey** blijft de eerste en aanbevolen keuze. Eén stap, geen code.
- **E-mailadres en wachtwoord** kan ook. Op een nieuw apparaat vraagt de app daarna een code van 6 cijfers uit de mail. Dat apparaat wordt 30 dagen
  onthouden, tenzij je het vinkje weghaalt. Met alleen een gestolen wachtwoord komt niemand binnen.
- Wie begint, met een startlink, registratielink of uitnodiging, kiest een van de twee. Later kun je bij Mijn toegang de andere erbij zetten.
- Een account houdt altijd minstens een manier om in te loggen.
- **Geen openbare aanmelding.** Een account ontstaat nog steeds alleen met een link.

**Wachtwoord**
- Minstens 12 tekens, hooguit 128. Geen verplichte cijfers of leestekens, en niet elke zoveel tijd een nieuw.
- Veelgebruikte wachtwoorden en je eigen naam of e-mailadres worden geweigerd, met een lijst in de app zelf. Er gaat niets naar een andere dienst.
- Bewaard als scrypt-hash door Better Auth, in `auth.accounts`.

**Toegang herstellen: "Lukt inloggen niet?"**
1. Je vult je e-mailadres in. Het antwoord is altijd hetzelfde, ook als er geen account is.
2. Je krijgt een link die 30 minuten en een keer werkt. Een nieuwe link maakt de oude ongeldig.
3. Je maakt een nieuw wachtwoord of een nieuwe passkey.
4. Daarna zijn alle andere sessies en onthouden apparaten uitgelogd. De app vraagt of je een apparaat kwijt bent. Zo ja, dan vervallen ook de oude passkeys en
   gekoppelde apps. Kwam het account uit een uitnodiging en is het adres nooit gecontroleerd, dan vervallen die altijd (zie B126).

**Iemand van buiten, zoals je boekhouder**
- Je maakt nooit een account of wachtwoord voor een ander. Je nodigt iemand uit met een rol, zoals nu (fase 12), en die kiest zelf een passkey of wachtwoord.
- **De app mailt de uitnodiging.** Nu kopieer je een link en stuur je die zelf. Met mail toont de app de link niet meer aan de eigenaar: alleen wie bij het adres kan,
  krijgt hem. Daarmee is het adres meteen gecontroleerd (`email_verified`), en dat lost het open punt van B126 op. Zonder mail blijft het kopiëren.
- Het scherm laat het adres nog een keer zien voor het versturen. Verkeerd getypt: intrekken en opnieuw. Opnieuw versturen kan ook; de oude link vervalt.
- **Een account voor alle klanten.** Heeft iemand op deze installatie al een account, dan logt die in op de eigen manier en accepteert. Er komt nooit een passkey
  of wachtwoord bij via een uitnodiging.
- **Herstellen doet die persoon zelf**, via de eigen mailbox. De eigenaar kan geen wachtwoord van een ander zien of wijzigen. De rol verandert er niet door,
  en wie is ingetrokken komt met een herstel niet terug in de administratie.
- De eigenaar krijgt een mail als iemand een uitnodiging accepteert.
- Bij het uitnodigen staat: gebruik een persoonlijk adres. Bij een gedeelde mailbox, zoals info@, kan iedereen die daar meeleest naar binnen.
- **Tegen spam:** hooguit 3 uitnodigingsmails per administratie per dag, opnieuw versturen telt mee, en geen links of opmaak in de namen die in de mail komen.

**Je krijgt een mail** bij een herstel, een nieuw of gewijzigd wachtwoord, een nieuwe of verwijderde passkey, en een inlog met wachtwoord op een nieuw apparaat.
Daarin staat wat je doet als jij het niet was. De link gaat naar Daelder, nooit naar een knop die iets meteen uitvoert.

**Tegen misbruik**
- Hooguit 5 pogingen per code. Limieten per account en per adres op wachtwoorden, codes en herstelmails. Een passkey blijft altijd werken, zodat
  een ander je niet kan buitensluiten door te gokken.
- Aan een antwoord, ook aan hoe lang het duurt, is niet te zien of een adres een account heeft.
- Wie een passkey, wachtwoord, koppeling of persoon wijzigt, moet net hebben ingelogd. Dat mag straks ook met het wachtwoord. De termijnen uit B94 en B101 blijven.
- Codes en herstellinks staan alleen als hash in de database, en nooit in een log.

**Wat dit betekent:** wie bij je mailbox kan, kan bij je boekhouding. Zo werkt het bij vrijwel elke online dienst, maar het is minder streng dan alleen
passkeys. De AP noemt een eigen e-mailadres als tweede factor; NIST staat mail daarvoor niet toe. Een code-app (TOTP) bouwen we nu niet: wie strenger wil,
gebruikt een passkey. Komt er vraag naar, dan kan de app erbij, en ook een schakelaar die herstel via mail uitzet.

**Techniek**
- Better Auth: `emailAndPassword` met `disableSignUp`, en de plugin `two-factor` met alleen de code via mail. Nieuw in `auth`: de tabel en kolommen die die
  plugin genereert. Alleen de adressen die we gebruiken komen in de lijst van `auth-http.ts`.
- `src/lib/mail.ts` verstuurt via SMTP met TLS. In ontwikkeling en tests gaat mail naar een map.
- Aan te passen, omdat ze nu uitgaan van een passkey: het aanmaken van een sessie in `auth.ts`, `known-user.ts`, `create-user`, de uitnodigingsfuncties
  uit 0018 en 0023, het scherm Personen, Mijn toegang, bevestigen dat jij het bent, en de schermen voor registreren en uitnodigen.
- Persoonlijk, dus niet via MCP, net als passkeys. SPEC.md punt 12 krijgt dat erbij.

**Klaar als** ook dit getest is: een oude link of code werkt niet; twee keer tegelijk herstellen geeft een keer toegang; een gestolen sessie kan geen wachtwoord zetten;
de link van een gemailde uitnodiging staat in geen enkel antwoord aan de eigenaar;
een vreemde uit een uitnodiging verliest zijn passkey als de echte eigenaar van het adres herstelt; zonder mail zijn alle nieuwe adressen dicht; een update
vanaf 0.5.0 houdt elke passkey werkend. Daarna een beveiligingsreview door een aparte agent.

**Afgevinkt op 27-12-2026.** De keuzes staan in B184 tot en met B189. Wat afwijkt van het ontwerp:
- Better Auth houdt alleen bij of de code aanstaat; de tabel `auth.two_factors` van de plugin blijft leeg.
- Limieten op wachtwoorden, codes en herstelmails tellen per account en per bezoeker, met daarboven een ruime limiet per account. Een onthouden
  apparaat telt apart, en een herstel zet de tellers terug. Zo kan een vreemde iemand zonder passkey niet eenvoudig buiten houden.
- Bevestigen met je wachtwoord op een apparaat dat niet onthouden is, logt je uit tot de code is ingevuld. Wie dan stopt, moet opnieuw inloggen.
- E-mailadressen staan sinds de migratie in kleine letters (B189).
- `MAIL_DIR` werkt niet in productie: anders staan codes leesbaar op de schijf.

De beveiligingsreview (aparte agent, 27-12-2026) vond geen manier om alleen met een wachtwoord binnen te komen of een app te koppelen. Opgelost zijn: een
gekoppelde app van een dief die een herstel kon overleven, buitensluiten door te gokken, de krappe limiet van Better Auth zelf, een ontbrekende mail
bij een nieuw wachtwoord via een registratielink, en `MAIL_DIR` in productie. De beschermingen die nog geen werkende test hadden, hebben er nu een, op een na: dat een
sessie met wachtwoord ook binnen Better Auth mail vraagt. Dat is een tweede laag achter de adressen die zonder mail dicht zijn.

Bronnen: [AP over meerfactorauthenticatie](https://www.autoriteitpersoonsgegevens.nl/vraag-van-de-maand/wat-is-meerfactorauthenticatie-en-waarom-is-het-nodig),
[NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) (minstens 8 tekens met een tweede stap, geen verplichte tekens),
[NIST over mail](https://pages.nist.gov/800-63-FAQ/).

### Fase 19: versleutelde backups

Gebouwd op 28-12-2026. Aanleiding: een backup was leesbaar voor wie erbij kon, elke backup bevatte alle documenten opnieuw, en sommige bleven
staan hoe oud ze ook werden.

- **Versleuteld (B190)**, als `BACKUP_ENCRYPT_TO` is ingesteld. De database gaat versleuteld naar de schijf, zonder leesbare tussenstap. Bestandsnamen
  verraden geen administratie en geen document. Een foute sleutel stopt de backup.
- **Een document staat een keer op de schijf (B191)**, ook zonder versleuteling.
- **Beschadigd document:** de volgende backup herstelt en meldt het. `restore --skip-damaged` zet een oudere backup terug zonder dat document.
- **Weg na een aantal dagen (B192)** met `BACKUP_MAX_DAYS`. Resten van een afgebroken backup gaan na een dag weg.
- **Commando's:** `backup-key` maakt een sleutel, `restore --key` zet terug, `decrypt-backup` maakt een leesbare kopie voor een oudere versie.
- **In de app** staat bij de laatste backup of die versleuteld is.
- **Bestaande installaties** houden dezelfde backups, in hetzelfde formaat, zonder nieuwe instelling.
- Niet via MCP en niet in de app, net als de rest van de backups: het zijn opdrachten op de server.
- **Opgelost:** twee backups in dezelfde seconde (met de hand en door de service) kregen dezelfde naam, en dan mislukte er een.

Tests: `tests/integration/backup-encryption.test.ts`, en `tests/docker/backup.spec.ts` (update vanaf 0.5.0 met versleuteling, terugzetten met de
sleutel, en terug naar 0.5.0).

Een subagent die de code niet had geschreven, heeft haar nagekeken: niets ernstigs, drie middel en vijf laag, allemaal opgelost. De belangrijkste: twee
sleutels die niet samen kunnen, lieten de backup eeuwig wachten.

Nog niet gebouwd: een kopie naar een andere plek, en een melding als backups een tijd niet lukken.

### Fase 20: kortere start

Gebouwd op 28-12-2026. Aanleiding: iemand die Daelder voor het eerst opende, ging door drie schermen met vijftien vragen en lange lijsten voor hij
zijn boekhouding zag.

- **Eén scherm op `/start`:** naam, rechtsvorm en of je btw-aangifte doet. De startdatum staat ingevuld op 1 januari en is aan te passen. Bij een
  vof of maatschap ook de vennoten.
- **KVK, btw-id, adres, IBAN en e-mail** vraagt de app op het concept van een verkoopfactuur, zolang er iets ontbreekt om hem definitief te maken.
  Daar worden ze één keer ingevuld; aanpassen kan bij Instellingen.
- **Wat Daelder niet kan** staat niet meer op het scherm maar in `docs/rechtsvormen.md`. Dit vervangt de regel "de onboarding zegt vooraf wat niet
  kan" van fase 11 en 15 en de melding uit O19 en O20. Keuze van de eigenaar op 28-12-2026. Wie btw per maand of per jaar aangeeft of de KOR
  gebruikt, kan dat kiezen en krijgt dan te horen dat het nog niet kan: anders kloppen de cijfers niet.
- **Beheerkoppeling:** een ander programma mag de naam van de administratie meesturen (`administrationName`). Die staat dan al ingevuld.
- Geen migratie en geen nieuwe MCP-tool: de eerste inrichting gaat niet via MCP (SPEC.md punt 0), en de bedrijfsgegevens past ook nu alleen de
  eigenaar aan, in de app.

Tests: `tests/e2e/onboarding.spec.ts` (herschreven), de bestaande e2e-tests die door de inrichting gaan, en `administrationName` in
`tests/integration/management.test.ts`.

### Fase 21: betere facturen

Aanleiding: vijf voorstellen van gebruikers over de verkoopfactuur, issues 40, 43, 44, 48 en 49. Elk onderdeel is een eigen pull request, in deze
volgorde. Voor alle vijf geldt: wat een definitieve factuur nodig heeft staat in haar momentopname, dus bestaande facturen en pdf's veranderen niet.
De instellingen gaan niet via MCP, net als de andere bedrijfsgegevens.

- [x] **SEPA-QR-code (43).** Een instelling, standaard uit, die op een definitieve factuur een QR-code met naam, IBAN, bedrag en factuurnummer zet
  (EPC069-12 v3.1, B193). De betaalgegevens blijven als tekst staan.
- [x] **BIC en banknaam (48).** Twee optionele velden naast het IBAN, voor klanten buiten Nederland. Geen eigen sjabloon voor de hele factuur: de app
  kan dan niet meer instaan voor de verplichte gegevens, en latere verbeteringen komen niet in een aangepast sjabloon.
- [x] **Invulvelden (44).** `{maand}`, `{vorige_maand}`, `{kwartaal}`, `{factuurnummer}` en dergelijke in omschrijvingen, referentie, opmerkingen en
  voettekst. De factuurdatum beslist. Definitief maken vult ze voorgoed in; een onbekend veld blijft staan, met een waarschuwing.
- [x] **Factuur in het Engels (40).** Taal op het contact en op de factuur, met een eigen voettekst; alleen de pdf, de app blijft Nederlands. "Btw verlegd" staat er altijd bij.
- [x] **Talen kiezen, met Duits en Frans** (29-12-2026, B215 en B216). Zie hieronder.
- [x] **Klant- en productnummers (49).** Per soort aan te zetten, met een eigen voorvoegsel en eerste nummer. Een nieuwe kolom, want "Eigen
  referentie" is van de auditfile-import. Het klantnummer op de factuur is een aparte keuze. Contacten uit een auditfile krijgen pas een
  nummer met de knop bij Instellingen.

**Talen kiezen.** Een vaste lijst talen voor iedereen groeit steeds door, dus kiest de eigenaar ze zelf. Bij Instellingen staat "Talen voor facturen" met
"Taal toevoegen". Zonder toegevoegde taal vraagt de app nergens naar een taal. Migratie 0033 maakt `invoice_languages` en `invoice_footers`, zet
de Engelse voettekst over en laat `invoice_footer_en` vallen. Een nieuwe taal is een blok in `src/core/invoice-language.ts` en vier mailteksten in
`src/core/invoice-mail.ts`; wat ontbreekt is een typefout. Aan- en uitzetten gaat niet via MCP, net als de andere instellingen. Een tool weigert
een taal die niet aanstaat.

- [ ] Laat iemand die goed Duits en iemand die goed Frans kent de teksten lezen. Vraag vooral naar: "Steuerfrei" en "Exonéré de TVA" als
  vermelding van de vrijstelling onder de factuur (B235), en "USt-IdNr. des Lieferanten"; "Date de livraison" bij diensten, "Total" naast
  "Total HT", en "Sans TVA". "Reverse Charge" staat sinds B235 niet meer in de btw-kolom van nieuwe facturen.

Tests: `src/core/invoice-language.test.ts`, `tests/integration/sales.test.ts`, `tests/integration/invoice-languages-migration.test.ts`,
`tests/integration/invoice-mails.test.ts`, `tests/mcp/sales-tools.test.ts`, `tests/e2e/verkoop.spec.ts` en `tests/e2e/mail/facturen.spec.ts`.

### Fase 22: facturen mailen

Aanleiding: issue 45. Het goedgekeurde ontwerp staat in `docs/voorstel-facturen-mailen.md`, de keuzes in B210 t/m B214. Elk deel is een eigen pull request.

- [x] **Deel 1: een factuur of creditfactuur mailen** (29-12-2026). De knop Mailen op een definitieve factuur, eigen teksten bij Instellingen, en bij de
  factuur wat er is gemaild. Migratie 0032 met `invoice_emails` en `invoice_email_texts`.
- [ ] **Deel 2: een herinnering mailen.**

Wat er in deel 1 afwijkt van het ontwerp of daar niet in stond:
- Bij `INVOICE_SMTP_URL` en `SMTP_URL` controleert de app voor facturen altijd het certificaat van de mailserver, ook als het adres dat uitzet.
- Een mail die de mailserver niet bereikte (geen verbinding, geen TLS, verkeerd wachtwoord) telt niet mee voor de daglimiet. Al het andere wel.
- Een ingevuld adres komt pas bij de klant te staan als de mail is verstuurd. Een tikfout blijft zo niet staan.
- Een invulveld zonder waarde, zoals `{iban}` zonder IBAN, blijft staan. Versturen kan pas als het weg is.
- Twee keer tegelijk hetzelfde document bewaren kon mislukken op de naam van het tijdelijke bestand (`src/lib/storage.ts`). De test voor dubbel
  klikken vond dat; elk tijdelijk bestand heeft nu een eigen naam.
- Migratie 0031 en B198 t/m B209 waren vrijgehouden voor issue 36. Migratie 0031 staat daarom na 0033 in `_journal.json`, met een hogere `when`:
  Drizzle slaat een migratie over die ouder is dan de laatst uitgevoerde.

Tests: `src/core/invoice-mail.test.ts`, `tests/integration/invoice-mails.test.ts`, `tests/integration/mail.test.ts`, `tests/mcp/sales-tools.test.ts` en
`tests/e2e/mail/facturen.spec.ts`.

### Fase 23: bankrondje

Aanleiding: een bankkoppeling is voorlopig niet haalbaar of kost per rekening geld. Tot die tijd moet zelf bijwerken zo weinig mogelijk werk zijn.
Een vast scherm, "Bank bijwerken", loopt het rondje per rekening langs. De keuzes staan in B217 t/m B221. Migratie 0034.

- [x] **Zip en meer rekeningen in een bestand.** ABN AMRO, ASN Bank en RegioBank geven een zip, vaak met een bestand per dag. De app leest hem zonder
  uitpakken en voegt de afschriften per rekening samen. Ook een los CAMT.053-bestand met meer rekeningen wordt nu gelezen.
- [x] **Bank bijwerken** (`/bank/bijwerken`). Per rekening: tot welke dag de bank is bijgewerkt, de stappen bij de eigen bank (herkend aan het IBAN), een
  vak voor het bestand, en daarna of het saldo aansluit en hoeveel transacties een voorstel hebben. Klopt het saldo niet, dan staat erbij welke
  periode opnieuw gedownload moet worden.
- [x] **Herinnering.** Per rekening: elke maand (standaard), elk kwartaal of niet. Is de afgelopen maand of het afgelopen kwartaal niet compleet, dan
  staat dat op het dashboard, met de aangiftedatum erbij als de btw van dat kwartaal nog open staat. Voor een seintje buiten de app is er een
  agenda-afspraak (ics) die zich herhaalt.
- [x] **MCP:** `get_bank_round` (lezen) en `confirm_bank_up_to_date` (schrijven). `import_bank_file` leest ook een zip.

Gebouwd op 29-12-2026. Wat er anders is dan bedacht, of wat de review van `boekhoud-reviewer` opleverde (allemaal hersteld, met een test):
- **Meer afschriften van dezelfde dag**, los ingelezen, gaven blijvend "sluit niet aan". De controle ziet nu dat ze op elkaar aansluiten.
- **Bijgewerkt t/m** telt de dag van het inlezen niet mee, want die is nog niet voorbij, en een bestand van voor de startdatum ook niet.
- **Hetzelfde afschrift twee keer in een zip** telde dubbel als het samen op nul uitkwam. Nu telt het een keer.
- **Er is een grens van 50.000 transacties per keer.** Een kleine zip kan er anders ruim honderdduizend bevatten.
- **Wat de controle niet ziet** staat in B222.
- **Minder tekst op het scherm** na de eerste blik van de gebruiker. Per rekening een rij met een teken voor de bank, tot welke dag je bij bent en of
  het saldo klopt. De stappen en de herinnering staan standaard dicht. Alleen wie nog geen rekening heeft, kiest een bank en ziet de stappen meteen.
  De tekens zijn eigen kleurvlakken met de korte naam van de bank. Geen logo's: dat zijn merken, en de code is openbaar. Eigen tekeningen per bank zijn
  geprobeerd en afgevallen: die waren minder herkenbaar.
- **Geen mail als herinnering** (B221). Een rekening waarvan nog nooit een bestand is ingelezen krijgt ook geen melding.
- **bunq** geeft geen CAMT.053. Sinds 30-12-2026 leest de app het CSV-bestand van bunq (migratie 0036, B229). Aanleiding was een bijdrage per mail;
  de code is eigen werk. Tests: core `bunq-csv`, integratie `bank`, MCP `bank-tools`, e2e `bankrondje`.

Tests: core `bank-files` en `bank-round`; integratie `bank-round` (ook isolatie) en `zip`; MCP `bank-round-tools`; e2e `bankrondje`.

### Fase 24: betaallink op de factuur

Aanleiding: issue 42. De app maakt zelf geen betalingen aan en kent geen betaaldienst; ze zet een link van de
gebruiker op de factuur. Daarom werkt het voor iedereen, zonder account of sleutel in de app. Migratie 0035.

- [x] **Vaste link met invulvelden.** Bij Instellingen, Facturen: een adres dat voor elke factuur wordt ingevuld, voor diensten die een bedrag in het adres
  aannemen, zoals BTCPay Server. Invulvelden: `{bedrag}` (`1234.56`, met een punt), `{bedrag_centen}` (`123456`) en `{factuurnummer}`. De app codeert elke
  waarde voor gebruik in een adres. Een onbekend invulveld wordt geweigerd: een kapotte link op een definitieve factuur is niet te herstellen.
- [x] **Link plakken op een concept.** Een veld "Betaallink" op het factuurconcept, bijvoorbeeld voor een betaalverzoek uit de app van je bank. Een geplakte
  link gaat voor de vaste link. Bij het veld staat het totaalbedrag, want dat vul je bij de bank in, en dat zo'n verzoek kan verlopen. Het
  factuurnummer bestaat dan nog niet en kan dus niet in het verzoek staan.
- [x] **Op de factuur.** Definitief maken legt de link vast, net als de rest van de factuur. De pdf krijgt een aanklikbare regel "Online betalen" in de taal van
  de factuur, met een QR-code. Er komt nooit meer dan een QR-code op een factuur: met een betaallink vervangt die de SEPA-QR-code. Het IBAN blijft staan.
  Een concept, een creditfactuur en een factuur van nul euro krijgen geen link.
- [x] **In de mail.** Een invulveld `{betaallink}` voor de mailteksten. Zonder link op de factuur moet het eruit voor je kunt versturen, zoals bij elk leeg invulveld.
- [x] **MCP.** `payment_link` bij het maken en wijzigen van een factuurconcept. De vaste link is een instelling en gaat niet via MCP.

Grenzen: alleen `https`, zonder gebruikersnaam of wachtwoord erin, hooguit 1000 tekens. Voor het definitief maken toont de app het domein van de link.
De app opent de link zelf nooit. Een betaling komt binnen via de bank, zoals nu; de app ziet niet of de link is gebruikt.

Gebouwd op 30-12-2026. De keuzes staan in B223 t/m B225. Wat er anders is dan bedacht, of erbij kwam:
- **Invulvelden werken ook in een geplakte link**, met dezelfde controle. Anders zou dezelfde tekst op twee plekken iets anders doen.
- **Geen QR-code bij een heel lange link** (meer dan 412 bytes), want die is niet van papier te scannen. De aanklikbare regel staat er dan wel.
- **Een invulveld kan niet in het domein staan**, zodat het domein dat de app toont altijd klopt.
- **Een vaste link zonder bedrag** staat hetzelfde op elke factuur. Het scherm waarschuwt daarvoor en verwijst naar het veld op de factuur.
- **Uit de review van `boekhoud-reviewer`** (hersteld, met een test): met drie slashes kwam een invulveld toch in het domein en kon definitief maken
  vastlopen, en een onbekend invulveld dat de browser had gecodeerd werd niet geweigerd. Een IP-adres kan nu ook niet meer.
- **Blijft zo:** de app kan niet zien of een geplakt verzoek over het juiste bedrag gaat. Ze vraagt erom bij het definitief maken. Bij een deels betaalde
  factuur vraagt de link nog het hele bedrag; dat telt pas bij herinneringen (fase 22, deel 2).

- **Na 0.6.2:** bij een geplakte link zegt het definitief maken ook dat hij niet via de vaste link loopt, en vraagt het of hij van jou is (B226).
- **Na 0.6.2:** de code van een eenmalige link staat achter een `#`, en ook bij het maken van een passkey in geen enkel adres meer (B228). Tests: e2e `passkey` en
  `uitnodigen` kijken naar elk adres dat de browser opvraagt; integratie `sign-in`.

Tests: core `payment-link`; integratie `payment-link` (ook pdf en mail); MCP `sales-tools`; e2e `betaallink`.

Later, los hiervan: een koppeling met Mollie, die de betaalstatus ophaalt en kosten en uitbetalingen boekt. Alleen voor wie een account bij Mollie wil.

### Fase 25: Ponto

Ontwerp van 29-12-2026, nog niet gebouwd en nog niet besloten voor eigen servers. Ponto haalt de transacties op bij de bank en heeft daar zelf de vergunning voor.
Het is een extra bron naast het bankbestand en levert dezelfde `ParsedStatement`; ontdubbelen, voorstellen en boeken blijven zoals ze zijn.

Ponto kent twee manieren om te koppelen, en schrijft voor welke je gebruikt:

| | Eigen server | Dienst met meer klanten |
|---|---|---|
| Manier | [Custom integration](https://documentation.myponto.com/developers/custom-integrations) | [Ponto Connect](https://documentation.myponto.com/developers/connect-integrations) |
| Bedoeld voor | een organisatie, met eigen of zelf gehoste software | software voor meer organisaties; de aanbieder moet partner van Ponto worden |
| Koppelen | de gebruiker maakt bij Ponto een koppeling en plakt twee codes in Daelder | een knop, inloggen bij Ponto, klaar |
| Nodig op de server | een sleutel om de codes versleuteld te bewaren | ook de gegevens van de partner en een certificaat |

Alles na het koppelen is voor beide gelijk: rekeningen kiezen, ophalen, controleren, verwerken. Alleen het koppelscherm en het inloggen verschillen.

- [ ] **Proef in de testomgeving van Ponto**, voor er iets anders wordt gebouwd. Dezelfde betaling uit Ponto en uit een bankbestand moet dezelfde sleutel geven:
  boekdatum, bedrag en tegenrekening. Lukt dat niet voor elke bank, dan begint Ponto op de dag na "bijgewerkt t/m" en nooit eerder.
- [ ] **Lezen** in `src/core`: het antwoord van Ponto naar `ParsedStatement`. Bedragen gaan van tekst naar centen, niet via een kommagetal. Transacties die de
  bank nog niet heeft verwerkt, tellen niet mee.
- [ ] **Bewaren.** Een tabel `bank_connections` met `administration_id`, RLS en isolatietest. Codes en tokens staan er versleuteld in, met een sleutel uit de
  omgeving. Zonder die sleutel bestaat de koppeling niet in de app. Ze komen niet in de export, het logboek of een antwoord via MCP.
- [ ] **Ophalen** als iemand het bankscherm opent, en met een knop. Ponto haalt zelf vier keer per dag op bij de bank, dus een eigen taak op de achtergrond is niet nodig.
- [ ] **Bank bijwerken** toont bij een gekoppelde rekening "Gekoppeld via Ponto" in plaats van de stappen, en waarschuwt voordat de toestemming bij de bank verloopt.
- [ ] **Alleen lezen.** De app vraagt nooit het recht om betalingen klaar te zetten. Loskoppelen verwijdert de codes; de transacties blijven.
- [ ] **MCP:** ophalen wel, koppelen en loskoppelen niet.

### Fase 27: controleren, tonen en bewaren

Negen punten waar de app controleert, toont of bewaart wat ze eerst niet deed. Per punt staat hoe het was, wat er is gebouwd en wat er afwijkt.
Wat er daarna nog ontbreekt staat onder "Later".

- [x] **1. Het banksaldo tegenover het grootboek.** "Saldo klopt" in het bankrondje zegt alleen dat de bestanden op elkaar aansluiten. Het saldo van
  de bank wordt nergens vergeleken met het saldo van haar grootboekrekening, ook niet bij het afsluiten (`src/services/bank-round.ts`,
  `src/services/closing.ts`). Gebouwd: het rondje en het afsluiten vergelijken nu wel, als waarschuwing (B230, `src/services/bank-balance.ts`). Afwijking:
  een dubbel opgeslagen transactie laat meestal de bestanden zelf niet aansluiten; dan meldt B220 het en is deze vergelijking onbekend.
- [x] **2. Een dubbele bankregel.** Een transactie die twee keer is opgeslagen, is niet weg te halen of uit te schakelen. Dat kan gebeuren als
  iemand csv en CAMT door elkaar inleest: de sleutel bevat de tegenrekening, en die ontbreekt soms in een van de twee (`src/services/bank.ts`).
  Gebouwd: de app wijst een mogelijk dubbele aan, en de gebruiker markeert haar; ze blijft bewaard en telt nergens mee (B231, migratie 0037).
  Afwijking: een gemarkeerde transactie staat bij Verwerkt, en `get_bank_round` geeft ook het aantal mogelijk dubbele.
- [x] **3. Een late factuur.** Een dienst van 10 januari met een factuur van 2 april komt in het tweede kwartaal, terwijl de btw uiterlijk op
  15 februari verschuldigd is (Wet OB art. 13 lid 1 onder a en art. 34g). Er komt geen waarschuwing (`src/core/sales-invoice.ts`).
  Gebouwd: de btw gaat naar het kwartaal waar ze hoort, of blijft staan als dat dicht is, met uitleg voor het definitief maken (B232). Afwijking:
  definitief maken kan niet via MCP, dus daar staat de uitleg bij het concept en de factuur (`vatDate`, `lateInvoice`, `notices`).
- [x] **4. Een creditnota met een andere btw-code dan de factuur.** Dan blijft rubriek 1a staan en worden 3b of 1e en de ICP-lijst negatief.
  Gebouwd: elke btw-code die in de aangifte komt, moet op de factuur staan en heeft haar bedrag als grens (B233). De melding komt bij het definitief
  maken; een concept laat haar niet vooraf zien, zoals de andere controles.
- [x] **5. Verlegd en EU zonder controle op het land.** VVERL wordt geaccepteerd voor een buitenlandse klant en komt dan in 1e in plaats van in de
  ICP-opgave. VEUD accepteert een btw-nummer van een ander land dan dat van de klant.
  Gebouwd: 1e verlegd vraagt een btw-id met NL en 3b een uit een ander EU-land; wijkt dat land af van het adres, dan zegt de app dat vooraf (B234).
  Afwijking: de uitleg bij een te late factuur (punt 3) staat via MCP nu samen met deze melding in `notices`.
- [x] **6. De tekst op de factuur.** "Btw verlegd" is van een btw-code te halen, ook na gebruik, en een eigen code voor 3b of 1e vraagt geen tekst
  en geen btw-nummer. Een vrijgestelde regel toont "0%" en noemt de vrijstelling niet (Wet OB art. 35a lid 1 onder l en m).
  Gebouwd: een code voor verlegde btw houdt haar tekst, VVRIJ zegt "Vrijgesteld van btw" (migratie 0038), en zonder tarief staat er een streepje
  (B235). Afwijking: btw-codes maken of wijzigen kan nog niet in de app of via MCP, dus die weigering is alleen op de service getest.
- [x] **7. De kolommenbalans en de grootboekkaart.** Na een jaarafsluiting staan omzet en kosten daar op nul, en zolang het vorige jaar open is,
  begint het nieuwe jaar met de omzet van vorig jaar. De winst-en-verliesrekening doet dat wel goed (`src/core/reports.ts`).
  Gebouwd: beide staan standaard voor afsluiting, met het resultaat van open eerdere jaren op een eigen regel; "zoals geboekt" is te kiezen, ook via
  MCP (B236). Afwijking: is er geen verschil tussen de twee weergaven, dan toont het scherm geen uitleg en geen link.
- [x] **8. De vroegere stand van stamgegevens.** Het logboek bewaart alleen welke velden zijn gewijzigd bij rekeningen, btw-codes, relaties,
  producten en de administratie, niet de oude en nieuwe waarde. De brochure "Uw geautomatiseerde administratie en de fiscale bewaarplicht" vraagt
  ook de vroegere stand van vaste gegevens.
  Gebouwd: de database bewaart bij elke wijziging en verwijdering de oude waarden, en "Wie deed wat" en `list_audit_log` tonen ze (B237, migratie
  0039). Afwijking: per regel hoogstens 50 gegevens op het scherm en via MCP, de rest staat in de export. Van voor de migratie is niets terug te halen.
- [x] **9. Een bon bij een memoriaalboeking of een directe bankboeking.** Daar kan geen stuk aan hangen, terwijl er wel btw mee wordt afgetrokken.
  Gebouwd: stukken bij elke memoriaalboeking en elke banktransactie, in de app en via MCP, en in de export met de boeking erbij (B238, migratie
  0040). Afwijking: de rol Klaarzetten mag geen stuk toevoegen, ook niet bij een eigen concept; daarvoor is het recht om te boeken nodig.

**Aangescherpt na de bouw.** Drie punten, elk met een test in `src/core`:

- Punt 1: een bestand dat begint op de laatste dag van een ander en opent met diens eindsaldo wordt niet vergeleken (B220). Het saldo van de bank
  is daarom alleen bekend tot en met de laatste dag waarop een saldo van een bestand gelijk was aan de opgeslagen transacties, en de periode om
  opnieuw te downloaden begint daarna (B230).
- Punt 4 en 5: een creditfactuur voor diensten binnen de EU kan ook als de klant sinds de factuur in een ander land zit, omdat B233 dezelfde
  btw-code eist. De landregel voor 3b geldt alleen voor een factuur (B234).
- Punt 5: verlegging binnen Nederland vraagt een btw-id in de Nederlandse vorm, en een btw-id van alleen een streepje telt als geen btw-id (B234).

`src/core/vat-id.ts` heeft een eigen test, en open vraag O33 is nieuw (een betaling voor de factuur uitgaat).

**Wat de app hierna nog niet kan.** Wat bij deze negen punten bleek te ontbreken en nu alleen een melding kreeg.

- [x] **Suppletie.** Hoort de btw van een late factuur (punt 3) in een kwartaal dat al is ingediend, dan zette de app haar in het lopende kwartaal en
  zei dat erbij. Een correctie tot en met EUR 1.000 mag zo in de eerstvolgende aangifte; daarboven is een suppletie nodig, en die kon de app niet
  maken (issue 59). Bron: belastingdienst.nl, "Btw-aangifte corrigeren". Gebouwd in fase 30 (B250-B256): de factuur wordt een correctie op dat
  kwartaal, en de app maakt de cijfers voor de suppletie.
- [x] **Een te laat concept bij het afsluiten.** Het afsluiten telde conceptfacturen alleen op factuurdatum. Een concept van april waarvan de btw in
  het eerste kwartaal hoort (B232), wordt nu ook genoemd. Gebouwd in fase 28, punt 2 (B240).
- [ ] **Een fout beginsaldo van een bankrekening** is in de app niet te verbeteren (B198). Punt 1 meldt het verschil, maar de gebruiker kan er daarna
  niets mee.
- [ ] **Het banksaldo na het laatste bestand.** Bevestigt iemand "geen transacties meer na ..." (B219), dan schuift het bekende saldo van de bank niet
  mee. Eindigt het bestand op 28 maart, dan vraagt het afsluiten op 31 maart om zelf te vergelijken, tot het volgende bestand er is.
- [ ] **Een particulier als klant.** Zonder factuurplicht is de btw verschuldigd op het moment van de prestatie, niet op de factuurdatum. De app
  weet niet of een klant een particulier is. Hetzelfde voor een vrijwillige vooruitbetaling: de btw is dan verschuldigd bij ontvangst. Bron:
  belastingdienst.nl, "Factuurstelsel". Naar de wet geldt dat voor elke betaling die binnenkomt voordat de factuur uitgaat (WOB art. 13 lid 2,
  open vraag O33): de app kijkt niet naar het moment van betalen. Speelt vooral bij een webwinkel of een betaallink.
- [x] **Een dubbele kiezen zonder hint.** Een paar zonder hint was alleen via MCP te markeren. De gebruiker kiest nu zelf de andere transactie.
  Gebouwd in fase 28, punt 3 (B241).
- [x] **Twee keer geboekt.** Een dubbele transactie waarvan beide exemplaren al zijn geboekt, kreeg geen hint. De transactie en het bankrondje
  noemen haar nu. Gebouwd in fase 28, punt 3 (B241).

- [x] **Btw-codes beheren.** Er was geen scherm om een btw-code te maken of te wijzigen, dus een oude eigen code voor verlegde btw kon haar
  verplichte tekst (B235) niet krijgen. Gebouwd in fase 28, punt 1 (B239).

- [ ] **Het btw-id op een creditfactuur.** Een creditfactuur krijgt het btw-id dat nu bij het contact staat, niet dat van de factuur die ze
  crediteert. Is het btw-id sindsdien gewijzigd, dan staat de correctie in de ICP-opgave onder het nieuwe nummer (B234).

- [ ] **De stand van een gegeven op een datum.** De oude waarden (B237) staan per wijziging in "Wie deed wat". De lijst is niet te filteren op een
  contact, product of rekening, en de app laat niet zien hoe een gegeven er op een bepaalde dag uitzag. Dat is nu uit de wijzigingen af te leiden.

- [ ] **Een rekenblad of Word-bestand bij een boeking.** Een stuk (B238) is een pdf, foto of xml, net als een bon. Een berekening in Excel moet dus
  eerst als pdf worden opgeslagen, en dan zijn de formules niet meer te zien.

### Fase 28: btw-codes, een laat concept en een dubbele banktransactie

Drie punten uit "Wat de app hierna nog niet kan" van fase 27. Per punt staat wat er is gebouwd en wat er afwijkt.

- [x] **1. Btw-codes beheren.** Een scherm onder Instellingen om een btw-code te maken, te wijzigen en te archiveren, voor wie mag boeken. De
  services bestonden al. Via MCP blijft het bij lezen (`list_vat_codes`): SPEC.md punt 12 sluit instellingen uit.
  Gebouwd: `/instellingen/btw-codes`, met een formulier dat alleen geldige combinaties aanbiedt en Nederlandse meldingen uit de service (B239).
  Afwijking: de rubrieken 1c, 1d, 3a en 3c zijn niet te kiezen (B1), en een gearchiveerde code blijft zichtbaar in een concept, product, contact of
  boekingsregel die hem al had. Een verkoopregel zonder code valt niet meer terug op een gearchiveerde V21. VGEEN en IGEEN zijn niet te
  archiveren, want die zet de app zelf op regels zonder btw.
- [x] **2. Een te laat concept bij het afsluiten.** Het afsluiten van een kwartaal noemt ook een conceptfactuur met een latere factuurdatum
  waarvan de btw in dat kwartaal hoort (B232).
  Gebouwd: een waarschuwing met een link per concept op het scherm Periodes en in de bevestiging, en dezelfde lijst in `get_period_status` (B240).
  Afwijking: ook een concept voor diensten binnen de EU wordt genoemd als de leverdatum in het kwartaal ligt, want dat kan na het afsluiten niet
  meer definitief worden.
- [x] **3. Een dubbele banktransactie zelf kiezen.** Het scherm laat de gebruiker de andere transactie kiezen, ook zonder hint, en wijst een
  paar aan dat allebei al is geboekt.
  Gebouwd: "Dit is een dubbele" bij een niet-geboekte transactie, een melding bij een paar dat twee keer is geboekt, en beide via MCP in
  `get_bank_transaction` en `get_bank_round` (B241).
  Afwijking: een link naar een transactie opent haar nu ook als ze al is verwerkt, en zolang de vraag "is dit een dubbele" openstaat, boekt geen toets.

**Wat de app hierna nog niet kan.**

- **Een boekingsregel met een gearchiveerde btw-code.** Een banktransactie boeken met een gearchiveerde code wordt geweigerd, dus zo'n regel moet
  met de hand een andere code krijgen. Archiveren zegt niet welke producten, contacten en regels de code nog gebruiken.
- **Tarief en rubriek vergelijken.** Een eigen code met 9% in rubriek 1a wordt geaccepteerd. Het formulier biedt de rubrieken aan die bij de
  berekening horen, maar vergelijkt het tarief niet met hoog of laag.
- **Een btw-code verbeteren of verwijderen.** Richting, berekening, rubrieken en de datum voor het kwartaal liggen na het maken vast, ook als de
  code nog nergens is gebruikt, en verwijderen kan niet. Een tikfout daarin betekent archiveren en een nieuwe code maken.
- **De eerste keuze op een nieuwe regel.** Een nieuwe factuurregel en een nieuw product beginnen met de verkoopcode die in het alfabet vooraan
  staat. Dat was V0; een eigen code kan daar nu voor komen.
- **Een concept met een eerdere factuurdatum en een latere leverdatum.** Bij een btw-code die de leverdatum volgt (diensten binnen de EU) hoort
  de btw in het kwartaal van de levering. Een concept met factuurdatum in het eerste en levering in het tweede kwartaal wordt bij het afsluiten
  van het tweede kwartaal niet genoemd (B240 noemt alleen concepten met een latere factuurdatum).
- **Een concept met btw-codes die niet samen kunnen.** Een concept met een code op leverdatum en een gewone code, en een afwijkende leverdatum,
  wordt bij het afsluiten niet genoemd: het moet eerst worden gesplitst voor het definitief kan worden.
- **Een melding "twee keer geboekt" wegklikken.** Zijn het twee echte betalingen, dan blijft "Mogelijk dubbel geboekt" bij de laatste staan, en
  noemt het bankrondje haar bij elk saldo dat niet aansluit, ook in een andere periode. Bij meer paren verwijst het bankrondje alleen naar het
  oudste.
- **Twee keer geboekt in een afgesloten periode.** In een afgesloten boekjaar of een geïmporteerde periode kan tegenboeken niet, en de melding
  zegt dat. In een afgesloten btw-kwartaal raadt de melding tegenboeken nog aan, terwijl de app dat weigert als de boeking btw heeft. Herstellen
  kan dan alleen na heropenen: de grootboekrekening van een bank neemt geen memoriaalboeking aan (B198).
- **Een gearchiveerde code in het voorstel voor een inkoop.** Het voorstel kan een gearchiveerde code kiezen, met "(gearchiveerd)" erbij. Een
  waarschuwing die de code noemt en een passende actieve code voorstelt, ontbreekt.
- **Standaardcodes die gearchiveerd zijn.** De gearchiveerde standaardcode van een product, contact of grootboekrekening komt nog op een nieuwe
  verkoopregel.
- **Boeken die halverwege een kwartaal beginnen.** Een te late factuur voor een levering van voor de startdatum krijgt de btw in het kwartaal
  van de factuurdatum, met de tekst over de correctie tot EUR 1.000 (B232), ook als het kwartaal van de levering nog open is. Een concept met een
  btw-code op leverdatum en een levering voor de startdatum wordt bij het afsluiten niet genoemd, terwijl het definitief maken de btw wel in dat
  kwartaal boekt.
- **De tekst over de correctie tot EUR 1.000.** De grens gaat over het bedrag aan btw en over de eerstvolgende aangifte. De tekst zegt dat niet,
  en bij een concept van twee kwartalen later komt de btw niet in de eerstvolgende aangifte.

### Fase 29: acht verbeteringen aan btw, bank en afsluiten

Acht punten waar de app iets fout deed of niets zei. Per punt staat wat er was, wat er is gebouwd en wat er afwijkt.

- [x] **1. Een inkoop of memoriaalboeking tegenboeken.** De tegenboeking kreeg haar eigen datum ook als btw-datum, en het scherm stelde vandaag voor. Werd het stuk
  daarna opnieuw geboekt met de oude factuurdatum, dan stond de voorbelasting twee keer in het oude kwartaal en negatief in het nieuwe.
  Gebouwd: de tegenboeking houdt de btw-datum van de boeking zolang die periode btw kan krijgen, en anders haar eigen datum met uitleg vooraf. Een
  geboekt stuk en een definitieve memoriaalboeking zeggen in `reversal` welke datum wordt voorgesteld, voor het scherm en voor MCP (B242).
  Afwijking: de melding op het vervangende concept kijkt nu naar het kwartaal waarin de btw is teruggehaald, en bij `reverse_purchase_document`
  mag de datum weg. Een memoriaalboeking tegenboeken blijft alleen in de app (B41).
- [x] **2. Btw die de leverancier per regel afrondt.** De app vouwt de regels van een stuk samen per tarief en staat dan 1 cent verschil toe
  (B8a). Een gewone factuur met meer regels waarop de leverancier per regel afrondt, werd daardoor geweigerd.
  Gebouwd: per regel een aantal regels van het stuk, met per regel van het stuk ruim een halve cent ruimte (0,605 cent bij 21%, zodat ook
  btw uit een prijs inclusief btw past; minstens 1 cent), en een melding die het verschil noemt (B243). Migratie 0041.
  Afwijking: het veld verschijnt alleen als een aantal het verschil kan verklaren; het maximum is 500, dus ongeveer EUR 3 ruimte per regel.
- [x] **3. Monaco.** Een klant in Monaco met een Frans btw-id werd voor rubriek 3b geweigerd, en een dienst van een leverancier in Monaco kwam
  in 4a in plaats van 4b. Voor de btw geldt Monaco als Frankrijk.
  Gebouwd: een regel in de kern die het land voor de btw bepaalt, gebruikt bij verkoop, de ICP-melding, het inkoopvoorstel en de melding over een
  losse aangifte (B244). Het adres blijft Monaco. Geen afwijking.
- [x] **4. Een directe bankboeking met een btw-code die een btw-id vraagt.** Zo'n boeking kwam zonder btw-id en zonder naam in rubriek 3b en
  in de opgaaf ICP, in het kwartaal van de betaling.
  Gebouwd: zo'n code wordt geweigerd in een directe boeking en in een boekingsregel, met wat je wel doet: een verkoopfactuur maken, of
  een creditfactuur als er geld teruggaat, en de transactie daaraan koppelen. De waarschuwing bij een dienst uit het buitenland zegt nu in welk kwartaal de btw telt (B245).
  Afwijking: dit geldt ook voor binnenlands verlegde btw (VVERL), want ook die code vraagt het btw-id. Een regel van eerder blijft passen, en
  zegt waarom het voorstel niet te boeken is.
- [x] **5. Het banksaldo bij twee bestanden van dezelfde dag.** Bevatten twee bestanden elk een deel van een dag, dan kon een betaling
  wegvallen terwijl het bankrondje zei dat het saldo aansloot. Dat zag het pas met een bestand van een latere dag.
  Gebouwd: het inlezen waarschuwt meteen als bestanden een dag delen en er van die dag transacties als dubbel zijn overgeslagen, ook op Bank
  bijwerken. Bij een verschil zegt het bankrondje wat het herstelt: een bestand met hele dagen, of de zip van de bank (B246, B222 verbeterd).
  Afwijking: de saldocontrole zelf is niet strenger, want aan saldi is niet te zien of een eindsaldo van halverwege de dag is. Een strengere
  regel meldt ook een verschil bij volledige bestanden als het saldo terugkomt op een eerdere waarde. Een onterechte waarschuwing bij een
  bestand van één dag dat die dag met een ander bestand deelt, met verschillende betalingen, is ook weg.
- [x] **6. Kruisposten en vraagposten bij het afsluiten.** Een saldo dat op een van die rekeningen bleef staan, werd nergens gemeld.
  Gebouwd: het saldo op de laatste dag van elk kwartaal en van het jaar, op de pagina Periodes, in de bevestiging en in `get_period_status`,
  met wat je nakijkt. Het houdt het afsluiten niet tegen (B247).
  Afwijking: de link gaat naar de grootboekkaart van het hele jaar, want die heeft geen keuze per kwartaal.
- [x] **7. Een auditfile zonder beginbalans.** Het bestand werd zonder waarschuwing ingelezen, en alle saldi begonnen dan op nul.
  Gebouwd: een eigen melding boven aan het voorbeeld en een vinkje bij de knop. Zonder vinkje weigert de service de import, en na de import
  staat de waarschuwing er weer (B248). Inlezen kan niet via MCP, dus daar verandert niets.
  Een beginbalans die het pakket als boeking op de eerste dag opneemt, in een dagboek van soort O of in periode 0, telt gewoon als beginbalans.
  Afwijking: na de import is de tekst anders, want een ander bestand kiezen kan dan niet meer. Een beginbalans met alleen bedragen op omzet en
  kosten telt ook als geen beginbalans.
- [x] **8. De melding voor een bv over het resultaat.** De melding noemde altijd het vorige jaar, ook als een ouder jaar nog niet was bestemd.
  Gebouwd: de melding noemt het oudste jaar dat openstaat en de latere jaren erbij, en zegt welke termijnen voorbij zijn. De app telt wat er
  op Onverdeeld resultaat blijft staan en gaat ervan uit dat het oudste resultaat het eerst is bestemd. Is er nooit iets op de rekening
  geboekt, dan staan alle jaren open. Past het bedrag bij geen jaar, dan noemt ze geen jaar en geen termijnen (B249). Ze staat op het
  dashboard en in `get_dashboard`; de velden zijn gelijk gebleven.
  Afwijking: een winst en een even groot verlies die elkaar opheffen geven geen melding, zoals op de balans, en ook niet als er meer is
  bestemd of uitgekeerd dan er was. De termijnen op de pagina Periodes horen bij het gekozen jaar en klopten al.

**Wat de app hierna nog niet kan.**

- **Oude tegenboekingen van inkoop en memoriaal.** Een tegenboeking van voor B242 houdt haar btw-datum. Is het stuk of de memoriaalboeking daarna
  met de oude datum opnieuw geboekt, dan staat de btw nog dubbel in het oude kwartaal; de app wijst zulke paren niet aan.
- **Regels op het stuk tellen.** Het uitlezen geeft totalen per tarief. Het aantal regels moet je zelf tellen en invullen, ook bij een
  e-factuur waarin de regels staan. De app kan het aantal niet controleren: met een groot aantal past ook een verschil dat geen afronding is.
- **De correctie tot EUR 1.000 bij tegenboeken.** De app telt niet hoeveel er over een kwartaal al is gecorrigeerd, en stelt vandaag voor, ook
  als dat niet in het kwartaal van de eerstvolgende aangifte valt.
- **Directe boekingen in rubriek 3b van eerder.** Een directe bankboeking met VEUD van voor B245 blijft staan. Het btw-overzicht meldt het
  ontbrekende btw-id, maar je moet de boeking zelf ongedaan maken en er een factuur voor maken.
- **Een factuur van buiten Daelder met rubriek 3b of verlegde btw.** De ontvangst is niet meer direct met die btw-code te boeken (B245),
  en een memoriaalboeking met zo'n code kan geen klant noemen: ze staat dan zonder btw-id in de opgaaf ICP, en het btw-overzicht meldt dat.
  Zulke omzet komt alleen goed in de aangifte en de opgaaf ICP met een verkoopfactuur in Daelder.
- **Een dag in losse bestanden.** Valt een betaling weg doordat twee bestanden elk een deel van een dag bevatten, dan zegt het bankrondje op die
  dag zelf nog dat de bestanden aansluiten; het verschil komt met een bestand van een latere dag. Komt het saldo op die dag terug op een
  eerdere waarde, dan kan het inlezen waarschuwen terwijl er niets ontbreekt (B246). Bij bestanden zonder saldi, of als een deel tussen twee
  delen ontbreekt, waarschuwt het inlezen niet. Een bestand van meer dagen dat zijn eerste of laatste dag met een ander bestand deelt, krijgt
  nog de melding dat de opgeslagen transacties niet optellen, ook als er niets mis is.
- **Welke overboeking open staat.** De app noemt het saldo van Kruisposten en Vraagposten, maar niet welke boekingen bij elkaar horen. Twee
  fouten die elkaar opheffen geven geen melding.
- **Een beginbalans die niet volledig is.** De app ziet of een auditfile een beginbalans heeft, niet of er een rekening in ontbreekt.
- **Een beginbalans als gewone boeking.** Boekt het vorige pakket de beginbalans in een gewoon dagboek, dan ziet de app dat niet: de melding
  en het vinkje komen toch, en het vinkje noemt dat geval.
- **Een beginbalans na de import toevoegen.** Is een auditfile zonder beginbalans ingelezen, dan is het saldo van een bankrekening niet meer
  te verbeteren, en de andere saldi alleen met een memoriaalboeking. Eerdere imports zonder beginbalans wijst de app niet aan.
- **Het jaar van een resultaat van voor de start.** Bij een bv kun je niet vastleggen van welk jaar een resultaat uit een beginbalans of
  auditfile is. Zolang dat bedrag er staat, noemt de melding meestal geen jaar, ook niet als er latere jaren openstaan.
- **Een later jaar eerder bestemmen.** Bestem je met een memoriaalboeking alleen het resultaat van een later jaar, dan leest de app dat als een
  deel van het oudste jaar.
- **Een verlies tussen jaren met winst.** Is er iets bestemd en staat er een verlies tussen de jaren, dan leest de app wat er op Onverdeeld
  resultaat blijft staan als het resultaat van de laatste jaren. Een ouder jaar waarvan een rest in een later resultaat is opgegaan, noemt de
  melding dan niet, en soms noemt ze geen jaar.
- **Vastgesteld en gedeponeerd.** De app weet alleen of het resultaat is bestemd. De melding over een oud jaar verdwijnt pas met die boeking.
- **De melding voor een stichting of vereniging.** Die noemt het oudste jaar dat openstaat, maar zegt nog "uiterlijk 30 juni" als die datum
  al voorbij is.

### Fase 30: een aangegeven kwartaal corrigeren en de suppletie

Was de btw-aangifte van een kwartaal afgesloten, dan weigerde de app een boeking met btw in dat kwartaal, of zette ze de btw in het
lopende kwartaal met een melding over EUR 1.000. Wie meer dan EUR 1.000 moest verbeteren, rekende de suppletie zelf uit en boekte het
verschil zonder btw-codes op Btw-afdracht (B78). Het ontwerp staat in [docs/voorstel-suppletie.md](docs/voorstel-suppletie.md) (issue 59).
Per punt staat wat er is gebouwd en wat er afwijkt van dat ontwerp.

- [x] **1. Een correctie boeken.** Een inkoopstuk, verkoopfactuur, bankboeking met btw-code, memoriaalboeking of tegenboeking waarvan de btw
  in een kwartaal hoort waarvan de aangifte in Daelder is afgesloten, wordt na een bevestiging een correctie op die aangifte. De boekdatum
  blijft de datum van het stuk; de btw-datum ligt in het eerste kwartaal zonder aangifte, zodat het slot op het afgesloten kwartaal blijft
  (B250, B254). Bij een memoriaalboeking kies je het kwartaal op het concept. Waar het scherm het vooraf weet, staat het er voor je klikt.
  Via MCP is de bevestiging een parameter: `vat_correction` bij `book_purchase_document`, `reverse_purchase_document`,
  `book_bank_transaction` en `reverse_bank_booking`, en `corrects_quarter` op een memoriaalconcept.
  Afwijking: een boekdatum in een afgesloten boekjaar wordt geweigerd met een verwijzing naar een memoriaalboeking die het kwartaal noemt.
  Een factuur met een datum in een afgesloten kwartaal telt als een late factuur. Voorstellen van boekingsregels in een keer bevestigen
  boekt nooit een correctie. Migraties 0042, 0043 en 0045.
- [x] **2. Meenemen bij het afsluiten.** Bij het afsluiten van een kwartaal vraagt de app per eerder kwartaal of de correcties die daarop
  open staan meegaan, als ze samen hooguit EUR 1.000 btw zijn. Er is geen voorkeuze en geen instelling. Meenemen kan alleen voor alle
  correcties op dat kwartaal tegelijk; boven de grens gaat er geen mee en gaat het afsluiten door (B251). De database weigert een aangifte
  die een deel meeneemt of boven de grens komt.
- [x] **3. De suppletie.** Over een afgesloten kwartaal met open correcties toont de app wat er op het formulier komt: elke rubriek zoals
  ze had moeten zijn, opnieuw afgerond (B9), het bedrag van de eerdere aangifte en het verschil. Afsluiten legt dat vast, koppelt alle
  open correcties en boekt het verschil op de dag van afsluiten (B252). Niet via MCP.
  Afwijking: een suppletie sluit pas af als de vorige aangifte of suppletie over het kwartaal een indieningsdatum heeft, en een
  indieningsdatum kan niet in de toekomst liggen (migratie 0044). De uiterste datum ligt nooit na 31 december van het vijfde jaar; staat
  een correctie daarna nog open, dan waarschuwt de app en weigert ze niet (O37). Een suppletie waarbij niets te boeken valt, heeft geen
  boeking.
- [x] **4. Rubriek 3b en de opgaaf ICP.** Het 3b-bedrag van een correctie komt in geen latere aangifte. Bij het kwartaal staat 3b zoals
  aangegeven en zoals het moet zijn, voor de brief aan de Belastingdienst, en de ICP-lijst toont de correctieregels voor rubriek 2a (B253).
- [x] **5. Rapporten.** Een correctie telt in het kwartaal van de aangifte waarin ze is meegenomen, in geen kwartaal als ze in een suppletie
  staat, en staat apart zolang ze open is. Het btw-rapport over een afgesloten kwartaal is daarmee altijd de aangifte (B256). Het dashboard,
  het jaaroverzicht, de periodestatus, `get_vat_report` en `get_vat_quarter` volgen dezelfde regel.
- [x] **6. Heropenen.** `scripts/reopen.ts --supplement 2026-Q1` heropent de laatste suppletie over een kwartaal zolang ze niet is ingediend;
  haar correcties staan dan weer open. Heropen je een kwartaal dat correcties heeft meegenomen, dan staan die weer open (B255).
  Afwijking: een kwartaal met een suppletie is niet te heropenen omdat de aangifte dan is ingediend. Voor een kwartaal waar al correcties
  op staan, noemt het script de volgorde om ze in de aangifte van dat kwartaal zelf te krijgen.
- [x] **7. Oude meldingen.** De adviezen om een correctie zonder btw-codes op Btw-afdracht te boeken of een datum in een open kwartaal te
  kiezen, en de tekst dat Daelder geen suppletie kan maken, zijn vervangen. Voor een kwartaal dat buiten Daelder is afgesloten, blijft de
  oude weg en zegt de app dat erbij.

Getest in `src/core/vat-correction.test.ts` en `vat-closing.test.ts`, `tests/integration/vat-corrections.test.ts` (de databaseregels),
`booking-vat-corrections`, `closed-quarter-bookings`, `vat-supplement` en `vat-correction-reports`, de MCP-tests van inkoop, bank,
memoriaal en rapporten, en e2e `btw-correctie` en `suppletie`.

**Wat de app hierna nog niet kan.**

- **Een suppletie over een heel jaar.** De Belastingdienst staat dat toe; de app maakt er alleen een per kwartaal.
- **Een kwartaal dat niet in Daelder is afgesloten**: een geïmporteerd jaar of een kwartaal van voor de start. Daar blijft de weg van
  B78, en de cijfers voor de suppletie reken je zelf uit.
- **Indienen, de brief over 3b en een bezwaar.** De app geeft de cijfers; ze houdt niet bij of de brief is verstuurd.
- **Belastingrente en boete uitrekenen.**
- **Een bon uit een afgesloten boekjaar als inkoopstuk.** Dat gaat met een memoriaalboeking in het open jaar die het kwartaal noemt.
- **Een correctie afboeken die niet meer kan worden aangegeven.** Na de vijf jaar boek je haar zelf tegen (O37).
- **De grens van EUR 1.000 over de tijd** (O34), **een inkoopfactuur die te laat binnenkomt** (O35) en **een kleine correctie na een
  suppletie** (O36) zijn open vragen in docs/beslissingen.md.

### Fase 31: geïmporteerde perioden, correcties in de rapporten en vier losse punten

Acht punten die de aangifte of de boeken raken. Per punt staat wat er was, wat er nu is en wat er afwijkt.

- [x] **1. Een auditfile die midden in een kwartaal eindigt.** Zo'n bestand mag (B76), maar het kwartaal waarin het eindigt was daarna
  niet af te sluiten: de app zei "is al afgesloten", het boekjaar vroeg om dat kwartaal en het volgende kwartaal vroeg om het vorige. Nu
  sluit je dat kwartaal af in Daelder. De aangifte en de afsluitboeking gaan over de dagen na de import, en Periodes, het dashboard en
  `get_vat_quarter` zeggen tot en met welke dag de cijfers uit het vorige pakket erbij moeten, dat je de exacte bedragen optelt en dan
  pas afrondt, en dat je de btw over de geïmporteerde dagen zelf naar Btw-afdracht boekt (B258). Het voorbeeld en het resultaat van de
  import waarschuwen als de einddatum niet de laatste dag van een kwartaal is. Voor het afsluiten van zo'n boekjaar zegt de app dat het
  daarna niet meer kan worden heropend.
  Afwijking: onverwerkte banktransacties en conceptbonnen met een datum tot en met het einde van de import houden het afsluiten niet meer
  tegen, want op die dagen kan niets worden geboekt; zo'n bon boeken wordt geweigerd voordat de app om een correctie vraagt. Een kwartaal
  dat deels of helemaal voor de startdatum ligt, krijgt dezelfde zin met zijn eigen datum. Migratie 0047.
- [x] **2. Boeken voor een geïmporteerde periode.** Na de import van een auditfile nam de app een boeking aan met een datum voor de eerste
  dag van de geïmporteerde periode. Die telde dubbel op de balans, want de beginbalans van het bestand bevat alles van daarvoor, en ze
  schoof de start van de boekhouding terug. Nu weigert de database zo'n datum of btw-datum, langs elke weg en via MCP (B259, migratie
  0047). Uitgezonderd zijn de afsluitboeking van een kwartaal of jaar en de tegenboeking van een boeking die daar al staat.
  Staat er al zo'n boeking met btw in een kwartaal dat met het vorige pakket is aangegeven, dan zit die btw in geen aangifte van Daelder.
  Periodes, `get_vat_quarter` en `get_period_status` noemen het aantal boekingen en het saldo, en zeggen wat je ermee doet (B258).
- [x] **3. Eén regel voor de stand van een kwartaal.** Periodes, `get_vat_quarter` en `get_period_status` noemden een geïmporteerd
  kwartaal open en af te sluiten, terwijl afsluiten weigerde. De zin bij het jaar vroeg om alle kwartalen, ook bij een geïmporteerd jaar
  of een start halverwege. Nu beslist één regel overal: open, afgesloten, geïmporteerd of voor de start (B258). Een geïmporteerd kwartaal
  heeft het label "Geïmporteerd", zonder aangiftedatum en knop; een kwartaal van voor de start heet "Voor de start". De zin bij het jaar
  noemt de kwartalen waar het jaar op wacht. De MCP-tools geven het veld `state` en `get_period_status` ook `quartersToClose`. Het
  dashboard en de pdf van het jaaroverzicht volgen dezelfde regel.
- [x] **4. Correcties in de rapporten.** Vier dingen.
  Een aangifte neemt geen correctie mee die pas na het einde van haar kwartaal telt; na het heropenen van een kwartaal nam de nieuwe
  aangifte ook latere correcties mee. De correcties op één kwartaal gaan samen mee of geen: wacht er één op een later kwartaal, dan
  wachten ze allemaal (B261, migratie 0048).
  Regels uit een auditfile staan in het btw-rapport als eigen deel; wat Daelder aangeeft is het kwartaal zelf plus de meegenomen
  correcties, en dat is weer gelijk aan de aangifte, ook bij een kwartaal uit punt 1 (B260).
  Het jaaroverzicht telt zoals het btw-rapport, met regels voor wat uit correcties en uit de auditfile komt. Het jaaroverzicht van het
  jaar van een verbeterd kwartaal noemt de correcties die nog niet zijn aangegeven en pas in een later jaar tellen. Bij meegenomen
  correcties staat dat een 3b-bedrag niet in de aangifte zit maar op de ICP-lijst. De ICP-regel van een correctie en die van haar
  tegenboeking staan op dezelfde lijst, en de ICP-lijst zegt het als ze regels uit de auditfile bevat (B262, B260).
  De rapporten zijn nu ook getest na het heropenen van een aangifte of suppletie, met een correctie die de btw verlaagt, met 3b in een
  suppletie, over de jaargrens, in de auditfile en op de balans.
  Afwijking: het jaaroverzicht bestaat alleen als pdf, dus daar staat de nieuwe tabel.
- [x] **5. Deponeren zonder uitstel bij een bv.** Voor een bv waarvan alle aandeelhouders bestuurder zijn noemde de app alleen 8 november,
  de datum met het langste uitstel. De melding, Periodes en `get_period_status` noemen nu ook 8 juni, de datum zonder uitstel (B257).
- [x] **6. Een memoriaalboeking met een EU-code of met btw verlegd.** Een memoriaalregel met een verkoopcode die het btw-id van de klant
  vraagt, kwam zonder klant op de ICP-lijst, of met een leverancier uit dezelfde boeking als klant. Nu kies je op zo'n regel de klant. Bij
  het definitief maken gelden de regels van een verkoopfactuur en het btw-id wordt op de journaalregel vastgelegd (B263, migratie 0049).
  Via MCP is het `contact_id` op de regel.
  Afwijking: terugnemen gaat met Tegenboeken, dat het btw-id overneemt. Voor oudere boekingen zoekt de ICP-lijst het btw-id alleen nog bij
  de regel zelf en bij een debiteurenregel.
- [x] **7. De pdf van een definitieve factuur.** De pdf werd pas gemaakt als iemand hem opende of mailde. Een factuur die nooit was
  geopend, ontbrak zonder melding in de export van documenten. Nu wordt de pdf kort na het definitief maken bewaard, maakt de export wat
  nog ontbreekt en noemt hij elke verkoopfactuur waarvan de pdf niet in de zip zit (B264).
  Afwijking: de export maakt per keer hooguit een halve minuut lang pdf's; wie er meer heeft, exporteert nog een keer. Het adres van de
  pdf van een geïmporteerde factuur geeft een melding in plaats van een pdf.
- [x] **8. Regels per 1 januari 2027.** Geen regel vraagt een wijziging in de app. De grens voor bovenmatig lenen van 2027, het
  auditfile-formaat en de grenzen voor een ANBI kloppen (B265, B163). Wat er nog aankomt, staat bij de open vragen O38 tot en met O40.

Niet gebouwd: open correcties in een administratie die overgaat op "geen btw-aangifte". Die overgang kan niet zodra er iets is geboekt of
aangegeven, dus die toestand komt niet voor.

Getest in `src/core/quarter-state.test.ts`, `split-quarter.test.ts`, `reports.test.ts`, `vat-correction.test.ts`, `company-notices.test.ts`,
`manual-entry.test.ts` en `missing-pdfs.test.ts`; `tests/integration/imported-periods.test.ts` en `imported-periods-database.test.ts` (de
databaseregels), `vat-corrections`, `vat-correction-reports`, `manual-entry-customer`, `invoice-pdf-export` en `private-limited`; de
MCP-tests `imported-periods`, `manual-entry-tools`, `report-tools` en `private-limited`; en e2e `xaf-import`, `memoriaal-klant`, `rapporten`,
`suppletie` en `bv`.

**Wat de app hierna nog niet kan.**

- **De cijfers van het vorige pakket bij de aangifte tellen.** Bij een kwartaal uit punt 1 geeft Daelder zijn eigen deel; de rest neem je
  over uit het vorige pakket. Op Btw-afdracht staat dus ook alleen dat deel. Het saldo dat de import op de btw-rekeningen achterlaat,
  breng je met een btw-overboeking naar Btw-afdracht (B38). De cijfers voor een suppletie over zo'n kwartaal zijn ook alleen het deel van
  Daelder.
- **Een deels geïmporteerd boekjaar heropenen.** De app zegt het voor het afsluiten. Het laatste kwartaal ervan kan wel worden heropend.
- **Eigen btw in een kwartaal dat met het vorige pakket is aangegeven, zelf aangeven of als afgehandeld markeren.** De app noemt het
  bedrag; de melding blijft staan nadat je de aangifte hebt verbeterd en het bedrag hebt overgeboekt.
- **Banktransacties uit de geïmporteerde periode opruimen.** Ze houden niets meer tegen, maar blijven in de lijst staan. Een
  conceptfactuur met een datum in de import zegt nog dat ze een correctie wordt; definitief maken weigert.
- **Iemand met de KOR** blijft in de app op kwartaalaangifte (B176); een open correctie wordt dan aangeboden voor de volgende aangifte (O32).
- **Een klant achteraf op een oude memoriaalboeking zetten**, of een minregel boeken voor een klant wiens btw-id nu ontbreekt of niet meer
  klopt. Dat gaat met Tegenboeken en opnieuw boeken. Alleen het btw-id wordt vastgelegd; de naam op de ICP-lijst volgt het contact.
- **Pdf's maken bij een back-up of bij het verwijderen van een administratie.** Een factuur van voor deze versie krijgt haar pdf bij openen,
  mailen of de export van documenten. Maak die export voor je een administratie verwijdert, en herhaal hem zolang hij zegt dat er pdf's
  over zijn.

### Overstappen zonder auditfile (issue 36)

SPEC.md, punt 17. Buiten scope: betaalde facturen, eerdere jaren, halverwege een jaar overstappen, creditfacturen en contactlijsten.
Openstaande facturen inlezen uit UBL-bestanden is een eigen pull request.

Gebouwd op 29-12-2026, met deze keuzes (B198-B207, open vragen O31 en O32, migratie 0031):

- **Vier stappen** onder Instellingen, Boekhouding importeren: beginbalans, verkoopfacturen, inkoopfacturen, controleren en boeken. Er
  wordt pas geboekt na de bevestiging, in een transactie. Wat is ingevuld blijft staan bij een fout en na opnieuw laden, in het
  tabblad van de browser.
- **Dezelfde rij als de XAF-import** (`ledger_imports`), zodat een administratie een keer begint en alle bestaande controles gelden.
  Migratie 0031 voegt er regels voor deze bron aan toe; voor een auditfile verandert er niets.
  De database controleert elke regel en elk stuk van een beginbalans aan het einde van de transactie, ook als iemand de controle eerder
  laat lopen en daarna nog iets toevoegt.
- **Het saldo van een bankrekening is na de start niet te verbeteren** (B198): een memoriaalboeking op haar grootboekrekening blijft
  geweigerd. De app waarschuwt daarom ervoor en vergelijkt met een ingelezen bankbestand als dat het saldo van 31 december bevat.
- **Een startdatum die eerder wordt** (B207) wordt geweigerd als er al een periode is afgesloten, en geeft anders een waarschuwing.
  De importstartdatum van een bankrekening schuift mee, zodat overgeslagen transacties alsnog binnenkomen.
- **Zonder btw-aangifte** kan een oude verkoopfactuur met btw worden overgenomen (B199). Een creditfactuur erop heeft geen btw.
- **Een ingevulde factuur werkt als een openstaande post uit een auditfile** (B200): geen btw per code, geen pdf en geen knop voor een
  creditfactuur, wel betalingen en herkenning bij de bank.
- **Een contact dat alleen leverancier was, wordt ook klant** als er een verkoopfactuur op zijn naam komt, en andersom (B203). De
  import van een auditfile doet dat nog niet.
- **Een ingevoerde inkoopfactuur is niet tegen te boeken**, ook niet uit een auditfile: de knop is weg en de service zegt wat wel kan.
  De database weigerde dat al, maar de knop stond er wel.
- **De melding bij een factuurnummer dat al bestaat** verwijst nu naar de instellingen. Die tekst stond er al, maar werd nooit getoond.
- **Aangepaste bestaande tests:** de rollentest kreeg er een actie bij en de naam van een rij in de rollentabel (fase 12) veranderde;
  `tests/mcp/ledger-import-not-in-mcp.test.ts` controleert nu ook dat beginnen met een beginbalans geen MCP-tool heeft;
  `backup-restore` en `delete-administration` kregen een administratie die zo is begonnen.
- **Tests:** core `opening-balance`; integratie `opening-balance` (met de hand uitgerekend in `tests/fixtures/verwacht/beginbalans.json`),
  `opening-balance-rules` (weigeringen en elke rechtsvorm), `opening-balance-bank` (banksaldo en startdatum) en `opening-balance-database`
  (de database als app-rol); MCP `opening-balance-tools` (lezen en betalen met een MCP-client); e2e `opening-balance`.

## 10. Risico's

| Risico | Gevolg | Waar opgelost |
|---|---|---|
| Better Auth-adapter werkt niet met een eigen Postgres-schema | Auth-tabellen in `public` met een gedocumenteerde uitzondering en zonder rechten voor de app-rol; dat vraagt eerst jouw akkoord en een nieuwe aanpassing van CLAUDE.md | Fase 2 |
| Claude ondersteunt de stateless spec of CIMD anders dan gedocumenteerd | DCR aanzetten of redirect-URI's aanpassen | Fase 2, proef met een echte connector |
| TypeScript 7 botst met een tool | Tool krijgt de TS 6-API via `@typescript/typescript6` (zie fase 2); anders terug naar 6.0 | Fase 2 |
| Drizzle 1.0 verschijnt tijdens de bouw | Niet overstappen tot na fase 7 | |
| Extractie leest een bon verkeerd | Voorstel wordt altijd bevestigd; eval-script meet de kwaliteit | Fase 4 |
| Koersregel voor de btw-grondslag is onbekend (O3) | Vreemde valuta wacht tot het is opgezocht | Fase 4 |
| Chromium maakt het image groot | Aanvaard; alternatief is een aparte pdf-container | Fase 7 |
| De app wordt op internet gezet terwijl hij daar nog niet op is beoordeeld (staat in SECURITY.md) | Anderen kunnen bij de boekhouding | Fase 8, als eerste |
| Een update maakt een bestaande installatie stuk | Iemand kan niet bij zijn boekhouding | Regels voor bestaande installaties (paragraaf 9) en de updatetest van fase 8 |
| Een nieuwe rechtsvorm verandert de cijfers van bestaande eenmanszaken | Verkeerde balans na een update | Fase 9: vergelijking voor en na de migratie, op elke volgende fase herhaald |
| Via de beheerkoppeling worden administraties gewist die nog in gebruik zijn, door een fout of een gestolen sleutel | Klanten zijn hun boekhouding kwijt | Fase 16: pas na 30 dagen alleen-lezen, zichtbaar in de app, en een backup |
| Een bv-eigenaar denkt dat de app ook de Vpb-aangifte en de jaarrekening doet | Te late of ontbrekende aangifte | Fase 11: vooraf melden in onboarding en README; sinds fase 20 in `docs/rechtsvormen.md` en README |
