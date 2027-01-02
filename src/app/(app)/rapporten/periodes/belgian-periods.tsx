import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { type VatPeriod, vatPeriodLabel, vatPeriodName } from '@/core/belgium/periods';
import { sessionCan } from '@/lib/session';
import { listFixedAssets } from '@/services/belgium/fixed-assets';
import { type ClosingBlockers, getVatPeriod } from '@/services/belgium/closing';
import { listFiscalYearClosings } from '@/services/closing';
import { type Ctx } from '@/services/context';
import { getLegalFormProfile } from '@/services/legal-form';
import { getPeriodStatus } from '@/services/reports';
import { getVatCheck } from '@/services/vat-check';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, qs } from '../shared';
import { VatCheckLink } from '../btw/controle/check-link';
import { ClosePeriodButton, IntervatButtons, SetPeriodFiledOnButton } from './belgian-buttons';
import { CloseYearButton } from './close-buttons';
import { Reopenings } from './reopenings';

const capital = (t: string) => t.replace(/^./, (c) => c.toUpperCase());
const idOf = (p: Pick<VatPeriod, 'kind' | 'number'>) => `${p.kind === 'month' ? 'm' : 'k'}${p.number}`;

function Blockers({ b, id, label }: { b: ClosingBlockers; id: string; label: string }) {
  const items: React.ReactNode[] = [];
  if (b.beforeBookkeepingStart) items.push(<li key="start">Deze periode ligt voor de startdatum van de boekhouding.</li>);
  if (b.notEnded) items.push(<li key="ended">De periode is nog niet voorbij.</li>);
  if (b.previousPeriodOpen) {
    items.push(
      <li key="prev">
        Sluit eerst {b.previousPeriodOpen.label} af.{' '}
        <Link className="underline underline-offset-4" href={`/rapporten/periodes${qs({ jaar: b.previousPeriodOpen.year })}`}>
          Naar die periode
        </Link>
      </li>,
    );
  }
  if (b.unprocessedBankTransactions > 0) {
    items.push(
      <li key="bank">
        {b.unprocessedBankTransactions} onverwerkte banktransactie{b.unprocessedBankTransactions === 1 ? '' : 's'} in deze periode (ook van gearchiveerde rekeningen).{' '}
        <Link className="underline underline-offset-4" href="/bank/verwerken">
          Transacties verwerken
        </Link>
      </li>,
    );
  }
  if (b.draftPurchaseDocuments > 0) {
    items.push(
      <li key="drafts">
        {b.draftPurchaseDocuments} conceptbon{b.draftPurchaseDocuments === 1 ? '' : 'nen'} in deze periode of zonder datum.{' '}
        <Link className="underline underline-offset-4" href="/inkoop">
          Naar inkoop
        </Link>
      </li>,
    );
  }
  if (b.vatAccountsMismatch) {
    items.push(
      <li key="mismatch">
        Op Verschuldigde of Terugvorderbare btw staan boekingen zonder btw-code, waardoor de aangifte niet met het grootboek klopt. Corrigeer die eerst via een{' '}
        <Link className="underline underline-offset-4" href={`/memoriaal`}>
          memoriaalboeking
        </Link>
        {' '}({label}).
      </li>,
    );
  }
  const notes: React.ReactNode[] = [];
  if (b.draftSalesInvoices > 0) {
    notes.push(
      <li key="ds">
        {b.draftSalesInvoices} concept-verkoopfactu{b.draftSalesInvoices === 1 ? 'ur' : 'ren'} met een datum in deze periode. Die houden het afsluiten niet tegen; geef ze een datum in een open periode voor je ze definitief maakt.
      </li>,
    );
  }
  if (b.draftManualEntries > 0) {
    notes.push(
      <li key="dm">
        {b.draftManualEntries} memoriaalconcept{b.draftManualEntries === 1 ? '' : 'en'} met een datum in deze periode. Ook die houden het afsluiten niet tegen.
      </li>,
    );
  }
  if (items.length === 0 && notes.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid={`blockers-${id}`}>
      {items.length > 0 && (
        <div data-testid={`blocking-${id}`}>
          <p className="font-medium">Nog niet af te sluiten:</p>
          <ul className="mt-1 list-disc pl-5 text-muted-foreground">{items}</ul>
        </div>
      )}
      {notes.length > 0 && (
        <div data-testid={`notes-${id}`}>
          <p className="font-medium">Ter info:</p>
          <ul className="mt-1 list-disc pl-5 text-muted-foreground">{notes}</ul>
        </div>
      )}
    </div>
  );
}

/** The VAT periods and the year of a Belgian administration, with the files for Intervat. */
export async function BelgianPeriods({ ctx, year }: { ctx: Ctx; year: number }) {
  const [status, { words, privateBooking }] = await Promise.all([getPeriodStatus(ctx, { year }), getLegalFormProfile(ctx)]);
  const periods = status.vatPeriods ?? [];
  const details = await Promise.all(periods.map((p) => getVatPeriod(ctx, { year, ...(p.kind === 'month' ? { month: p.number } : { quarter: p.number }) })));
  const register = await listFixedAssets(ctx, { year });
  const missingDepreciation = register.dueCents + register.earlierYearsOpen.reduce((n, y) => n + y.amountCents, 0);
  const check = await getVatCheck(ctx, { year });
  const { items: closings } = await listFiscalYearClosings(ctx);
  const yearClosing = closings.find((c) => c.year === year) ?? null;
  const [canClosePeriod, canCloseYear, canSetFiledOn] = await Promise.all([sessionCan('vat_period.close'), sessionCan('fiscal_year.close'), sessionCan('vat_return.set_filed_on')]);
  const allVatLocked = periods.every((p) => p.state !== 'open');
  const yearWarnings = [...status.warnings, ...status.clearingBalances.map((c) => c.message)];

  return (
    <div className="max-w-5xl">
      <ReportHeader title={`Periodes, ${year}`} description="Sluit elke btw-periode af en dien daarna de aangifte in met het bestand voor Intervat; het boekjaar volgt daarna. Afsluiten kan in de app niet ongedaan worden gemaakt; correcties gaan in de eerstvolgende open periode.">
        <FilterForm>
          <YearSelect year={year} />
        </FilterForm>
      </ReportHeader>
      <div className="grid gap-x-10 @3xl/main:grid-cols-2" data-testid="vat-periods">
        {periods.map((p, i) => {
          const d = details[i]!;
          const id = idOf(p);
          const ref = { kind: p.kind, year: p.year, number: p.number };
          const imported = p.state === 'imported';
          const label = imported ? 'Geïmporteerd' : p.fullLocked ? 'Jaar afgesloten' : p.vatLocked ? 'Btw afgesloten' : p.state === 'before_start' ? 'Voor de start' : 'Open';
          const grids = d.vatReturn?.grids;
          return (
            <section key={id} className="flex flex-col gap-3 border-t border-rule pt-4 pb-8" data-testid={`period-${id}`} aria-label={capital(vatPeriodName(p))}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg">
                  {capital(vatPeriodName(p))} <span className="text-sm font-normal text-muted-foreground">({formatDateNl(p.start)} - {formatDateNl(p.end)})</span>
                </h2>
                <Badge variant={p.state !== 'open' ? 'secondary' : 'outline'} data-testid={`period-status-${id}`}>
                  {label}
                </Badge>
              </div>
              {imported && <p className="text-sm text-muted-foreground">Deze periode is geïmporteerd. De btw-aangifte erover heb je met je vorige programma gedaan, dus hier is niets af te sluiten.</p>}
              {d.outsideReturn && <p className="text-sm font-semibold text-warning" data-testid={`outside-return-${id}`}>{d.outsideReturn.message}</p>}
              {d.vatReturn && (
                <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
                  <dt>Verschuldigde btw (XX)</dt>
                  <dd className="text-right"><Money cents={d.vatReturn.dueCents} /></dd>
                  <dt>Aftrekbare btw (YY)</dt>
                  <dd className="text-right"><Money cents={d.vatReturn.deductibleCents} /></dd>
                  <dt className="font-medium">{(d.payableCents ?? 0) < 0 ? 'Terug te krijgen (72)' : 'Te betalen (71)'}</dt>
                  <dd className="text-right font-medium" data-testid={`period-payable-${id}`}><Money cents={Math.abs(d.payableCents ?? 0)} /></dd>
                </dl>
              )}
              {d.closed && d.closedAt && (
                <p className="text-sm text-muted-foreground">
                  Afgesloten op {formatDateNl(d.closedAt.slice(0, 10))}
                  {d.filedOn ? `; aangifte gedaan op ${formatDateNl(d.filedOn)}` : ''}.
                </p>
              )}
              {d.closed && !d.filedOn && d.vatReturnId && canSetFiledOn && <SetPeriodFiledOnButton vatReturnId={d.vatReturnId} period={ref} />}
              {d.closed && d.vatReturnId && grids && (
                <IntervatButtons period={ref} credit={(d.payableCents ?? 0) < 0} lastOfYear={p.end.endsWith('-12-31')} hasIntra={grids['44'] !== 0 || grids['46'] !== 0 || grids['48'] !== 0} />
              )}
              {!d.closed && !p.vatLocked && !imported && (
                <>
                  <p className="text-sm text-muted-foreground">Uiterste aangiftedatum: {formatDateNl(p.returnDueDate)}.</p>
                  {d.blockers && <Blockers b={d.blockers} id={id} label={vatPeriodLabel(p)} />}
                  {canClosePeriod && <ClosePeriodButton
                    period={ref}
                    label={capital(vatPeriodLabel(p))}
                    canClose={d.canClose}
                    payableLabel={`${(d.payableCents ?? 0) < 0 ? 'terug te krijgen' : 'te betalen'}: ${new Intl.NumberFormat('nl-BE', { style: 'currency', currency: 'EUR' }).format(Math.abs(d.payableCents ?? 0) / 100)}`}
                  />}
                </>
              )}
              <Reopenings items={status.reopenings.filter((r) => r.kind === p.kind && (r.month ?? r.quarter) === p.number)} />
              <VatCheckLink check={check} year={year} period={id} from={p.start} to={p.end} />
              <Link className="inline-flex min-h-10 items-center self-start text-sm underline underline-offset-4" href={`/rapporten/btw${qs({ jaar: year, periode: id })}`}>
                Btw-overzicht bekijken
              </Link>
            </section>
          );
        })}
      </div>
      <section className="flex max-w-2xl flex-col gap-3 border-t border-rule pt-4" data-testid="year-status">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg">Boekjaar {year}</h2>
          <Badge variant={status.yearClosed ? 'secondary' : 'outline'}>{status.yearClosed ? 'Jaar afgesloten' : 'Open'}</Badge>
        </div>
        {yearClosing && (
          <p className="text-sm text-muted-foreground">
            Afgesloten op {formatDateNl(yearClosing.closedAt.slice(0, 10))}. Resultaat: <Money cents={yearClosing.resultCents} />
            {privateBooking && (
              <>
                ; {words.privateInline}: <Money cents={yearClosing.privateCents} />
              </>
            )}
            .
          </p>
        )}
        {!status.yearClosed && (
          <>
            {!allVatLocked && <p className="text-sm text-muted-foreground">Het jaar sluit pas als alle btw-perioden vanaf de start van de boekhouding zijn afgesloten.</p>}
            {missingDepreciation > 0 && (
              <p className="text-sm" data-testid="missing-depreciation">
                Let op: er is nog <Money cents={missingDepreciation} /> afschrijving niet definitief geboekt.{' '}
                <Link className="underline underline-offset-4" href={`/rapporten/jaareinde/activa${qs({ jaar: year })}`}>
                  Naar het activaregister
                </Link>
              </p>
            )}
            {canCloseYear && <CloseYearButton year={year} disabled={false} explanation={words.closingExplanation} warnings={yearWarnings} />}
          </>
        )}
        <Reopenings items={status.reopenings.filter((r) => r.kind === 'year')} />
      </section>
    </div>
  );
}
