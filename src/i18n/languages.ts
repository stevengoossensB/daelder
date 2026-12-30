/** The languages of the app itself (BE86). The language of an invoice is chosen per customer and has nothing to do with this. */
export const LANGUAGES = ['nl', 'fr', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

/** Each in its own language, so that everyone can find theirs. */
export const LANGUAGE_NAMES: Record<Language, string> = { nl: 'Nederlands', fr: 'Français', en: 'English' };

/** Holds the choice, in the browser it was made in. */
export const LANGUAGE_COOKIE = 'daelder_language';

export const isLanguage = (value: unknown): value is Language => LANGUAGES.some((l) => l === value);

/** The language in a cookie header; Dutch when there is none. */
export function languageFromCookies(header: string | undefined): Language {
  for (const part of (header ?? '').split(';')) {
    const [name, value] = part.split('=');
    if (name?.trim() === LANGUAGE_COOKIE && isLanguage(value?.trim())) return value.trim() as Language;
  }
  return 'nl';
}
