import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { requireSessionCtx } from '@/lib/session';
import { type YearCheckView, getYearCheck } from '@/services/year-check';
import { FilterForm, ReportHeader, YearSelect, formatDateNl, parseYear } from '../shared';
import { explainAction, withdrawAction } from './actions';

export const metadata: Metadata = { title: 'Jaarcontrole' };

const STATUS = { done: 'Klaar', todo: 'Te doen', check: 'Na te kijken', not_yet: 'Nog niet' } as const;
type Item = YearCheckView['steps'][number]['findings'][number];

function FindingItem({ f, year, n }: { f: Item; year: number; n: string }) {
  const hidden = (
    <>
      <input type="hidden" name="year" value={year} />
      <input type="hidden" name="key" value={f.key} />
      <input type="hidden" name="fingerprint" value={f.fingerprint} />
    </>
  );
  return (
    <li className="flex flex-col gap-2 border-t border-rule py-3 text-sm" data-testid="finding" data-key={f.key}>
      <p>
        {f.message}{' '}
        <Link className="underline underline-offset-4" href={f.href}>
          Bekijken
        </Link>
      </p>
      {f.explanation && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
          <p data-testid="explanation">
            Uitgelegd door {f.explanation.by ?? 'onbekend'} op {formatDateNl(f.explanation.at.slice(0, 10))}: {f.explanation.reason}
          </p>
          <ActionForm action={withdrawAction} needs="year_check.withdraw" submit="Uitleg intrekken" variant="outline">
            {hidden}
          </ActionForm>
        </div>
      )}
      {f.outdatedExplanation && <p className="text-muted-foreground">De cijfers zijn veranderd sinds deze uitleg: {f.outdatedExplanation.reason}</p>}
      {f.severity === 'check' && !f.explanation && (
        <details>
          <summary className="cursor-pointer underline underline-offset-4">Dit klopt</summary>
          <ActionForm action={explainAction} needs="year_check.explain" submit="Uitleg bewaren" className="mt-3 flex max-w-xl flex-col gap-3" testId="explain-form">
            {hidden}
            <Field label="Waarom klopt het?" htmlFor={`reason-${n}`} hint="Je naam en de datum komen erbij. Veranderen de cijfers, dan komt het punt terug.">
              <Input id={`reason-${n}`} name="reason" maxLength={1000} />
            </Field>
          </ActionForm>
        </details>
      )}
    </li>
  );
}

/** Whether the books of a year are complete, for both countries (BE32). */
export default async function JaarcontrolePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const year = parseYear(sp);
  const check = await getYearCheck(ctx, { year });
  const next = check.steps.find((s) => s.step === check.next);
  return (
    <div className="max-w-3xl">
      <ReportHeader title={`Jaarcontrole, ${year}`} description="Is de boekhouding van dit jaar volledig? Elke stap wordt telkens opnieuw berekend uit de boekingen.">
        <FilterForm>
          <YearSelect year={year} />
        </FilterForm>
      </ReportHeader>
      <p className="mb-6" data-testid="next-step">
        {next ? (
          <>
            Volgende stap: <strong>{next.title}</strong>.
          </>
        ) : (
          'Er is nu niets te doen.'
        )}
      </p>
      {check.steps.map((s) => (
        <section key={s.step} className="border-t border-rule pt-4 pb-6" data-testid={`step-${s.step}`}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-lg">{s.title}</h2>
            <Badge variant={s.status === 'done' ? 'secondary' : 'outline'} data-testid={`status-${s.step}`}>
              {STATUS[s.status]}
            </Badge>
          </div>
          {s.findings.length > 0 && (
            <ul>
              {s.findings.map((f, i) => (
                <FindingItem key={f.key} f={f} year={year} n={`${s.step}-${i}`} />
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
