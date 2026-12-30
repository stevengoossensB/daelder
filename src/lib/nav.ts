import { type AppIcon, BankIcon, ContactsIcon, DashboardIcon, JournalIcon, LedgerIcon, ProductsIcon, PurchaseIcon, ReportsIcon, SalesIcon, SettingsIcon } from '@/components/icons';
import { type BookkeepingCountry } from '@/core/countries';

import type { ResultWords } from '@/core/legal-form-profiles';
import type { VatPeriod } from '@/core/vat-period';

export interface NavItem {
  href: string;
  title: string;
  icon: AppIcon;
  /** Which work count (see getWorkCounts) is shown behind the title. */
  count?: 'bank' | 'purchases';
}

export const NAV_GROUPS: NavItem[][] = [
  [{ href: '/', title: 'Dashboard', icon: DashboardIcon }],
  [
    { href: '/bank', title: 'Bank', icon: BankIcon, count: 'bank' },
    { href: '/inkoop', title: 'Inkoop', icon: PurchaseIcon, count: 'purchases' },
    { href: '/verkoop', title: 'Verkoop', icon: SalesIcon },
  ],
  [
    { href: '/contacten', title: 'Contacten', icon: ContactsIcon },
    { href: '/producten', title: 'Producten', icon: ProductsIcon },
  ],
  [
    { href: '/rapporten', title: 'Rapporten', icon: ReportsIcon },
    { href: '/memoriaal', title: 'Memoriaal', icon: JournalIcon },
    { href: '/grootboek', title: 'Grootboek', icon: LedgerIcon },
  ],
];

export const SETTINGS_ITEM: NavItem = { href: '/instellingen', title: 'Instellingen', icon: SettingsIcon };

/** The reports, shown in the menu below Rapporten and as the list on the overview page. */
export const REPORT_LINKS = [
  { href: '/rapporten/btw', title: 'Btw-overzicht', text: 'Per kwartaal of jaar, per rubriek van de aangifte, met drill-down naar de boekingsregels en de ICP-lijst.' },
  { href: '/rapporten/winst-verlies', title: 'Winst en verlies', text: 'Omzet en kosten per rekening over een periode.' },
  { href: '/rapporten/budget', title: 'Budget', text: 'Je plan per rekening en per maand, naast wat er geboekt is.' },
  { href: '/rapporten/balans', title: 'Balans', text: 'Activa, schulden en eigen vermogen op een datum.' },
  { href: '/rapporten/openstaande-posten', title: 'Openstaande posten', text: 'Debiteuren en crediteuren met het aantal dagen te laat.' },
  { href: '/rapporten/kasprognose', title: 'Kasprognose', text: 'Wat er de komende weken op de bank komt en eraf gaat, voor zover bekend.' },
  { href: '/rapporten/grootboekkaart', title: 'Grootboekkaart', text: 'Alle boekingen op een rekening met lopend saldo.' },
  { href: '/rapporten/journaal', title: 'Journaal', text: 'Doorzoekbaar overzicht van alle journaalposten met hun regels.' },
  { href: '/rapporten/kolommenbalans', title: 'Kolommenbalans', text: 'Beginsaldo, debet, credit en eindsaldo per rekening.' },
  { href: '/rapporten/periodes', title: 'Periodes', text: 'Status per kwartaal: open, btw afgesloten of jaar afgesloten.' },
  { href: '/rapporten/jaarcontrole', title: 'Jaarcontrole', text: 'Wat er voor een volledig boekjaar nog ontbreekt of niet klopt, per stap.' },
  { href: '/rapporten/zonder-bon', title: 'Betalingen zonder bon', text: 'Betalingen die als kost zijn geboekt zonder bon of factuur, om die op te vragen of toe te voegen.' },
  { href: '/rapporten/export', title: 'Export', text: 'Alle tabellen als CSV, alle documenten als zip en het jaaroverzicht als pdf.' },
];

/** Where a Belgian administration has another report or another description; the rest is the same. */
const BELGIAN_REPORT_TEXTS: Record<string, string> = {
  '/rapporten/btw': 'Per kwartaal, maand of jaar, per rooster van de aangifte, met drill-down naar de boekingsregels en de intracommunautaire opgave.',
  '/rapporten/periodes': 'Status per btw-periode: open, btw afgesloten of jaar afgesloten, met de bestanden voor Intervat.',
};
const CLIENT_LISTING_LINK = { href: '/rapporten/klantenlisting', title: 'Klantenlisting', text: 'Omzet en btw per Belgische btw-plichtige klant over een jaar, met het bestand voor Intervat.' };

const YEAR_END_LINK = { href: '/rapporten/jaareinde', title: 'Jaareinde', text: 'Afschrijvingen en andere boekingen en bestanden bij het einde van een boekjaar.' };

/** The pages below Jaareinde, only for a Belgian administration. */
export const YEAR_END_LINKS = [
  { href: '/rapporten/jaareinde/vorige-jaarrekening', title: 'Vorige jaarrekening', text: 'Lees de jaarrekening in die vorig jaar bij de Nationale Bank is neergelegd, als beginbalans en ter vergelijking.' },
  { href: '/rapporten/jaareinde/omzet-btw', title: 'Omzet en btw-aangiften', text: 'De omzet van het jaar in de boeken naast die in de btw-aangiften, met de uitleg van het verschil.' },
  { href: '/rapporten/jaareinde/jaarrekening', title: 'Jaarrekening', text: 'De jaarrekening voor de Nationale Bank: nakijken, aanvullen en het bestand maken om neer te leggen.' },
  { href: '/rapporten/jaareinde/activa', title: 'Activaregister', text: 'Investeringen met hun afschrijvingsschema, de jaarlijkse afschrijving en verkoop of buitengebruikstelling.' },
  { href: '/rapporten/jaareinde/wagens', title: 'Wagenregister', text: 'Auto’s van de vennootschap, hun kosten en welk deel daarvan aftrekbaar is volgens de CO2-uitstoot.' },
  { href: '/rapporten/jaareinde/vennootschapsbelasting', title: 'Vennootschapsbelasting', text: 'Van het resultaat naar de belasting, met de codes voor BizTax en de investeringsaftrek.' },
  { href: '/rapporten/jaareinde/advies', title: 'Fiscaal advies', text: 'Wat je voor het einde van het jaar nog kan beslissen, naast de cijfers waar het over gaat.' },
  { href: '/rapporten/jaareinde/fiches', title: 'Fiches 281.50', text: 'Erelonen en commissies per begunstigde, en wie een fiche nodig heeft.' },
  { href: '/rapporten/jaareinde/belastingparadijzen', title: 'Betalingen naar belastingparadijzen', text: 'Of het formulier 275F nodig is, met de betalingen per begunstigde.' },
  { href: '/rapporten/jaareinde/dividend', title: 'Dividend', text: 'Het resultaat verdelen, met de uitkeringstesten, de roerende voorheffing en ontwerpen van verslag en notulen.' },
  { href: '/rapporten/jaareinde/leningen', title: 'Leningen', text: 'Leningen met hun aflossingsplan, wat binnen het jaar vervalt en de rente die nog bij het jaar hoort.' },
  { href: '/rapporten/jaareinde/rekening-courant', title: 'Rente op de rekening-courant', text: 'De rente tussen de vennootschap en de bestuurder over het jaar, met het voordeel van alle aard en de roerende voorheffing.' },
  { href: '/rapporten/jaareinde/lonen', title: 'Lonen', text: 'De totalen van het sociaal secretariaat naast de boeken en de betalingen.' },
  { href: '/rapporten/jaareinde/valuta', title: 'Vreemde valuta', text: 'Bankrekeningen en leningen in een andere munt, met koersverschillen en de waardering aan het einde van het jaar.' },
  { href: '/rapporten/jaareinde/eigen-ondernemingen', title: 'Tussen eigen ondernemingen', text: 'Facturen, betalingen en saldi van twee eigen administraties naast elkaar.' },
  { href: '/rapporten/jaareinde/steekproef', title: 'Steekproef inkoop', text: 'Laat AI enkele geboekte stukken opnieuw lezen en bekijk wat afwijkt van de boeking.' },
  { href: '/rapporten/jaareinde/overlopend', title: 'Over twee jaren', text: 'Kosten en opbrengsten die deels bij het volgende of het vorige jaar horen.' },
];

const PARTNER_REPORT = { href: '/rapporten/vennoten', title: 'Kapitaal per vennoot', text: 'Begin, stortingen, opnamen, winstaandeel en eind van elke vennoot.' };


/**
 * The reports of an administration; without VAT returns there is no VAT report and there are no quarters to close.
 * Only a vof or maatschap has the capital per partner. `result` names the report of income and costs for the legal form.
 */
export function reportLinks(vatPeriod: VatPeriod, country: BookkeepingCountry = 'NL', hasPartners = false, result?: Pick<ResultWords, 'title' | 'summary'>): typeof REPORT_LINKS {
  if (country === 'BE') {
    return REPORT_LINKS.flatMap((r) => {
      const link = { ...r, text: BELGIAN_REPORT_TEXTS[r.href] ?? r.text };
      return r.href === '/rapporten/btw' ? [link, CLIENT_LISTING_LINK] : r.href === '/rapporten/periodes' ? [link, YEAR_END_LINK] : [link];
    });
  }
  const named = result ? REPORT_LINKS.map((r) => (r.href === '/rapporten/winst-verlies' ? { ...r, title: result.title, text: result.summary } : r)) : REPORT_LINKS;
  const links = hasPartners ? named.flatMap((r) => (r.href === '/rapporten/balans' ? [r, PARTNER_REPORT] : [r])) : named;
  if (vatPeriod !== 'none') return links;
  return links.filter((r) => r.href !== '/rapporten/btw').map((r) => (r.href === '/rapporten/periodes' ? { ...r, text: 'Status per boekjaar: open of afgesloten.' } : r));
}

export function isActive(item: Pick<NavItem, 'href'>, pathname: string): boolean {
  return item.href === '/' ? pathname === '/' : pathname === item.href || pathname.startsWith(`${item.href}/`);
}
