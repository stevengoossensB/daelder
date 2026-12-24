import { type AppIcon, BankIcon, ContactsIcon, DashboardIcon, JournalIcon, LedgerIcon, ProductsIcon, PurchaseIcon, ReportsIcon, SalesIcon, SettingsIcon } from '@/components/icons';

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
  { href: '/rapporten/btw', title: 'Btw-overzicht', text: 'Per kwartaal, maand of jaar, per rooster van de aangifte, met drill-down naar de boekingsregels en de intracommunautaire opgave.' },
  { href: '/rapporten/klantenlisting', title: 'Klantenlisting', text: 'Omzet en btw per Belgische btw-plichtige klant over een jaar, met het bestand voor Intervat.' },
  { href: '/rapporten/winst-verlies', title: 'Winst en verlies', text: 'Omzet en kosten per rekening over een periode.' },
  { href: '/rapporten/balans', title: 'Balans', text: 'Activa, schulden en eigen vermogen op een datum.' },
  { href: '/rapporten/openstaande-posten', title: 'Openstaande posten', text: 'Debiteuren en crediteuren met het aantal dagen te laat.' },
  { href: '/rapporten/grootboekkaart', title: 'Grootboekkaart', text: 'Alle boekingen op een rekening met lopend saldo.' },
  { href: '/rapporten/journaal', title: 'Journaal', text: 'Doorzoekbaar overzicht van alle journaalposten met hun regels.' },
  { href: '/rapporten/kolommenbalans', title: 'Kolommenbalans', text: 'Beginsaldo, debet, credit en eindsaldo per rekening.' },
  { href: '/rapporten/periodes', title: 'Periodes', text: 'Status per btw-periode: open, btw afgesloten of jaar afgesloten, met de bestanden voor Intervat.' },
  { href: '/rapporten/export', title: 'Export', text: 'Alle tabellen als CSV, alle documenten als zip en het jaaroverzicht als pdf.' },
];

export function isActive(item: Pick<NavItem, 'href'>, pathname: string): boolean {
  return item.href === '/' ? pathname === '/' : pathname === item.href || pathname.startsWith(`${item.href}/`);
}
