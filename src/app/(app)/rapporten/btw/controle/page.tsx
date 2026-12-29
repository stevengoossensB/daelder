import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { type VatPeriodKind, periodsPerYear, vatPeriodName } from '@/core/belgium/periods';
import { VAT_CHECKS, VAT_CHECK_TITLES } from '@/core/vat-check';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { type VatCheckFinding, getVatCheck } from '@/services/vat-check';
import { FilterField, FilterForm, ReportHeader, YearSelect, formatDateNl, param, parseYear, qs } from '../../shared';
import { selectedPeriod } from '../belgian-report';
import { explainVatAction, withdrawVatAction } from './actions';

export const metadata: Metadata = { title: 'Controle voor de btw-aangifte' };

function FindingItem({ f, year }: { f: VatCheckFinding; year: number }) {
  const hidden = (
    <>
      <input type="hidden" name="year" value={year} />
      <input type="hidden" name="key" value={f.key} />
      <input type="hidden" name="fingerprint" value={f.fingerprint} />
    </>
  );
  return (
    <li className="flex flex-col gap-2 border-t border-rule py-3 text-sm" data-testid="finding" data-kind={f.kind}>
      <p>
        {f.message}{' '}
        <Link className="underline underline-offset-4" href={f.href}>
          Boeking bekijken
        </Link>
      </p>
      {f.outdatedExplanation && <p className="text-muted-foreground">De cijfers zijn veranderd sinds deze uitleg: {f.outdatedExplanation.reason}</p>}
      {f.explanation ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
          <p data-testid="explanation">
            Uitgelegd door {f.explanation.by ?? 'onbekend'} op {formatDateNl(f.explanation.at.slice(0, 10))}: {f.explanation.reason}
          </p>
          <ActionForm action={withdrawVatAction} needs="vat_check.withdraw" submit="Uitleg intrekken" variant="outline">
            {hidden}
          </ActionForm>
        </div>
      ) : (
        <details>
          <summary className="cursor-pointer underline underline-offset-4">Dit klopt</summary>
          <ActionForm action={explainVatAction} needs="vat_check.explain" submit="Uitleg bewaren" className="mt-3 flex max-w-xl flex-col gap-3" testId="explain-form">
            {hidden}
            <Field label="Waarom klopt het?" htmlFor={`reason-${f.key}`} hint="Je naam en de datum komen erbij. Veranderen de cijfers, dan komt het punt terug.">
              <Input id={`reason-${f.key}`} name="reason" maxLength={1000} />
            </Field>
          </ActionForm>
        </details>
      )}
    </li>
  );
}

/** What to look at before the VAT return, for both countries (BE77). */
export default async function VatCheckPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const { vatPeriod } = await getAdministration(ctx);
  const usual: VatPeriodKind = vatPeriod === 'month' ? 'month' : 'quarter';
  const year = parseYear(sp);
  const selected = selectedPeriod(param(sp, 'periode'), usual);
  const check = await getVatCheck(ctx, { year, ...(selected ? (selected.kind === 'month' ? { month: selected.number } : { quarter: selected.number }) : {}) });
  if (!check.hasVatReturns) {
    return (
      <div className="max-w-3xl">
        <ReportHeader title="Controle voor de btw-aangifte" />
        <p className="border-t border-rule pt-4">Deze administratie doet geen btw-aangifte, dus er is niets na te kijken.</p>
      </div>
    );
  }
  const code = selected ? `${selected.kind === 'month' ? 'm' : 'k'}${selected.number}` : 'jaar';
  const kinds: VatPeriodKind[] = selected && selected.kind !== usual ? [usual, selected.kind] : [usual];
  const groups = VAT_CHECKS.map((kind) => ({ kind, findings: check.findings.filter((f) => f.kind === kind) })).filter((g) => g.findings.length > 0);
  return (
    <div className="max-w-3xl">
      <ReportHeader
        title={`Controle voor de btw-aangifte, ${selected ? `${vatPeriodName(selected)} ` : ''}${year}`}
        description="Boekingen om na te kijken voor je de aangifte doet. Elk punt kan ook kloppen: er verandert niets vanzelf en deze punten houden het afsluiten niet tegen."
      >
        <FilterForm testId="vat-check-filter">
          <YearSelect year={year} />
          <FilterField label="Periode" htmlFor="periode">
            <NativeSelect id="periode" name="periode" defaultValue={code} className="w-40">
              {kinds.flatMap((kind) =>
                Array.from({ length: periodsPerYear(kind) }, (_, i) => (
                  <option key={`${kind}${i}`} value={`${kind === 'month' ? 'm' : 'k'}${i + 1}`}>
                    {vatPeriodName({ kind, number: i + 1 }).replace(/^./, (c) => c.toUpperCase())}
                  </option>
                )),
              )}
              <option value="jaar">Heel jaar</option>
            </NativeSelect>
          </FilterField>
        </FilterForm>
      </ReportHeader>
      <p className="mb-6" data-testid="vat-check-open">
        {check.open === 0 ? 'Er is niets na te kijken.' : check.open === 1 ? 'Er is 1 punt na te kijken.' : `Er zijn ${check.open} punten na te kijken.`}
      </p>
      {groups.map((g) => (
        <section key={g.kind} className="border-t border-rule pt-4 pb-6" data-testid={`check-${g.kind}`}>
          <h2 className="mb-2 text-lg">{VAT_CHECK_TITLES[g.kind]}</h2>
          <ul>
            {g.findings.map((f) => (
              <FindingItem key={f.key} f={f} year={year} />
            ))}
          </ul>
        </section>
      ))}
      <p className="flex flex-wrap gap-x-6 text-sm">
        <Link className="inline-flex min-h-10 items-center underline underline-offset-4" href={`/rapporten/btw${qs({ jaar: year, ...(selected?.kind === 'quarter' ? { kwartaal: selected.number } : {}), periode: code })}`}>
          Btw-overzicht bekijken
        </Link>
        <Link className="inline-flex min-h-10 items-center underline underline-offset-4" href={`/rapporten/periodes${qs({ jaar: year })}`}>
          Naar de periodes
        </Link>
      </p>
    </div>
  );
}
