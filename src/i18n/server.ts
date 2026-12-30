import { createHash } from 'node:crypto';
import { requestStorage } from '@/lib/client-ip';
import texts from './catalog.json';
import type { Language } from './languages';
import type { Source } from './runtime';
import type { Catalog } from './translate';

/** The translations: one line per Dutch text, with French and English. */
const ALL = texts as unknown as Record<string, [fr: string, en: string]>;

const catalogs = new Map<Language, Catalog>();

export function catalogOf(language: Language): Catalog {
  let c = catalogs.get(language);
  if (!c) {
    const at = language === 'fr' ? 0 : 1;
    c = language === 'nl' ? {} : Object.fromEntries(Object.entries(ALL).map(([key, t]) => [key, t[at]]));
    catalogs.set(language, c);
  }
  return c;
}

/** Changes when a translation does, so that a browser can keep the file. */
export const CATALOG_VERSION = createHash('sha256').update(JSON.stringify(ALL)).digest('hex').slice(0, 12);

export const currentLanguage = (): Language => requestStorage().getStore()?.language ?? 'nl';

/** Pages, components on the server and this file are separate bundles, so they meet on globalThis. */
export function installLanguages(): void {
  (globalThis as unknown as { __daelderLanguages?: Source }).__daelderLanguages = { language: currentLanguage, catalog: catalogOf };
}
