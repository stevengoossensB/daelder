import { type BookkeepingCountry } from './countries';

/**
 * The legal forms the onboarding shows. A form is supported when it has a profile in legal-form-profiles.ts
 * and everything of its phase works. One that is only listed below shows as coming later; the database
 * refuses it too (administrations_legal_form_check).
 */
export const SUPPORTED_LEGAL_FORMS = ['sole_proprietorship', 'partnership', 'private_limited', 'foundation_or_association'] as const;

/**
 * In Belgium a company works too: it has its own equity accounts in the Belgian chart and keeps its
 * capital and reserves at the year closing (docs/beslissingen-belgie.md BE7).
 */
export const BELGIAN_SUPPORTED_LEGAL_FORMS = ['company', 'sole_proprietorship'] as const;
export type LegalForm = (typeof SUPPORTED_LEGAL_FORMS | typeof BELGIAN_SUPPORTED_LEGAL_FORMS)[number];

export const LEGAL_FORMS: { id: string; name: string; description: string }[] = [
  { id: 'sole_proprietorship', name: 'Eenmanszaak', description: 'Eén eigenaar, ook als je zzp’er bent' },
  { id: 'partnership', name: 'Vof of maatschap', description: 'Samen met een of meer vennoten' },
  { id: 'private_limited', name: 'Bv', description: 'Ook als holding' },
  { id: 'foundation_or_association', name: 'Stichting of vereniging', description: 'Zonder eigenaar' },
];

export const BELGIAN_LEGAL_FORMS: { id: string; name: string; description: string }[] = [
  { id: 'company', name: 'Vennootschap', description: 'BV, NV, CV of een andere vennootschap die een balans neerlegt, ook als holding' },
  { id: 'sole_proprietorship', name: 'Eenmanszaak', description: 'Zelfstandige in hoofd- of bijberoep, ook met een vrij beroep' },
  { id: 'partnership', name: 'Maatschap', description: 'Samen met een of meer vennoten, zonder rechtspersoon' },
  { id: 'foundation_or_association', name: 'Vzw of stichting', description: 'Zonder winstuitkering' },
];

export function legalFormsOf(country: BookkeepingCountry): { id: string; name: string; description: string }[] {
  return country === 'BE' ? BELGIAN_LEGAL_FORMS : LEGAL_FORMS;
}

export function isSupportedLegalForm(id: string, country: BookkeepingCountry = 'NL'): id is LegalForm {
  return ((country === 'BE' ? BELGIAN_SUPPORTED_LEGAL_FORMS : SUPPORTED_LEGAL_FORMS) as readonly string[]).includes(id);
}
