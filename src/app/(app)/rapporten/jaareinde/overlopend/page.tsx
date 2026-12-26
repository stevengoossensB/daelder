import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Badge } from '@/components/ui/badge';
import { requireSessionCtx } from '@/lib/session';
import { type Accrual, listAccruals } from '@/services/belgium/accruals';
import { getBookkeepingCountry } from '@/services/country';
import { FilterForm, Money, ReportHeader, SourceLink, YearSelect, currentYear, formatDateNl, parseYear } from '../../shared';
import { deleteAccrualAction, postAccrualAction, reverseAccrualAction } from './actions';

export const metadata: Metadata = { title: 'Over twee jaren' };

const STATUS: Record<Accrual['status'], string> = { draft: 'Concept', posted: 'Geboekt', reversed: 'Tegengeboekt' };

/** Costs and income spread over the end of a year: Belgium only (BE31). */
export default async function OverlopendPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const year = parseYear(sp, currentYear() - 1);
  const { items } = await listAccruals(ctx, { year });
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Over twee jaren, ${year} en ${year + 1}`} description="Kosten en opbrengsten waarvan een deel bij het andere jaar hoort, zoals een verzekering die doorloopt. Bedragen in EUR.">
        <FilterForm><YearSelect year={year} /></FilterForm>
      </ReportHeader>
      <p className="mb-4 text-sm">
        Kies in het <Link className="underline underline-offset-4" href={`/rapporten/journaal?van=${year}-01-01&tot=${year + 1}-12-31`}>journaal</Link> of bij een geboekt inkoopstuk &quot;Over twee jaren verdelen&quot;. Daelder zet dan twee boekingen klaar: op 31 december {year} en de terugname op 1 januari {year + 1}.
      </p>
      {items.length === 0 && <p className="border-t border-rule py-4 text-sm text-muted-foreground">Nog niets verdeeld over deze jaren.</p>}
      {items.map((a) => (
        <section key={a.id} className="flex flex-col gap-3 border-t border-rule py-4 text-sm" data-testid="accrual">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-medium">{a.source.description}</h2>
            <span className="flex gap-1">
              <Badge variant={a.status === 'posted' ? 'secondary' : 'outline'}>{STATUS[a.status]}</Badge>
              {a.sourceReversed && a.status !== 'reversed' && <Badge variant="destructive">Bron tegengeboekt</Badge>}
            </span>
          </div>
          <p>
            <Money cents={a.amountCents} /> op {a.account} hoort bij {a.direction === 'next' ? a.year + 1 : a.year}. Boeking {a.source.entryNo} van {formatDateNl(a.source.date)}:{' '}
            <SourceLink sourceType={a.source.sourceType} sourceId={a.source.sourceId} privatePayment="" />.
          </p>
          {a.sourceReversed && a.status === 'posted' && <p>De oorspronkelijke boeking is tegengeboekt of gecrediteerd. Boek deze twee ook tegen.</p>}
          <p className="flex flex-wrap gap-x-4">
            <Link className="underline underline-offset-4" href={`/memoriaal/${a.firstManualEntryId}`}>Boeking 31 december {a.year}</Link>
            <Link className="underline underline-offset-4" href={`/memoriaal/${a.secondManualEntryId}`}>Boeking 1 januari {a.year + 1}</Link>
          </p>
          <div className="flex flex-wrap gap-3">
            {a.status === 'draft' && !a.sourceReversed && <ActionForm action={postAccrualAction} needs="accrual.post" submit="Beide definitief maken" testId="accrual-post"><input type="hidden" name="id" value={a.id} /></ActionForm>}
            {a.status === 'draft' && <ActionForm action={deleteAccrualAction} needs="accrual.delete_draft" submit="Concept verwijderen" variant="outline"><input type="hidden" name="id" value={a.id} /></ActionForm>}
            {a.status === 'posted' && <ActionForm action={reverseAccrualAction} needs="accrual.reverse" submit="Beide tegenboeken" variant="outline" testId="accrual-reverse"><input type="hidden" name="id" value={a.id} /></ActionForm>}
          </div>
        </section>
      ))}
    </div>
  );
}
