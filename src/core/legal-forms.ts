/**
 * The legal forms of the onboarding. The database knows two: they decide the equity accounts and what
 * the year closing does (docs/beslissingen.md BE7).
 */
export const SUPPORTED_LEGAL_FORMS = ['company', 'sole_proprietorship'] as const;
export type LegalForm = (typeof SUPPORTED_LEGAL_FORMS)[number];

export const LEGAL_FORMS: { id: string; name: string; description: string }[] = [
  { id: 'company', name: 'Vennootschap', description: 'BV, NV, CV of een andere vennootschap die een balans neerlegt, ook als holding' },
  { id: 'sole_proprietorship', name: 'Eenmanszaak', description: 'Zelfstandige in hoofd- of bijberoep, ook met een vrij beroep' },
  { id: 'partnership', name: 'Maatschap', description: 'Samen met een of meer vennoten, zonder rechtspersoon' },
  { id: 'foundation_or_association', name: 'Vzw of stichting', description: 'Zonder winstuitkering' },
];

export function isSupportedLegalForm(id: string): id is LegalForm {
  return (SUPPORTED_LEGAL_FORMS as readonly string[]).includes(id);
}
