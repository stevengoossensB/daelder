'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Field, FieldSheet, FormError } from '@/components/form-bits';
import { PartnerFields, type PartnerRow } from '@/components/partner-fields';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { BOOKKEEPING_COUNTRIES, type BookkeepingCountry, COUNTRY_NAMES } from '@/core/countries';
import { BELGIAN_SUPPORTED_LEGAL_FORMS, isSupportedLegalForm, legalFormsOf, SUPPORTED_LEGAL_FORMS } from '@/core/legal-forms';
import type { VatPeriod } from '@/core/vat-period';
import { MIN_PARTNERS, validatePartners } from '@/core/partners';
import type { ErrorDetail } from '@/lib/action';
import { parseCompanyIdentifiers } from '@/lib/company-input';
import { partnersFromRows } from '@/lib/partner-input';
import { AUTH_TITLE, AuthColumn } from '../login/auth-column';
import { completeSetup, type SetupValues } from './actions';

type Step = 1 | 2 | 3;

const TITLES: Record<Step, string> = {
  1: 'Wat voor bedrijf heb je?',
  2: 'Je bedrijfsgegevens',
  3: 'Vanaf wanneer houd je je boekhouding bij?',
};

const PRIMARY = 'h-14 px-7 text-lg';

const VAT_CHOICES = [
  { value: 'quarter', label: 'Ja, per kwartaal' },
  { value: 'none', label: 'Nee' },
] as const;

type TextField = Exclude<keyof SetupValues, 'partners'>;

export function Setup({ initial }: { initial: SetupValues }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [partners, setPartners] = useState<PartnerRow[]>(() => initial.partners.map((p, i) => ({ ...p, key: `row-${i}` })));
  const [step, setStep] = useState<Step>(1);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [invalid, setInvalid] = useState<TextField | null>(null);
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

  function refuse(field: TextField, message: string) {
    setError(message);
    setInvalid(field);
    document.getElementById(field)?.focus();
  }

  const input = (name: TextField) => ({
    id: name,
    name,
    value: v[name],
    'aria-invalid': invalid === name || undefined,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setV((p) => ({ ...p, [name]: e.target.value })),
  });

  /** The legal forms differ per country, so the choice starts again at the first that works there. */
  function chooseCountry(country: BookkeepingCountry) {
    setV((p) => ({ ...p, country, vatPeriod: 'quarter', legalForm: country === 'BE' ? BELGIAN_SUPPORTED_LEGAL_FORMS[0] : SUPPORTED_LEGAL_FORMS[0] }));
  }

  function submitDetails() {
    if (v.name.trim() === '') return refuse('name', 'Vul een naam in.');
    const parsed = parseCompanyIdentifiers(v.vatPeriod === 'none' ? { ...v, vatId: '' } : v, v.country);
    if (!parsed.ok) return refuse(parsed.field, parsed.error);
    const partnerErrors = v.legalForm === 'partnership' ? validatePartners(partnersFromRows(partners)) : [];
    if (partnerErrors.length > 0) {
      setInvalid(null);
      return setError(partnerErrors.join(' '));
    }
    goTo(3);
  }

  async function save(target: string) {
    // An incomplete date reads as empty; do not save that as "no start date".
    const date = document.getElementById('bookkeepingStartDate') as HTMLInputElement | null;
    if (date?.validity.badInput) return refuse('bookkeepingStartDate', 'Vul een geldige datum in.');
    setError(null);
    setDetails(undefined);
    setInvalid(null);
    setPending(true);
    try {
      const r = await completeSetup({ ...v, partners: partners.map(({ name, percentage }) => ({ name, percentage })) });
      if (!r.ok) {
        if (r.step) goTo(r.step);
        setError(r.error);
        setDetails(r.details);
        setPending(false);
        return;
      }
      // Stays pending until the next page is there.
      router.push(target);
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
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    void save(submitter?.value === 'import' ? '/instellingen/import' : '/');
  }

  const belgian = v.country === 'BE';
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
            <Field label="Land van je boekhouding" htmlFor="country" className="text-sm">
              <NativeSelect id="country" name="country" value={v.country} onChange={(e) => chooseCountry(e.target.value as BookkeepingCountry)} className="max-w-56" aria-describedby="country-hint">
                {BOOKKEEPING_COUNTRIES.map((c) => (
                  <option key={c} value={c}>{COUNTRY_NAMES[c]}</option>
                ))}
              </NativeSelect>
              <p id="country-hint" className="text-xs text-muted-foreground">
                Dit bepaalt het rekeningschema, de btw-codes en de btw-aangifte. Na de eerste boeking kan het niet meer veranderen.
              </p>
            </Field>
            <fieldset className="w-full border-t border-rule dark:[color-scheme:dark]">
              <legend className="sr-only">Rechtsvorm</legend>
              {legalFormsOf(v.country).map((form) => {
                const supported = isSupportedLegalForm(form.id, v.country);
                return (
                  <label key={form.id} className="group flex items-start gap-3 border-b px-2 py-3 has-checked:bg-mark has-checked:text-mark-foreground has-enabled:cursor-pointer">
                    <Choice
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
            {belgian ? (
              <p className="text-sm">In België werkt Daelder voor een vennootschap en een eenmanszaak met een boekjaar dat gelijkloopt met het kalenderjaar. De vrijstellingsregeling voor kleine ondernemingen wordt niet ondersteund.</p>
            ) : (
              <>
                <fieldset className="w-full border-t border-rule dark:[color-scheme:dark]">
                  <legend className="float-left w-full px-2 py-3 font-semibold">Doet deze {v.legalForm === 'foundation_or_association' ? 'organisatie' : 'onderneming'} btw-aangifte?</legend>
                  {VAT_CHOICES.map((choice) => (
                    <label key={choice.value} className="clear-left flex cursor-pointer items-center gap-3 border-b px-2 py-3 has-checked:bg-mark has-checked:text-mark-foreground">
                      <Choice
                        type="radio"
                        name="vatPeriod"
                        value={choice.value}
                        checked={v.vatPeriod === choice.value}
                        onChange={() => setV((p) => ({ ...p, vatPeriod: choice.value }))}
                        aria-describedby={choice.value === 'none' && v.vatPeriod === 'none' ? 'without-vat-hint' : undefined}
                        className="size-4 shrink-0 has-checked:accent-mark-foreground"
                      />
                      {choice.label}
                    </label>
                  ))}
                </fieldset>
                {v.vatPeriod === 'none' && (
                  <p id="without-vat-hint" className="text-sm">
                    Btw op je inkopen hoort dan bij de kosten en je facturen hebben geen btw. Deze keuze ligt vast na de eerste boeking. Verwacht je binnenkort btw te moeten rekenen, kies dan nu al Ja: je kunt daar ook zonder btw boeken. Daelder beoordeelt niet of je btw-plichtig bent.
                  </p>
                )}
                {v.legalForm === 'private_limited' && (
                  <div className="flex flex-col gap-2 text-sm" data-testid="private-limited-limits">
                    <p className="font-semibold">Dit kan niet met een bv in Daelder:</p>
                    <ul className="list-disc pl-5">
                      <li>een fiscale eenheid voor de btw</li>
                      <li>een gebroken of verlengd boekjaar; het boekjaar is het kalenderjaar</li>
                      <li>btw-aangifte per maand</li>
                    </ul>
                    <p>
                      Buiten Daelder doe je de salarisadministratie, de aangiften vennootschapsbelasting, dividendbelasting en loonheffingen, en het opstellen en deponeren van de jaarrekening.
                    </p>
                    <p>Elke bv is een eigen administratie. Een holding en een werkmaatschappij zijn er dus twee.</p>
                    <p>Een deelneming staat in Daelder tegen de aankoopprijs. Heb je minstens 20% van de stemmen in een dochter-bv, dan vraagt de wet in de jaarrekening meestal een andere waardering. Die maak je buiten Daelder.</p>
                  </div>
                )}
                {v.legalForm === 'foundation_or_association' && (
                  <div className="flex flex-col gap-2 text-sm" data-testid="foundation-limits">
                    <p className="font-semibold">Dit doe je buiten Daelder:</p>
                    <ul className="list-disc pl-5">
                      <li>ledenadministratie en contributie innen</li>
                      <li>de begroting</li>
                      <li>de aangifte vennootschapsbelasting</li>
                      <li>de publicatie voor een ANBI</li>
                      <li>gedeeltelijke btw-aftrek</li>
                    </ul>
                    <p>Heeft je organisatie naast belaste activiteiten ook vrijgestelde, of gratis werk uit subsidie of giften? Daelder verdeelt de btw-aftrek niet. Dat bereken je zelf. Reken het bij de laatste btw-aangifte van het jaar opnieuw uit met de cijfers van het hele jaar.</p>
                    <p>Kunnen leden voor hun contributie iets concreets opeisen, zoals het gebruik van een baan? Dan kan er btw op zitten, tenzij een vrijstelling geldt, zoals voor sport. Zo niet, dan is contributie meestal geen vergoeding en komt er geen btw op.</p>
                    <p>Is je organisatie een ANBI, dan zet je de balans en de staat van baten en lasten binnen zes maanden na het boekjaar op internet, met een toelichting. Daelder levert de cijfers; de toelichting en de andere gegevens maak je zelf.</p>
                    <p>Drijft je organisatie een onderneming, dan kan vennootschapsbelasting spelen. Daelder rekent dat niet uit.</p>
                  </div>
                )}
                {v.legalForm === 'partnership' && (
                  <div className="flex flex-col gap-2 text-sm" data-testid="partnership-limits">
                    <p className="font-semibold">Dit kan niet met een vof of maatschap in Daelder:</p>
                    <ul className="list-disc pl-5">
                      <li>een commanditaire vennootschap (cv)</li>
                      <li>in- of uittreden van een vennoot tijdens het jaar</li>
                    </ul>
                    <p>De aangifte inkomstenbelasting per vennoot doe je buiten Daelder.</p>
                    <p>Daelder berekent geen arbeidsbeloning of rente. Is die afgesproken, dan pas je bij de jaarafsluiting de verdeling aan.</p>
                  </div>
                )}
                <p className="text-sm">
                  Daelder werkt voor de eenmanszaak, de vof en maatschap, de bv, en de stichting en vereniging. De kleineondernemersregeling (KOR) wordt niet ondersteund; gebruik je die, dan is &quot;Nee&quot; daarvoor geen oplossing.
                </p>
              </>
            )}
          </>
        )}

        {step === 2 && (
          <>
            <p className="text-sm">Deze gegevens komen op je facturen. Alles behalve de naam{v.legalForm === 'partnership' && ' en de vennoten'} kan ook later, bij Instellingen.</p>
            <FieldSheet className="w-full text-sm">
              <Field label="Naam" htmlFor="name" className="w-full"><Input {...input('name')} required maxLength={200} autoComplete="organization" /></Field>
              {belgian ? (
                <Field label="Ondernemingsnummer" htmlFor="enterpriseNumber" className="flex-[1_1_10rem]"><Input {...input('enterpriseNumber')} inputMode="numeric" /></Field>
              ) : (
                <Field label="KVK-nummer" htmlFor="kvkNumber" className="flex-[1_1_10rem]"><Input {...input('kvkNumber')} inputMode="numeric" /></Field>
              )}
              {v.vatPeriod !== 'none' && <Field label={belgian ? 'Btw-nummer' : 'Btw-id'} htmlFor="vatId" className="flex-[1_1_10rem]"><Input {...input('vatId')} /></Field>}
              <Field label="Adres" htmlFor="addressLine1" className="w-full"><Input {...input('addressLine1')} maxLength={200} autoComplete="street-address" /></Field>
              <Field label="Postcode" htmlFor="postalCode" className="flex-[1_1_8rem]"><Input {...input('postalCode')} maxLength={20} autoComplete="postal-code" /></Field>
              <Field label="Plaats" htmlFor="city" className="flex-[2_1_11rem]"><Input {...input('city')} maxLength={100} autoComplete="address-level2" /></Field>
              <Field label="IBAN" htmlFor="iban" className="w-full"><Input {...input('iban')} /></Field>
              <Field label="E-mailadres" htmlFor="email" className="w-full"><Input {...input('email')} type="email" autoComplete="email" /></Field>
            </FieldSheet>
            {v.legalForm === 'partnership' && (
              <section aria-labelledby="partners-heading" className="flex flex-col gap-3 border-t border-rule pt-4">
                <h2 id="partners-heading" className="text-lg">Vennoten</h2>
                <p className="text-sm">Twee tot negen vennoten met hun aandeel in het resultaat. Namen en percentages wijzig je later bij Instellingen.</p>
                <PartnerFields rows={partners} onChange={setPartners} canRemove={() => partners.length > MIN_PARTNERS} />
              </section>
            )}
          </>
        )}

        {step === 3 && belgian && (
          <Field label="Btw-aangifte" htmlFor="vatPeriod" className="text-sm">
            <NativeSelect id="vatPeriod" name="vatPeriod" value={v.vatPeriod} onChange={(e) => setV((p) => ({ ...p, vatPeriod: e.target.value as VatPeriod }))} className="max-w-56">
              <option value="quarter">Per kwartaal</option>
              <option value="month">Per maand</option>
            </NativeSelect>
          </Field>
        )}
        {step === 3 && (
          <Field label="Startdatum" htmlFor="bookkeepingStartDate" className="w-full max-w-72 text-sm">
            <Input {...input('bookkeepingStartDate')} type="date" aria-describedby="start-date-hint" className="dark:[color-scheme:dark]" />
            <p id="start-date-hint" className="px-3 pb-2 text-xs text-muted-foreground">
              Banktransacties van vóór deze datum slaat Daelder over bij het importeren.
            </p>
          </Field>
        )}

        <FormError error={error} details={details} />

        {step < 3 ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" size="lg" className={PRIMARY}>Verder</Button>
            {step === 2 && (
              <Button type="button" variant="outline" size="lg" className="h-14" onClick={() => goTo(1)}>Terug</Button>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <Button type="submit" value="home" size="lg" className={PRIMARY} disabled={pending}>
              {pending ? 'Bezig met opslaan...' : 'Naar mijn boekhouding'}
            </Button>
            {!belgian && (
              <>
                <Button type="submit" value="import" variant="outline" size="lg" className="h-auto min-h-12 py-2 text-left whitespace-normal" disabled={pending}>
                  Opslaan en oude boekhouding importeren
                </Button>
                <p className="text-sm text-muted-foreground">Voor wie overstapt van een ander pakket en een auditfile (XAF) heeft.</p>
              </>
            )}
            <Button type="button" variant="outline" size="lg" onClick={() => goTo(2)} disabled={pending}>Terug</Button>
          </div>
        )}
      </form>
    </AuthColumn>
  );
}
