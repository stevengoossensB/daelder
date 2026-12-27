'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { Field, FieldSheet, FormError } from '@/components/form-bits';
import { READY_FOR_BOOKKEEPER } from '@/components/role-notice';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { ErrorDetail } from '@/lib/action';
import { createAppropriationDraftAction } from './actions';

interface Props {
  year: number;
  resultCents: number;
  reserves: { id: string; code: string; name: string }[];
  draftId: string | null;
  today: string;
}

type Created = { id: string; warnings: { code: string; message: string }[] };

export function AppropriationForm({ year, resultCents, reserves, draftId, today }: Props) {
  const canPost = useCan()('manual_entry.post');
  const [date, setDate] = useState(today);
  const [dividendWithTax, setDividendWithTax] = useState('');
  const [dividendWithoutTax, setDividendWithoutTax] = useState('');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [created, setCreated] = useState<Created | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [pending, run] = useTransition();
  const done = useRef<HTMLHeadingElement>(null);

  // The form is gone after submitting; keyboards and screen readers go to what replaced it.
  useEffect(() => {
    if (created) done.current?.focus();
  }, [created]);

  if (created) {
    return (
      <div className="flex flex-col items-start gap-3" data-testid="appropriation-created">
        <h2 ref={done} tabIndex={-1} className="text-lg outline-none">
          Concept klaargezet
        </h2>
        <p className="text-sm">Er is nog niets geboekt. {canPost ? 'Controleer het memoriaalconcept en maak het daar definitief.' : READY_FOR_BOOKKEEPER}</p>
        {created.warnings.length > 0 && (
          <Alert data-testid="appropriation-warnings">
            <AlertDescription>
              <ul className="list-disc pl-5">
                {created.warnings.map((w) => (
                  <li key={w.code}>{w.message}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        <Button nativeButton={false} render={<Link href={`/memoriaal/${created.id}`} />}>
          Concept controleren
        </Button>
      </div>
    );
  }

  if (draftId) {
    return (
      <p data-testid="appropriation-draft">
        Er staat al een memoriaalconcept dat op Onverdeeld resultaat boekt.{canPost && ' Maak dat definitief of verwijder het eerst.'}{' '}
        <Link className="underline underline-offset-4" href={`/memoriaal/${draftId}`}>
          Naar het concept
        </Link>
      </p>
    );
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setDetails(undefined);
    run(async () => {
      const r = await createAppropriationDraftAction(year, {
        date,
        dividendWithTax,
        dividendWithoutTax,
        reserves: reserves.map((a) => ({ ledgerAccountId: a.id, label: a.name, amount: amounts[a.id] ?? '' })),
      });
      if (r.ok) setCreated(r.data);
      else {
        setError(r.error);
        setDetails(r.details);
      }
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5 text-sm" data-testid="appropriation-form">
      {resultCents === 0 && (
        <p data-testid="appropriation-nothing">Er is geen resultaat om te bestemmen. Je kunt hier wel dividend uit de overige reserves vastleggen.</p>
      )}
      <p>
        Daelder zet een memoriaalconcept klaar op de datum van het besluit. Wat niet naar dividend of een andere reserve gaat, gaat naar de overige reserves. Een verlies gaat daar vanaf.
      </p>
      <FieldSheet>
        <Field label="Datum besluit" htmlFor="decision-date" className="w-full" hint="Keer je dividend uit en keurde het bestuur dat pas later goed, vul dan die latere datum in. Tot die tijd is het dividend nog geen schuld.">
          <Input id="decision-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="dark:[color-scheme:dark]" />
        </Field>
        <Field label="Dividend met 15% inhouding" htmlFor="dividend-with-tax" className="flex-[1_1_16rem]" hint="Het brutobedrag. De dividendbelasting wordt apart als schuld geboekt, naar beneden afgerond op hele euro's.">
          <Input id="dividend-with-tax" inputMode="decimal" value={dividendWithTax} onChange={(e) => setDividendWithTax(e.target.value)} className="text-right" />
        </Field>
        <Field label="Dividend zonder inhouding (aan een moeder-bv)" htmlFor="dividend-without-tax" className="flex-[1_1_16rem]">
          <Input id="dividend-without-tax" inputMode="decimal" value={dividendWithoutTax} onChange={(e) => setDividendWithoutTax(e.target.value)} className="text-right" />
        </Field>
      </FieldSheet>
      {reserves.length > 0 && (
        <details>
          <summary className="cursor-pointer py-2 font-semibold">Een deel naar een andere reserve</summary>
          <FieldSheet className="mt-2">
            {reserves.map((a) => (
              <Field key={a.id} label={`${a.code} ${a.name}`} htmlFor={`reserve-${a.id}`} className="flex-[1_1_14rem]">
                <Input id={`reserve-${a.id}`} inputMode="decimal" value={amounts[a.id] ?? ''} onChange={(e) => setAmounts((s) => ({ ...s, [a.id]: e.target.value }))} className="text-right" />
              </Field>
            ))}
          </FieldSheet>
        </details>
      )}
      <FormError error={error} details={details} />
      <div>
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? 'Bezig...' : 'Concept maken'}
        </Button>
      </div>
    </form>
  );
}
