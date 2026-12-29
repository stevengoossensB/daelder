import { type InvoiceLanguage, formatInvoiceAmount, formatInvoiceDate } from './invoice-language';
import type { Cents } from './money';

/** The mail in which the user asks a supplier for a missing invoice (BE73). A fixed text; the user sends it from an own mail program. */

export interface PaidWithoutDocument {
  company: string;
  vatId: string | null;
  date: string;
  /** What was paid, positive. */
  amountCents: Cents;
  /** What the bank says about the payment. */
  reference: string | null;
}

export interface MailDraft {
  subject: string;
  body: string;
}

interface Words {
  subject: (date: string) => string;
  greeting: string;
  ask: (date: string, amount: string) => string;
  reference: string;
  details: string;
  thanks: string;
  close: string;
}

const WORDS: Record<InvoiceLanguage, Words> = {
  nl: {
    subject: (d) => `Factuur gevraagd voor onze betaling van ${d}`,
    greeting: 'Beste,',
    ask: (d, a) => `Op ${d} hebben we je ${a} betaald. We hebben daarvan nog geen factuur. Kun je die bezorgen?`,
    reference: 'Omschrijving van de betaling',
    details: 'Zet de factuur op naam van',
    thanks: 'Alvast bedankt.',
    close: 'Met vriendelijke groet,',
  },
  en: {
    subject: (d) => `Invoice requested for our payment of ${d}`,
    greeting: 'Hello,',
    ask: (d, a) => `On ${d} we paid you ${a}. We have not received an invoice for this payment yet. Could you please send it to us?`,
    reference: 'Payment description',
    details: 'Please make out the invoice to',
    thanks: 'Thank you in advance.',
    close: 'Kind regards,',
  },
  de: {
    subject: (d) => `Rechnung zu unserer Zahlung vom ${d}`,
    greeting: 'Guten Tag,',
    ask: (d, a) => `am ${d} haben wir Ihnen ${a} gezahlt. Dazu liegt uns noch keine Rechnung vor. Könnten Sie uns diese bitte zusenden?`,
    reference: 'Verwendungszweck der Zahlung',
    details: 'Bitte stellen Sie die Rechnung aus auf',
    thanks: 'Vielen Dank im Voraus.',
    close: 'Mit freundlichen Grüßen',
  },
  fr: {
    subject: (d) => `Facture demandée pour notre paiement du ${d}`,
    greeting: 'Bonjour,',
    ask: (d, a) => `Le ${d}, nous vous avons payé ${a}. Nous n’avons pas encore reçu la facture correspondante. Pourriez-vous nous l’envoyer ?`,
    reference: 'Communication du paiement',
    details: 'Veuillez établir la facture au nom de',
    thanks: 'Merci d’avance.',
    close: 'Cordialement,',
  },
};

export function documentRequest(language: InvoiceLanguage, p: PaidWithoutDocument): MailDraft {
  const w = WORDS[language];
  const date = formatInvoiceDate(language, p.date);
  const reference = p.reference?.replace(/\s+/g, ' ').trim().slice(0, 140);
  const facts = [reference && `${w.reference}: ${reference}`, `${w.details}: ${p.company}${p.vatId ? ` (${p.vatId})` : ''}`].filter(Boolean).join('\n');
  return {
    subject: w.subject(date),
    body: [w.greeting, w.ask(date, formatInvoiceAmount(language, p.amountCents)), facts, w.thanks, `${w.close}\n${p.company}`].join('\n\n'),
  };
}

/** Opens the mail in the user's own mail program. */
export function mailtoLink(to: string | null, mail: MailDraft): string {
  const e = encodeURIComponent;
  return `mailto:${to ? e(to) : ''}?subject=${e(mail.subject)}&body=${e(mail.body.replace(/\r?\n/g, '\r\n'))}`;
}
