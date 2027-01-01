'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { vatQuarterLabel } from '@/components/vat-correction';
import { TermNotice } from '@/components/vat-correction-list';
import { formatEuro } from '@/core/money';
import type { VatQuarter } from '@/services/closing';
import { closeSupplementAction } from './actions';
import { FiledOnForm } from './close-buttons';
import { PAY_LATER, SupplementFigures, differenceLabel } from './supplement-figures';

/** The supplement over a closed quarter (B252): the figures for the form, and closing it. For who may close a quarter. */
export function MakeSupplement({ year, quarter, supplement, today }: { year: number; quarter: number; supplement: NonNullable<VatQuarter['supplement']>; today: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  const label = vatQuarterLabel({ year, quarter });
  const { blockedBy, payableCents } = supplement;
  const before = blockedBy && (blockedBy.kind === 'supplement' ? `suppletie ${blockedBy.supplementNo}` : 'de aangifte');

  function close() {
    setError(null);
    run(async () => {
      const r = await closeSupplementAction(year, quarter);
      if (!r.ok) {
        setError(r.error);
        setAsking(false);
      }
      // Also after a refusal: what is open may have changed since the page was shown.
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button type="button" variant="outline" aria-expanded={open} aria-controls={open ? `supplement-form-${quarter}` : undefined} onClick={() => { setOpen(!open); setAsking(false); }} data-testid={`make-supplement-${quarter}`}>
          {open ? 'Suppletie verbergen' : 'Suppletie maken'}
        </Button>
      </div>
      {open && (
        <div id={`supplement-form-${quarter}`} role="group" aria-label={`Suppletie over ${label}`} className="flex flex-col gap-3 border-y border-rule py-4 text-sm" data-testid={`supplement-form-${quarter}`}>
          <TermNotice text={supplement.termNotice} />
          <SupplementFigures quarter={{ year, quarter }} figures={supplement} asOf={today} />
          {payableCents > 0 && <p className="font-semibold">{PAY_LATER}</p>}
          {blockedBy && (
            <div className="flex flex-col gap-3" data-testid={`supplement-blocked-${quarter}`}>
              <p id={`supplement-blocked-${quarter}`}>
                <span className="font-semibold text-warning">Vul eerst de indieningsdatum van {before} over {label} in.</span> Een suppletie noemt wat je al hebt aangegeven, dus {blockedBy.kind === 'supplement' ? 'die suppletie' : 'die aangifte'} moet zijn ingediend.
              </p>
              <FiledOnForm key={blockedBy.vatReturnId} vatReturnId={blockedBy.vatReturnId} what={blockedBy.kind === 'supplement' ? 'suppletie' : 'aangifte'} id={`before-supplement-${quarter}`} />
            </div>
          )}
          {!asking && (
            <div>
              <Button type="button" variant={blockedBy ? 'outline' : 'default'} disabled={blockedBy !== null || pending} aria-describedby={blockedBy ? `supplement-blocked-${quarter}` : undefined} onClick={() => setAsking(true)} data-testid={`close-supplement-${quarter}`}>
                Suppletie afsluiten
              </Button>
            </div>
          )}
          {asking && (
            <div role="alertdialog" aria-label={`Suppletie over ${label} afsluiten`} className="flex flex-col gap-3 border-y border-rule py-4" data-testid={`close-supplement-confirm-${quarter}`}>
              <p>
                Suppletie over {label} afsluiten? De cijfers ({differenceLabel(payableCents).toLowerCase()}: {formatEuro(Math.abs(payableCents))}) worden vastgelegd, het verschil wordt vandaag geboekt en alle open correcties op {label} tellen als verwerkt. Dit kan in de app niet ongedaan worden gemaakt.
              </p>
              <div className="flex flex-wrap items-center gap-2.5">
                <Button type="button" disabled={pending || blockedBy !== null} onClick={close}>
                  Ja, suppletie afsluiten
                </Button>
                <Button type="button" variant="outline" onClick={() => setAsking(false)}>
                  Annuleren
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      <FormError error={error} />
    </div>
  );
}
