'use client';

import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import type { BookkeepingCountry } from '@/core/countries';
import type { ActionResult } from '@/lib/action';
import { AI_PROVIDERS, type AiProvider, PROVIDER_NAMES, SUGGESTED_MODELS } from '@/lib/ai-models';
import type { AiSettings } from '@/services/ai-settings';
import { SettingsSection } from '../section';
import { removeAi, saveAi, testAi } from './actions';

/** One sentence about what is used now, and where that is set. */
function status({ saved, server }: AiSettings): string {
  if (saved) return saved.provider === 'local' ? 'Nu in gebruik: alleen lezen op deze computer, ingesteld op deze pagina.' : `Nu in gebruik: ${PROVIDER_NAMES[saved.provider]}, model ${saved.model ?? SUGGESTED_MODELS[saved.provider][0]}, ingesteld op deze pagina.`;
  if (server.provider === 'unknown') return 'Nu in gebruik: de instelling van de server, maar daar staat een aanbieder die de app niet kent. Uitlezen met AI mislukt.';
  if (server.provider === 'local') return 'Nu in gebruik: alleen lezen op deze computer. Er is geen AI ingesteld, hier niet en op de server niet.';
  return `Nu in gebruik: ${PROVIDER_NAMES[server.provider]}, model ${server.model}, ingesteld op de server.${server.hasKey ? '' : ' Er staat daar geen sleutel, dus uitlezen met AI mislukt.'}`;
}

export function AiForm({ settings: initial, country }: { settings: AiSettings; country: BookkeepingCountry }) {
  const [settings, setSettings] = useState(initial);
  const { saved, server } = settings;
  const [provider, setProvider] = useState<AiProvider>(saved?.provider ?? (server.provider === 'unknown' ? 'local' : server.provider));
  const [model, setModel] = useState(saved?.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  /** The saved key belongs to the provider that is chosen now. */
  const hasKey = saved !== null && saved.provider === provider && saved.keyLast4 !== null;

  function run<T>(call: (form: FormData) => Promise<ActionResult<T>>, then: (data: T) => string) {
    setError(null);
    setDone(null);
    const form = new FormData();
    form.set('provider', provider);
    form.set('model', model);
    form.set('apiKey', apiKey);
    start(async () => {
      const r = await call(form);
      if (r.ok) setDone(then(r.data));
      else setError(r.error);
    });
  }

  function choose(next: AiProvider) {
    setProvider(next);
    setModel(saved?.provider === next ? (saved.model ?? '') : '');
    // A key belongs to one provider.
    setApiKey('');
    setError(null);
    setDone(null);
  }

  return (
    <SettingsSection title="Bonnen en facturen lezen" description="Geldt alleen voor deze administratie en vanaf het volgende stuk.">
      <form
        className="flex flex-col gap-4"
        data-testid="ai-form"
        onSubmit={(e) => {
          e.preventDefault();
          run(saveAi, (next) => {
            setSettings(next);
            setApiKey('');
            return 'AI-instellingen opgeslagen.';
          });
        }}
      >
        <p className="text-sm" data-testid="ai-status">{status(settings)}</p>
        {saved && !saved.keyReadable && (
          <p className="text-sm text-destructive" data-testid="ai-key-unreadable">De bewaarde sleutel is niet meer te lezen, bijvoorbeeld omdat BETTER_AUTH_SECRET op de server is veranderd. Vul de sleutel opnieuw in.</p>
        )}
        <FieldSheet>
          <Field label="Aanbieder" htmlFor="aiProvider" className="flex-[1_1_14rem]">
            <NativeSelect id="aiProvider" value={provider} onChange={(e) => choose(e.target.value as AiProvider)}>
              {AI_PROVIDERS.map((p) => <option key={p} value={p}>{PROVIDER_NAMES[p]}</option>)}
            </NativeSelect>
          </Field>
          {provider !== 'local' && (
            <>
              <Field label="Model" htmlFor="aiModel" className="flex-[1_1_14rem]" hint={`Leeg: ${SUGGESTED_MODELS[provider][0]}. Een ander model van deze aanbieder mag ook.`}>
                <Input id="aiModel" list="aiModels" value={model} onChange={(e) => setModel(e.target.value)} placeholder={SUGGESTED_MODELS[provider][0]} autoComplete="off" spellCheck={false} />
              </Field>
              <Field label="API-sleutel" htmlFor="aiKey" className="flex-[1_1_100%]" hint={hasKey ? `Er is een sleutel bewaard die eindigt op ${saved.keyLast4}. Laat dit leeg om hem te houden.` : 'Je maakt een sleutel aan in je account bij de aanbieder. De app bewaart hem versleuteld en toont hem niet meer.'}>
                <Input id="aiKey" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="new-password" spellCheck={false} />
              </Field>
            </>
          )}
        </FieldSheet>
        {provider !== 'local' && <datalist id="aiModels">{SUGGESTED_MODELS[provider].map((m) => <option key={m} value={m} />)}</datalist>}
        <p className="text-sm text-muted-foreground" data-testid="ai-notice">
          {provider === 'local'
            ? 'Er gaat geen bon of factuur naar een AI-aanbieder, ook niet als er op de server een sleutel staat. Een bewaarde sleutel wordt gewist.'
            : `${country === 'BE' ? 'De app leest elk stuk eerst zelf. Ontbreekt er iets of is het onzeker, dan gaat de pdf of foto naar deze aanbieder.' : 'Elke pdf en foto die je bij Inkoop uploadt, gaat naar deze aanbieder.'} Een e-factuur gaat nooit weg. De aanbieder rekent zelf kosten aan.`}
        </p>
        <FormError error={error} />
        <FormSuccess message={done} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending}>Opslaan</Button>
          {provider !== 'local' && <Button type="button" variant="outline" disabled={pending} onClick={() => run(testAi, () => 'De verbinding werkt: de sleutel en het model kloppen.')}>Verbinding testen</Button>}
          {saved && (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() =>
                run(removeAi, (next) => {
                  setSettings(next);
                  setProvider(next.server.provider === 'unknown' ? 'local' : next.server.provider);
                  setModel('');
                  setApiKey('');
                  return 'Gewist. De instellingen van de server gelden weer.';
                })
              }
            >
              Wissen en serverinstellingen gebruiken
            </Button>
          )}
        </div>
      </form>
    </SettingsSection>
  );
}
