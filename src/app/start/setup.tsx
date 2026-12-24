'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Field, FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { isSupportedLegalForm, LEGAL_FORMS } from '@/core/legal-forms';
import type { ErrorDetail } from '@/lib/action';
import { parseCompanyIdentifiers } from '@/lib/company-input';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { completeSetup, type SetupValues } from './actions';

type Step = 1 | 2 | 3;

const TITLES: Record<Step, string> = {
  1: 'Wat voor bedrijf heb je?',
  2: 'Je bedrijfsgegevens',
  3: 'Je btw-aangifte en startdatum',
};

const PRIMARY = 'h-14 px-7 text-lg';

export function Setup({ initial }: { initial: SetupValues }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [step, setStep] = useState<Step>(1);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [invalid, setInvalid] = useState<keyof SetupValues | null>(null);
  const [pending, setPending] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef<Step>(1);

  // Screen readers and keyboards follow to the next step; not on the first render.
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    heading.current?.focus();
  }, [step]);

  function goTo(next: Step) {
    setError(null);
    setDetails(undefined);
    setInvalid(null);
    setStep(next);
  }

  function refuse(field: keyof SetupValues, message: string) {
    setError(message);
    setInvalid(field);
    document.getElementById(field)?.focus();
  }

  const input = (name: keyof SetupValues) => ({
    id: name,
    name,
    value: v[name],
    'aria-invalid': invalid === name || undefined,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setV((p) => ({ ...p, [name]: e.target.value })),
  });

  function submitDetails() {
    if (v.name.trim() === '') return refuse('name', 'Vul een naam in.');
    const parsed = parseCompanyIdentifiers(v);
    if (!parsed.ok) return refuse(parsed.field, parsed.error);
    goTo(3);
  }

  async function save() {
    // An incomplete date reads as empty; do not save that as "no start date".
    const date = document.getElementById('bookkeepingStartDate') as HTMLInputElement | null;
    if (date?.validity.badInput) return refuse('bookkeepingStartDate', 'Vul een geldige datum in.');
    setError(null);
    setDetails(undefined);
    setInvalid(null);
    setPending(true);
    try {
      const r = await completeSetup(v);
      if (!r.ok) {
        if (r.step) goTo(r.step);
        setError(r.error);
        setDetails(r.details);
        setPending(false);
        return;
      }
      // Stays pending until the next page is there.
      router.push('/');
      router.refresh();
    } catch {
      setError('Opslaan is niet gelukt. Probeer het opnieuw.');
      setPending(false);
    }
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (step === 1) return goTo(2);
    if (step === 2) return submitDetails();
    void save();
  }

  return (
    <AuthColumn>
      <p id="step-count" className="mb-2 text-sm text-muted-foreground">
        Stap {step} van 3
      </p>
      <h1 ref={heading} tabIndex={-1} aria-describedby="step-count" className={`${AUTH_TITLE} outline-none max-lg:text-4xl`}>
        {TITLES[step]}
      </h1>

      {/* noValidate: the messages are our own, in Dutch, and the same as at Instellingen. */}
      <form key={step} onSubmit={submit} noValidate className="mt-3 flex w-full flex-col gap-5">
        {step === 1 && (
          <>
            <fieldset className="w-full border-t border-rule dark:[color-scheme:dark]">
              <legend className="sr-only">Rechtsvorm</legend>
              {LEGAL_FORMS.map((form) => {
                const supported = isSupportedLegalForm(form.id);
                return (
                  <label key={form.id} className="group flex items-start gap-3 border-b px-2 py-3 has-checked:bg-mark has-checked:text-mark-foreground has-enabled:cursor-pointer">
                    <input
                      type="radio"
                      name="legalForm"
                      value={form.id}
                      checked={v.legalForm === form.id}
                      disabled={!supported}
                      onChange={() => setV((p) => ({ ...p, legalForm: form.id }))}
                      aria-labelledby={`${form.id}-name`}
                      aria-describedby={`${form.id}-description`}
                      className="mt-1.5 size-4 shrink-0 group-has-checked:accent-mark-foreground"
                    />
                    <span className="flex min-w-0 flex-col">
                      <span id={`${form.id}-name`} className="flex flex-wrap items-baseline gap-x-3">
                        <span className={supported ? 'font-semibold' : 'text-muted-foreground'}>{form.name}</span>
                        {!supported && <span className="text-xs font-semibold text-muted-foreground">Komt later</span>}
                      </span>
                      <span id={`${form.id}-description`} className="text-sm text-muted-foreground group-has-checked:text-mark-foreground">
                        {form.description}
                      </span>
                    </span>
                  </label>
                );
              })}
            </fieldset>
            <p className="text-sm">Dossio werkt voor een vennootschap en een eenmanszaak met een boekjaar dat gelijkloopt met het kalenderjaar. De vrijstellingsregeling voor kleine ondernemingen wordt niet ondersteund.</p>
          </>
        )}

        {step === 2 && (
          <>
            <p className="text-sm">Deze gegevens komen op je facturen. Alles behalve de naam kan ook later, bij Instellingen.</p>
            <div className="flex flex-col gap-4 text-sm">
              <Field label="Naam" htmlFor="name"><Input {...input('name')} required maxLength={200} autoComplete="organization" /></Field>
              <Field label="Ondernemingsnummer" htmlFor="enterpriseNumber"><Input {...input('enterpriseNumber')} inputMode="numeric" /></Field>
              <Field label="Btw-nummer" htmlFor="vatId"><Input {...input('vatId')} /></Field>
              <Field label="Adres" htmlFor="addressLine1"><Input {...input('addressLine1')} maxLength={200} autoComplete="street-address" /></Field>
              <Field label="Postcode" htmlFor="postalCode"><Input {...input('postalCode')} maxLength={20} autoComplete="postal-code" /></Field>
              <Field label="Plaats" htmlFor="city"><Input {...input('city')} maxLength={100} autoComplete="address-level2" /></Field>
              <Field label="IBAN" htmlFor="iban"><Input {...input('iban')} /></Field>
              <Field label="E-mailadres" htmlFor="email"><Input {...input('email')} type="email" autoComplete="email" /></Field>
            </div>
          </>
        )}

        {step === 3 && (
          <>
          <Field label="Btw-aangifte" htmlFor="vatPeriod" className="text-sm">
            <NativeSelect id="vatPeriod" name="vatPeriod" value={v.vatPeriod} onChange={(e) => setV((p) => ({ ...p, vatPeriod: e.target.value }))} className="max-w-56">
              <option value="quarter">Per kwartaal</option>
              <option value="month">Per maand</option>
            </NativeSelect>
          </Field>
          <Field label="Startdatum van je boekhouding" htmlFor="bookkeepingStartDate" className="text-sm">
            <Input {...input('bookkeepingStartDate')} type="date" aria-describedby="start-date-hint" className="max-w-56 dark:[color-scheme:dark]" />
            <p id="start-date-hint" className="text-xs text-muted-foreground">
              Banktransacties van vóór deze datum slaat Dossio over bij het importeren.
            </p>
          </Field>
          </>
        )}

        <FormError error={error} details={details} />

        {step < 3 ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" size="lg" className={PRIMARY}>Verder</Button>
            {step === 2 && (
              <Button type="button" variant="ghost" size="lg" className="h-14" onClick={() => goTo(1)}>Terug</Button>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <Button type="submit" value="home" size="lg" className={PRIMARY} disabled={pending}>
              {pending ? 'Bezig met opslaan...' : 'Naar mijn boekhouding'}
            </Button>
            <Button type="button" variant="ghost" size="lg" className="-ml-5" onClick={() => goTo(2)} disabled={pending}>Terug</Button>
          </div>
        )}
      </form>
    </AuthColumn>
  );
}
