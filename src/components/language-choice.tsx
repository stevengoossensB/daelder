'use client';

import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu';
import { LANGUAGES, LANGUAGE_COOKIE, LANGUAGE_NAMES, type Language } from '@/i18n/languages';
import { __language as appLanguage } from '@/i18n/runtime';

/** The whole page is made in one language, so it is loaded again. */
function choose(language: Language) {
  document.cookie = `${LANGUAGE_COOKIE}=${language}; path=/; max-age=31536000; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`;
  location.reload();
}

/** In the account menu. */
export function LanguageMenu() {
  return (
    <DropdownMenuRadioGroup value={appLanguage()} onValueChange={(v) => choose(v as Language)} aria-label="Taal van de app">
      {LANGUAGES.map((l) => <DropdownMenuRadioItem key={l} value={l} lang={l}>{LANGUAGE_NAMES[l]}</DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
  );
}

/** On the pages before signing in. */
export function LanguageLinks() {
  const current = appLanguage();
  return (
    <div role="group" aria-label="Taal van de app" className="flex gap-4 text-sm">
      {LANGUAGES.map((l) => (
        <button key={l} type="button" lang={l} aria-pressed={l === current} onClick={() => choose(l)} className="min-h-10 text-muted-foreground underline-offset-4 hover:underline aria-pressed:font-semibold aria-pressed:text-foreground">{LANGUAGE_NAMES[l]}</button>
      ))}
    </div>
  );
}
