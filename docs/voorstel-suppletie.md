# Voorstel: een aangegeven btw-kwartaal corrigeren en de suppletie

Status: **akkoord en gebouwd** (31-12-2026), fase 30 in PLAN.md. De keuzes staan als B250-B256 in
[beslissingen.md](beslissingen.md), de open vragen als O34-O37. Hoort bij issue 59 en raakt B9, B21, B28, B29, B41,
B67, B78, B232 en B242 in [beslissingen.md](beslissingen.md).

## Kort

- **De btw van een correctie komt in een open kwartaal**, zoals nu (B21). Nieuw is dat de boeking zegt **welk kwartaal ze
  verbetert**.
- **Per aangifte telt de app op wat er nog open staat.** Is dat per saldo hooguit EUR 1.000 btw, dan kan het mee in de
  eerstvolgende aangifte, in de gewone rubrieken: bij het afsluiten kies je dat per kwartaal. Is het meer, dan houdt de
  app het buiten de aangifte en maakt ze de **suppletie**: alle rubrieken zoals ze hadden moeten zijn, het bedrag van de
  eerdere aangifte en het verschil.
- **Een boeking telt in precies een aangifte of suppletie**, en het is alles of niets: een deel meenemen om onder de grens
  te blijven kan niet. De database dwingt beide af.
- **Het btw-slot blijft zoals het is.** Een afgesloten kwartaal krijgt geen boekingen met btw erbij, en een opgeslagen
  aangifte verandert nooit.
- De app dient niets in. Ze geeft de cijfers die je in Mijn Belastingdienst Zakelijk overneemt.

## Waarom het nodig is

Nu weigert de database elke boeking met btw waarvan de btw-datum in een afgesloten kwartaal valt. Een fout uit zo'n
kwartaal boek je daarom in een open kwartaal, en dan staat ze vanzelf in de volgende aangifte. Dat klopt zolang het
verschil hooguit EUR 1.000 is. Is het meer, dan moet het met een suppletie, en dan gaat het op drie punten mis:

1. De app weet niet dat de boeking een oude aangifte verbetert. Ze zet het bedrag dus toch in de volgende aangifte.
2. Om dat te voorkomen moet je de correctie zonder btw-codes op Btw-afdracht boeken (B78) en de suppletie zelf
   uitrekenen. Kies je de verkeerde van die twee boekwijzen, dan telt het bedrag dubbel of helemaal niet.
3. Een bon of bankboeking met een datum in een afgesloten kwartaal is niet met btw te boeken, ook niet als het om een
   paar euro gaat. Een dienst aan een klant in een ander EU-land die te laat is gefactureerd, wordt geweigerd.

## Wat de regels zeggen

| Regel | Bron | Gevolg in dit voorstel |
|---|---|---|
| Heb je in een aangifte per saldo hooguit EUR 1.000 te veel of te weinig aangegeven, dan verwerk je dat in de eerstvolgende aangifte, in de rubriek waar het normaal staat. Voorbeeld van de Belastingdienst: EUR 1.500 te weinig bij 1a en EUR 800 te weinig bij 5b is per saldo EUR 700, dus in de volgende aangifte EUR 1.500 meer bij 1a en EUR 800 meer bij 5b. | [Btw-aangifte corrigeren](https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/btw_aangifte_doen_en_betalen/aangifte_corrigeren/aangifte_corrigeren); [Een vergissing gemaakt](https://stichtingenvereniging.belastingdienst.nl/aangifte/aangifte-omzetbelasting/een-vergissing-gemaakt) | De grens geldt per aangifte en per saldo (verschuldigde btw min voorbelasting). |
| Boven EUR 1.000 is een suppletie verplicht, zo snel mogelijk en uiterlijk acht weken nadat je de fout zag. | [Uitvoeringsbesluit OB art. 15](https://wetten.overheid.nl/BWBR0002633/2026-01-01/0/HoofdstukIV/Artikel15); zelfde pagina | De app noemt de uiterste datum. |
| Een suppletie gaat over een tijdvak (maand, kwartaal of jaar). Je vult alle rubrieken in zoals ze hadden moeten zijn, niet de verschillen, en bij "Totaalbedrag eerdere btw-aangifte over dit tijdvak" wat je al had aangegeven. Het verschil betaal je of krijg je terug. | [Toelichting op de correctie btw-aangifte](https://download.belastingdienst.nl/belastingdienst/docs/toelichting_suppletie_btw_ob1431t22pl.pdf) | Zo bouwt de app de suppletie op. |
| Corrigeren kan tot en met vijf jaar na het jaar van de aangifte. | Zelfde toelichting; art. 15 lid 1 | Een oudere aangifte is niet te corrigeren. |
| Een ingediende suppletie wijzigen gaat met een bezwaar tegen de naheffingsaanslag of teruggaafbeschikking, binnen zes weken. Alleen als de suppletie geen bedrag opleverde, dien je een nieuwe in. | Zelfde toelichting | De app zegt dat bij een volgende correctie op hetzelfde kwartaal. |
| Verandert rubriek 3b, dan stuur je ook een brief aan het Central Liaison Office. Verandert alleen 3b, dan is er geen suppletie en komt de wijziging ook niet in de volgende aangifte: alleen de brief. | Zelfde toelichting | 3b van een correctie komt nooit in een latere aangifte. |
| Een eerdere opgaaf ICP corrigeer je in de volgende opgaaf, in rubriek 2a: het tijdvak, het btw-id en het bedrag met een plus of een min. Het totaal van rubriek 3 is gelijk aan 3b van de aangifte over dezelfde periode. | [Toelichting opgaaf ICP 2026](https://download.belastingdienst.nl/belastingdienst/docs/toelichting-digitale-opgaaf-intracomm-pres-ob1291t62fd.pdf), rubriek 2 en 3 | De ICP-lijst toont die regels apart. |
| Bij voorbelasting bepaalt de factuurdatum het tijdvak. Aftrekken kan pas als je de factuur hebt. | [Hoe berekent u het btw-bedrag?](https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/btw_aangifte_doen_en_betalen/bereken_het_bedrag/hoe_berekent_u_het_btw_bedrag/hoe_berekent_u_het_btw_bedrag) | Een bon uit een aangegeven kwartaal is een correctie op dat kwartaal. Zie ook "Open vragen". |
| Geen belastingrente als je de suppletie instuurt binnen drie maanden na afloop van het jaar, of binnen het jaar corrigeert. Betalen doe je pas na de naheffingsaanslag. | Toelichting suppletie | De app noemt die datum en zegt dat je wacht met betalen. |

De wet noemt de grens van EUR 1.000 niet; ze staat in de uitleg van de Belastingdienst.

## Hoe het werkt

### 1. Een correctie boeken

Een boeking is een **correctie op een kwartaal** in deze gevallen:

| Wat je doet | Nu | Straks |
|---|---|---|
| Een bon of inkoopfactuur boeken waarvan de btw in een afgesloten kwartaal hoort | Geweigerd | Geboekt op de eigen datum, als correctie op dat kwartaal |
| Een boeking met btw uit een afgesloten kwartaal tegenboeken (en opnieuw boeken) | De btw komt in het kwartaal van de tegenboeking (B242), met een melding over EUR 1.000 | Als correctie op het kwartaal waarin de boeking is aangegeven |
| Een verkoopfactuur die te laat is, terwijl het kwartaal waarin de btw hoort al dicht is | De btw komt op de factuurdatum (B232), met een melding | Als correctie op dat kwartaal. Ook een dienst aan een EU-klant, die nu wordt geweigerd |
| Een banktransactie uit een afgesloten kwartaal boeken met een btw-code | Alleen zonder btw | Geboekt op de datum van de transactie (B28), als correctie |
| Een memoriaalboeking met btw-codes | Telt in het kwartaal van haar datum | Je kunt kiezen welk kwartaal ze verbetert. Kies je niets, dan telt ze in het kwartaal van haar datum, zoals nu |

- De app vraagt het elke keer: "De btw van Q1 2026 is al afgesloten. Deze boeking wordt een correctie op die aangifte."
  Zonder die bevestiging boekt ze niet. Via MCP is het een verplichte parameter op dat moment.
- **De boekdatum** blijft de datum van het stuk zolang het boekjaar open is. Kosten en omzet staan dus in de juiste maand.
  Ligt die datum in een afgesloten boekjaar, dan weigert de app en wijst ze op een memoriaalboeking in een open jaar die
  het kwartaal noemt.
- **De btw-datum** van een correctie ligt altijd in het **eerste kwartaal waarvan nog geen aangifte is afgesloten**: de
  boekdatum als die erin valt, de eerste dag ervan als de boekdatum eerder is, de laatste dag als de boekdatum later is.
  Zo hoort een correctie altijd bij de eerstvolgende aangifte, en is de grens niet te omzeilen door correcties over twee
  kwartalen te verdelen.
- Alleen een kwartaal waarvan de aangifte in Daelder is afgesloten, is te corrigeren, en alleen tot en met vijf jaar na
  het jaar ervan. Een kwartaal uit een geïmporteerd jaar of van voor de start heeft geen aangifte in de app; daar blijft
  de huidige weg. Staat een correctie na die vijf jaar nog open, dan weigert de app niet, maar zegt ze erbij dat de
  termijn voorbij is (O37).
- **Een tegenboeking** van een boeking met btw uit een afgesloten kwartaal is altijd een correctie, ook die van een
  correctie zelf. Ze verbetert het kwartaal van de aangifte waarin de boeking is aangegeven. Stond die in een suppletie,
  of staat ze nog open, dan is dat het kwartaal waar de fout in zat. Een correctie en haar tegenboeking die samen open
  staan, heffen elkaar op.
- **Een factuur met een datum in een afgesloten kwartaal** wordt behandeld als een late factuur. Een creditfactuur is
  nooit een correctie.
- **Voorstellen van boekingsregels in een keer bevestigen** boekt geen correctie: zo'n transactie blijft staan met uitleg,
  en je boekt haar los.

### 2. Wat er per aangifte open staat

Bij elk afgesloten kwartaal toont het scherm Periodes de correcties die nog in geen aangifte of suppletie staan:

- de boekingen, met datum, omschrijving en het effect per rubriek;
- **per saldo**: het verschil in verschuldigde btw min het verschil in voorbelasting, in centen;
- wat ermee kan: "kan mee in de aangifte van Q3 2026" of "suppletie nodig, uiterlijk 12-03-2027";
- de knop **Suppletie maken**.

De uiterste datum is acht weken na de dag waarop de eerste open correctie is geboekt, en nooit later dan 31 december van
het vijfde jaar na het kwartaal. De tekst zegt erbij dat de termijn loopt vanaf de dag dat je de fout zag, als dat eerder
was. Het dashboard toont dezelfde melding.

### 3. Tot en met EUR 1.000: mee in de volgende aangifte

Bij het afsluiten van een kwartaal kijkt de app per eerder kwartaal naar **alle** correcties die daarop open staan.

- Is het saldo hooguit EUR 1.000 (ook precies EUR 1.000, te betalen of terug), dan **vraagt** de app of ze meegaan:
  "meenemen" of "niet meenemen", zonder voorkeuze. Zonder die keuze sluit het kwartaal niet af. Er is geen instelling
  voor: de vraag komt alleen als er correcties open staan, en dan wil je de bedragen zien.
- Kies je meenemen, dan gaan ze allemaal mee. De rubrieken van de aangifte zijn dan de boekingen van het kwartaal plus
  die correcties. Het scherm toont beide delen apart, zodat je ziet wat je invult.
- Kies je niet meenemen, dan blijven ze open staan. Je maakt er een suppletie van, of je neemt ze mee bij het volgende
  kwartaal.
- Is het saldo hoger dan EUR 1.000, dan is er geen keuze: er gaat geen mee. Het afsluiten gaat gewoon door en zegt dat er
  een suppletie nodig is.
- Correcties waarvan niets in een aangifte komt (alleen rubriek 3b, zie punt 5), telt de app zonder vraag als verwerkt.

**Voorbeeld.** Q1 2026 is aangegeven. In augustus vind je een bon van 12 februari: EUR 400 met EUR 84 btw. Q2 is ook al
afgesloten. De bon wordt geboekt op 12 februari, met btw-datum 1 juli, als correctie op Q1. Op Q1 staat dan EUR 84
voorbelasting open, per saldo EUR 84 terug. Bij het afsluiten van Q3 vraagt de app of de correcties op Q1 meegaan. Kies je
meenemen, dan komt die EUR 84 bij rubriek 5b van Q3.

### 4. Boven EUR 1.000: de suppletie

**Suppletie maken** toont wat je op het formulier invult:

- per rubriek het bedrag zoals het had moeten zijn, opnieuw afgerond op hele euro's (B9). De app rekent met de exacte
  bedragen van de aangifte, of van de laatste suppletie over dat kwartaal als die er is, plus alle open correcties. Een
  correctie die al in een latere aangifte is meegenomen, blijft daar en telt hier niet mee;
- het eindtotaal;
- "Totaalbedrag eerdere btw-aangifte over dit tijdvak": wat de aangifte opleverde, plus eerdere suppleties;
- het verschil: te betalen of terug.

**Suppletie afsluiten** legt die cijfers vast, net als bij een kwartaal. Het kan pas als de vorige aangifte over het
kwartaal een indieningsdatum heeft: de aangifte zelf, of de laatste suppletie. Het formulier vraagt wat eerder is
aangegeven, dus dat moet ook zijn ingediend. Een indieningsdatum kan niet in de toekomst liggen.

- er komt een aangifte van de soort suppletie bij, met de rubrieken, het eerdere bedrag en het verschil;
- **alle** open correcties op dat kwartaal worden aan de suppletie gekoppeld. Er blijft er geen open staan;
- een boeking haalt hun btw van Te betalen en Te vorderen btw en zet het verschil op Btw-afdracht. Ze krijgt de datum van
  de dag waarop je de suppletie afsluit, in een open periode. Valt er niets te boeken, dan komt er geen boeking;
- een afrondingsverschil gaat naar Afrondingsverschillen btw-aangifte. Bij een suppletie kan dat ook nadelig zijn, omdat
  een deel van het voordeel uit de eerste afronding vervalt. Het blijft onder EUR 8: per rubriek met btw minder dan een
  euro.

Daarna dien je de suppletie in en vul je de datum in, zoals bij een aangifte. Het scherm zegt:

- wacht met betalen tot de naheffingsaanslag er is;
- of je belastingrente kunt krijgen (niet binnen het jaar en niet tot en met 31 maart van het jaar erna);
- dat een brief aan het Central Liaison Office nodig is als 3b is veranderd;
- als er over dat kwartaal al een suppletie is ingediend: dat een wijziging daarvan met een bezwaar gaat, tenzij ze geen
  bedrag opleverde.

Sluit je het boekjaar af terwijl er een suppletie wacht, dan staat de btw van die correcties op de balans tot de suppletie
is afgesloten.

**Voorbeeld.** In Q1 2026 is aangegeven: 1a EUR 10.000 omzet en EUR 2.100 btw, 5b EUR 500, betaald EUR 1.600. In september
blijkt een levering van februari nooit gefactureerd: EUR 5.000 met EUR 1.050 btw. De factuur wordt een correctie op Q1 en
staat niet in de aangifte van Q3. De suppletie over Q1: 1a EUR 15.000 en EUR 3.150, 5a EUR 3.150, 5b EUR 500, eindtotaal
EUR 2.650, eerdere aangifte EUR 1.600, te betalen EUR 1.050. De boeking: Te betalen btw EUR 1.050 debet, Btw-afdracht
EUR 1.050 credit.

### 5. Rubriek 3b en de opgaaf ICP

Rubriek 3b van een correctie hoort altijd bij **het kwartaal waar de fout in zat**, ook als de rest van de correctie in
een latere aangifte meegaat.

- Het 3b-bedrag komt **niet** in een latere aangifte. Anders is 3b van dat kwartaal niet meer gelijk aan de opgaaf ICP van
  dat kwartaal.
- Staan er op een kwartaal alleen correcties met 3b open, dan komt er niets in een aangifte. Ze tellen bij het
  eerstvolgende afsluiten als verwerkt, zonder vraag.
- Bij het kwartaal toont Periodes wat er in de brief moet: 3b zoals aangegeven en 3b zoals het moet zijn. Dat laatste is
  3b van de aangifte plus **elke** 3b-correctie op dat kwartaal. Een suppletie over dat kwartaal gebruikt hetzelfde
  bedrag, zodat brief en formulier gelijk zijn.
- De ICP-lijst (B29) toont zulke correcties apart, als regels voor rubriek 2a: tijdvak, btw-id en bedrag met plus of min.
  Ze staan op de lijst van het kwartaal waarin de correctie is geboekt: dat is de volgende opgaaf.

### 6. Rapporten

Een correctie telt in een rapport op een van deze drie manieren:

- **meegenomen in een aangifte**: ze telt in het kwartaal van die aangifte;
- **in een suppletie**: ze telt in geen kwartaal en staat bij de suppletie;
- **nog open**: ze staat apart bij het kwartaal van haar btw-datum, met erbij of ze mee kan of op een suppletie wacht.
  Ze telt niet mee in het bedrag van het kwartaal zolang ze open staat.

Daarmee laat het btw-rapport over een afgesloten kwartaal precies de aangifte zien, ook nadat er een correctie op is
geboekt. Het dashboard, het jaaroverzicht en de ICP-lijst volgen dezelfde regel. Het jaaroverzicht zet suppleties op een
eigen regel. De auditfile verandert niet: een correctie staat erin op haar boekdatum.

Twee gevolgen van de btw-datum uit punt 1:

- Een rapport over een andere periode dan een kwartaal telt een meegenomen correctie op haar btw-datum als die in het
  kwartaal van de aangifte valt, en anders op de eerste dag van dat kwartaal.
- Boek je een correctie op 10 juli terwijl Q2 nog open is, dan haalt de afsluitpost van 30 juni haar btw al van de
  btw-rekeningen. Tussen die twee datums tonen Te betalen btw en Btw-afdracht samen het juiste bedrag, maar elk apart
  niet. Dat is nu al zo bij een verkoopfactuur die te laat is (B232).

### 7. Heropenen

Het script (B65-B68) houdt voor een kwartaal zijn voorwaarden: geen indieningsdatum, geen later kwartaal afgesloten,
boekjaar open. Erbij komt:

- **Een kwartaal waar een suppletie over is**, is niet te heropenen: de aangifte heeft dan een indieningsdatum.
- **Een suppletie** is te heropenen als ze geen indieningsdatum heeft, het boekjaar van haar boeking open is en er geen
  latere suppletie over hetzelfde kwartaal is. Dat er intussen een later kwartaal is afgesloten, houdt het niet tegen. Haar
  boeking wordt tegengeboekt en haar correcties staan weer open. Het script neemt altijd de laatste suppletie over het
  kwartaal (`--supplement 2026-Q1`); een heropende suppletie houdt haar nummer.
- **Een kwartaal dat correcties heeft meegenomen**: die correcties staan na het heropenen weer open.
- **Een kwartaal met correcties erop**: een correctie hoort bij het kwartaal, niet bij die ene afsluiting. Zolang het
  kwartaal open is, telt ze nergens mee. Na het opnieuw afsluiten staat ze open op de nieuwe aangifte, met dezelfde grens.
  Het script noemt ze vooraf, met de volgorde voor wie ze in de aangifte van het kwartaal zelf wil: eerst tegenboeken
  terwijl het kwartaal nog dicht is, dan heropenen, dan het stuk opnieuw boeken.

## Wat blijft zoals het is

- Het slot op een afgesloten btw-kwartaal en op een afgesloten boekjaar, in de database.
- De boekdatums die de app kiest bij een late factuur (B232), een tegenboeking (B242) en een bankboeking (B28).
- Het afsluiten van een kwartaal: de volgorde, wat het tegenhoudt, de afronding (B9), de indieningsdatum.
- Boekingen van voor deze wijziging. Geen ervan wordt een correctie. Wie een suppletie eerder zonder btw-codes op
  Btw-afdracht heeft geboekt (B78), hoeft niets te doen.

## Technisch

### Database (migraties 0042 tot en met 0046)

```
vat_returns
  + kind                 'return' of 'supplement', standaard 'return'
  + supplement_no        alleen bij een suppletie: het volgnummer binnen het kwartaal, door de database gezet
  + prior_payable_cents  alleen bij een suppletie: wat eerder over het tijdvak is aangegeven
  payable_cents          bij een suppletie: het verschil, te betalen of terug
  de unieke index op (administration_id, period_start) geldt alleen voor kind = 'return'

vat_corrections          nieuw, met administration_id, RLS-policy en isolatietest
  administration_id
  entry_id                    de journaalpost die corrigeert (sleutel, samen met administration_id)
  period_start                het begin van het kwartaal dat ze verbetert
  rubric_3b_period_start      het kwartaal waarvan rubriek 3b verandert; leeg zonder 3b-regels. Wijkt alleen af bij de
                              tegenboeking van een correctie die al in een latere aangifte is meegenomen
  declared_in_vat_return_id   de aangifte of suppletie waarin ze is verwerkt; leeg zolang ze open staat
  created_xact

manual_entries
  + corrects_period_start     het kwartaal dat een memoriaalconcept verbetert; bij het definitief maken moet de
                              correctierij ermee kloppen (0043)
```

De database controleert bij commit:

1. **Een correctierij** ontstaat alleen in de transactie die de journaalpost maakt. De post heeft minstens een regel met
   een btw-rubriek en geen regel op een btw-rekening zonder rubriek. Van het kwartaal dat ze verbetert bestaat een
   afgesloten aangifte (soort 'return', niet heropend). De btw-datum van de post ligt in het eerste kwartaal zonder
   aangifte.
2. **Een tegenboeking** van een post met een correctierij, of van een post met btw waarvan de btw-datum in een kwartaal
   met een afgesloten aangifte ligt, heeft zelf een correctierij, met het kwartaal en het 3b-kwartaal die uit de
   tegengeboekte post volgen (0045).
3. **`declared_in_vat_return_id`** wordt een keer gezet, alleen naar een aangifte of suppletie uit dezelfde transactie.
   Leegmaken kan alleen de eigenaarsrol, bij heropenen, en een heropende aangifte of suppletie heeft geen correcties meer.
   Andere kolommen veranderen nooit, en de app-rol kan geen rij verwijderen.
4. **Een gewone aangifte** bevat de posten zonder correctierij met een btw-datum in haar kwartaal, plus de correcties die
   aan haar zijn gekoppeld. Btw-overboekingen (B38) blijven erbuiten, zoals nu. Voor die verzameling en de afsluitpost
   samen staan Te betalen en Te vorderen btw op nul.
5. **Alles of niets.** Per eerder kwartaal koppelt een gewone aangifte alle correcties die daarop open staan, of geen.
   Alle kan alleen als hun saldo hooguit 100.000 cent is, gemeten op alle btw in een rubriek (0046).
6. **Een suppletie** heeft geen slot en minstens een correctie. Ze koppelt alle open correcties op haar kwartaal, zodat er
   daarna geen open staat. `prior_payable_cents` is het bedrag van de aangifte van dat kwartaal plus de eerdere suppleties
   die niet zijn heropend. Haar boeking zet precies het verschil op Btw-afdracht, heeft een afrondingsregel onder EUR 8,
   en heeft als btw-datum het einde van het kwartaal, zodat ze nooit in een open kwartaal meetelt. Voor haar correcties
   en die boeking samen staan de btw-rekeningen op nul. De vorige aangifte of suppletie over het kwartaal heeft een
   indieningsdatum (0044). Haar boeking heeft geen regel met een btw-rubriek (0046).
7. **Heropenen.** Een aangifte met een suppletie die niet is heropend, is niet te heropenen. Een suppletie alleen zonder
   indieningsdatum, met het boekjaar van haar boeking open en zonder latere suppletie over hetzelfde kwartaal.

`app.check_journal_entry` verandert niet: de boeking van een suppletie hoort bij een aangifte en valt daarmee onder
dezelfde uitzondering als een afsluitpost. `app.check_vat_return`, `app.check_vat_return_change` en
`app.check_closing_reversed` krijgen een tak voor de suppletie: die heeft geen slot, haar boeking staat niet op de laatste
dag van het kwartaal, en de nulstand geldt voor de verzameling uit punt 6 in plaats van voor de btw-datum.

De rechten van de app-rol komen in `src/db/app-privileges.ts`: `vat_corrections` krijgt INSERT, SELECT en UPDATE zonder
DELETE, net als `vat_returns`, met een trigger die alleen de ene kolom vrijgeeft. De tabel komt ook in de lijst van
`scripts/delete-administration.ts` en in de geschiedenis van wijzigingen.

### Rekenwerk in `src/core` (pure functies, test eerst)

- `correctionVatDate(date, firstOpenQuarter)`: de btw-datum uit punt 1.
- `correctionVerdict(lines)`: het saldo per verbeterd kwartaal en de uitkomst: mag mee in de volgende aangifte, suppletie
  nodig, of niets voor een aangifte.
- `supplementDueDate(firstBookedOn)` en `correctableThrough(periodEnd)`: acht weken, en vijf jaar na het jaar.
- `buildVatClosing` krijgt de correcties die meegaan en geeft per rubriek twee delen terug: het kwartaal en de correcties.
  Regels in 3b van een correctie blijven buiten de rubrieken.
- `buildVatSupplement({ base, priorPayableCents, corrections, rubric3bCents, accounts })`: de rubrieken zoals ze hadden
  moeten zijn, het verschil, het afrondingsverschil en de boeking. Rekent met exacte bedragen en weigert een regel op een
  btw-rekening zonder rubriek, zoals `buildVatClosing`.
- `rubric3bOfQuarter(filed, corrections)` en `icpCorrections(lines)`: het bedrag voor de brief en de regels voor 2a.
- `vatReport` en `icpList` krijgen per regel mee hoe ze telt (punt 6), in plaats van zelf op btw-datum te filteren.

### Services, schermen en MCP

- `src/services/vat-corrections.ts`: de open correcties per kwartaal, met uitkomst en uiterste datum.
- `closeVatQuarter` krijgt per eerder kwartaal de keuze mee, weigert zonder keuze, en koppelt wat meegaat.
  `closeVatSupplement` is nieuw. `setVatReturnFiledOn` werkt ook voor een suppletie.
- Inkoop boeken en tegenboeken, memoriaal, bank boeken en een factuur definitief maken krijgen de bevestiging en maken de
  correctierij.
- Alles wat nu een aangifte zoekt op het begin van haar kwartaal, kiest uitdrukkelijk de soort 'return': `getVatQuarter`,
  `listVatReturns`, `closeVatQuarter`, het heropenen, de periodestatus en de geschiedenis van heropeningen.
- Het btw-rapport, de ICP-lijst, het dashboard en het jaaroverzicht lezen volgens punt 6. De waarschuwing bij meer dan
  EUR 1.000 btw uit memoriaalboekingen (B41) laat correcties die zijn aangemerkt weg.
- `scripts/reopen.ts` krijgt de suppletie erbij.
- Schermen: Periodes (open correcties, 3b voor de brief, Suppletie maken en afsluiten), het btw-rapport, en de bevestiging
  in de vijf boekschermen.
- MCP: `get_vat_quarter` en `get_vat_report` geven de correcties en suppleties terug, ook de cijfers van een suppletie die
  nog niet is afgesloten. De tools die boeken krijgen de parameter voor de bevestiging. Een suppletie afsluiten kan niet
  via MCP, net als een periode afsluiten (SPEC.md punt 12). Er komt geen nieuwe tool bij.

### Tests

- `src/core`: de grens (EUR 999,99, 1.000,00 en 1.000,01, te betalen en terug, verschuldigd en voorbelasting door elkaar),
  de twee voorbeelden hierboven, de btw-datum in de drie gevallen, de afronding van een suppletie in beide richtingen, een
  tweede suppletie (EUR 1.600, dan EUR 1.050 erbij, dan EUR 1.200 erbij geeft EUR 1.200), 3b.
- Database: elke controle hierboven gaat af. In het bijzonder: twee correcties van EUR 900 op hetzelfde kwartaal gaan niet
  een voor een mee; een suppletie die er een laat liggen wordt geweigerd; een tegenboeking van een correctie zonder
  correctierij wordt geweigerd; een correctie telt nooit twee keer; een andere administratie ziet niets.
- Services en MCP: elk van de vijf manieren om een correctie te boeken, met en zonder bevestiging; afsluiten met kleine
  correcties (meenemen, niet meenemen, zonder keuze) en met grote; groot en daarna een tegenpost die het saldo onder de
  grens brengt; een correctie met alleen 3b, daarna
  een suppletie over hetzelfde kwartaal (3b op het formulier is gelijk aan de brief); een verlegde inkoop als correctie;
  heropenen in de vier gevallen van punt 7.
- E2e: een vergeten bon die meegaat in de volgende aangifte, en een vergeten factuur met een suppletie.

## Wat het niet doet

- **Indienen.** Ook de brief over 3b en een bezwaar schrijf je zelf, en de app houdt niet bij of de brief is verstuurd.
- **Een suppletie over een heel jaar.** De Belastingdienst staat dat toe, maar per kwartaal kan altijd.
- **Een aangifte die niet in Daelder is afgesloten**: een geïmporteerd jaar of een kwartaal van voor de start.
- **Een bon uit een afgesloten boekjaar als inkoopstuk.** Dat gaat met een memoriaalboeking in het open jaar die het
  kwartaal van toen verbetert, met de bon erbij (B238), of na het heropenen van het jaar.
- **Aangifte per maand of per jaar.** Daelder kent alleen kwartalen.
- **De twee gevallen waarin de Belastingdienst een brief wil in plaats van een suppletie**: een verwerving uit een ander
  EU-land die in twee landen is aangegeven, en de jaarglobalisatie van de margeregeling. De app noemt ze bij de suppletie.
- **Belastingrente en boete uitrekenen.**
- **Raden of een memoriaalboeking een correctie is.** Kies je geen kwartaal, dan telt ze gewoon in haar eigen kwartaal. De
  bestaande waarschuwing bij meer dan EUR 1.000 btw uit memoriaalboekingen blijft en wijst op de keuze.

## Overwogen en afgewezen

- **Het btw-slot laten vervallen, of er een uitzondering op maken, zodat een correctie de btw-datum van het oude kwartaal
  krijgt.** Afgewezen: het slot is de sterkste zekerheid die de app heeft, en het vangt ook een tikfout in een datum af.
  Elk rapport dat op btw-datum leest, zou een afgesloten kwartaal ineens anders tonen dan de aangifte. En de gebruiker zou
  met de datum kunnen kiezen in welke aangifte een correctie valt.
- **Elke boeking aan een aangifte koppelen**, niet alleen de correcties. Dat vraagt een rij voor elke bestaande boeking en
  levert niets op wat het slot nu al garandeert: een gewone boeking zit in de aangifte van haar btw-datum.
- **De suppletie uitrekenen als verschil tussen de opgeslagen aangifte en de boeken van nu.** Dat zegt niet welke
  boekingen het verschil maken, en het kan niet uitdrukken dat een klein bedrag al in een latere aangifte is meegenomen.
- **Een vlag "na indiening" op de boeking.** Zegt dat een boeking te laat kwam, niet in welke aangifte ze daarna is
  verwerkt. Bij een tweede correctie op hetzelfde kwartaal is dan niet te zien wat al is aangegeven.
- **Koppelen per journaalregel.** Verlegde btw heeft een grondslag, een btw-regel en een aftrekregel die samen in een
  aangifte horen. Per regel koppelen kan die uit elkaar trekken.
- **Een kolom op de journaalpost.** Een journaalpost verandert nooit, en in welke aangifte een correctie komt, staat pas
  later vast.
- **Een tegenboeking altijd laten tellen op het kwartaal van de eerste fout.** Is een correctie al in een latere aangifte
  meegenomen en blijkt ze fout, dan was die latere aangifte te hoog, niet de eerste. Een suppletie over het eerste
  kwartaal zou dan cijfers tonen die daar nooit hoorden.
- **De huidige weg houden** (zonder btw-codes op Btw-afdracht, zelf rekenen). Dat de gebruiker de juiste van twee
  boekwijzen kiest, is precies wat misgaat.

## Keuzes

1. **Kleine correcties gaan niet vanzelf mee.** De app vraagt het bij het afsluiten, per kwartaal. Een instelling is er
   niet.
2. **Geen suppletie over een heel jaar.** Ze vraagt dat alle vier kwartalen dicht zijn, telt de grens anders en rondt het
   jaar opnieuw af. Per kwartaal is altijd goed.
3. **Een correctie boeken kan via MCP**, met een uitdrukkelijke parameter. Een suppletie afsluiten niet.

## Open vragen

- **De grens van EUR 1.000 over de tijd.** Staat er EUR 600 open, gaat die mee in de volgende aangifte, en komt er daarna
  EUR 700 bij op hetzelfde kwartaal, dan kan ook die mee. Samen is dat EUR 1.300. De Belastingdienst zegt niet of dat mag.
  De app telt wat er open staat op het moment van afsluiten. Dat is O34 in beslissingen.md.
- **Een factuur die te laat binnenkomt.** Een factuur van 30 maart met EUR 1.050 btw die je pas krijgt nadat Q1 is
  afgesloten, wordt een correctie op Q1 en vraagt dus een suppletie. De Belastingdienst zegt dat de factuurdatum het
  tijdvak bepaalt, maar ook dat je aftrekt "op basis van de facturen die u in een aangiftetijdvak hebt ontvangen". Het
  voorstel volgt de factuurdatum, zoals de app nu al doet. Tot en met EUR 1.000 maakt het geen verschil.
- **Een kleine correctie na een suppletie over hetzelfde kwartaal.** Ze gaat mee in de volgende aangifte, volgens de
  hoofdregel. De toelichting stuurt een wijziging van een ingediende suppletie naar een bezwaar. De app noemt beide.
- **Mag een suppletie onder de grens?** De toelichting zegt "hoeft niet". Het voorstel staat het toe.
- **Het begin van de acht weken.** De wet telt vanaf de dag dat je de fout zag. De app weet alleen wanneer de correctie is
  geboekt.
- **Na de vijf jaar.** Een correctie uit het laatste kwartaal van het vijfde jaar gaat pas mee in de aangifte van januari
  daarna. Of dat nog op tijd is, zegt de Belastingdienst niet. De app waarschuwt en weigert niet. Dat is O37.

De bron van B21 en B78 in beslissingen.md verwijst naar een toelichting die is vervangen. De nieuwe link staat in de
tabel hierboven en komt bij het bouwen in de bronnenlijst.
