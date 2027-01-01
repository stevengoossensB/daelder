import { type Cents, formatEuro } from './money';
import { formatDateNl, formatQuantity } from './sales-invoice';
import { isReverseCharged } from './vat';

/**
 * The language of a sales invoice (B196): only what is printed for or mailed to the customer. The app itself stays
 * Dutch. A new language is an entry here and in the standard mail texts; what is missing is a type error.
 */
export const INVOICE_LANGUAGES = ['nl', 'en', 'de', 'fr'] as const;
export type InvoiceLanguage = (typeof INVOICE_LANGUAGES)[number];

/** Dutch is always there; the owner turns on the others (B215). */
export const EXTRA_LANGUAGES = INVOICE_LANGUAGES.filter((l) => l !== 'nl');
export type ExtraLanguage = Exclude<InvoiceLanguage, 'nl'>;

/** As the app names them. */
export const LANGUAGE_NAMES: Record<InvoiceLanguage, string> = { nl: 'Nederlands', en: 'Engels', de: 'Duits', fr: 'Frans' };

/** What can be chosen: the languages that are on, and the one something has already, even when that was turned off since. */
export const languageChoices = (extra: readonly InvoiceLanguage[], current?: InvoiceLanguage): InvoiceLanguage[] =>
  INVOICE_LANGUAGES.filter((l) => l === 'nl' || l === current || extra.includes(l));

/** Keeps an amount or a percentage on one line. */
const NBSP = '\u00a0';

interface Notation {
  locale: string;
  thousands: string;
  decimal: string;
  /** Around a number that is written already. */
  euro: (amount: string) => string;
  percent: (rate: string) => string;
  months: readonly string[];
  /** Null: in numbers, as the rest of the app. Other languages write the month out, because the order of day and month in numbers differs between readers. */
  date: ((day: number, month: string, year: string) => string) | null;
  /** `n` is 1 to 4. */
  quarter: (n: number) => string;
  /** The words for "btw verlegd", as in the VAT directive (art. 226, 11a). */
  reverseCharge: string | null;
  /** The standard text about an exemption. The law asks only for some indication of it, so the Dutch words need not be there (B235). */
  exempt: string | null;
  /** By the name the app gives a VAT code: a code that the user named keeps its name. */
  vatNames: Record<string, string>;
}

const NOTATION: Record<InvoiceLanguage, Notation> = {
  nl: {
    locale: 'nl-NL',
    thousands: '.',
    decimal: ',',
    euro: (n) => `EUR ${n}`,
    percent: (n) => `${n}%`,
    months: ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'],
    date: null,
    quarter: (n) => `${n}e kwartaal`,
    reverseCharge: null,
    exempt: null,
    vatNames: {},
  },
  en: {
    locale: 'en-GB',
    thousands: ',',
    decimal: '.',
    euro: (n) => `EUR ${n}`,
    percent: (n) => `${n}%`,
    months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
    date: (d, m, y) => `${d} ${m} ${y}`,
    quarter: (n) => `${['1st', '2nd', '3rd', '4th'][n - 1]} quarter`,
    reverseCharge: 'Reverse charge',
    exempt: 'Exempt from VAT',
    vatNames: { 'Verkoop 0% binnenland': 'VAT 0%', 'Verkoop vrijgesteld': 'Exempt from VAT', 'Verkoop zonder btw': 'No VAT' },
  },
  de: {
    locale: 'de-DE',
    thousands: '.',
    decimal: ',',
    euro: (n) => `${n}${NBSP}EUR`,
    percent: (n) => `${n}${NBSP}%`,
    months: ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'],
    date: (d, m, y) => `${d}. ${m} ${y}`,
    quarter: (n) => `${n}. Quartal`,
    reverseCharge: 'Steuerschuldnerschaft des Leistungsempfängers',
    exempt: 'Steuerfrei',
    vatNames: { 'Verkoop 0% binnenland': `MwSt. 0${NBSP}%`, 'Verkoop vrijgesteld': 'Steuerfrei', 'Verkoop zonder btw': 'Ohne MwSt.' },
  },
  fr: {
    locale: 'fr-FR',
    thousands: NBSP,
    decimal: ',',
    euro: (n) => `${n}${NBSP}EUR`,
    percent: (n) => `${n}${NBSP}%`,
    months: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
    date: (d, m, y) => `${d === 1 ? '1er' : d} ${m} ${y}`,
    quarter: (n) => `${n === 1 ? '1er' : `${n}e`} trimestre`,
    reverseCharge: 'Autoliquidation',
    exempt: 'Exonéré de TVA',
    vatNames: { 'Verkoop 0% binnenland': `TVA 0${NBSP}%`, 'Verkoop vrijgesteld': 'Exonéré de TVA', 'Verkoop zonder btw': 'Sans TVA' },
  },
};

/** From Dutch notation, 1.234,56. */
const separators = ({ thousands, decimal }: Notation, dutch: string) => dutch.replace(/[.,]/g, (c) => (c === '.' ? thousands : decimal));

export function formatInvoiceAmount(language: InvoiceLanguage, cents: Cents): string {
  const n = NOTATION[language];
  return n.euro(separators(n, formatEuro(cents).replace(/^EUR /, '')));
}

export const formatInvoiceQuantity = (language: InvoiceLanguage, milli: number): string => separators(NOTATION[language], formatQuantity(milli));

export function formatInvoiceRate(language: InvoiceLanguage, bps: number): string {
  const n = NOTATION[language];
  return n.percent((bps / 100).toLocaleString(n.locale, { maximumFractionDigits: 2 }));
}

export function formatInvoiceDate(language: InvoiceLanguage, date: string): string {
  const dutch = formatDateNl(date);
  const { date: write, months } = NOTATION[language];
  return write ? write(Number(date.slice(8)), months[Number(date.slice(5, 7)) - 1]!, date.slice(0, 4)) : dutch;
}

/** `month` is 0 to 11. */
export const monthAndYear = (language: InvoiceLanguage, month: number, year: number): string => `${NOTATION[language].months[month]} ${year}`;

/** `quarter` is 0 to 3. */
export const quarterAndYear = (language: InvoiceLanguage, quarter: number, year: number): string => `${NOTATION[language].quarter(quarter + 1)} ${year}`;

export function countryName(language: InvoiceLanguage, code: string): string {
  try {
    return new Intl.DisplayNames([language], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * The text a VAT code needs on the invoice. The law asks for the words "btw verlegd"; the Belastingdienst also allows
 * English, German and French, but says so only for services to other EU countries, so the Dutch words are always there.
 */
export function vatNote(language: InvoiceLanguage, note: string | null): string | null {
  const { reverseCharge, exempt } = NOTATION[language];
  if (exempt && /^vrijgesteld van btw\.?$/i.test(note?.trim() ?? '')) return exempt;
  if (reverseCharge && /^btw verlegd\.?$/i.test(note?.trim() ?? '')) return `${reverseCharge} (btw verlegd)`;
  // Words of the user stay as they are; what the law asks for is added when it is not in there.
  return note && isReverseCharged(note) && !/btw.*verlegd|verlegde btw/i.test(note) ? `${note.trim()} (btw verlegd)` : note;
}

/** The name of a VAT code that has no text of its own on the invoice. */
export const vatCodeLabel = (language: InvoiceLanguage, name: string): string => {
  const names = NOTATION[language].vatNames;
  return Object.hasOwn(names, name) ? names[name]! : name;
};

const nl = {
  /** Between a label and what it is about. */
  colon: ': ',
  draft: 'concept',
  /** In the payment line of a draft, which has no number yet. */
  yourNumber: 'het factuurnummer',
  invoice: 'Factuur',
  creditNote: 'Creditfactuur',
  invoiceNumber: 'Factuurnummer',
  creditNoteNumber: 'Creditfactuurnummer',
  invoiceDate: 'Factuurdatum',
  deliveryDate: 'Leverdatum',
  dueDate: 'Vervaldatum',
  customerNumber: 'Klantnummer',
  reference: 'Referentie',
  attention: 't.a.v.',
  vatId: 'Btw-id',
  credits: (number: string, date: string) => `Creditering van factuur ${number} van ${date}.`,
  description: 'Omschrijving',
  quantity: 'Aantal',
  unitPrice: 'Prijs per eenheid',
  vat: 'Btw',
  amountExclVat: 'Bedrag excl. btw',
  amount: 'Bedrag',
  reversed: 'verlegd',
  vatOver: (rate: string, base: string) => `Btw ${rate} over ${base}`,
  withoutVatOver: (what: string, base: string) => `${what}: ${base} excl. btw`,
  totalExclVat: 'Totaal excl. btw',
  total: 'Totaal',
  totalCredited: 'Totaal te crediteren',
  buyerVatId: 'Btw-id afnemer',
  sellerVatId: 'Btw-id leverancier',
  bank: 'Bank',
  qr: 'Betalen door te scannen met een bankapp, als de bank dit ondersteunt.',
  /** `at` is the site the payment link goes to. */
  payOnline: (at: string) => `Online betalen via ${at}`,
  payOnlineQr: 'Klik op de link of scan de code met een telefoon.',
  pay: (p: { amount: string; date: string; iban: string | null; name: string; number: string }) =>
    `Graag betaling van ${p.amount} voor ${p.date}${p.iban ? ` op ${p.iban} t.n.v. ${p.name}` : ''}, onder vermelding van ${p.number}.`,
  filename: 'factuur',
  creditNoteFilename: 'creditfactuur',
};

export type InvoiceLabels = typeof nl;

const en: InvoiceLabels = {
  colon: ': ',
  draft: 'draft',
  yourNumber: 'the invoice number',
  invoice: 'Invoice',
  creditNote: 'Credit note',
  invoiceNumber: 'Invoice number',
  creditNoteNumber: 'Credit note number',
  invoiceDate: 'Invoice date',
  deliveryDate: 'Date of supply',
  dueDate: 'Due date',
  customerNumber: 'Customer number',
  reference: 'Reference',
  attention: 'Attn.',
  vatId: 'VAT ID',
  credits: (number, date) => `This credits invoice ${number} of ${date}.`,
  description: 'Description',
  quantity: 'Quantity',
  unitPrice: 'Unit price',
  vat: 'VAT',
  amountExclVat: 'Amount excl. VAT',
  amount: 'Amount',
  reversed: 'reverse charge',
  vatOver: (rate, base) => `VAT ${rate} on ${base}`,
  withoutVatOver: (what, base) => `${what}: ${base} excl. VAT`,
  totalExclVat: 'Total excl. VAT',
  total: 'Total',
  totalCredited: 'Total credited',
  buyerVatId: 'VAT ID customer',
  sellerVatId: 'VAT ID supplier',
  bank: 'Bank',
  qr: 'Scan with a banking app to pay, if the bank supports this.',
  payOnline: (at) => `Pay online at ${at}`,
  payOnlineQr: 'Click the link or scan the code with your phone.',
  pay: (p) => `Please pay ${p.amount} by ${p.date}${p.iban ? ` to ${p.iban} in the name of ${p.name}` : ''}, quoting ${p.number}.`,
  filename: 'invoice',
  creditNoteFilename: 'credit-note',
};

const de: InvoiceLabels = {
  colon: ': ',
  draft: 'Entwurf',
  yourNumber: 'Rechnungsnummer',
  invoice: 'Rechnung',
  // Not "Gutschrift": in German VAT law that is an invoice that the customer makes.
  creditNote: 'Rechnungskorrektur',
  invoiceNumber: 'Rechnungsnummer',
  creditNoteNumber: 'Rechnungskorrektur Nr.',
  invoiceDate: 'Rechnungsdatum',
  deliveryDate: 'Leistungsdatum',
  dueDate: 'Fällig am',
  customerNumber: 'Kundennummer',
  reference: 'Referenz',
  attention: 'z. Hd.',
  vatId: 'USt-IdNr.',
  credits: (number, date) => `Korrektur der Rechnung ${number} vom ${date}.`,
  description: 'Beschreibung',
  quantity: 'Menge',
  unitPrice: 'Einzelpreis',
  vat: 'MwSt.',
  amountExclVat: 'Betrag ohne MwSt.',
  amount: 'Betrag',
  reversed: 'Reverse Charge',
  vatOver: (rate, base) => `${rate} MwSt. auf ${base}`,
  withoutVatOver: (what, base) => `${what}: ${base} ohne MwSt.`,
  totalExclVat: 'Summe ohne MwSt.',
  total: 'Gesamtbetrag',
  totalCredited: 'Gutgeschriebener Betrag',
  buyerVatId: 'USt-IdNr. des Kunden',
  sellerVatId: 'USt-IdNr. des Lieferanten',
  bank: 'Bank',
  qr: 'Zum Bezahlen mit einer Banking-App scannen, sofern Ihre Bank das unterstützt.',
  payOnline: (at) => `Online bezahlen über ${at}`,
  payOnlineQr: 'Klicken Sie auf den Link oder scannen Sie den Code mit Ihrem Smartphone.',
  pay: (p) => `Bitte überweisen Sie ${p.amount} bis zum ${p.date}${p.iban ? ` auf das Konto ${p.iban} von ${p.name}` : ''}. Verwendungszweck: ${p.number}.`,
  filename: 'rechnung',
  creditNoteFilename: 'rechnungskorrektur',
};

const fr: InvoiceLabels = {
  colon: `${NBSP}: `,
  draft: 'brouillon',
  yourNumber: 'numéro de facture',
  invoice: 'Facture',
  creditNote: 'Avoir',
  invoiceNumber: 'Numéro de facture',
  creditNoteNumber: 'Numéro d’avoir',
  invoiceDate: 'Date de facture',
  deliveryDate: 'Date de livraison',
  dueDate: 'Date d’échéance',
  customerNumber: 'Numéro de client',
  reference: 'Référence',
  attention: 'À l’attention de',
  vatId: 'N° de TVA',
  credits: (number, date) => `Avoir relatif à la facture ${number} du ${date}.`,
  description: 'Description',
  quantity: 'Quantité',
  unitPrice: 'Prix unitaire',
  vat: 'TVA',
  amountExclVat: 'Montant HT',
  amount: 'Montant',
  reversed: 'autoliquidation',
  vatOver: (rate, base) => `TVA ${rate} sur ${base}`,
  withoutVatOver: (what, base) => `${what}${NBSP}: ${base} HT`,
  totalExclVat: 'Total HT',
  total: 'Total',
  totalCredited: 'Total de l’avoir',
  buyerVatId: 'N° de TVA du client',
  sellerVatId: 'N° de TVA du fournisseur',
  bank: 'Banque',
  qr: 'Scannez ce code avec une application bancaire pour payer, si votre banque le permet.',
  payOnline: (at) => `Payer en ligne sur ${at}`,
  payOnlineQr: 'Cliquez sur le lien ou scannez le code avec votre téléphone.',
  pay: (p) => `Merci de régler ${p.amount} au plus tard le ${p.date}${p.iban ? ` sur le compte ${p.iban} au nom de ${p.name}` : ''}. Référence${NBSP}: ${p.number}.`,
  filename: 'facture',
  creditNoteFilename: 'avoir',
};

const LABELS: Record<InvoiceLanguage, InvoiceLabels> = { nl, en, de, fr };
export const invoiceLabels = (language: InvoiceLanguage): InvoiceLabels => LABELS[language];
