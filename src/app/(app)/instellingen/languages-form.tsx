'use client';

import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { EXTRA_LANGUAGES, type ExtraLanguage, LANGUAGE_NAMES } from '@/core/invoice-language';
import type { Administration } from '@/services/administration';
import { saveInvoiceLanguages } from './actions';
import { SettingsSection } from './section';

/** The languages an invoice can be in. Until one is added, the app asks for no language anywhere. */
export function LanguagesForm({ administration: a }: { administration: Administration }) {
  const [languages, setLanguages] = useState<ExtraLanguage[]>(a.invoiceLanguages);
  const [stored, setStored] = useState(a.invoiceFooters);
  const [footers, setFooters] = useState(a.invoiceFooters);
  const others = EXTRA_LANGUAGES.filter((l) => !languages.includes(l));
  const [chosen, setChosen] = useState<ExtraLanguage | undefined>(others[0]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();

  /** Saves the footers as well, so that adding or removing a language loses nothing that was typed. */
  function save(change: { add?: ExtraLanguage; remove?: ExtraLanguage }, message: string) {
    setError(null);
    setSaved(null);
    start(async () => {
      const changed = languages.filter((l) => (footers[l] ?? '') !== (stored[l] ?? ''));
      const r = await saveInvoiceLanguages({ ...change, footers: Object.fromEntries(changed.map((l) => [l, footers[l] ?? ''])) });
      if (!r.ok) return setError(r.error);
      const { invoiceLanguages, invoiceFooters } = r.data;
      setLanguages(invoiceLanguages);
      setStored(invoiceFooters);
      setFooters(invoiceFooters);
      setChosen(EXTRA_LANGUAGES.find((l) => !invoiceLanguages.includes(l)));
      setSaved(message);
    });
  }

  return (
    <SettingsSection title="Talen voor facturen" description="Nederlands staat altijd aan. Voeg een taal toe als je ook klanten hebt die een factuur in die taal willen.">
      <div className="flex flex-col gap-4" data-testid="invoice-languages">
        {a.bookkeepingCountry === 'BE' && (
          <p className="text-sm text-muted-foreground" data-testid="belgian-language-rule">
            Werkt je bedrijf vanuit Vlaanderen, dan is een factuur in het Nederlands verplicht. Een versie in een andere taal is een extra naast de Nederlandse.
            {' '}Heeft je klant geen vestiging in België maar wel in een ander land van de EER, dan mag de factuur ook in een taal die jullie allebei verstaan, naast de Nederlandse.
            {' '}Vanuit Wallonië is het Frans verplicht, vanuit Brussel kies je Nederlands of Frans. De wettelijke reden zonder btw staat op elke factuur ook in het Nederlands.
          </p>
        )}
        {languages.length > 0 && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              save({}, 'Voetteksten opgeslagen.');
            }}
          >
            <p className="text-sm text-muted-foreground">Kies per klant of per factuur de taal. Wat je zelf typt, zoals omschrijvingen en notities, wordt niet vertaald.</p>
            {languages.map((l) => (
              <div key={l} className="flex flex-col gap-1">
                <FieldSheet>
                  <Field label={`${LANGUAGE_NAMES[l]}: voettekst op facturen`} htmlFor={`footer-${l}`} className="w-full" hint="Leeg: de Factuurvoettekst hierboven.">
                    <Textarea id={`footer-${l}`} value={footers[l] ?? ''} onChange={(e) => setFooters({ ...footers, [l]: e.target.value })} maxLength={1000} />
                  </Field>
                </FieldSheet>
                <Button
                  type="button"
                  variant="link"
                  className="self-end px-0"
                  disabled={pending}
                  onClick={() => save({ remove: l }, `${LANGUAGE_NAMES[l]} staat uit. Facturen die er al zijn veranderen niet, en je eigen teksten blijven bewaard. Klanten met deze taal krijgen nieuwe facturen in het Nederlands.`)}
                >
                  {LANGUAGE_NAMES[l]} uitzetten
                </Button>
              </div>
            ))}
            <div><Button type="submit" variant="outline" disabled={pending}>Voetteksten opslaan</Button></div>
          </form>
        )}
        {chosen && (
          <form
            className="flex flex-wrap items-end gap-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              save({ add: chosen }, `${LANGUAGE_NAMES[chosen]} staat aan. Je kunt deze taal nu kiezen bij een klant en op een factuur.`);
            }}
          >
            <FieldSheet className="flex-[0_1_14rem]">
              <Field label="Nieuwe taal" htmlFor="new-language" className="w-full">
                <NativeSelect id="new-language" value={chosen} onChange={(e) => setChosen(e.target.value as ExtraLanguage)}>
                  {others.map((l) => <option key={l} value={l}>{LANGUAGE_NAMES[l]}</option>)}
                </NativeSelect>
              </Field>
            </FieldSheet>
            <Button type="submit" variant="outline" disabled={pending}>Taal toevoegen</Button>
          </form>
        )}
        <FormError error={error} />
        <FormSuccess message={saved} />
      </div>
    </SettingsSection>
  );
}
