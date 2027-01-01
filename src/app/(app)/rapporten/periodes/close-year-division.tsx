'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Money } from '@/components/money';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatEuro, parseEuro, sumCents } from '@/core/money';
import { closeYearAction } from './actions';
import { ClosingWarnings } from './close-buttons';

interface Share {
  id: string;
  name: string;
  percentage: string;
  proposedCents: number;
}

const plain = (cents: number) => formatEuro(cents).replace('EUR ', '');

function toCents(input: string): number | null {
  try {
    return parseEuro(input);
  } catch {
    return null;
  }
}

/** Closing a year of a vof or maatschap: the result is divided over the partners, exactly, before it can be closed. */
export function CloseYearDivision({ year, explanation, resultCents, partners, warnings }: { year: number; explanation: string; warnings: readonly string[]; resultCents: number; partners: Share[] }) {
  const router = useRouter();
  /** The typed amounts while asking; null before. */
  const [amounts, setAmounts] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();

  const parsed = amounts ? partners.map((p) => toCents(amounts[p.id] ?? '')) : [];
  const complete = parsed.every((c) => c !== null);
  const difference = complete ? resultCents - sumCents(parsed as number[]) : null;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (difference !== 0) return;
    setError(null);
    run(async () => {
      const r = await closeYearAction(year, partners.map((p, i) => ({ partnerId: p.id, amountCents: parsed[i]! })));
      if (r.ok) setAmounts(null);
      else setError(r.error);
      // Also after a refusal: the result may have changed since the page was shown.
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-2">
      {!amounts && (
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setError(null);
              setAmounts(Object.fromEntries(partners.map((p) => [p.id, plain(p.proposedCents)])));
            }}
            data-testid="close-year"
          >
            Jaar afsluiten
          </Button>
        </div>
      )}
      {amounts && (
        <form onSubmit={submit} noValidate role="alertdialog" aria-label={`Jaar ${year} afsluiten`} className="flex flex-col gap-3 border-y border-rule py-4 text-sm" data-testid="close-year-confirm">
          <p>Boekjaar {year} afsluiten? {explanation} en het hele jaar gaat op slot. Dit kan in de app niet ongedaan worden gemaakt.</p>
          <ClosingWarnings items={warnings} testId="close-year-warning" />
          <p className="font-semibold" data-testid="division-result">
            Te verdelen resultaat: <Money cents={resultCents} />
            {resultCents < 0 && ' (verlies)'}
          </p>
          <p className="text-muted-foreground">
            Hieronder staat het voorstel op percentage. Is een arbeidsbeloning of rente over kapitaal afgesproken, pas dan de bedragen aan; Daelder rekent die niet uit. Een verlies vul je in met een min.
          </p>
          <ul className="border-t border-rule">
            {partners.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b py-2" data-testid="division-row">
                <label htmlFor={`share-${p.id}`} className="min-w-0 flex-1 wrap-anywhere">
                  <span className="font-semibold">{p.name}</span>
                  <span className="block text-muted-foreground">
                    {p.percentage}%, voorstel <Money cents={p.proposedCents} />
                  </span>
                </label>
                <Input
                  id={`share-${p.id}`}
                  value={amounts[p.id] ?? ''}
                  onChange={(e) => setAmounts({ ...amounts, [p.id]: e.target.value })}
                  aria-label={`Bedrag voor ${p.name}`}
                  aria-invalid={toCents(amounts[p.id] ?? '') === null || undefined}
                  inputMode="text"
                  className="w-36 text-right tabular-nums"
                />
              </li>
            ))}
          </ul>
          <p role="status" data-testid="division-difference" className={difference === 0 ? undefined : 'font-semibold text-destructive'}>
            {difference === null ? 'Vul bij elke vennoot een geldig bedrag in, bijvoorbeeld 1.250,00.' : `Nog te verdelen: ${formatEuro(difference)}`}
          </p>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="submit" disabled={pending || difference !== 0}>Ja, jaar afsluiten</Button>
            <Button type="button" variant="outline" onClick={() => setAmounts(null)}>Annuleren</Button>
          </div>
        </form>
      )}
      <FormError error={error} />
    </div>
  );
}
