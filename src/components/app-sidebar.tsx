'use client';

import { KeyRoundIcon, LogOutIcon, MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { ChevronDownIcon, CloseIcon, HeronMark, MenuIcon, SwitchIcon } from '@/components/icons';
import { LanguageMenu } from '@/components/language-choice';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail, SidebarTrigger, useSidebar } from '@/components/ui/sidebar';
import { type BookkeepingCountry } from '@/core/countries';
import { authClient } from '@/lib/auth-client';
import type { ResultWords } from '@/core/legal-form-profiles';
import type { VatPeriod } from '@/core/vat-period';
import { type MembershipRole, ROLE_NAMES } from '@/services/permissions';
import { NAV_GROUPS, type NavItem, SETTINGS_ITEM, isActive, reportLinks } from '@/lib/nav';

export type MenuCounts = Record<NonNullable<NavItem['count']>, number>;

const COUNT_LABELS: Record<NonNullable<NavItem['count']>, string> = { bank: 'te verwerken', purchases: 'te boeken' };

const collapsedHidden = 'group-data-[collapsible=icon]:hidden';
// A collapsed link shows only its icon, but keeps its name for screen readers.
const collapsedName = 'group-data-[collapsible=icon]:sr-only';

function NavLink({ item, count = 0, vatPeriod = 'quarter', country = 'NL', hasPartners = false, result }: { item: NavItem; count?: number; vatPeriod?: VatPeriod; country?: BookkeepingCountry; hasPartners?: boolean; result?: ResultWords }) {
  const pathname = usePathname();
  const { isMobile, setOpenMobile } = useSidebar();
  const active = isActive(item, pathname);
  const reports = item.href === '/rapporten' && active;
  // On a report page the report itself is the current page, not the group.
  const current = active && (!reports || pathname === '/rapporten');
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={current}
        size={isMobile ? 'lg' : 'default'}
        tooltip={item.title}
        className={active ? 'font-bold text-foreground' : undefined}
        render={<Link href={item.href} aria-current={current ? 'page' : undefined} onClick={() => setOpenMobile(false)} />}
      >
        <item.icon active={active} className={isMobile ? 'size-6' : undefined} />
        <span className={`flex-1 truncate ${collapsedName}`}>{item.title}</span>
        {count > 0 && item.count && (
          <span
            className="bg-mark px-1.5 text-xs leading-5 font-bold text-mark-foreground group-data-[collapsible=icon]:absolute group-data-[collapsible=icon]:top-0.5 group-data-[collapsible=icon]:right-0 group-data-[collapsible=icon]:px-1 group-data-[collapsible=icon]:leading-4"
            data-testid={`menu-count-${item.count}`}
          >
            {count > 99 ? '99+' : count}
            <span className="sr-only"> {COUNT_LABELS[item.count]}</span>
          </span>
        )}
        {reports && <ChevronDownIcon className={`size-4 ${collapsedHidden}`} />}
      </SidebarMenuButton>
      {reports && (
        <ul className={collapsedHidden}>
          {reportLinks(vatPeriod, country, hasPartners, result).map((r) => {
            const here = isActive(r, pathname);
            return (
              <li key={r.href}>
                <Link
                  href={r.href}
                  aria-current={here ? 'page' : undefined}
                  onClick={() => setOpenMobile(false)}
                  className={`flex min-h-11 items-center pr-3 pl-11 outline-hidden ring-sidebar-ring hover:text-foreground focus-visible:ring-2 md:min-h-8 md:text-[0.875rem] ${here ? 'bg-sidebar-accent font-bold text-foreground' : 'text-muted-foreground'}`}
                >
                  {r.title}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </SidebarMenuItem>
  );
}

/** The administration at the bottom of the menu: switch, personal access, theme and sign out. */
function AccountMenu({ administrationName, userName, role }: { administrationName: string; userName: string; role: MembershipRole }) {
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const { theme = 'system', setTheme } = useTheme();

  async function signOut() {
    await authClient.signOut();
    router.push('/login');
    router.refresh();
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<SidebarMenuButton size={isMobile ? 'lg' : 'default'} className="h-auto" aria-label={`${administrationName}: administratie, thema en uitloggen`} />}>
        <SwitchIcon className={isMobile ? 'size-6' : undefined} />
        <span className={`flex min-w-0 flex-1 flex-col ${collapsedHidden}`}>
          <span className="truncate" data-testid="administration-name">{administrationName}</span>
          <span className="truncate text-xs font-normal text-muted-foreground" data-testid="my-role">{ROLE_NAMES[role]}</span>
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-56">
        <DropdownMenuItem render={<Link href="/administratie-kiezen" />}><SwitchIcon className="size-4" /> Administratie wisselen</DropdownMenuItem>
        <DropdownMenuItem render={<Link href="/toegang" onClick={() => setOpenMobile(false)} />}><KeyRoundIcon className="size-4" /> Mijn toegang</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value={theme} onValueChange={setTheme} aria-label="Thema">
          <DropdownMenuRadioItem value="light"><SunIcon /> Licht</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark"><MoonIcon /> Donker</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system"><MonitorIcon /> Systeem</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <LanguageMenu />
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void signOut()}><LogOutIcon /> Uitloggen{userName ? ` (${userName})` : ''}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppSidebar({ administrationName, country, userName, role, counts, vatPeriod, hasPartners, result }: { administrationName: string; country: BookkeepingCountry; userName: string; role: MembershipRole; counts: MenuCounts; vatPeriod: VatPeriod; hasPartners: boolean; result: ResultWords }) {
  const { isMobile, setOpenMobile } = useSidebar();
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="flex-row items-center gap-0 border-rule px-4 py-1.5 max-md:border-b-2 md:px-3 md:pt-3.5 md:pb-2.5 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:px-2">
        <Link href="/" onClick={() => setOpenMobile(false)} className="flex h-11 flex-1 items-center gap-2 text-[1.0625rem] font-bold outline-hidden ring-sidebar-ring focus-visible:ring-2 md:pl-2 group-data-[collapsible=icon]:w-11 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:pl-0">
          <HeronMark className="size-7" />
          <span className="group-data-[collapsible=icon]:sr-only">Daelder</span>
        </Link>
        {isMobile ? (
          <Button variant="ghost" size="icon-lg" className="-mr-2" aria-label="Menu sluiten" onClick={() => setOpenMobile(false)}><CloseIcon className="size-5.5" /></Button>
        ) : (
          <SidebarTrigger size="icon-lg" aria-label="Menu in- of uitklappen" className="text-muted-foreground group-data-[collapsible=icon]:mt-1" />
        )}
      </SidebarHeader>
      <SidebarContent render={<nav aria-label="Hoofdmenu" />} className="gap-3 py-2 md:px-3 group-data-[collapsible=icon]:px-2">
        {NAV_GROUPS.map((group) => (
          <SidebarMenu key={group[0]!.href} className="max-md:border-b max-md:pb-2 max-md:last:border-b-0">
            {group.map((item) => <NavLink key={item.href} item={item} count={item.count ? counts[item.count] : 0} vatPeriod={vatPeriod} country={country} hasPartners={hasPartners} result={result} />)}
          </SidebarMenu>
        ))}
      </SidebarContent>
      <SidebarFooter className="border-rule py-3 max-md:border-t max-md:px-0 md:px-3 group-data-[collapsible=icon]:px-2">
        <SidebarMenu>
          <NavLink item={SETTINGS_ITEM} />
          <SidebarMenuItem>
            <AccountMenu administrationName={administrationName} userName={userName} role={role} />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

/** The bar above the page on a phone, where the menu is a full screen of its own. */
export function MobileHeader() {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const item = [...NAV_GROUPS.flat(), SETTINGS_ITEM].find((i) => isActive(i, pathname));
  return (
    <header className="sticky top-0 z-10 flex items-center border-b-2 border-rule bg-background py-1.5 pr-2 pl-4 md:hidden">
      <Link href="/" className="flex h-11 flex-1 items-center gap-2 text-[1.0625rem] font-bold">
        <HeronMark className="size-7" />
        {pathname === '/toegang' ? 'Mijn toegang' : !item || item.href === '/' ? 'Daelder' : item.title}
      </Link>
      <Button variant="ghost" size="icon-lg" aria-label="Menu openen" onClick={() => setOpenMobile(true)}><MenuIcon className="size-5.5" /></Button>
    </header>
  );
}
