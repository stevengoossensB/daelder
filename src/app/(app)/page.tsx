import { cn } from 'cn';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Money } from '@/components/money';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { vatPeriodName } from '@/core/periods';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import { requireSessionCtx } from '@/lib/session';
import { getDashboard, listOpenItems, type OpenItemView } from '@/services/reports';

export const metadata: Metadata = { title: 'Dashboard' };

const MAX_ROWS = 8;

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Soonest due first; items without a due date go last. */
function byDueDate(a: OpenItemView, b: OpenItemView): number {
  return (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999');
}

// A figure is a row on a narrow screen (text left, number right) and a column on a wide one.
const FIGURE =
  'grid grid-cols-[1fr_auto] content-start items-center gap-x-3 border-b py-3 outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 @2xl/main:grid-cols-1 @2xl/main:border-b-0 @2xl/main:border-l @2xl/main:px-5 @2xl/main:py-1 @2xl/main:first:border-l-0 @2xl/main:first:pl-0';
const FIGURE_LABEL = 'col-start-1 row-start-1 font-semibold @2xl/main:font-normal @2xl/main:text-muted-foreground';
const FIGURE_NUMBER =
  'condensed col-start-2 row-span-2 row-start-1 text-[1.75rem] leading-9 font-semibold @2xl/main:col-start-1 @2xl/main:row-span-1 @2xl/main:row-start-2 @2xl/main:text-[2.625rem] @2xl/main:leading-13 @2xl/main:tracking-[-0.015em]';
const FIGURE_NOTE = 'col-start-1 row-start-2 text-muted-foreground @2xl/main:row-start-3 @2xl/main:text-foreground';

export default async function DashboardPage() {
  const ctx = await requireSessionCtx();
  const [d, receivables] = await Promise.all([getDashboard(ctx), listOpenItems(ctx, { kind: 'receivable', limit: 100 })]);
  const invoices = [...receivables.items].sort(byDueDate).slice(0, MAX_ROWS);
  const payable = d.vat.totalCents >= 0;
  const prev = d.previousPeriodVat;
  const period = vatPeriodName(d.vat).replaceAll(' ', '\u00a0');
  const vatAmount = formatEuro(Math.abs(d.vat.totalCents)).replaceAll(' ', '\u00a0');
  return (
    <div data-testid="dashboard">
      <h1 className="sr-only">Dashboard</h1>

      <div data-testid="card-vat" className="pt-1 pb-8">
        <h2 className="mb-2 max-w-4xl text-[2.625rem] leading-11 tracking-[-0.02em] text-balance md:text-[3.25rem] md:leading-14">
          {d.vat.totalCents === 0 ? (
            <>
              Je hoeft <span data-testid="vat-amount">geen btw</span> te betalen over {period}.
            </>
          ) : payable ? (
            <>
              Je betaalt <span data-testid="vat-amount">{vatAmount}</span> btw over {period}.
            </>
          ) : (
            <>
              Je krijgt <span data-testid="vat-amount">{vatAmount}</span> btw terug over {period}.
            </>
          )}
        </h2>
        <p className="text-muted-foreground md:text-lg">
          Aangifte uiterlijk {formatDateNl(d.vat.returnDueDate)}.{' '}
          <Link href={`/rapporten/btw?jaar=${d.vat.year}&periode=${d.vat.kind === 'month' ? 'm' : 'k'}${d.vat.number}`} className="text-foreground underline underline-offset-4 hover:decoration-2 max-md:flex max-md:min-h-10 max-md:items-center">
            Bekijk het btw-rapport
          </Link>
        </p>
        {prev && !prev.vatLocked && (
          <p className="mt-2 text-warning" data-testid="vat-previous-open">
            De btw-periode {prev.label} is nog niet afgesloten (aangifte uiterlijk {formatDateNl(prev.returnDueDate)}).
          </p>
        )}
      </div>

      <div className="grid border-t border-rule @2xl/main:grid-cols-3 @2xl/main:border-b @2xl/main:py-6">
        <Link href="/bank/verwerken" className={FIGURE} data-testid="card-bank">
          <span className={FIGURE_LABEL}>Banktransacties te verwerken</span>
          <span className={FIGURE_NUMBER}>
            <span className={d.bank.unprocessedCount > 0 ? 'bg-mark px-2.5 text-mark-foreground @2xl/main:-ml-2.5' : undefined} data-testid="bank-unprocessed">
              {d.bank.unprocessedCount}
            </span>
          </span>
          <span className={FIGURE_NOTE}>
            {d.bank.unprocessedCount === 0 ? 'Alles is verwerkt.' : 'Naar verwerken'}
            {d.bank.unprocessedOnArchivedAccounts > 0 && <span className="block">waarvan {d.bank.unprocessedOnArchivedAccounts} op gearchiveerde rekeningen</span>}
          </span>
        </Link>
        <Link href="/inkoop" className={FIGURE} data-testid="card-purchases">
          <span className={FIGURE_LABEL}>Inkoopbonnen zonder betaling</span>
          <span className="contents" data-testid="purchases-unpaid">
            <span className={FIGURE_NUMBER}>
              <Money cents={d.purchases.unpaidCents} bare />
            </span>
            <span className={FIGURE_NOTE}>
              {plural(d.purchases.unpaidCount, 'bon', 'bonnen')}
              {d.purchases.draftCount > 0 && `, ${plural(d.purchases.draftCount, 'concept', 'concepten')}`}
            </span>
          </span>
        </Link>
        <Link href="/rapporten/openstaande-posten?soort=debiteuren" className={FIGURE} data-testid="card-sales">
          <span className={FIGURE_LABEL}>Openstaande facturen</span>
          <span className="contents" data-testid="sales-open">
            <span className={FIGURE_NUMBER}>
              <Money cents={d.sales.openCents} bare />
            </span>
            <span className={FIGURE_NOTE}>
              {plural(d.sales.openCount, 'factuur', 'facturen')},{' '}
              <span className={d.sales.overdueCount > 0 ? 'font-semibold text-destructive' : undefined} data-testid="sales-overdue">
                {d.sales.overdueCount} te laat
              </span>
            </span>
          </span>
        </Link>
      </div>

      <div className="grid gap-x-10 gap-y-8 pt-7 @4xl/main:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="min-w-0">
          <h2 className="mb-3 text-lg">
            Te ontvangen
            {invoices.length > 0 && (
              <span className="@lg/main:hidden">
                , <Money cents={d.sales.openCents} bare />
              </span>
            )}
          </h2>
          {invoices.length === 0 ? (
            <p className="border-t border-rule pt-3 text-muted-foreground">Geen openstaande facturen.</p>
          ) : (
            <>
              <OpenInvoiceTable invoices={invoices} totalCents={d.sales.openCents} />
              <OpenInvoiceList invoices={invoices} />
            </>
          )}
          {d.sales.openCount > invoices.length && (
            <Link href="/rapporten/openstaande-posten?soort=debiteuren" className="mt-2 inline-flex min-h-10 items-center underline underline-offset-4 hover:decoration-2">
              Alle {d.sales.openCount} openstaande facturen
            </Link>
          )}
        </section>

        <section className="min-w-0">
          <h2 className="mb-3 text-lg">Btw {period}</h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Totaal</TableHead>
                <TableHead>Omschrijving</TableHead>
                <TableHead className="text-right">EUR</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell>XX</TableCell>
                <TableCell>Verschuldigd</TableCell>
                <TableCell className="text-right">
                  <Money cents={d.vat.dueCents} bare />
                </TableCell>
              </TableRow>
              <TableRow>
                <TableCell>YY</TableCell>
                <TableCell>Aftrekbaar</TableCell>
                <TableCell className="text-right">
                  <Money cents={-d.vat.deductibleCents} bare className="text-foreground" />
                </TableCell>
              </TableRow>
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell>{payable ? '71' : '72'}</TableCell>
                <TableCell>{payable ? 'Te betalen' : 'Terug te krijgen'}</TableCell>
                <TableCell className="text-right">
                  <Money cents={Math.abs(d.vat.totalCents)} bare />
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </section>
      </div>
    </div>
  );
}

function DueText({ days }: { days: number }) {
  return <span className="font-semibold whitespace-nowrap text-destructive">{plural(days, 'dag', 'dagen')} te laat</span>;
}

/** The whole row opens the invoice: every cell is a link, only the first one is in the tab order. */
function RowCell({ href, first = false, className, children }: { href: string; first?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <TableCell className={cn('p-0 [&:is(.text-right)]:pl-0', className)}>
      <Link href={href} tabIndex={first ? undefined : -1} className={cn('block py-2.5 pl-3 outline-none focus-visible:underline', first ? 'pr-3 pl-0' : 'pr-3')}>
        {children}
      </Link>
    </TableCell>
  );
}

function OpenInvoiceTable({ invoices, totalCents }: { invoices: OpenItemView[]; totalCents: number }) {
  return (
    <div className="@max-lg/main:hidden">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Nummer</TableHead>
            <TableHead>Klant</TableHead>
            <TableHead>Vervalt</TableHead>
            <TableHead className="text-right">EUR</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {invoices.map((i) => {
            const href = `/verkoop/${i.documentId}`;
            return (
              <TableRow key={i.documentId}>
                <RowCell href={href} first>
                  {i.number ?? 'Zonder nummer'}
                </RowCell>
                <RowCell href={href} className="font-semibold whitespace-normal">
                  {i.contactName ?? '-'}
                </RowCell>
                <RowCell href={href} className="whitespace-normal">
                  <span className="flex flex-wrap gap-x-2">
                    <span className="whitespace-nowrap">{i.dueDate ? formatDateNl(i.dueDate) : '-'}</span>
                    {i.daysOverdue > 0 && <DueText days={i.daysOverdue} />}
                  </span>
                </RowCell>
                <RowCell href={href} className="text-right">
                  <Money cents={i.openCents} bare />
                </RowCell>
              </TableRow>
            );
          })}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell colSpan={3}>Totaal</TableCell>
            <TableCell className="text-right">
              <Money cents={totalCents} bare />
            </TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </div>
  );
}

function OpenInvoiceList({ invoices }: { invoices: OpenItemView[] }) {
  return (
    <ul className="border-t border-rule @lg/main:hidden">
      {invoices.map((i) => (
        <li key={i.documentId} className="border-b">
          <Link href={`/verkoop/${i.documentId}`} className="flex min-h-11 gap-3 py-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{i.contactName ?? i.number ?? 'Zonder nummer'}</span>
              <span className="block text-muted-foreground">{i.daysOverdue > 0 ? <DueText days={i.daysOverdue} /> : i.dueDate ? `vervalt ${formatDateNl(i.dueDate)}` : i.number}</span>
            </span>
            <Money cents={i.openCents} bare />
          </Link>
        </li>
      ))}
    </ul>
  );
}
