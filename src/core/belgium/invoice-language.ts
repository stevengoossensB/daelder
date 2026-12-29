import { type BookkeepingCountry } from '../countries';
import { type InvoiceLabels, type InvoiceLanguage, invoiceLabels } from '../invoice-language';
import { NOTE_COCONTRACTANT, NOTE_EU_GOODS, NOTE_EU_SERVICES, NOTE_EXEMPT } from './seed-data';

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

type Translations = Record<Exclude<InvoiceLanguage, 'nl'>, string>;

/** The standard texts of the VAT codes in `seed-data.ts`, whole (BE84). Sources and what is our own translation: docs/beslissingen-belgie.md. */
const STANDARD_NOTES: { note: string; words: Translations }[] = [
  {
    note: NOTE_COCONTRACTANT,
    words: {
      en: 'Reverse charge. In the absence of a written objection within one month of receipt of the invoice, the customer is presumed to acknowledge being a taxable person required to file periodic returns. If this condition is not met, the customer is liable, in relation to this condition, for payment of the tax, interest and fines due',
      de: 'Steuerschuldnerschaft des Leistungsempfängers. Wird die Rechnung nicht binnen eines Monats nach ihrem Erhalt schriftlich beanstandet, gilt dies als Anerkenntnis des Kunden, dass er ein Steuerpflichtiger ist, der zur Abgabe periodischer Erklärungen verpflichtet ist. Ist diese Bedingung nicht erfüllt, haftet der Kunde in Bezug auf diese Bedingung für die Zahlung der geschuldeten Steuer, Zinsen und Geldbußen',
      fr: 'Autoliquidation. En l’absence de contestation par écrit, dans un délai d’un mois à compter de la réception de la facture, le client est présumé reconnaître qu’il est un assujetti tenu au dépôt de déclarations périodiques. Si cette condition n’est pas remplie, le client endossera, par rapport à cette condition, la responsabilité quant au paiement de la taxe, des intérêts et des amendes dus',
    },
  },
  {
    note: NOTE_EU_SERVICES,
    words: {
      en: 'Reverse charge: Articles 44 and 196 of Directive 2006/112/EC',
      de: 'Steuerschuldnerschaft des Leistungsempfängers: Artikel 44 und 196 der Richtlinie 2006/112/EG',
      fr: 'Autoliquidation\u00a0: articles 44 et 196 de la directive 2006/112/CE',
    },
  },
  {
    note: NOTE_EU_GOODS,
    words: {
      en: 'Exempt intra-Community supply: Article 39bis of the Belgian VAT Code',
      de: 'Steuerfreie innergemeinschaftliche Lieferung: Artikel 39bis des belgischen Mehrwertsteuergesetzbuches',
      fr: 'Livraison intracommunautaire exemptée\u00a0: article 39bis du Code de la TVA',
    },
  },
  {
    note: NOTE_EXEMPT,
    words: {
      en: 'Exempt from VAT: Article 44 of the Belgian VAT Code',
      de: 'Von der MwSt. befreit: Artikel 44 des belgischen Mehrwertsteuergesetzbuches',
      fr: 'Exempté de la TVA\u00a0: article 44 du Code de la TVA',
    },
  },
];

/** For a text that the user changed: by the first words of the standard texts of the VAT codes in `seed-data.ts`. */
const NOTES: { start: string; words: Translations }[] = [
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
  const words = (STANDARD_NOTES.find((n) => n.note === note) ?? NOTES.find((n) => note.startsWith(n.start)))?.words[language];
  return words ? `${words}. ${note}` : note;
}
