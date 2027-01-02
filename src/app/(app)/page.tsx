import { cn } from 'cn';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Money } from '@/components/money';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { vatPeriodName } from '@/core/belgium/periods';
import { vatQuarterLabel } from '@/components/vat-correction';
import { netVatText } from '@/components/vat-correction-list';
import { longDate } from '@/core/bank-guides';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { systemNotices } from '@/lib/system-notices';
import { dueBankAccounts } from '@/services/bank-round';
import { recurringWaiting } from '@/services/recurring-invoices';
import { getDashboardView, listOpenItems, type OpenItemView } from '@/services/reports';

export const metadata: Metadata = { title: 'Dashboard' };

const MAX_ROWS = 8;

const NOTICE_TITLES: Record<string, string> = { annual_accounts: 'Jaarrekening', excessive_loan: 'Schuld van de aandeelhouder', annual_documents: 'Jaarstukken' };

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
  const [d, receivables, country, notices, recurring] = await Promise.all([getDashboardView(ctx), listOpenItems(ctx, { kind: 'receivable', limit: 100 }), getBookkeepingCountry(ctx), systemNotices(), recurringWaiting(ctx)]);
  const belgian = country === 'BE';
  const invoices = [...receivables.items].sort(byDueDate).slice(0, MAX_ROWS);
  const canBook = await sessionCan('bank_transaction.book');
  const due = (await sessionCan('bank_file.import')) ? await dueBankAccounts(ctx) : [];
  // All accounts wait for the return of the same quarter.
  const waiting = due.find((a) => a.due.vatReturn)?.due.vatReturn;
  // Both are null in an administration without VAT returns.
  const vat = d.vat;
  const prev = d.previousQuarterVat;
  const payable = !!vat && vat.totalCents >= 0;
  const quarter = vat ? (vat.month ? vatPeriodName({ kind: 'month', number: vat.month }) : `kwartaal\u00a0${vat.quarter}`) : '';
  // A Belgian administration can file monthly.
  const reportQuery = vat ? (belgian ? `periode=${vat.month ? `m${vat.month}` : `k${vat.quarter}`}` : `kwartaal=${vat.quarter}`) : '';
  const vatAmount = vat ? formatEuro(Math.abs(vat.totalCents)).replaceAll(' ', '\u00a0') : '';
  return (
    <div data-testid="dashboard">
      <h1 className="sr-only">Dashboard</h1>

      {notices.length > 0 && (
        <div className="mb-6 flex flex-col gap-3">
          {notices.map((n) => (
            <Alert key={n.code} data-testid="system-notice" data-code={n.code}>
              <AlertTitle className="min-w-0 wrap-anywhere">{n.title}</AlertTitle>
              {/* Messages carry addresses and paths, which have to break on a narrow screen. */}
              <AlertDescription className="min-w-0 wrap-anywhere">{n.message}</AlertDescription>
            </Alert>
          ))}
        </div>
      )}

      {d.notices && d.notices.length > 0 && (
        <div className="mb-6 flex flex-col gap-3" data-testid="company-notices">
          {d.notices.map((n) => (
            <Alert key={n.code} data-code={n.code}>
              <AlertTitle>{NOTICE_TITLES[n.code] ?? 'Ter info'}</AlertTitle>
              <AlertDescription>{n.message}</AlertDescription>
            </Alert>
          ))}
        </div>
      )}

      {(recurring.drafts.length > 0 || recurring.problems.length > 0) && (
        <div className="mb-6 flex flex-col gap-3" data-testid="recurring">
          {recurring.drafts.length > 0 && (
            <Alert>
              <AlertTitle>{plural(recurring.drafts.length, 'terugkerende factuur staat', 'terugkerende facturen staan')} klaar als concept</AlertTitle>
              <AlertDescription>
                <ul>
                  {recurring.drafts.slice(0, MAX_ROWS).map((r) => (
                    <li key={r.salesInvoiceId}>
                      <Link className="underline underline-offset-4" href={`/verkoop/${r.salesInvoiceId}`}>{r.contactName}, {formatDateNl(r.date)}</Link>
                      {r.late && ' (later klaargezet, want Daelder stond die dag uit; kijk de factuurdatum na)'}
                    </li>
                  ))}
                </ul>
                {recurring.drafts.length > MAX_ROWS && <Link className="underline underline-offset-4" href="/verkoop">Alle concepten</Link>}
              </AlertDescription>
            </Alert>
          )}
          {recurring.problems.map((r) => (
            <Alert key={r.id}>
              <AlertTitle>Een terugkerende factuur kon niet worden klaargezet</AlertTitle>
              <AlertDescription><Link className="underline underline-offset-4" href={`/verkoop/terugkerend/${r.id}`}>{r.contactName}</Link>: {r.problem}</AlertDescription>
            </Alert>
          ))}
        </div>
      )}

      {d.vat && d.vatCorrections.length > 0 && (
        <div className="mb-6 flex flex-col gap-3" data-testid="vat-corrections">
          {d.vatCorrections.map((c) => (
            <Alert key={vatQuarterLabel(c)} data-testid={`vat-correction-${c.year}-${c.quarter}`}>
              <AlertTitle>{c.verdict === 'supplement' ? `Suppletie nodig over ${vatQuarterLabel(c)}` : `Correcties op de btw van ${vatQuarterLabel(c)}`}</AlertTitle>
              <AlertDescription className="min-w-0 wrap-anywhere">
                <span className="block">{c.message}</span>
                <Link href={`/rapporten/periodes?jaar=${c.year}#kwartaal-${c.quarter}`} className="inline-flex min-h-10 items-center font-semibold">
                  Naar Periodes
                </Link>
              </AlertDescription>
            </Alert>
          ))}
        </div>
      )}

      {due.length > 0 && (
        <Alert className="mb-6" data-testid="bank-round-due">
          <AlertTitle>Tijd om je bank bij te werken</AlertTitle>
          <AlertDescription className="min-w-0 wrap-anywhere">
            {due.map((a) => (
              <span key={a.id} className="block">
                {a.name}: bij t/m {longDate(a.updatedThrough)}
              </span>
            ))}
            {waiting && (
              <span className="block">
                Nodig voor je btw-aangifte over {waiting.period ?? `kwartaal ${waiting.quarter}`} (uiterlijk {formatDateNl(waiting.dueDate)}).
              </span>
            )}
            <Link href="/bank/bijwerken" className="inline-flex min-h-10 items-center font-semibold">
              Bank bijwerken
            </Link>
          </AlertDescription>
        </Alert>
      )}

      {vat && (
        <div data-testid="card-vat" className="pt-1 pb-8">
          <h2 className="mb-2 max-w-4xl text-[2.625rem] leading-11 tracking-[-0.02em] text-balance md:text-[3.25rem] md:leading-14">
            {vat.totalCents === 0 ? (
              <>
                Je hoeft <span data-testid="vat-amount">geen btw</span> te betalen over {quarter}.
              </>
            ) : payable ? (
              <>
                Je betaalt <span data-testid="vat-amount">{vatAmount}</span> btw over {quarter}.
              </>
            ) : (
              <>
                Je krijgt <span data-testid="vat-amount">{vatAmount}</span> btw terug over {quarter}.
              </>
            )}
          </h2>
          <p className="text-muted-foreground md:text-lg">
            Aangifte uiterlijk {formatDateNl(vat.returnDueDate)}{belgian ? '.' : ', ook in een weekend. Een betaling moet dan al zijn bijgeschreven. Het bedrag is exact en nog niet afgerond.'}{' '}
            <Link href={`/rapporten/btw?jaar=${vat.year}&${reportQuery}`} className="text-foreground underline underline-offset-4 hover:decoration-2 max-md:flex max-md:min-h-10 max-md:items-center">
              Bekijk het btw-rapport
            </Link>
          </p>
          {vat.state === 'imported' && (
            <p className="mt-2 text-muted-foreground" data-testid="vat-imported">
              {belgian ? 'Deze periode is geïmporteerd. De btw-aangifte erover hoort bij je vorige programma.' : 'Dit kwartaal komt uit de auditfile. De btw-aangifte erover hoort bij je vorige pakket.'}
            </p>
          )}
          {vat.outsideReturn && (
            <p className="mt-2 text-warning" data-testid="vat-outside-return">
              {vat.outsideReturn.message}
              {vat.importedTotalCents !== 0 && ` Volgens de auditfile gaat het om ${netVatText(vat.importedTotalCents)}.`}
            </p>
          )}
          {prev?.state === 'open' && (
            <p className="mt-2 text-warning" data-testid="vat-previous-open">
              {prev.month ? `De btw-aangifte van ${vatPeriodName({ kind: 'month', number: prev.month })}` : `Kwartaal ${prev.quarter}`} {prev.year} is nog niet afgesloten (aangifte uiterlijk {formatDateNl(prev.returnDueDate)}).
            </p>
          )}
        </div>
      )}

      <div className="grid border-t border-rule @2xl/main:grid-cols-3 @2xl/main:border-b @2xl/main:py-6">
        <Link href="/bank/verwerken" className={FIGURE} data-testid="card-bank">
          <span className={FIGURE_LABEL}>Banktransacties te verwerken</span>
          <span className={FIGURE_NUMBER}>
            <span className={d.bank.unprocessedCount > 0 ? 'bg-mark px-2.5 text-mark-foreground @2xl/main:-ml-2.5' : undefined} data-testid="bank-unprocessed">
              {d.bank.unprocessedCount}
            </span>
          </span>
          <span className={FIGURE_NOTE}>
            {d.bank.unprocessedCount === 0 ? 'Alles is verwerkt.' : canBook ? 'Naar verwerken' : 'Bekijk de transacties'}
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

      <div className={cn('grid gap-x-10 gap-y-8 pt-7', vat && '@4xl/main:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]')}>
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

        {vat && (
          <section className="min-w-0">
            <h2 className="mb-3 text-lg">Btw {quarter}</h2>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{belgian ? 'Totaal' : 'Rubriek'}</TableHead>
                  <TableHead>Omschrijving</TableHead>
                  <TableHead className="text-right">EUR</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow>
                  <TableCell>{belgian ? 'XX' : '5a'}</TableCell>
                  <TableCell>Verschuldigd</TableCell>
                  <TableCell className="text-right">
                    <Money cents={vat.due5aCents} bare />
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>{belgian ? 'YY' : '5b'}</TableCell>
                  <TableCell>{belgian ? 'Aftrekbaar' : 'Voorbelasting'}</TableCell>
                  <TableCell className="text-right">
                    <Money cents={-vat.input5bCents} bare className="text-foreground" />
                  </TableCell>
                </TableRow>
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell>{belgian ? (payable ? '71' : '72') : 'Totaal'}</TableCell>
                  <TableCell>{payable ? 'Te betalen' : belgian ? 'Terug te krijgen' : 'Terug te vragen'}</TableCell>
                  <TableCell className="text-right">
                    <Money cents={Math.abs(vat.totalCents)} bare />
                  </TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          </section>
        )}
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
