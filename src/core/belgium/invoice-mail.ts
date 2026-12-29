import { type BookkeepingCountry } from '../countries';
import { type InvoiceLanguage } from '../invoice-language';
import { DEFAULT_MAIL_TEXTS, type MailKind, type MailText } from '../invoice-mail';

/** The payment line asks for the communication that is printed on a Belgian invoice, not for the invoice number (BE9, BE64). */
const PAYMENT: Record<InvoiceLanguage, [usual: string, belgian: string]> = {
  nl: ['onder vermelding van het factuurnummer', 'met de mededeling die op de factuur staat'],
  en: ['quoting the invoice number', 'quoting the payment reference on the invoice'],
  de: ['und geben Sie dabei die Rechnungsnummer an', 'und geben Sie dabei die Mitteilung an, die auf der Rechnung steht'],
  fr: ['en indiquant le numéro de facture', 'avec la communication indiquée sur la facture'],
};

/** What Belgium calls a credit note. */
const CREDIT_NOTE: Partial<Record<InvoiceLanguage, [usual: string, belgian: string][]>> = {
  nl: [['Creditfactuur', 'Creditnota'], ['creditfactuur', 'creditnota']],
  fr: [['Avoir', 'Note de crédit'], ['l’avoir', 'la note de crédit']],
};

/** What to know before mailing an invoice to a Belgian customer with a VAT number (BE64). */
export const BELGIAN_MAIL_NOTE = 'Aan een Belgische klant met een btw-nummer moet de factuur sinds 2026 meestal als e-factuur via Peppol gaan. Een mail is dan niet genoeg, ook niet met de e-factuur als bijlage. Versturen via Peppol doe je bij de factuur, als er bij Instellingen een Peppol-aanbieder is gekoppeld.';

/** A text with the usual payment line, in the words of this country. */
export function paymentWords(country: BookkeepingCountry, language: InvoiceLanguage, text: string): string {
  const [usual, belgian] = PAYMENT[language];
  return country === 'BE' ? text.replace(usual, belgian) : text;
}

/** The standard text of a mail about an invoice. Dutch administrations have theirs in `invoice-mail.ts`. */
export function defaultMailText(country: BookkeepingCountry, kind: MailKind, language: InvoiceLanguage): MailText {
  const text = DEFAULT_MAIL_TEXTS[kind][language];
  if (country !== 'BE') return text;
  const words = kind === 'invoice' ? [PAYMENT[language]] : (CREDIT_NOTE[language] ?? []);
  const say = (t: string) => words.reduce((s, [usual, belgian]) => s.replace(usual, belgian), t);
  return { subject: say(text.subject), body: say(text.body) };
}
