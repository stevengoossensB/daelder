'use client';

import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import type { BookkeepingCountry } from '@/core/countries';
import type { ActionResult } from '@/lib/action';
import { AI_PROVIDERS, type AiProvider, KEY_PAGES, PROVIDER_NAMES, SUGGESTED_MODELS } from '@/lib/ai-models';
import type { AiSettings } from '@/services/ai-settings';
import { SettingsSection } from '../section';
import { removeAi, saveAi, startSignIn, testAi } from './actions';

/** One sentence about what is used now, and where that is set. */
function status({ saved, server }: AiSettings): string {
  if (saved) return saved.provider === 'local' ? 'Nu in gebruik: alleen lezen op deze computer, ingesteld op deze pagina.' : `Nu in gebruik: ${PROVIDER_NAMES[saved.provider]}, model ${saved.model ?? SUGGESTED_MODELS[saved.provider][0]}${saved.chatGpt ? ', met je ChatGPT-abonnement' : ''}, ingesteld op deze pagina.`;
  if (server.provider === 'unknown') return 'Nu in gebruik: de instelling van de server, maar daar staat een aanbieder die de app niet kent. Uitlezen met AI mislukt.';
  if (server.provider === 'local') return 'Nu in gebruik: alleen lezen op deze computer. Er is geen AI ingesteld, hier niet en op de server niet.';
  return `Nu in gebruik: ${PROVIDER_NAMES[server.provider]}, model ${server.model}, ingesteld op de server.${server.hasKey ? '' : ' Er staat daar geen sleutel, dus uitlezen met AI mislukt.'}`;
}

const linkClass = 'text-foreground underline underline-offset-4';
const External = ({ href, children }: { href: string; children: React.ReactNode }) => <a className={linkClass} href={href} target="_blank" rel="noreferrer">{children}</a>;

export function AiForm({ settings: initial, country, canSignIn, signIn }: { settings: AiSettings; country: BookkeepingCountry; canSignIn: boolean; signIn: { ok: boolean; message: string } | null }) {
  const [settings, setSettings] = useState(initial);
  const { saved, server } = settings;
  const [provider, setProvider] = useState<AiProvider>(saved?.provider ?? (server.provider === 'unknown' ? 'local' : server.provider));
  const [model, setModel] = useState(saved?.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | null>(signIn && !signIn.ok ? signIn.message : null);
  const [done, setDone] = useState<string | null>(signIn?.ok ? signIn.message : null);
  const [pending, start] = useTransition();
  /** The saved key belongs to the provider that is chosen now. */
  const hasKey = saved !== null && saved.provider === provider && saved.keyLast4 !== null;

  /** The ChatGPT account that is connected, when OpenAI is chosen now. */
  const chatGpt = provider === 'openai' ? saved?.chatGpt : undefined;
  const models = chatGpt?.models.length ? chatGpt.models.map((m) => m.slug) : provider === 'local' ? [] : SUGGESTED_MODELS[provider];

  /** Shows what is saved now, and what the owner still has to do at OpenAI. */
  function showSaved(next: AiSettings, message: string): string {
    setSettings(next);
    setApiKey('');
    return next.stillAtOpenAi ? `${message} OpenAI bevestigde niet dat de aanmelding daar beëindigd is. Ontkoppel Daelder ook in ChatGPT, bij Instellingen, Beveiliging en inloggen.` : message;
  }

  function toOpenAi() {
    setError(null);
    setDone(null);
    start(async () => {
      const r = await startSignIn();
      if (r.ok) window.location.assign(r.data);
      else setError(r.error);
    });
  }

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
          run(saveAi, (next) => showSaved(next, 'AI-instellingen opgeslagen.'));
        }}
      >
        <p className="text-sm" data-testid="ai-status">{status(settings)}</p>
        {saved && !saved.keyReadable && (
          <p className="text-sm text-destructive" data-testid="ai-key-unreadable">{saved.chatGpt ? 'De bewaarde aanmelding is niet meer te lezen, bijvoorbeeld omdat BETTER_AUTH_SECRET op de server is veranderd. Meld je opnieuw aan.' : 'De bewaarde sleutel is niet meer te lezen, bijvoorbeeld omdat BETTER_AUTH_SECRET op de server is veranderd. Vul de sleutel opnieuw in.'}</p>
        )}
        <FieldSheet>
          <Field label="Aanbieder" htmlFor="aiProvider" className="flex-[1_1_14rem]">
            <NativeSelect id="aiProvider" value={provider} onChange={(e) => choose(e.target.value as AiProvider)}>
              {AI_PROVIDERS.map((p) => <option key={p} value={p}>{PROVIDER_NAMES[p]}</option>)}
            </NativeSelect>
          </Field>
          {provider !== 'local' && (
            <>
              <Field label="Model" htmlFor="aiModel" className="flex-[1_1_14rem]" hint={chatGpt?.models.length ? `Leeg: ${SUGGESTED_MODELS[provider][0]}. Kies een model dat bij je ChatGPT-account hoort.` : `Leeg: ${SUGGESTED_MODELS[provider][0]}. Een ander model van deze aanbieder mag ook.`}>
                <Input id="aiModel" list="aiModels" value={model} onChange={(e) => setModel(e.target.value)} placeholder={SUGGESTED_MODELS[provider][0]} autoComplete="off" spellCheck={false} />
              </Field>
              <Field label="API-sleutel" htmlFor="aiKey" className="flex-[1_1_100%]" hint={chatGpt ? 'Niet nodig: je bent aangemeld met ChatGPT. Vul je hier toch een sleutel in, dan vervangt die de aanmelding.' : hasKey ? `Er is een sleutel bewaard die eindigt op ${saved.keyLast4}. Laat dit leeg om hem te houden.` : 'Je maakt een sleutel aan in je account bij de aanbieder. De app bewaart hem versleuteld en toont hem niet meer.'}>
                <Input id="aiKey" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="new-password" spellCheck={false} />
              </Field>
            </>
          )}
        </FieldSheet>
        {provider !== 'local' && <datalist id="aiModels">{models.map((m) => <option key={m} value={m} />)}</datalist>}
        {provider === 'openai' && (
          <div className="flex flex-col gap-2 text-sm" data-testid="chatgpt">
            {chatGpt ? (
              <p>{chatGpt.active ? `Aangemeld met ChatGPT${chatGpt.email ? ` als ${chatGpt.email}` : ''}.` : <span className="text-destructive">De aanmelding bij ChatGPT is verlopen of ingetrokken. Meld je opnieuw aan.</span>}</p>
            ) : (
              <p>Heb je ChatGPT Plus of Pro? Dan kan je je aanmelden in plaats van een API-sleutel te maken.</p>
            )}
            {canSignIn ? (
              <>
                <p className="text-muted-foreground">
                  {hasKey ? 'De aanmelding vervangt de bewaarde sleutel. ' : ''}Stukken gaan dan naar OpenAI via je eigen ChatGPT-account en tellen mee voor de limiet van je abonnement. De voorwaarden en privacy-instellingen van dat account gelden, niet die van de API. Kijk daar bij{' '}
                  <External href="https://help.openai.com/en/articles/7730893-data-controls-in-chatgpt">Gegevensbeheer</External> of je inhoud gebruikt mag worden om modellen te verbeteren.
                </p>
                <div><Button type="button" variant="outline" disabled={pending} onClick={toOpenAi}>{chatGpt ? 'Opnieuw aanmelden met ChatGPT' : 'Aanmelden met ChatGPT'}</Button></div>
              </>
            ) : (
              <p className="text-muted-foreground" data-testid="chatgpt-unavailable">Aanmelden met ChatGPT kan alleen als Daelder op deze computer draait, op http://localhost. Gebruik op dit adres een API-sleutel.</p>
            )}
          </div>
        )}
        {provider !== 'local' && !hasKey && !chatGpt && (
          <div className="text-sm text-muted-foreground" data-testid="ai-key-steps">
            <p>Zo maak je een API-sleutel:</p>
            <ol className="list-decimal pl-5">
              <li>Open <External href={KEY_PAGES[provider]}>{provider === 'anthropic' ? 'API-sleutels in de Claude Console' : 'API-sleutels bij OpenAI'}</External> en meld je aan.</li>
              <li>Maak een nieuwe sleutel en kopieer hem meteen: je ziet hem daar maar één keer.</li>
              <li>Plak hem hierboven, test de verbinding en sla op.</li>
            </ol>
            {provider === 'anthropic' && <p className="mt-2">Een Claude-abonnement (Pro of Max) kan je hier niet gebruiken: Anthropic staat dat in andere apps niet toe. De API betaal je apart.</p>}
          </div>
        )}
        <p className="text-sm text-muted-foreground" data-testid="ai-notice">
          {provider === 'local'
            ? 'Er gaat geen bon of factuur naar een AI-aanbieder, ook niet als er op de server een sleutel staat. Een bewaarde sleutel wordt gewist.'
            : `${country === 'BE' ? 'De app leest elk stuk eerst zelf. Ontbreekt er iets of is het onzeker, dan gaat de pdf of foto naar deze aanbieder.' : 'Elke pdf en foto die je bij Inkoop uploadt, gaat naar deze aanbieder.'} Een e-factuur gaat nooit weg.${chatGpt ? '' : ' De aanbieder rekent zelf kosten aan.'}`}
        </p>
        <FormError error={error} />
        <FormSuccess message={done} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending}>Opslaan</Button>
          {provider !== 'local' && <Button type="button" variant="outline" disabled={pending} onClick={() => run(testAi, (next) => showSaved(next, chatGpt && !apiKey ? 'De aanmelding werkt en je account kent het model. Of je limiet nog ruimte heeft, blijkt pas bij het lezen van een stuk.' : 'De verbinding werkt: de sleutel en het model kloppen.'))}>Verbinding testen</Button>}
          {saved && (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() =>
                run(removeAi, (next) => {
                  setProvider(next.server.provider === 'unknown' ? 'local' : next.server.provider);
                  setModel('');
                  return showSaved(next, 'Gewist. De instellingen van de server gelden weer.');
                })
              }
            >
              {saved.chatGpt ? 'ChatGPT ontkoppelen' : 'Wissen en serverinstellingen gebruiken'}
            </Button>
          )}
        </div>
      </form>
    </SettingsSection>
  );
}
