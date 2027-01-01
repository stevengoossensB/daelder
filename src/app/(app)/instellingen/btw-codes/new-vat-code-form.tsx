'use client';

import { useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { RUBRIC_LABELS } from '@/core/reports';
import type { ErrorDetail } from '@/lib/action';
import { DIRECTION_LABELS, EMPTY_VAT_CODE, MECHANISMS, type NewVatCode, type RubricChoice, change, mechanismLabel, missesReverseChargeText, rubricChoices } from '@/lib/vat-code-form';
import { addVatCode } from './actions';

const rubricLabel = (r: RubricChoice) => (r ? `${r}: ${RUBRIC_LABELS[r]}` : 'Niet in de aangifte (vrijgesteld of zonder btw)');

export function NewVatCodeForm() {
  const may = useCan();
  const [v, setV] = useState<NewVatCode>(EMPTY_VAT_CODE);
  const [error, setError] = useState<{ message: string; details?: ErrorDetail[] } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!may('vat_code.create')) return null;

  const set = (patch: Partial<NewVatCode>) => setV((before) => change(before, patch));
  const rubrics = rubricChoices(v.direction, v.mechanism);
  const missesText = missesReverseChargeText({ direction: v.direction, baseRubric: v.rubric || null, requiresCustomerVatId: v.requiresCustomerVatId, invoiceNote: v.invoiceNote });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    start(async () => {
      const r = await addVatCode(v);
      if (r.ok) {
        setSaved(`Btw-code ${v.code.trim().toUpperCase()} toegevoegd.`);
        setV(EMPTY_VAT_CODE);
      } else setError({ message: r.error, details: r.details });
    });
  }

  return (
    <section className="flex flex-col gap-4 border-t border-rule pt-5">
      <h2 className="text-lg">Btw-code toevoegen</h2>
      <form className="flex flex-col items-start gap-3" data-testid="new-vat-code" onSubmit={submit}>
        <FieldSheet className="self-stretch">
          <Field label="Code" htmlFor="vat-code" className="flex-[1_1_9rem]" hint="Hoofdletters, cijfers, - en _.">
            <Input id="vat-code" className="uppercase" value={v.code} onChange={(e) => set({ code: e.target.value })} maxLength={12} autoComplete="off" required />
          </Field>
          <Field label="Naam" htmlFor="vat-name" className="flex-[3_1_16rem]"><Input id="vat-name" value={v.name} onChange={(e) => set({ name: e.target.value })} maxLength={200} required /></Field>
          <Field label="Soort" htmlFor="vat-direction" className="flex-[1_1_9rem]">
            <NativeSelect id="vat-direction" value={v.direction} onChange={(e) => set({ direction: e.target.value as NewVatCode['direction'] })}>
              {Object.entries(DIRECTION_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Btw" htmlFor="vat-mechanism" className="flex-[1_1_13rem]" hint={v.direction === 'sales' && v.mechanism === 'none' ? 'Ook als de btw naar de klant is verlegd.' : undefined}>
            <NativeSelect id="vat-mechanism" value={v.mechanism} onChange={(e) => set({ mechanism: e.target.value as NewVatCode['mechanism'] })}>
              {MECHANISMS[v.direction].map((m) => <option key={m} value={m}>{mechanismLabel(v.direction, m)}</option>)}
            </NativeSelect>
          </Field>
          {v.mechanism !== 'none' && (
            <Field label="Tarief (%)" htmlFor="vat-rate" className="flex-[1_1_8rem]"><Input id="vat-rate" className="text-right" value={v.rate} onChange={(e) => set({ rate: e.target.value })} inputMode="decimal" placeholder="21" required /></Field>
          )}
          {rubrics.length > 0 && (
            <Field label="Rubriek" htmlFor="vat-rubric" className="flex-[3_1_20rem]" hint={v.direction === 'purchase' ? 'De aftrek komt in 5b.' : undefined}>
              <NativeSelect id="vat-rubric" value={v.rubric} onChange={(e) => set({ rubric: e.target.value as RubricChoice })}>
                {rubrics.map((r) => <option key={r} value={r}>{rubricLabel(r)}</option>)}
              </NativeSelect>
            </Field>
          )}
          <Field label="Kwartaal volgt uit" htmlFor="vat-period-basis" className="flex-[1_1_11rem]" hint={v.rubric === '4b' ? 'Diensten: de leverdatum. Goederen: de factuurdatum.' : undefined}>
            <NativeSelect id="vat-period-basis" value={v.periodBasis} onChange={(e) => set({ periodBasis: e.target.value as NewVatCode['periodBasis'] })}>
              <option value="invoice_date">Factuurdatum</option>
              <option value="delivery_date">Leverdatum</option>
            </NativeSelect>
          </Field>
          {v.direction === 'sales' && (
            <Field label="Tekst op de factuur" htmlFor="vat-note" className="w-full" hint={missesText ? 'De btw is verlegd: de wet vraagt hier de woorden "btw verlegd".' : 'Mag leeg blijven, behalve als de btw is verlegd.'}>
              <Input id="vat-note" value={v.invoiceNote} onChange={(e) => set({ invoiceNote: e.target.value })} maxLength={200} />
            </Field>
          )}
        </FieldSheet>
        {v.direction === 'sales' && (
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <Choice type="checkbox" className="size-4 shrink-0" checked={v.requiresCustomerVatId} disabled={v.rubric === '3b'} onChange={(e) => set({ requiresCustomerVatId: e.target.checked })} />
            Btw-id van de klant is verplicht{v.rubric === '1e' && ' (bij btw die naar de klant is verlegd)'}{v.rubric === '3b' && ' (altijd bij rubriek 3b)'}
          </label>
        )}
        {error && <FormError error={error.message} details={error.details} />}
        <FormSuccess message={saved} />
        <Button type="submit" disabled={pending}>Btw-code toevoegen</Button>
      </form>
    </section>
  );
}
