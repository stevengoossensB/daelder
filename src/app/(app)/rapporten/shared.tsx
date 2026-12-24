import Link from 'next/link';
import { ChevronRightIcon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatDateNl, isIsoDate } from '@/core/sales-invoice';
import { todayInBelgium } from '@/services/reports';

/** Where a journal entry or line comes from, as a link to the page of that record when one exists. */
export function sourceHref(sourceType: string, sourceId: string | null | undefined): string | null {
  if (!sourceId) return null;
  if (sourceType === 'sales_invoice') return `/verkoop/${sourceId}`;
  if (sourceType === 'purchase_document') return `/inkoop/${sourceId}`;
  if (sourceType === 'bank_transaction') return '/bank';
  return null;
}

export const SOURCE_LABELS: Record<string, string> = {
  sales_invoice: 'Verkoopfactuur',
  purchase_document: 'Inkoopbon',
  bank_transaction: 'Banktransactie',
  private_payment: 'Privébetaling',
  manual: 'Memoriaal',
  vat_return: 'Btw-aangifte',
  year_close: 'Jaarafsluiting',
  opening_balance: 'Beginbalans',
  ledger_import: 'Import',
};

export function sourceLabel(t: string): string {
  return SOURCE_LABELS[t] ?? t;
}

export function SourceLink({ sourceType, sourceId, children }: { sourceType: string; sourceId: string | null | undefined; children?: React.ReactNode }) {
  const href = sourceHref(sourceType, sourceId);
  const label = children ?? sourceLabel(sourceType);
  if (!href) return <span>{label}</span>;
  return (
    <Link href={href} className="underline-offset-4 hover:underline">
      {label}
    </Link>
  );
}

export { Money } from '@/components/money';
export { formatDateNl };

type Params = Record<string, string | string[] | undefined>;

export function param(p: Params, key: string): string | undefined {
  const v = p[key];
  const s = Array.isArray(v) ? v[0] : v;
  return s && s.trim() !== '' ? s.trim() : undefined;
}

export function currentYear(): number {
  return Number(todayInBelgium().slice(0, 4));
}

export function parseYear(p: Params, key = 'jaar'): number {
  const v = Number(param(p, key));
  return Number.isInteger(v) && v >= 1900 && v <= 9999 ? v : currentYear();
}

/** A date from the query string, or `fallback` when missing or not a real date. */
export function parseDate(p: Params, key: string, fallback: string): string {
  const v = param(p, key);
  return v && isIsoDate(v) ? v : fallback;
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
    <div className="flex max-w-full min-w-0 items-center gap-2">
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
    <form method="get" className="flex max-w-full flex-wrap items-center gap-x-4 gap-y-2" data-testid={testId}>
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
