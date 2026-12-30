import { Fragment, createElement, type ReactNode } from 'react';
import { isLanguage, languageFromCookies, type Language } from './languages';
import { Translator, fill, notation, type Catalog } from './translate';

/**
 * What the build puts around the texts of a screen (transform.cjs). Everything here answers at once, on the server and
 * in the browser alike, because a text can stand anywhere in a component. In Dutch every text comes back as it was
 * written.
 *
 * On the server the language belongs to the request (server.ts puts it on globalThis). In the browser it is that of the
 * page, whose texts come from /i18n/<language>.
 */
export interface Source {
  language: () => Language;
  catalog: (language: Language) => Catalog;
}

const g = globalThis as unknown as { __daelderLanguages?: Source; __daelderCatalog?: { language: Language; texts: Catalog }; __daelderTranslators?: Map<Language, Translator> };

const inBrowser = typeof document !== 'undefined';

/** The page asks for its texts before its other scripts. Should one of those be first, then they are fetched here. */
function browserCatalog(language: Language): Catalog {
  if (g.__daelderCatalog?.language !== language) {
    const src = document.querySelector<HTMLScriptElement>('script[data-i18n]')?.src;
    const request = new XMLHttpRequest();
    request.open('GET', src ? src.replace(/\.js(?=\?|$)/, '.json') : `/i18n/${language}.json`, false);
    request.send();
    g.__daelderCatalog = { language, texts: request.status === 200 ? (JSON.parse(request.responseText) as Catalog) : {} };
  }
  return g.__daelderCatalog!.texts;
}

export function __language(): Language {
  if (!inBrowser) return g.__daelderLanguages?.language() ?? 'nl';
  const lang = document.documentElement.lang;
  // A page that was not found is made in the browser, where the document has no language yet.
  return isLanguage(lang) ? lang : languageFromCookies(document.cookie);
}

function translator(): Translator | null {
  const language = __language();
  if (language === 'nl') return null;
  const all = (g.__daelderTranslators ??= new Map());
  let t = all.get(language);
  if (!t) all.set(language, (t = new Translator(language, inBrowser ? browserCatalog(language) : (g.__daelderLanguages?.catalog(language) ?? {}))));
  return t;
}

/** A text as it stands in the code. */
export const __t = (text: string): string => translator()?.text(text) ?? text;

/** A text with values in it. */
export const __f = (text: string, values: readonly unknown[]): string => fill(__t(text), values);

/** A sentence with values or elements in it. */
export function __r(text: string, values: readonly ReactNode[]): ReactNode {
  const parts = __t(text)
    .split(/\{(\d+)\}/)
    .map((p, i) => (i % 2 ? values[Number(p)] : p));
  if (parts.every((p) => typeof p !== 'object')) return parts.map((p) => (typeof p === 'string' || typeof p === 'number' ? String(p) : '')).join('');
  return createElement(Fragment, null, ...parts);
}

/** A text from elsewhere in the app: a message of a service, the label of a choice. */
export const __x = <T>(value: T): T => (typeof value === 'string' && value ? ((translator()?.message(value) ?? value) as T) : value);

/** An amount or a date. */
export const __n = <T>(value: T): T => (typeof value === 'string' ? (notation(__language(), value) as T) : value);
