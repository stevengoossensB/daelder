import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { centsAsDecimal } from '@/core/money';
import { optionalBps, optionalCents } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { currentAccountInterestInput, getCurrentAccountInterest } from '@/services/belgium/current-account-interest';
import { ServiceError } from '@/services/context';
import { getBookkeepingCountry } from '@/services/country';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, parseYear } from '../../shared';
import { createInterestDraftAction } from './actions';

export const metadata: Metadata = { title: 'Rente op de rekening-courant' };

const percent = (bps: number | null) => (bps === null ? '' : centsAsDecimal(bps).replace('.', ','));
const amount = (cents: number) => centsAsDecimal(cents).replace('.', ',');

/** The rates in the address, or the message about what cannot be read. An empty field is a choice too: no interest. */
function chosen(params: Record<string, string | string[] | undefined>) {
  const form = new FormData();
  for (const k of ['debet', 'credit', 'grens']) if (typeof params[k] === 'string') form.set(k, params[k]);
  try {
    const rates = {
      ...(form.has('debet') ? { debitRateBps: optionalBps(form, 'debet', 'Rentevoet debetstand') ?? null } : {}),
      ...(form.has('credit') ? { creditRateBps: optionalBps(form, 'credit', 'Rentevoet creditstand') ?? null } : {}),
      ...(form.has('grens') ? { limitCents: optionalCents(form, 'grens', 'Reserves en kapitaal') ?? null } : {}),
    };
    if (!currentAccountInterestInput.omit({ year: true }).safeParse(rates).success) return { rates: {}, error: 'Vul een rentevoet tussen 0 en 50 procent in, en een bedrag dat niet negatief is.' };
    return { rates, error: null };
  } catch (e) {
    if (e instanceof ServiceError) return { rates: {}, error: e.message };
    throw e;
  }
}

/** Interest between the company and its director over a year (BE93). */
export default async function CurrentAccountPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const params = await searchParams;
  const year = parseYear(params);
  const { rates, error } = chosen(params);
  const v = await getCurrentAccountInterest(ctx, { year, ...rates });
  const rows = [
    ['debit', `Debetrente (${v.debitDays} dagen)`, v.debitInterestCents, 'De bestuurder is die aan de vennootschap verschuldigd.'],
    ['credit', `Creditrente, bruto (${v.creditDays} dagen)`, v.creditInterestCents, 'De vennootschap is die aan de bestuurder verschuldigd.'],
    ['withholding', 'Roerende voorheffing op de creditrente, 30%', v.withholdingCents, 'De vennootschap houdt ze in en stort ze door.'],
    ['benefit', 'Voordeel van alle aard', v.benefitCents, 'Het gemiddelde van de debetstand op de eerste en de laatste dag van elke maand, tegen de referentierentevoet, min de aangerekende debetrente. Ook met de referentierentevoet kan er een klein bedrag overblijven, omdat de debetrente per dag telt.'],
    ['dividend', 'Creditrente die als dividend kan gelden', v.dividendPartCents, 'Wat boven de marktrente ligt, of wordt betaald op het deel van de schuld boven de belaste reserves en het gestorte kapitaal. Dat deel is niet aftrekbaar.'],
  ] as const;
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Rente op de rekening-courant, ${year}`} description="De rente tussen de vennootschap en de bestuurder, berekend op het saldo van elke dag. Je kiest zelf de rentevoeten. Bedragen in EUR.">
        <FilterForm>
          <YearSelect year={year} />
        </FilterForm>
      </ReportHeader>
      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {v.notices.length > 0 && (
        <Alert className="mb-4" data-testid="interest-notices">
          <AlertDescription>
            {v.notices.map((n) => (
              <p key={n}>{n}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}
      {v.available && (
        <>
          <form key={year} method="get" className="mb-6 flex max-w-2xl flex-col gap-5 text-sm" data-testid="interest-rates">
            <input type="hidden" name="jaar" value={year} />
            <div className="grid gap-5 @2xl/main:grid-cols-2">
              <Field label="Rentevoet debetstand (%)" htmlFor="rate-debit" hint={v.referenceRateBps === null ? `Voor ${year} is er nog geen officiële rentevoet bekend.` : `Officiële referentierentevoet voor ${year}: ${percent(v.referenceRateBps)}%.`}>
                <Input id="rate-debit" name="debet" inputMode="decimal" className="text-right" defaultValue={percent(v.debitRateBps)} />
              </Field>
              <Field label="Rentevoet creditstand (%)" htmlFor="rate-credit" hint={v.marketRateBps === null ? 'Laat leeg als er geen rente wordt toegekend.' : `Hoogste marktrente voor ${year}: ${percent(v.marketRateBps)}%. Laat leeg als er geen rente wordt toegekend.`}>
                <Input id="rate-credit" name="credit" inputMode="decimal" className="text-right" defaultValue={percent(v.creditRateBps)} />
              </Field>
            </div>
            <Field label="Belaste reserves en gestort kapitaal" htmlFor="rate-limit" hint={`Volgens de boeken ${amount(v.limitFromBooksCents)}: de reserves bij het begin en het kapitaal aan het einde van het jaar.`}>
              <Input id="rate-limit" name="grens" inputMode="decimal" className="text-right" defaultValue={v.limitCents === v.limitFromBooksCents ? '' : amount(v.limitCents)} />
            </Field>
            <Button type="submit" variant="outline" className="self-start">
              Berekenen
            </Button>
          </form>
          <Table data-testid="interest-table">
            <TableBody>
              {rows.map(([key, label, cents, help]) => (
                <TableRow key={key} data-testid={`interest-${key}`}>
                  <TableCell className="whitespace-normal">
                    {label}
                    <p className="text-sm text-muted-foreground">{help}</p>
                  </TableCell>
                  <TableCell className="text-right align-top">{cents === null ? <span className="text-muted-foreground">Niet berekend</span> : <Money cents={cents} bare />}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="my-6">
            {v.entry ? (
              <p data-testid="interest-entry">
                De rente van {year} staat{' '}
                <Link className="underline underline-offset-4" href={`/memoriaal/${v.entry.manualEntryId}`}>
                  {v.entry.status === 'draft' ? 'als concept klaar bij Memoriaal' : 'definitief in de boeken'}
                </Link>
                : debetrente <Money cents={v.entry.debitInterestCents} />, creditrente <Money cents={v.entry.creditInterestCents} />.
              </p>
            ) : (
              <ActionForm key={`${v.debitRateBps}:${v.creditRateBps}:${v.limitCents}`} action={createInterestDraftAction} needs="current_account.interest_draft" submit="Boeking klaarzetten" testId="interest-draft">
                <input type="hidden" name="year" value={year} />
                <input type="hidden" name="debet" value={percent(v.debitRateBps)} />
                <input type="hidden" name="credit" value={percent(v.creditRateBps)} />
                <input type="hidden" name="grens" value={v.limitCents === v.limitFromBooksCents || v.limitCents < 0 ? '' : amount(v.limitCents)} />
              </ActionForm>
            )}
          </div>
          <details>
            <summary className="cursor-pointer text-lg">Stand per periode</summary>
            <p className="mt-2 text-sm text-muted-foreground">Debet: de bestuurder is de vennootschap geld schuldig. De renteboeking zelf telt niet mee.</p>
            <Table className="mt-2" data-testid="interest-periods">
              <TableHeader>
                <TableRow>
                  <TableHead>Van</TableHead>
                  <TableHead>Tot en met</TableHead>
                  <TableHead className="text-right">Dagen</TableHead>
                  <TableHead className="text-right">Debet</TableHead>
                  <TableHead className="text-right">Credit</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {v.periods.map((p) => (
                  <TableRow key={p.from}>
                    <TableCell>{formatDateNl(p.from)}</TableCell>
                    <TableCell>{formatDateNl(p.to)}</TableCell>
                    <TableCell className="text-right">{p.days}</TableCell>
                    <TableCell className="text-right">{p.balanceCents > 0 && <Money cents={p.balanceCents} bare />}</TableCell>
                    <TableCell className="text-right">{p.balanceCents < 0 && <Money cents={0 - p.balanceCents} bare />}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </details>
        </>
      )}
    </div>
  );
}
