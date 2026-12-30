import { cn } from 'cn';
import { BEAK, LARGE, SMALL } from './heron-paths';

/**
 * Our own icon set. One 20x20 grid, lines of 1.5, square ends and corners.
 * `fill` is the part of the icon that turns ochre when the menu item is active.
 */
interface IconProps extends React.ComponentProps<'svg'> {
  active?: boolean;
}

function icon(name: string, line: React.ReactNode, fill?: string) {
  function Icon({ active = false, className, ...props }: IconProps) {
    return (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="butt" strokeLinejoin="miter" aria-hidden className={cn('size-5 shrink-0', className)} {...props}>
        {active && fill && <path d={fill} stroke="none" fill="var(--icon-fill)" />}
        {line}
      </svg>
    );
  }
  Icon.displayName = name;
  return Icon;
}

export type AppIcon = ReturnType<typeof icon>;

const RECEIPT = 'M4.25 2.25h11.5v15l-1.92-1.75-1.91 1.75L10 15.5l-1.92 1.75-1.91-1.75-1.92 1.75z';
const PERSON = 'M3 17.25v-2.5l3-2.5h8l3 2.5v2.5z';
const TAG = 'M2.75 2.75H10L17.25 10 10 17.25 2.75 10z';
const PEN = 'M12.25 2.75l4 4-8.5 8.5h-4v-4z';
const SLIDERS = 'M4.75 3.75h4v4h-4zM11.25 12.25h4v4h-4z';

export const DashboardIcon = icon('DashboardIcon', <path d="M2.75 2.75h14.5v14.5H2.75zM2.75 8.25h14.5M10.75 8.25v9" />, 'M2.75 2.75h14.5v5.5H2.75z');
export const BankIcon = icon('BankIcon', <path d="M10 2.6 17.25 7.25H2.75zM5.25 9.5v5M10 9.5v5M14.75 9.5v5M2.25 17.25h15.5" />, 'M10 2.6 17.25 7.25H2.75z');
export const PurchaseIcon = icon('PurchaseIcon', <path d={`${RECEIPT}M7 6.25h6M7 9.75h6`} />, RECEIPT);
export const SalesIcon = icon('SalesIcon', <path d="M4.25 2.25h8l3.5 3.5v12H4.25zM12.25 2.25v3.5h3.5M7 8.25h4M7 11.25h6v3.5H7z" />, 'M7 11.25h6v3.5H7z');
export const ContactsIcon = icon('ContactsIcon', <><path d={PERSON} /><circle cx="10" cy="6" r="3.25" /></>, PERSON);
export const ProductsIcon = icon('ProductsIcon', <><path d={TAG} /><circle cx="6.5" cy="6.5" r="1" /></>, TAG);
export const ReportsIcon = icon('ReportsIcon', <path d="M2.75 10.25H8v7H2.75zM8 3.25h4v14H8zM12 7.25h5.25v10H12z" />, 'M8 3.25h4v14H8z');
export const JournalIcon = icon('JournalIcon', <path d={`${PEN}M9.75 5.25l4 4M3 17.75h14`} />, PEN);
export const LedgerIcon = icon('LedgerIcon', <path d="M3.75 2.75h12.5v14.5H3.75zM6.75 2.75v14.5M9.5 6.25h4M9.5 9.25h4" />, 'M6.75 2.75h9.5v14.5h-9.5z');
export const SettingsIcon = icon('SettingsIcon', <path d={`${SLIDERS}M2 5.75h2.75M8.75 5.75H18M2 14.25h9.25M15.25 14.25H18`} />, SLIDERS);
export const SwitchIcon = icon('SwitchIcon', <path d="M2.5 6.75h14M13 3.25l3.5 3.5-3.5 3.5M17.5 13.25h-14M7 9.75l-3.5 3.5 3.5 3.5" />);
export const SidebarIcon = icon('SidebarIcon', <path d="M2.75 3.25h14.5v13.5H2.75zM7.25 3.25v13.5" />);
export const MenuIcon = icon('MenuIcon', <path d="M2.5 5h15M2.5 10h15M2.5 15h15" />);
export const CloseIcon = icon('CloseIcon', <path d="M4 4l12 12M16 4 4 16" />);
export const PlusIcon = icon('PlusIcon', <path d="M10 3.5v13M3.5 10h13" />);
export const RemoveIcon = icon('RemoveIcon', <path d="M3.5 5.5h13M8 5.5V3.25h4V5.5M5 5.5l.75 11.25h8.5L15 5.5M8.25 8.5v5.25M11.75 8.5v5.25" />);
export const DocumentIcon = icon('DocumentIcon', <path d="M4.75 2.75h7l3.5 3.5v11h-10.5zM11.5 2.75v3.75h3.75M7.25 10h5.5M7.25 13h5.5" />);
export const BellIcon = icon('BellIcon', <path d="M4.75 14.25V8.5a5.25 5.25 0 0 1 10.5 0v5.75M2.75 14.25h14.5M8 17.25h4" />);
export const CheckIcon = icon('CheckIcon', <path d="M4.5 10.5 8.25 14.25 15.5 6" />);
export const ChevronDownIcon = icon('ChevronDownIcon', <path d="M4.5 7.25 10 12.75l5.5-5.5" />);
export const ChevronRightIcon = icon('ChevronRightIcon', <path d="M7.25 4.5 12.75 10l-5.5 5.5" />);

/**
 * The logo: a heron with an ochre beak, and a neck and body of lines like on a banknote. Its eye and the lines are
 * holes, so it works on every background. `large` has finer lines, and a body that runs on below the edge.
 */
export function HeronMark({ large = false, className, ...props }: React.ComponentProps<'svg'> & { large?: boolean }) {
  return (
    <svg viewBox={large ? '0 0 24 24' : '-1 0 25 25'} fill="none" aria-hidden className={cn('shrink-0', className)} {...props}>
      <path d={BEAK} fill="var(--beak)" />
      <path fillRule="evenodd" d={large ? LARGE : SMALL} fill="currentColor" />
    </svg>
  );
}
