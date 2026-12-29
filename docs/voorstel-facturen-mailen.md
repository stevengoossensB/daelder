# Voorstel: facturen mailen

Status: **akkoord** (29-12-2026). Fase 22, hoort bij issue 45. Deel 1 is gebouwd, deel 2 nog niet. Wat er bij het bouwen anders is geworden staat in PLAN.md, fase 22.

## Kort

- Bij een definitieve factuur of creditfactuur komt de knop **Mailen**. Je ziet eerst de hele mail, past aan wat je wilt en verstuurt hem dan zelf.
- De app verstuurt **nooit iets vanzelf**, ook niet bij het definitief maken.
- Bij de factuur staat wat er wanneer naar wie is gemaild, en of dat lukte.
- Daarna komt de **herinnering**, ook met de hand.
- Zonder mailserver in `.env` verandert er niets.

Het wordt in twee delen gebouwd, elk een eigen pull request: eerst facturen mailen, dan herinneringen.

## Deel 1: een factuur mailen

**Het scherm**

```
Factuur 2026-0042 mailen

Van          Mijn Bedrijf <facturen@example.nl>
Antwoord aan info@mijnbedrijf.example
Bijlage      factuur-2026-0042.pdf

Aan          [ administratie@klant.example        ]
Onderwerp    [ Factuur 2026-0042 van Mijn Bedrijf ]
Tekst        [ Beste J. Jansen,                   ]
             [ In de bijlage vind je factuur ...  ]

[ Versturen ]  Annuleren
```

- **Aan** komt uit het contact. Eén adres per mail. Heeft het contact nog geen adres, dan kun je het ingevulde adres meteen daar bewaren.
- **De tekst** is al ingevuld. Wat je ziet, krijgt de klant.
- **De bijlage** is de pdf die bij de factuur is opgeslagen. Opnieuw mailen stuurt hetzelfde bestand, dus nooit een tweede factuur.
- **Is de factuur al gemaild,** dan staat er wanneer en naar wie. Opnieuw versturen kan.
- **Antwoorden** gaan naar het e-mailadres uit de bedrijfsgegevens. Staat dat er niet, dan vraagt de app er eerst om. Anders komt een antwoord van
  een klant bij de beheerder van de server terecht.
- Een geïmporteerde factuur heeft geen pdf van Daelder en is niet te mailen.

**Eigen teksten**

- Een nieuwe pagina bij Instellingen: per soort mail een onderwerp en een tekst, in het Nederlands en het Engels, met "Standaardtekst terugzetten".
- De mail volgt de taal van de factuur.
- Dezelfde invulvelden als op de factuur, plus `{totaal}`, `{openstaand}`, `{iban}` en `{bedrijfsnaam}`. Een tekst met een onbekend invulveld is niet
  te bewaren.
- Gewone tekst, zonder eigen opmaak, meetpixels of links van de app.
- Op deze pagina staat ook dat de klant akkoord moet zijn met digitale facturen. De app houdt dat niet per klant bij.

**Wat de app onthoudt**

Bij de factuur: soort, adres, onderwerp, tekst, bijlage, wie, wanneer en de uitkomst. Deze regels zijn niet te wijzigen of te wissen.

| Uitkomst | Betekenis |
|---|---|
| Verstuurd | De mailserver heeft de mail aangenomen. Dat is niet hetzelfde als bezorgd. |
| Mislukt | De mail is zeker niet weg. Je kunt het opnieuw proberen. |
| Onbekend | De verbinding viel weg nadat de mail was aangeboden. De app probeert het niet zelf opnieuw, want dan kan de klant hem dubbel krijgen. |

Een mail die later alsnog terugkomt, bijvoorbeeld omdat het adres niet bestaat, ziet de app niet. Die melding gaat naar het afzenderadres van de
installatie. Het scherm zegt daarom "verstuurd" en nooit "bezorgd".

## Deel 2: een herinnering

- De knop **Herinnering mailen** komt bij een factuur waarvan de vervaldatum voorbij is en waarop nog iets openstaat. Een overzicht toont al die facturen,
  met de laatste herinnering erbij. Je verstuurt ze één voor één.
- De app kent een betaling pas als het bankbestand is geïmporteerd. Daarom staat er tot welke datum de bank is bijgewerkt en hoeveel transacties nog niet
  zijn verwerkt. Vlak voor het versturen controleert de app het openstaande bedrag nog een keer.
- Eén tekst voor herinneringen, die je per keer kunt aanpassen. De tekst vraagt alleen om het openstaande bedrag, zonder incassokosten of rente.
- Bij een geïmporteerde factuur kan een herinnering wel, zonder bijlage. Het scherm zegt dat.

## Instellen op de server

| In `.env` | Werking |
|---|---|
| `SMTP_URL`, `MAIL_FROM` | Bestaan al, voor inloggen en uitnodigingen. Zonder de regels hieronder gaan facturen hier ook langs. |
| `INVOICE_SMTP_URL`, `INVOICE_MAIL_FROM` | Nieuw, optioneel, samen in te vullen. Een eigen mailserver en afzender voor facturen. |
| `INVOICE_MAILS_PER_DAY` | Nieuw, standaard 50 per administratie per 24 uur. `0` zet facturen mailen uit. |

Waarom een aparte afzender kan:
- Komen er veel factuurmails terug, dan mag dat de mails met inlogcodes niet raken.
- Wie alleen passkeys wil gebruiken, kan zo toch facturen mailen. `SMTP_URL` zet namelijk ook wachtwoorden en herstel via de mail aan.

De daglimiet telt in de database, dus een herstart zet hem niet terug. Hij beperkt de schade als iemand een account misbruikt voor spam. Versturen gaat,
net als nu, nooit zonder TLS.

## Rechten en MCP

- Mailen mag wie ook facturen definitief maakt: de rollen Volledig en Eigenaar. De teksten wijzigt alleen de eigenaar.
- Op alleen-lezen kan er niets worden gemaild. Bekijken wat er is gemaild kan wel.
- **Versturen gaat niet via MCP,** net als definitief maken: een mail aan een klant is niet terug te halen. Wat er is gemaild staat wel in
  `get_sales_invoice`. SPEC.md punt 12 krijgt deze uitzondering.

## Wat de regels zeggen

| Regel | Bron | Gevolg |
|---|---|---|
| Een digitale factuur mag alleen als de afnemer dat aanvaardt. | [Wet OB art. 35b lid 1](https://wetten.overheid.nl/BWBR0002629/2026-01-01/0/HoofdstukVI/Afdeling4/Artikel35b); [Facturen maken](https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/administratie_bijhouden/facturen_maken/facturen_maken) | De app zegt het bij de instellingen. Er is geen vorm voorgeschreven gevonden, dus geen verplicht vinkje. |
| De ondernemer waarborgt herkomst, inhoud en leesbaarheid, en bepaalt zelf hoe. | Wet OB art. 35b lid 2 | Altijd dezelfde opgeslagen pdf, en vastleggen wat is verstuurd. |
| Een consument is incassokosten pas verschuldigd na een aanmaning die de gevolgen en het bedrag noemt, met een termijn van veertien dagen vanaf de dag erna. | [BW 6:96 lid 6](https://wetten.overheid.nl/jci1.3:c:BWBR0005289&boek=6&titeldeel=1&afdeling=10&artikel=96) | De app rekent geen kosten en noemt een herinnering geen aanmaning. |

Open vraag: hoe lang de tekst en het adres van een mail bewaard mogen of moeten blijven. Tot dat is uitgezocht, blijven ze staan zolang de administratie
bestaat.

## Wat we nu niet doen

- Automatisch versturen, ook geen automatische herinneringen.
- Een betaalbevestiging.
- Een eerste, tweede en laatste herinnering met elk een eigen tekst.
- Meer ontvangers, een kopie of eigen bijlagen.
- Sendmail, eigen opmaak in HTML en een mailserver per administratie.
- De instellingen opnieuw indelen. Een eigen pagina voor de mailteksten is genoeg.

## Techniek

- `src/lib/mail.ts` blijft de enige plek die verstuurt. Erbij komen een bijlage, een naam bij de afzender, een antwoordadres en de drie uitkomsten.
- De teksten, de invulvelden en de vraag of een mail past bij een factuur zijn pure functies in `src/core`, met de test eerst. De invulvelden bouwen voort op
  `invoice-text.ts`.
- Twee tabellen, `invoice_emails` en `invoice_email_texts`, met RLS, rechten, isolatietest, export en verwijderen van een administratie.
- **Tegen dubbel versturen:** eerst wordt de mail bewaard als "wordt verstuurd", dan buiten de transactie verstuurd, dan krijgt hij eenmalig zijn uitkomst.
  Een unieke index laat per factuur één mail tegelijk toe. Blijft hij langer dan 10 minuten op "wordt verstuurd" staan, dan geldt hij als onbekend.
- Adres en tekst komen nooit in een log. Het activiteitenlogboek noemt alleen dat er is gemaild.
- Migratie 0031 en de beslissingen vanaf B198 zijn toegezegd aan issue 36. Deze fase neemt nummers daarna; wie het laatst wordt gemerged, past de zijne aan.
- Teksten die niet meer kloppen gaan mee: PLAN.md paragraaf 1 punt 8, "Mail instellen" in `docs/deploy.md`, en `install.sh`, waar nog staat dat Daelder nooit
  mail verstuurt.

De manier van vastleggen (bewaren, versturen, eenmalige uitkomst) en de controle vlak voor het versturen komen uit het voorstel en de branch van dsbaars.
Anders dan daar: teksten in twee talen, een aparte afzender, een limiet in de database en minder soorten mail.

## Klaar als ook dit getest is

- Twee keer klikken, of twee tabbladen, geeft één mail.
- Een server zonder TLS of met een ongeldig certificaat geeft "mislukt", en er gaat niets onversleuteld weg.
- Een verbinding die wegvalt na het aanbieden geeft "onbekend", en de app verstuurt niet zelf opnieuw.
- Een regeleinde in een naam of onderwerp voegt geen kop of ontvanger toe.
- De limiet houdt stand bij mails die tegelijk worden verstuurd, en na een herstart.
- Een andere administratie ziet niets van de mails en teksten.
- Een betaling die binnenkomt terwijl het scherm van de herinnering openstaat, houdt de herinnering tegen.
- Met alleen `INVOICE_SMTP_URL` blijven wachtwoorden en herstel via de mail uit.
