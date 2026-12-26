'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Field, FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import type { ErrorDetail } from '@/lib/action';
import { createCorrectionAction } from './actions';

export function CorrectionForm({ accounts, today }: { accounts: { id: string; label: string }[]; today: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [pending, run] = useTransition();

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setError(null);
    setDetails(undefined);
    run(async () => {
      const r = await createCorrectionAction(form);
      if (r.ok) router.push(`/memoriaal/${r.data.id}`);
      else {
        setError(r.error);
        setDetails(r.details);
      }
    });
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5 border-t border-rule pt-5 text-sm" data-testid="correction-form">
      <p>
        Bijvoorbeeld een vergissing in een vorige aangifte, een jaarlijkse herziening of een beslissing van de administratie. Voor een creditnota is dit niet: die boek je bij Verkoop of Inkoop en komt vanzelf in rooster 63 of 64.
      </p>
      <Field label="In het voordeel van" htmlFor="correction-grid">
        <NativeSelect id="correction-grid" name="grid" defaultValue="61">
          <option value="61">De Staat: je bent nog btw verschuldigd (rooster 61)</option>
          <option value="62">Je onderneming: je krijgt btw terug (rooster 62)</option>
        </NativeSelect>
      </Field>
      <Field label="Datum" htmlFor="correction-date" hint="Bepaalt in welke aangifte de correctie komt. Een afgesloten btw-periode kan niet meer.">
        <Input id="correction-date" name="date" type="date" defaultValue={today} className="max-w-56 dark:[color-scheme:dark]" />
      </Field>
      <Field label="Btw-bedrag" htmlFor="correction-amount">
        <Input id="correction-amount" name="amount" inputMode="decimal" className="max-w-56 text-right" />
      </Field>
      <Field label="Tegenrekening" htmlFor="correction-account" hint="Meestal de kosten- of opbrengstenrekening waar het verschil hoort.">
        <NativeSelect id="correction-account" name="account" defaultValue="">
          <option value="">Kies een rekening</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field label="Reden" htmlFor="correction-reason" hint="Komt in de omschrijving van de boeking.">
        <Input id="correction-reason" name="reason" maxLength={400} />
      </Field>
      <Field label="Bewijsstuk (optioneel)" htmlFor="correction-file" hint="Een pdf of een foto (jpeg, png of webp).">
        <Input id="correction-file" name="file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" />
      </Field>
      <FormError error={error} details={details} />
      <div>
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? 'Bezig...' : 'Concept maken'}
        </Button>
      </div>
      <p className="text-muted-foreground">Er wordt nog niets geboekt. Je controleert het memoriaalconcept en maakt het daar definitief.</p>
    </form>
  );
}
