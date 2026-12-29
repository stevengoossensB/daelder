import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { appropriatesResult, hasPrivateBooking } from '@/core/legal-form-profiles';
import { formatSharePercentage } from '@/core/partners';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { type ClosingBlockers, getVatQuarter, listFiscalYearClosings } from '@/services/closing';
import { getLegalFormProfile } from '@/services/legal-form';
import { getPartnerCapital } from '@/services/partners';
import { getPeriodStatus } from '@/services/reports';
import { getVatCheck } from '@/services/vat-check';
import { getVatPeriod } from '@/services/vat-period';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, parseYear, qs } from '../shared';
import { VatCheckLink } from '../btw/controle/check-link';
import { BelgianPeriods } from './belgian-periods';
import { CloseQuarterButton, CloseYearButton, SetFiledOnButton } from './close-buttons';
import { CloseYearDivision } from './close-year-division';
import { Reopenings } from './reopenings';

export const metadata: Metadata = { title: 'Periodes' };

function Blockers({ b, year, quarter }: { b: ClosingBlockers; year: number; quarter: number }) {
  const items: React.ReactNode[] = [];
  if (b.beforeBookkeepingStart) items.push(<li key="start">Dit kwartaal ligt voor de startdatum van de boekhouding.</li>);
  if (b.notEnded) items.push(<li key="ended">Het kwartaal is nog niet voorbij.</li>);
  if (b.previousQuarterOpen) {
    items.push(
      <li key="prev">
        Sluit eerst kwartaal {b.previousQuarterOpen.quarter} {b.previousQuarterOpen.year} af.{' '}
        <Link className="underline underline-offset-4" href={`/rapporten/periodes${qs({ jaar: b.previousQuarterOpen.year })}`}>
          Naar dat kwartaal
        </Link>
      </li>,
    );
  }
  if (b.unprocessedBankTransactions > 0) {
    items.push(
      <li key="bank">
        {b.unprocessedBankTransactions} onverwerkte banktransactie{b.unprocessedBankTransactions === 1 ? '' : 's'} in dit kwartaal (ook van gearchiveerde rekeningen).{' '}
        <Link className="underline underline-offset-4" href="/bank/verwerken">
          Transacties verwerken
        </Link>
      </li>,
    );
  }
  if (b.draftPurchaseDocuments > 0) {
    items.push(
      <li key="drafts">
        {b.draftPurchaseDocuments} conceptbon{b.draftPurchaseDocuments === 1 ? '' : 'nen'} in dit kwartaal of zonder datum.{' '}
        <Link className="underline underline-offset-4" href="/inkoop">
          Naar inkoop
        </Link>
      </li>,
    );
  }
  if (b.vatAccountsMismatch) {
    items.push(
      <li key="mismatch">
        Op Te betalen of Te vorderen btw staan boekingen zonder btw-rubriek, waardoor de aangifte niet met het grootboek klopt. Corrigeer die eerst via een{' '}
        <Link className="underline underline-offset-4" href={`/memoriaal`}>
          memoriaalboeking
        </Link>
        {' '}(kwartaal {quarter} {year}).
      </li>,
    );
  }
  const notes: React.ReactNode[] = [];
  if (b.draftSalesInvoices > 0) {
    notes.push(
      <li key="ds">
        {b.draftSalesInvoices} concept-verkoopfactu{b.draftSalesInvoices === 1 ? 'ur' : 'ren'} met een datum in dit kwartaal. Die houden het afsluiten niet tegen; geef ze een datum in een open periode voor je ze definitief maakt.
      </li>,
    );
  }
  if (b.draftManualEntries > 0) {
    notes.push(
      <li key="dm">
        {b.draftManualEntries} memoriaalconcept{b.draftManualEntries === 1 ? '' : 'en'} met een datum in dit kwartaal. Ook die houden het afsluiten niet tegen.
      </li>,
    );
  }
  if (items.length === 0 && notes.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid={`blockers-${quarter}`}>
      {items.length > 0 && (
        <div data-testid={`blocking-${quarter}`}>
          <p className="font-medium">Nog niet af te sluiten:</p>
          <ul className="mt-1 list-disc pl-5 text-muted-foreground">{items}</ul>
        </div>
      )}
      {notes.length > 0 && (
        <div data-testid={`notes-${quarter}`}>
          <p className="font-medium">Ter info:</p>
          <ul className="mt-1 list-disc pl-5 text-muted-foreground">{notes}</ul>
        </div>
      )}
    </div>
  );
}

export default async function PeriodesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const year = parseYear(sp);
  if ((await getAdministration(ctx)).bookkeepingCountry === 'BE') return <BelgianPeriods ctx={ctx} year={year} />;
  const [status, profile, vatPeriod] = await Promise.all([getPeriodStatus(ctx, { year }), getLegalFormProfile(ctx), getVatPeriod(ctx)]);
  const { words } = profile;
  const appropriates = appropriatesResult(profile);
  const terms = status.annualAccounts;
  // Without VAT returns there are no quarters, only the year.
  const withVat = vatPeriod !== 'none';
  const details = await Promise.all(status.quarters.map((q) => getVatQuarter(ctx, { year, quarter: q.quarter })));
  const check = await getVatCheck(ctx, { year });
  const { items: closings } = await listFiscalYearClosings(ctx);
  const yearClosing = closings.find((c) => c.year === year) ?? null;
  const allVatLocked = status.quarters.every((q) => q.vatLocked);
  // What a vof or maatschap divides when the year is closed, with the proposal on percentage.
  const division = profile.hasPartners && !status.yearClosed ? await getPartnerCapital(ctx, { year }) : null;
  const [canCloseQuarter, canCloseYear, canSetFiledOn, canAppropriate] = await Promise.all([
    sessionCan('vat_quarter.close'),
    sessionCan('fiscal_year.close'),
    sessionCan('vat_return.set_filed_on'),
    sessionCan('result_appropriation.create_draft'),
  ]);

  return (
    <div className="max-w-5xl">
      <ReportHeader title={`Periodes, ${year}`} description={`${withVat ? 'Een kwartaal sluit je af na de btw-aangifte, het jaar daarna.' : 'Een jaar sluit je af als het voorbij is en alles is verwerkt.'} Afsluiten kan in de app niet ongedaan worden gemaakt; correcties gaan in de eerstvolgende open periode.`}>
        <FilterForm>
          <YearSelect year={year} />
        </FilterForm>
      </ReportHeader>
      {withVat && (
        <div className="grid gap-x-10 @3xl/main:grid-cols-2" data-testid="period-quarters">
          {status.quarters.map((q) => {
            const d = details[q.quarter - 1]!;
            const label = q.fullLocked ? 'Jaar afgesloten' : q.vatLocked ? 'Btw afgesloten' : 'Open';
            return (
              <section key={q.quarter} className="flex flex-col gap-3 border-t border-rule pt-4 pb-8" data-testid={`quarter-${q.quarter}`} aria-label={`Kwartaal ${q.quarter}`}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg">
                    Kwartaal {q.quarter} <span className="text-sm font-normal text-muted-foreground">({formatDateNl(q.from)} - {formatDateNl(q.to)})</span>
                  </h2>
                  <Badge variant={q.vatLocked || q.fullLocked ? 'secondary' : 'outline'} data-testid={`quarter-status-${q.quarter}`}>
                    {label}
                  </Badge>
                </div>
                {d.vatReturn && (
                  <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
                    <dt>Verschuldigd (5a)</dt>
                    <dd className="text-right"><Money cents={d.vatReturn.due5a.roundedCents} /></dd>
                    <dt>Voorbelasting (5b)</dt>
                    <dd className="text-right"><Money cents={d.vatReturn.input5b.roundedCents} /></dd>
                    <dt className="font-medium">{(d.payableCents ?? 0) < 0 ? 'Terug te vragen' : 'Te betalen'} (afgerond)</dt>
                    <dd className="text-right font-medium" data-testid={`quarter-payable-${q.quarter}`}><Money cents={Math.abs(d.payableCents ?? 0)} /></dd>
                    {d.roundingCents !== null && d.roundingCents !== 0 && (
                      <>
                        <dt className="text-muted-foreground">Afrondingsverschil</dt>
                        <dd className="text-right"><Money cents={d.roundingCents} /></dd>
                      </>
                    )}
                  </dl>
                )}
                {d.closed && d.closedAt && (
                  <p className="text-sm text-muted-foreground">
                    Afgesloten op {formatDateNl(d.closedAt.slice(0, 10))}
                    {d.filedOn ? `; aangifte gedaan op ${formatDateNl(d.filedOn)}` : ''}.
                  </p>
                )}
                {d.closed && !d.filedOn && d.vatReturnId && canSetFiledOn && <SetFiledOnButton vatReturnId={d.vatReturnId} quarter={q.quarter} />}
                {!d.closed && !q.vatLocked && (
                  <>
                    <p className="text-sm text-muted-foreground">Uiterste aangiftedatum: {formatDateNl(q.returnDueDate)}.</p>
                    {d.blockers && <Blockers b={d.blockers} year={year} quarter={q.quarter} />}
                    {canCloseQuarter && <CloseQuarterButton
                      year={year}
                      quarter={q.quarter}
                      canClose={d.canClose}
                      payableLabel={`${(d.payableCents ?? 0) < 0 ? 'terug te vragen' : 'te betalen'}: ${new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' }).format(Math.abs(d.payableCents ?? 0) / 100)}`}
                    />}
                  </>
                )}
                <Reopenings items={status.reopenings.filter((r) => r.quarter === q.quarter)} />
                <VatCheckLink check={check} year={year} period={`k${q.quarter}`} from={q.from} to={q.to} />
                <Link className="inline-flex min-h-10 items-center self-start text-sm underline underline-offset-4" href={`/rapporten/btw${qs({ jaar: year, kwartaal: q.quarter })}`}>
                  Btw-overzicht bekijken
                </Link>
              </section>
            );
          })}
        </div>
      )}
      <section className="flex max-w-2xl flex-col gap-3 border-t border-rule pt-4" data-testid="year-status">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg">Boekjaar {year}</h2>
          <Badge variant={status.yearClosed ? 'secondary' : 'outline'}>{status.yearClosed ? 'Jaar afgesloten' : 'Open'}</Badge>
        </div>
        {yearClosing && (
          <p className="text-sm text-muted-foreground">
            Afgesloten op {formatDateNl(yearClosing.closedAt.slice(0, 10))}. {appropriates ? 'Resultaat na belasting' : profile.advancesAccount ? words.result.profit : 'Resultaat'}: <Money cents={yearClosing.resultCents} />
            {appropriates && ', geboekt naar onverdeeld resultaat'}
            {yearClosing.priorYearsResultCents !== 0 && <>; resultaat eerdere jaren: <Money cents={yearClosing.priorYearsResultCents} /></>}
            {profile.advancesAccount && ', geboekt naar vrij vermogen'}
            {!appropriates && hasPrivateBooking(profile) && <>; {words.privateInline}: <Money cents={yearClosing.privateCents} /></>}.
          </p>
        )}
        {yearClosing?.distribution && (
          <div className="flex flex-col gap-1 text-sm" data-testid="year-distribution">
            <h3 className="font-semibold">Verdeling van het resultaat</h3>
            <dl>
              {yearClosing.distribution.map((d) => (
                <div key={d.partnerId} className="grid grid-cols-[1fr_auto] gap-x-4 border-b py-1">
                  <dt className="min-w-0 wrap-anywhere">
                    {d.name} <span className="text-muted-foreground">({formatSharePercentage(d.profitSharePpm)}%)</span>
                  </dt>
                  <dd className="text-right"><Money cents={d.amountCents} /></dd>
                </div>
              ))}
            </dl>
          </div>
        )}
        {appropriates && status.yearClosed && (
          <Link className="inline-flex min-h-10 items-center self-start font-semibold underline underline-offset-4" href={`/rapporten/resultaatbestemming${qs({ jaar: year })}`}>
            {canAppropriate ? 'Resultaat bestemmen' : 'Resultaatbestemming bekijken'}
          </Link>
        )}
        {!status.yearClosed && (
          <>
            {!allVatLocked && <p className="text-sm text-muted-foreground">Het jaar sluit pas als alle kwartalen vanaf de start van de boekhouding zijn afgesloten.</p>}
            {canCloseYear &&
              (division ? (
                <CloseYearDivision
                  key={year}
                  year={year}
                  explanation={words.closingExplanation}
                  resultCents={division.undividedResultCents}
                  partners={division.partners.map((p) => ({ id: p.partnerId, name: p.name, percentage: p.profitSharePercentage, proposedCents: p.proposedShareCents ?? 0 }))}
                />
              ) : (
                <CloseYearButton year={year} disabled={false} explanation={words.closingExplanation} />
              ))}
          </>
        )}
        <Reopenings items={status.reopenings.filter((r) => r.kind === 'year')} />
        {terms && (
          <div className="mt-3 flex flex-col gap-2 text-sm" data-testid="annual-accounts-terms">
            <h3 className="font-semibold">Termijnen jaarrekening</h3>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
              <dt>Opmaken door het bestuur</dt>
              <dd className="text-right">{formatDateNl(terms.prepareBy)}</dd>
              <dt>Vaststellen door de aandeelhouders</dt>
              <dd className="text-right">{formatDateNl(terms.adoptBy)}</dd>
              <dt>Deponeren bij KVK, bij vaststelling op die laatste dag</dt>
              <dd className="text-right">{formatDateNl(terms.fileBy)}</dd>
              <dt>Deponeren met uitstel, als alle aandeelhouders ook bestuurder zijn</dt>
              <dd className="text-right">{formatDateNl(terms.fileByAllDirectors)}</dd>
              <dt>Deponeren met uitstel, in andere gevallen</dt>
              <dd className="text-right">{formatDateNl(terms.latestFileBy)}</dd>
            </dl>
            <p className="text-muted-foreground">
              De eerste drie data gelden zonder uitstel. Dit is een signaal, geen advies; je statuten kunnen anders bepalen. Opstellen en deponeren doe je buiten Daelder.
            </p>
          </div>
        )}
        {status.annualDocuments && (
          <div className="mt-3 flex flex-col gap-2 text-sm" data-testid="annual-documents">
            <h3 className="font-semibold">Jaarstukken</h3>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
              <dt>Balans en staat van baten en lasten, binnen zes maanden</dt>
              <dd className="text-right">{formatDateNl(status.annualDocuments.prepareBy)}</dd>
            </dl>
            <p className="text-muted-foreground">
              Bij een vereniging kan de algemene vergadering die termijn verlengen. Je statuten kunnen anders bepalen. Dit is een signaal, geen advies.
            </p>
            <p className="text-muted-foreground">Drijft je organisatie een onderneming, dan kan vennootschapsbelasting spelen. Daelder rekent dat niet uit.</p>
          </div>
        )}
      </section>
    </div>
  );
}
