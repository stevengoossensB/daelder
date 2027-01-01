import Link from 'next/link';
import { ChevronRightIcon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { type ClosingEntry, type LedgerView } from '@/core/reports';
import { formatDateNl } from '@/core/sales-invoice';
import { type SearchParams, param, yearParam } from '@/lib/query-params';
import { todayInNetherlands } from '@/services/reports';

/** Where a journal entry or line comes from, as a link to the page of that record when one exists. */
export function sourceHref(sourceType: string, sourceId: string | null | undefined): string | null {
  if (!sourceId) return null;
  if (sourceType === 'sales_invoice') return `/verkoop/${sourceId}`;
  if (sourceType === 'purchase_document') return `/inkoop/${sourceId}`;
  if (sourceType === 'bank_transaction') return '/bank';
  return null;
}

const SOURCE_LABELS: Record<string, string> = {
  sales_invoice: 'Verkoopfactuur',
  purchase_document: 'Inkoopbon',
  bank_transaction: 'Banktransactie',
  manual: 'Memoriaal',
  vat_return: 'Btw-aangifte',
  year_close: 'Jaarafsluiting',
  opening_balance: 'Beginbalans',
  ledger_import: 'Import',
};

/** `privatePayment` is the word of the legal form for that source. */
export function sourceLabel(t: string, privatePayment: string): string {
  return t === 'private_payment' ? privatePayment : (SOURCE_LABELS[t] ?? t);
}

export function SourceLink({ sourceType, sourceId, privatePayment }: { sourceType: string; sourceId: string | null | undefined; privatePayment: string }) {
  const href = sourceHref(sourceType, sourceId);
  const label = sourceLabel(sourceType, privatePayment);
  if (!href) return <span>{label}</span>;
  return (
    <Link href={href} className="underline-offset-4 hover:underline">
      {label}
    </Link>
  );
}

export { Money } from '@/components/money';
export { formatDateNl };

export { param };

export function currentYear(): number {
  return Number(todayInNetherlands().slice(0, 4));
}

/** A year from the query string, or `fallback` (this year) when missing or not a year. */
export function parseYear(p: SearchParams, fallback = currentYear()): number {
  return yearParam(p) ?? fallback;
}

export function yearChoices(selected: number): number[] {
  const now = currentYear();
  const years = new Set<number>([selected]);
  for (let y = now + 1; y >= now - 6; y--) years.add(y);
  return [...years].sort((a, b) => b - a);
}

/** Title with the period in it; the filters sit on the same line, at the right. */
export function ReportHeader({ title, description, children }: { title: string; description?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {children}
      </div>
      {description && <p className="text-sm text-muted-foreground">{description}</p>}
    </div>
  );
}

export function FilterField({ label, htmlFor, children }: { label: string; htmlFor: string; children: React.ReactNode }) {
  return (
    <div className="flex max-w-full min-w-0 items-center gap-2 max-md:w-full max-md:[&>:is(input,select)]:w-0 max-md:[&>:is(input,select)]:flex-1 max-md:[&>label]:w-20">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

export function YearSelect({ year, name = 'jaar', id = 'jaar' }: { year: number; name?: string; id?: string }) {
  return (
    <FilterField label="Jaar" htmlFor={id}>
      <NativeSelect id={id} name={name} defaultValue={String(year)} className="w-24">
        {yearChoices(year).map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </NativeSelect>
    </FilterField>
  );
}

export function DateInput({ label, name, value, id }: { label: string; name: string; value: string; id?: string }) {
  return (
    <FilterField label={label} htmlFor={id ?? name}>
      <Input id={id ?? name} name={name} type="date" defaultValue={value} className="w-40" />
    </FilterField>
  );
}

/** A GET form: filters live in the URL, so every view can be bookmarked and needs no client code. */
export function FilterForm({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <form method="get" className="flex max-w-full flex-wrap items-center gap-x-4 gap-y-2 max-md:w-full" data-testid={testId}>
      {children}
      <Button type="submit" variant="outline">
        Tonen
      </Button>
    </form>
  );
}

/** Rows with hairlines that lead to another page. */
export function LinkList({ items, testId }: { items: readonly { href: string; title: string; text: string }[]; testId?: string }) {
  return (
    <ul className="border-t border-rule" data-testid={testId}>
      {items.map((i) => (
        <li key={i.href} className="border-b">
          <Link href={i.href} className="flex min-h-14 items-center justify-between gap-4 py-3 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50">
            <span className="flex flex-col">
              <span className="condensed text-lg font-semibold">{i.title}</span>
              <span className="text-sm text-muted-foreground">{i.text}</span>
            </span>
            <ChevronRightIcon aria-hidden className="size-4 shrink-0" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Whether a ledger report is shown before the closing of the year (the default) or as booked (B236). */
export function parseLedgerView(p: SearchParams): LedgerView {
  return param(p, 'weergave') === 'geboekt' ? 'as_booked' : 'before_closing';
}

/** The value of `weergave` in the address; the default view has none. */
export const ledgerViewParam = (view: LedgerView) => (view === 'as_booked' ? 'geboekt' : undefined);

/** Keeps the view when the filters change; belongs in the FilterForm. */
export function LedgerViewField({ view }: { view: LedgerView }) {
  return view === 'as_booked' ? <input type="hidden" name="weergave" value={ledgerViewParam(view)} /> : null;
}

/** What the view leaves out and the link to the other view; nothing when both views are the same. `children`: what else differs. */
export function LedgerViewNote({ view, closingEntries, otherHref, children }: { view: LedgerView; closingEntries: readonly ClosingEntry[]; otherHref: string; children?: React.ReactNode }) {
  const numbers = new Intl.ListFormat('nl').format(closingEntries.map((e) => String(e.entryNo)));
  const last = closingEntries.at(-1);
  if (view === 'before_closing' && !last && !children) return null;
  return (
    <p className="my-4 text-sm text-muted-foreground" data-testid="ledger-view">
      {view === 'as_booked' && 'Zoals geboekt: elke boeking telt mee, ook die van een jaarafsluiting. '}
      {last &&
        (closingEntries.length === 1
          ? `Voor afsluiting: de boeking van de jaarafsluiting (post ${numbers} van ${formatDateNl(last.date)}) telt niet mee. `
          : `Voor afsluiting: de boekingen van de jaarafsluiting en de heropening (post ${numbers} van ${formatDateNl(last.date)}) tellen niet mee. `)}
      {children}
      <Link href={otherHref} className="text-foreground underline underline-offset-4 hover:decoration-2">
        {view === 'as_booked' ? 'Toon voor afsluiting' : 'Toon zoals geboekt'}
      </Link>
    </p>
  );
}

export function NextPageLink({ href }: { href: string }) {
  return (
    <div className="mt-4">
      <Button variant="outline" nativeButton={false} render={<Link href={href} />}>
        Volgende pagina
      </Button>
    </div>
  );
}

export function qs(values: Record<string, string | number | null | undefined>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v !== undefined && v !== null && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
}
