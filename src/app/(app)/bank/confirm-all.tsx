'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button, ButtonGroup } from '@/components/ui/button';
import { type ConfirmAllOutcome, confirmAllProposals } from './actions';

export function ConfirmAll() {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ConfirmAllOutcome | null>(null);
  const [pending, run] = useTransition();
  return (
    <div className="flex flex-col items-end gap-2">
      {!asking && <Button type="button" variant="outline" disabled={pending} onClick={() => setAsking(true)}>Bevestig alle voorstellen</Button>}
      {asking && (
        <div className="flex flex-wrap items-center justify-end gap-2.5" data-testid="confirm-all">
          <span className="text-sm">Alle transacties met een voorstel van een boekingsregel boeken?</span>
          <ButtonGroup>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => {
                setError(null);
                run(async () => {
                  const r = await confirmAllProposals();
                  setAsking(false);
                  if (r.ok) {
                    setResult(r.data);
                    router.refresh();
                  } else setError(r.error);
                });
              }}
            >
              Ja, boek alles
            </Button>
            <Button type="button" variant="outline" onClick={() => setAsking(false)}>Annuleren</Button>
          </ButtonGroup>
        </div>
      )}
      <FormError error={error} />
      {result && (
        <div className="text-right text-sm" data-testid="confirm-all-result" role="status">
          <p>{result.booked === 1 ? '1 transactie geboekt.' : `${result.booked} transacties geboekt.`}</p>
          {result.warnings.length > 0 && (
            <ul className="text-warning" data-testid="confirm-all-warnings">
              {result.warnings.map((w) => (
                <li key={w.message}>
                  {w.count === 1 ? '1 boeking' : `${w.count} boekingen`}: {w.message}
                </li>
              ))}
            </ul>
          )}
          {result.failed.length > 0 && (
            <ul className="text-destructive">
              {result.failed.map((f) => (
                <li key={f.id}>
                  Niet geboekt: {f.message} <Link className="underline underline-offset-4" href={`/bank/verwerken?transactie=${f.id}`}>Naar de transactie</Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
