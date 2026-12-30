# Daelder

Lees SPEC.md en PLAN.md voor je iets bouwt. Werk per fase uit PLAN.md.

## Harde regels
- Geld is integer centen. Nooit floats, nooit Number-rekenwerk op euro's.
- Elke boeking is een gebalanceerde journaalpost. Rapporten lezen alleen journaalposten.
- Definitieve facturen en afgesloten perioden worden nooit gemuteerd. Er zijn twee uitzonderingen,
  allebei niet in de app en niet via MCP:
  - `scripts/reopen.ts` heropent een afgesloten periode onder de eigenaarsrol, met een tegenboeking en een
    vastgelegde reden (B65-B68).
  - Een administratie verwijderen kan alleen in haar geheel, met `scripts/delete-administration.ts` of de
    beheerkoppeling (SPEC.md punt 16, PLAN.md fase 16). Nooit een deel ervan.
- Elke tabel in het Postgres-schema public heeft administration_id en een RLS-policy
  (administrations zelf filtert op haar id). Elke query loopt via de helper die de
  actieve administratie op de transactie zet. Een nieuwe tabel zonder policy en
  isolatietest is niet af.
- De rechten van de app-rol per tabel staan in src/db/app-privileges.ts en alle MCP-tools in
  src/mcp/tool-manifest.ts. Een nieuwe tabel of tool krijgt daar zijn regel in dezelfde wijziging;
  de catalogus- en MCP-tests vergelijken exact met die bestanden en worden per fase niet aangepast.
- De tabellen van Better Auth (users, sessies, passkeys, OAuth) staan in het schema
  auth onder een eigen databaserol en hebben geen administration_id. De app-rol mag
  daar alleen users lezen. In auth komen alleen tabellen die Better Auth genereert,
  nooit boekhoudgegevens.
- Boekhoudlogica en parsers staan in src/core als pure functies, zonder imports uit
  Next.js of de database. Schrijf de test voor de implementatie.
- Bij twijfel over een Nederlandse btw- of boekhoudregel: niet gokken. Zoek het op bij
  belastingdienst.nl, leg de keuze met bron vast in docs/beslissingen.md, en markeer
  het als open vraag als het niet eenduidig is.
- Een administratie is Nederlands (standaard) of Belgisch. Belgische regels staan in `belgium`-mappen naast de Nederlandse
  en veranderen die niet. Zoek een Belgische regel op bij financien.belgium.be en leg hem vast in docs/beslissingen-belgie.md.
- fixtures/ bevat echte bankgegevens en bonnen. Nooit committen, nooit in testnamen
  of logs zetten. Maak geanonimiseerde afgeleiden in tests/fixtures.
- UI-teksten in het Nederlands, code en commits in het Engels.
- Elke UI-tekst en melding heeft een Franse en Engelse vertaling in `src/i18n/catalog.json` (BE86). Draai na een nieuwe of gewijzigde tekst `pnpm i18n`
  en vul in wat ontbreekt; zet geen vertaling in de schermen zelf.
- Elke use-case staat in src/services en is bereikbaar via zowel de UI als een
  MCP-tool, tenzij SPEC.md hem uitsluit. Een feature is pas af als de MCP-tool
  bestaat en getest is via een MCP-client.

## Subagents
- ui-builder (Sonnet): alle schermen, formulieren, CRUD en e2e-tests buiten src/core.
- verkenner (Haiku): zoekwerk in de codebase.
- boekhoud-reviewer (Fable): review van src/core aan het eind van fase 2, 5 en 6.

## Commando's
pnpm dev | pnpm test | pnpm test:e2e | pnpm lint | pnpm typecheck | pnpm db:migrate | pnpm i18n

## Klaar betekent
pnpm typecheck, pnpm lint en pnpm test zijn groen, en de fase is afgevinkt in PLAN.md
met een korte notitie over wat er afwijkt van het plan.
