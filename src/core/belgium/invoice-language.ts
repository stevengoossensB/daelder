import { type BookkeepingCountry } from '../countries';
import { type InvoiceLabels, type InvoiceLanguage, invoiceLabels } from '../invoice-language';

/** What an invoice of a Belgian seller calls differently, per language (docs/beslissingen-belgie.md BE63). */
interface BelgianLabels extends InvoiceLabels {
  /** Before the enterprise number: of a company, and of anybody else. */
  companyRegister: string;
  enterpriseNumber: string;
  /** The base that has no VAT on it; `mark` points to the reason below. */
  untaxed: (mark: string, base: string) => string;
}

const LABELS: Record<InvoiceLanguage, Partial<InvoiceLabels> & Pick<BelgianLabels, 'companyRegister' | 'enterpriseNumber' | 'untaxed'>> = {
  nl: {
    companyRegister: 'RPR',
    enterpriseNumber: 'Ondernemingsnr.',
    untaxed: (mark, base) => `Zonder btw${mark} over ${base}`,
    creditNote: 'Creditnota',
    creditNoteNumber: 'Creditnotanummer',
    creditNoteFilename: 'creditnota',
    vatId: 'Btw-nummer',
    buyerVatId: 'Btw-nummer afnemer',
    sellerVatId: 'Btw-nummer leverancier',
    pay: (p) => `Graag betaling van ${p.amount} voor ${p.date}${p.iban ? ` op ${p.iban} t.n.v. ${p.name}` : ''}, met als mededeling ${p.number}.`,
  },
  en: {
    companyRegister: 'RPR',
    enterpriseNumber: 'Enterprise no.',
    untaxed: (mark, base) => `No VAT${mark} on ${base}`,
    vatId: 'VAT number',
    buyerVatId: 'VAT number customer',
    sellerVatId: 'VAT number supplier',
  },
  de: {
    companyRegister: 'RJP',
    enterpriseNumber: 'Unternehmensnr.',
    untaxed: (mark, base) => `Ohne MwSt.${mark} auf ${base}`,
  },
  fr: {
    companyRegister: 'RPM',
    enterpriseNumber: 'N° d’entreprise',
    untaxed: (mark, base) => `Sans TVA${mark} sur ${base}`,
    creditNote: 'Note de crédit',
    creditNoteNumber: 'Numéro de note de crédit',
    creditNoteFilename: 'note-de-credit',
    credits: (number, date) => `Note de crédit relative à la facture ${number} du ${date}.`,
    amountExclVat: 'Montant HTVA',
    totalExclVat: 'Total HTVA',
    totalCredited: 'Total de la note de crédit',
    pay: (p) => `Merci de payer ${p.amount} au plus tard le ${p.date}${p.iban ? ` sur le compte ${p.iban} au nom de ${p.name}` : ''}, avec la communication ${p.number}.`,
  },
};

export const belgianInvoiceLabels = (language: InvoiceLanguage): BelgianLabels => ({ ...invoiceLabels(language), ...LABELS[language] });

export const invoiceLabelsFor = (country: BookkeepingCountry | undefined, language: InvoiceLanguage): InvoiceLabels => (country === 'BE' ? belgianInvoiceLabels(language) : invoiceLabels(language));

/** By the first words of the standard texts of the VAT codes in `seed-data.ts`. */
const NOTES: { start: string; words: Record<Exclude<InvoiceLanguage, 'nl'>, string> }[] = [
  { start: 'Verlegging van heffing', words: { en: 'Reverse charge', de: 'Steuerschuldnerschaft des Leistungsempfängers', fr: 'Autoliquidation' } },
  { start: 'Btw verlegd', words: { en: 'Reverse charge', de: 'Steuerschuldnerschaft des Leistungsempfängers', fr: 'Autoliquidation' } },
  { start: 'Vrijgestelde intracommunautaire levering', words: { en: 'Exempt intra-Community supply', de: 'Steuerfreie innergemeinschaftliche Lieferung', fr: 'Livraison intracommunautaire exemptée' } },
  { start: 'Niet onderworpen aan Belgische btw', words: { en: 'Not subject to Belgian VAT, or exempt as an export', de: 'Nicht der belgischen MwSt. unterworfen oder als Ausfuhr steuerfrei', fr: 'Non soumis à la TVA belge ou exempté en raison de l’exportation' } },
  { start: 'Vrijgesteld van btw', words: { en: 'Exempt from VAT', de: 'Von der MwSt. befreit', fr: 'Exempté de la TVA' } },
];

/**
 * The reason why there is no VAT. The Dutch words are always there: they are what the law asks of a seller in Flanders,
 * and a text of the user is never replaced. Another language gets its own words in front.
 */
export function belgianVatNote(language: InvoiceLanguage, note: string | null): string | null {
  if (!note || language === 'nl') return note;
  const words = NOTES.find((n) => note.startsWith(n.start))?.words[language];
  return words ? `${words}. ${note}` : note;
}
