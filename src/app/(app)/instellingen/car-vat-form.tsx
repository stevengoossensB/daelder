'use client';

import { useState, useTransition } from 'react';
import { Field, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import type { CarVat } from '@/services/belgium/car-vat';
import { saveCarVat } from './actions';
import { SettingsSection } from './section';

/** Belgium only: which VAT code the car accounts suggest (BE27). */
export function CarVatForm({ carVat }: { carVat: CarVat }) {
  const [vatCodeId, setVatCodeId] = useState(carVat.vatCodeId ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const chosen = carVat.options.find((o) => o.id === vatCodeId);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    start(async () => {
      const r = await saveCarVat(vatCodeId);
      if (r.ok) setSaved('Btw-aftrek voor auto’s opgeslagen.');
      else setError(r.error);
    });
  }

  return (
    <SettingsSection
      title="Btw op auto’s"
      description={`De btw-code die Daelder voorstelt op ${carVat.accounts.map((a) => `${a.code} ${a.name}`).join(' en ')}. Wat al is geboekt of als concept klaarstaat, verandert niet.`}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" data-testid="car-vat-form">
        <Field label="Btw-aftrek voor auto’s" htmlFor="carVat" hint="Een personenwagen: hooguit 50%, en niet meer dan je beroepsgebruik.">
          <NativeSelect id="carVat" value={vatCodeId} onChange={(e) => setVatCodeId(e.target.value)}>
            {!chosen && <option value={vatCodeId}>Kies een btw-code</option>}
            {carVat.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.code} - {o.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {chosen?.deductibleBps === 3500 && (
          <p className="text-sm" data-testid="car-vat-flat-rate">
            Het forfait van 35% geldt voor al je auto’s met gemengd gebruik samen en voor minstens vier kalenderjaren. Het kan alleen bij meer dan 10% beroepsgebruik. Overleg de keuze met je boekhouder.
          </p>
        )}
        <FormError error={error} />
        <FormSuccess message={saved} />
        <div>
          <Button type="submit" variant="outline" disabled={pending || !chosen}>
            Btw-aftrek opslaan
          </Button>
        </div>
      </form>
    </SettingsSection>
  );
}
