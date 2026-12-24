/**
 * The country whose bookkeeping and VAT rules an administration follows (docs/beslissingen-belgie.md BE1). It is
 * fixed after the first booking, and separate from the country of the postal address.
 */
export const BOOKKEEPING_COUNTRIES = ['NL', 'BE'] as const;
export type BookkeepingCountry = (typeof BOOKKEEPING_COUNTRIES)[number];

export const COUNTRY_NAMES: Record<BookkeepingCountry, string> = { NL: 'Nederland', BE: 'België' };

export function isBookkeepingCountry(value: string): value is BookkeepingCountry {
  return (BOOKKEEPING_COUNTRIES as readonly string[]).includes(value);
}
