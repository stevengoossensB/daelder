import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { appropriatesResult } from '@/core/legal-form-profiles';
import { RoleNotice } from '@/components/role-notice';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getLegalFormProfile } from '@/services/legal-form';
import { todayInNetherlands } from '@/services/reports';
import { getResultAppropriation } from '@/services/result-appropriation';
import { FilterForm, Money, ReportHeader, YearSelect, currentYear, parseYear, qs } from '../shared';
import { AppropriationForm } from './appropriation-form';

export const metadata: Metadata = { title: 'Resultaatbestemming' };

export default async function ResultaatbestemmingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  if (!appropriatesResult(await getLegalFormProfile(ctx))) notFound();
  // Without a year in the URL: the year that just ended, which is the one a decision is usually about.
  const year = parseYear(sp, currentYear() - 1);
  const [start, canCreate] = await Promise.all([getResultAppropriation(ctx, { year }), sessionCan('result_appropriation.create_draft')]);
  return (
    <div className="max-w-2xl">
      <ReportHeader title={`Resultaatbestemming ${year}`} description="Na het besluit van de aandeelhouders. Bedragen in EUR.">
        <FilterForm>
          <YearSelect year={year} />
        </FilterForm>
      </ReportHeader>
      {!start.yearClosed ? (
        <p data-testid="appropriation-not-closed">
          Sluit eerst boekjaar {year} af; daarna staat het resultaat op Onverdeeld resultaat.{' '}
          <Link className="underline underline-offset-4" href={`/rapporten/periodes${qs({ jaar: year })}`}>
            Naar periodes
          </Link>
        </p>
      ) : start.appropriateWithYear !== null && !start.draftId ? (
        <p data-testid="appropriation-with-year">
          Dit resultaat is niet meer apart te bestemmen.{' '}
          <Link className="underline underline-offset-4" href={qs({ jaar: start.appropriateWithYear })}>
            Bestem wat er nog staat via boekjaar {start.appropriateWithYear}
          </Link>
          .
        </p>
      ) : (
        <div className="flex flex-col gap-6">
          {start.appropriateWithYear === null && (
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 border-t border-rule pt-4">
              <dt>Onverdeeld resultaat, tot en met {year}</dt>
              <dd className="text-right font-semibold" data-testid="appropriation-result">
                <Money cents={start.resultCents} />
              </dd>
              <dt>Overige reserves</dt>
              <dd className="text-right" data-testid="appropriation-reserves">
                <Money cents={start.otherReservesCents} />
              </dd>
            </dl>
          )}
          {canCreate || start.draftId ? (
            <AppropriationForm
              key={year}
              year={year}
              resultCents={start.resultCents}
              reserves={start.reserves}
              draftId={start.draftId}
              today={todayInNetherlands()}
            />
          ) : (
            <RoleNotice back={{ href: `/rapporten/periodes${qs({ jaar: year })}`, label: 'Terug naar periodes' }} />
          )}
        </div>
      )}
    </div>
  );
}
