# Voorstel: een afgesloten periode heropenen

Status: **akkoord en gebouwd** (23-12-2026). Hoort bij fase 7, B32 en B40. De keuzes staan als B65-B68 in
[beslissingen.md](beslissingen.md); het gebruik staat in [deploy.md](deploy.md).

## Kort

- **Een boekjaar** kan worden heropend zolang het volgende jaar niet is afgesloten. De btw-aangiften blijven dicht.
- **Een btw-kwartaal** kan alleen worden heropend als de aangifte **nog niet is ingediend**. Na het indienen loopt een
  correctie via de volgende aangifte of een suppletie, niet via heropenen.
- **Er wordt niets gewist of gewijzigd in het grootboek.** De afsluitpost krijgt een tegenboeking, het slot wordt als
  opgeheven gemarkeerd, en wie, wanneer en waarom worden vastgelegd.
- Het is een script op de computer waar Daelder draait, niet een knop in de app en niet via MCP.

## Waarom het nodig is

Na een jaarafsluiting weigert de bankimport elk bestand met een transactie uit dat jaar die nog niet in de administratie
staat (B40). Een bankboeking moet op de datum van het afschrift staan (B28), dus een later jaar is geen uitweg. Zonder
heropenen blijft het banksaldo dan voorgoed fout.

## Wat de regels zeggen

| Regel | Bron | Gevolg |
|---|---|---|
| Een btw-verschil tot en met EUR 1.000 gaat mee in de eerstvolgende aangifte, in de gewone rubriek. | [Btw-aangifte corrigeren](https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/btw_aangifte_doen_en_betalen/aangifte_corrigeren/aangifte_corrigeren) (gewijzigd 06-11-2025); B21 | Een ingediend kwartaal hoeft niet open. |
| Boven EUR 1.000 is een suppletie verplicht, uiterlijk acht weken na het ontdekken. | Zelfde pagina; [Uitvoeringsbesluit OB art. 15 lid 2](https://wetten.overheid.nl/BWBR0002633/#Artikel15) | Het script waarschuwt; de app dient niets in. |
| Bij een controle moet vaststaan dat gegevens origineel, juist en ongewijzigd zijn; gegevens zeven jaar bewaren. | [Brochure geautomatiseerde administratie, 3.1](https://download.belastingdienst.nl/belastingdienst/docs/geautomatiseerde_administratie_en_fiscale_bewaarplicht_al0401z6fd.pdf) (2005) | Niet wissen, wel tegenboeken en vastleggen. |
| Een aangifte inkomstenbelasting is te wijzigen tot vijf jaar na het belastingjaar. | [Foutje ontdekt](https://www.belastingdienst.nl/wps/wcm/connect/nl/belastingaangifte/content/ik-heb-een-foutje-ontdekt) | Verandert de winst na de aangifte, dan moet de gebruiker die nalopen. Het script meldt dat. |

Er is geen bron gevonden die voorschrijft hoe een boekhoudprogramma een periode heropent. De werkwijze hieronder is dus een
**boekhoudkundige keuze**, gebaseerd op de regel dat de geschiedenis controleerbaar blijft.

## Boekjaar heropenen

**Mag alleen als**
1. het jaar is afgesloten en het volgende jaar niet (bij meer jaren: van achter naar voren);
2. het jaar niet uit een ander pakket is geïmporteerd (B33). 2025 kan dus **niet** worden heropend;
3. het slot precies 01-01 t/m 31-12 beslaat en bij een jaarafsluiting hoort;
4. er een reden is opgegeven.

**Wat er gebeurt, in één transactie**
1. De exclusieve periodelock, zodat er intussen niets wordt geboekt.
2. Het volledige slot krijgt een datum van opheffing. De rij blijft staan.
3. De afsluitpost wordt tegengeboekt op 31-12 van hetzelfde jaar, regel voor regel omgekeerd, met een verwijzing naar het
   origineel. Omzet, kosten en privé staan daarna weer op hun stand van vóór de afsluiting. Een leeg jaar heeft geen
   afsluitpost; dan vervalt deze stap.
4. De jaarafsluiting wordt als heropend gemarkeerd, met gebruiker, tijd en reden, plus een regel in het auditlog.

Daarna is het jaar gewoon open, **behalve voor de btw**: de vier btw-sloten blijven staan. Opnieuw afsluiten gaat met de
bestaande knop en maakt een nieuwe afsluitpost.

**Voorbeeld** (verzonnen bedragen): omzet 1.000, kosten 300, winst 700. Na afsluiten blijkt een bankregel van 10 aan
bankkosten te ontbreken.

| Stap | Omzet | Kosten | Eigen vermogen |
|---|---:|---:|---:|
| Afgesloten | 0 | 0 | -700 |
| Heropend (tegenboeking) | -1.000 | 300 | 0 |
| Bankkosten geboekt | -1.000 | 310 | 0 |
| Opnieuw afgesloten | 0 | 0 | -690 |

De winst-en-verliesrekening laat afsluitposten en hun tegenboeking weg. De balans blijft tussendoor in evenwicht. De
kolommenbalans en de grootboekkaart tonen in de weergave "zoals geboekt" wel alle drie de posten (afsluiting, tegenboeking, nieuwe
afsluiting): dat is juist het spoor. Standaard staan ze voor afsluiting en noemen ze die posten alleen (B236).

**Wat kan er daarna wel en niet?**

| Vergeten stuk | Kan na heropenen van het jaar? |
|---|---|
| Betaling of ontvangst van een factuur, privé, bankkosten, btw-betaling | Ja, op de eigen datum. |
| Correctie zonder btw, zoals een afschrijving | Ja, via het memoriaal. |
| Bon of factuur met btw in een ingediend kwartaal | Nee. De btw hoort in de volgende aangifte of een suppletie. Zie open vraag 1. |

## Btw-kwartaal heropenen

**Mag alleen als**
1. er geen indieningsdatum staat **en** de gebruiker uitdrukkelijk bevestigt dat de aangifte niet is ingediend (een lege datum
   bewijst dat niet). Het script toont daarbij de betalingen en teruggaven op Btw-afdracht van na het kwartaal: staat de btw er
   al bij, dan is de aangifte gedaan;
2. er geen later kwartaal btw-afgesloten is;
3. het boekjaar open is (anders eerst het jaar);
4. er een reden is opgegeven.

**Wat er gebeurt:** hetzelfde als bij het jaar. De btw-afsluitpost wordt tegengeboekt op de laatste dag van het kwartaal,
zodat de btw weer op Te betalen en Te vorderen btw staat. De opgeslagen aangifte blijft bewaard, gemarkeerd als vervallen. Bij
opnieuw afsluiten komt er een nieuwe aangifte.

Is de aangifte wel ingediend, dan weigert het script en noemt het de twee routes: volgende aangifte of suppletie. Een per
ongeluk ingevulde indieningsdatum is niet terug te draaien; zo'n kwartaal blijft dus dicht.

## Hoe je het gebruikt

```
pnpm prod exec app daelder reopen --administration <id> --year 2026 --email <gebruiker> --reason "Bankbestand december vergeten"
pnpm prod exec app daelder reopen --administration <id> --quarter 2027-Q1 --email <gebruiker> --reason "..." --not-filed
```

- `--administration` is verplicht: de eigenaarsrol ziet alle administraties, dus elke query filtert daarop.
  Zonder `--administration` toont het script de id's van je administraties.
- Zonder `--confirm` verandert er niets: het script toont alleen wat het zou doen, met de standen ervoor en erna.
- Met `--confirm` moet er een backup van hooguit een uur oud zijn; anders weigert het.
- Het periodescherm toont daarna "Heropend op ... door ..., reden ...", ook na opnieuw afsluiten.

## Technisch

- **Migratie 0012.** `released_at` en `released_by_user_id` op `period_locks`; `reopened_at`, `reopened_by_user_id` en
  `reopen_reason` op `fiscal_year_closings` en `vat_returns`. Geen nieuwe tabellen.
- **Wie mag het.** Alleen de eigenaarsrol, eenmalig van leeg naar gevuld. De triggers dwingen dat af op `current_user`, want de
  app-rol heeft al UPDATE op heel `vat_returns`. `app-privileges.ts` blijft gelijk. De triggers die nu elke wijziging weigeren
  (`reject_mutation` op sloten en jaarafsluitingen, `check_vat_return_change`) krijgen precies deze ene uitzondering.
- **Uniciteit** alleen voor wat nog geldt: één actief slot per dag en soort, één actieve afsluiting per jaar en één actieve
  aangifte per kwartaal. Per afsluiting hooguit één afsluitpost en één tegenboeking.
- **De tegenboeking verwijst naar de afsluiting**, anders zou ze als omzet en kosten meetellen. Zo'n post mag door een slot
  heen, dus de database controleert zelf dat ze klopt:
  - ze kan alleen worden gemaakt in de transactie die de afsluiting heropent, herkend aan `xmin` van die rij en zonder
    savepoint (zoals B58);
  - ze is exact het omgekeerde van de afsluitpost, met dezelfde datum;
  - in een geïmporteerd jaar wordt ze altijd geweigerd, ook buiten het script om.
- **Controles op een heropende rij.** `check_fiscal_year_closing` en `check_vat_return` eisen nu een slot, precies één post,
  saldo 0 en het aangiftebedrag op Btw-afdracht. Voor een heropende rij vervalt dat; dan geldt alleen: de afsluitpost en
  zijn tegenboeking, of geen van beide.
- **Elke plek die sloten, afsluitingen of aangiften leest** telt alleen nog wat actief is:
  - database: `check_full_lock`, `check_journal_entry`, `check_vat_return`, `check_fiscal_year_closing`;
  - `src/services/closing.ts`: `isLocked`, `isCovered`, de opzoekingen op jaar en kwartaal (anders meldt opnieuw afsluiten
    "al afgesloten"), en de lijsten, die de juiste van twee posten moeten kiezen;
  - `periodStatus` in `src/core/reports.ts` met de queries in `src/services/reports.ts`: dit voedt het dashboard, de
    jaaroverzicht-pdf en de MCP-tool `get_period_status`;
  - `src/services/bank.ts` (laatste gesloten datum en btw-waarschuwing) en `src/services/ledger-import.ts`.
- **Eigen pad voor de tegenboeking.** `bookReversal` blijft afsluitposten weigeren, zodat de app en MCP het niet kunnen.
- **SPEC en CLAUDE.md** krijgen een zin erbij: heropenen is de enige uitzondering, alleen via het script.
- **Tests eerst:** heropenen en zonder wijziging opnieuw afsluiten geeft exact dezelfde saldi en rapporten; het vergeten
  bankbestand uit B40 kan daarna worden geïmporteerd; de app-rol kan niets heropenen; elke weigering hierboven; niets boeken
  tijdens het heropenen; isolatie tussen administraties; backup en terugzetten met een heropende periode.

## Afgewezen

- **Slot en afsluitpost wissen.** Dan is niet meer te zien dat er is afgesloten en heropend.
- **Alles corrigeren in het volgende jaar.** Kan niet voor bankregels (B28) en zet kosten in het verkeerde jaar.
- **Een knop in de app.** Heropenen is zeldzaam en ingrijpend, en de app-rol krijgt er bewust geen recht op. Een knop
  zou een ander rechtenmodel vragen.

## Open vragen

1. **Vergeten bon met btw in een ingediend kwartaal van een heropend jaar.** De kosten horen in het oude jaar, de btw in de
   volgende aangifte. Dat vraagt een boeking met een boekdatum en een latere btw-datum die de gebruiker zelf kiest, en dat kan
   de app nu niet. Voorstel: buiten dit onderdeel houden en tot die tijd de bon in de eerste open periode boeken (B21).
   Sinds fase 30 kan het voor een open boekjaar: de bon wordt een correctie op het kwartaal
   ([voorstel-suppletie.md](voorstel-suppletie.md), B250).
2. **Suppletie.** Een correctie die via een suppletie is aangegeven, mag niet ook in de volgende aangifte komen. De app heeft
   daar nog geen boeking voor. Los van heropenen op te lossen.
   Sinds fase 30 telt een correctie in precies een aangifte of suppletie ([voorstel-suppletie.md](voorstel-suppletie.md),
   B251 en B252).
