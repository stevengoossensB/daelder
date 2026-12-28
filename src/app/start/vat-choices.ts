import type { BookkeepingCountry } from '@/core/countries';

/**
 * The answers to "Doe je btw-aangifte?" on the first setup. Two of them only exist on that screen: Daelder
 * cannot do them yet, so they are refused with their message and never reach the service.
 */
interface VatChoice { value: string; label: string; refusal?: string }

export const VAT_CHOICES: readonly VatChoice[] = [
  { value: 'quarter', label: 'Ja, per kwartaal' },
  {
    value: 'month_or_year',
    label: 'Ja, per maand of per jaar',
    refusal: 'Daelder rekent de btw nu alleen per kwartaal uit. Je aangifte zou dus niet kloppen. We laten je hier nog niet beginnen.',
  },
  { value: 'none', label: 'Nee' },
  {
    value: 'kor',
    label: 'Ik gebruik de KOR',
    refusal: 'Daelder kan nog niet rekenen met de kleineondernemersregeling. Je btw zou dus niet kloppen. We laten je hier nog niet beginnen.',
  },
];

/** In Belgium the return is per quarter or per month (docs/beslissingen-belgie.md BE5, BE14). */
export const BELGIAN_VAT_CHOICES: readonly VatChoice[] = [
  { value: 'quarter', label: 'Ja, per kwartaal' },
  { value: 'month', label: 'Ja, per maand' },
  {
    value: 'exempt',
    label: 'Nee, of ik gebruik de vrijstellingsregeling',
    refusal: 'Daelder werkt in België nog niet zonder btw-aangifte, ook niet met de vrijstellingsregeling voor kleine ondernemingen. Je btw zou dus niet kloppen. We laten je hier nog niet beginnen.',
  },
];

export const vatChoicesOf = (country: BookkeepingCountry): readonly VatChoice[] => (country === 'BE' ? BELGIAN_VAT_CHOICES : VAT_CHOICES);

export const vatRefusal = (value: string, country: BookkeepingCountry): string | undefined => vatChoicesOf(country).find((c) => c.value === value)?.refusal;
